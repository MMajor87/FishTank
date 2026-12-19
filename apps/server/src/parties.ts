import { randomUUID } from 'node:crypto';
import type { RouteCtx } from './app.ts';
import { transaction } from './db.ts';
import { recordActivity } from './activity.ts';
import { friendIds } from './friends.ts';
import { DiscordWebhook } from './discord.ts';
import type { SessionUser } from './sessions.ts';
import { TankError } from './tanks.ts';

const minute = 60000;
const day = 1440 * minute;
export interface PartyOptions {
  name: string; note: string; duration: number; auto: boolean; early?: number;
  friends: string[]; reminders: number[]; discord: boolean; access: 'private' | 'members' | 'guests'; ping: boolean;
  startUrl?: string; screen?: string; friendsCanJoin: boolean;
}
interface Party {
  id: string; host: string; starts: number; ends: number; options: string;
  status: 'scheduled' | 'starting' | 'live' | 'ended' | 'cancelled' | 'missed';
  tank: string | null; webhook_id: string | null; message_id: string | null; issue: string | null;
  username: string; role: string; disabled: number;
}
const query = 'SELECT p.*,u.username,u.role,u.disabled FROM watch_parties p JOIN users u ON u.id=p.host';
const options = (p: Party): PartyOptions => JSON.parse(p.options);
const safe = (s: string) => s.replace(/[<>@*_~`\[\]\\|]/g, '').replace(/https?:\/\//gi, '').trim();

export class PartyScheduler {
  private ctx: RouteCtx;
  readonly discord: DiscordWebhook;
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private running?: Promise<void>;
  constructor(ctx: RouteCtx, send?: typeof fetch) {
    this.ctx = ctx;
    this.discord = new DiscordWebhook(ctx.config.discord, send);
  }

  start() {
    const run = () => void this.tick().catch(() => console.error('Watch party scheduler failed'));
    run();
    this.timer = setInterval(run, 5000);
    this.timer.unref();
  }
  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running?.catch(() => {});
  }
  async tick(now = Date.now()) {
    // A slow webhook must not delay auto-start or a Tank's local invitations.
    this.advanceParties(now);
    return this.running ??= this.processJobs(now).finally(() => { this.running = undefined; });
  }
  private get(id: string) {
    return this.ctx.db.prepare(query + ' WHERE p.id=?').get(id) as unknown as Party | undefined;
  }
  canPost(role: string) {
    return !!this.discord.id && (role === 'admin' || this.ctx.config.discord.members);
  }
  async invite(tankId: string, user: SessionUser, access: 'members' | 'guests', maxUses: number) {
    const { db, tanks, config } = this.ctx;
    const tank = tanks.get(tankId);
    if (!tank || tank.host_id !== user.id || !this.canPost(user.role)) throw new TankError('Discord invitation unavailable', 403);
    if (tank.status !== 'open') throw new TankError('Wait for the Tank to open', 409);
    const invite = tanks.createCode(tankId, user.id, { maxUses, hidePreview: true, membersOnly: access === 'members' });
    const result = await this.discord.deliver({
      title: 'Tank open · ' + safe(tank.name),
      description: `Hosted by ${safe(user.username)} · ${access === 'members' ? 'Sign-in required' : 'Guests welcome'}`,
      link: config.publicUrl + '/join/' + invite.code, join: true,
    });
    if (!result.ok) {
      db.prepare('UPDATE tank_invites SET revoked_at=? WHERE id=?').run(Date.now(), invite.id);
      recordActivity(db, user.username, 'Discord invite failed · ' + result.error, tankId);
      throw new TankError(result.error, 502);
    }
    recordActivity(db, user.username, 'Discord invite delivered · ' + access, tankId);
  }
  private get maxMinutes() { return Math.floor(this.ctx.config.tanks.maxHours * 60); }
  list(user: SessionUser) {
    const friends = new Set(friendIds(this.ctx.db, user.id));
    const parties = this.ctx.db.prepare(query + ` WHERE (p.host=? OR EXISTS
      (SELECT 1 FROM json_each(p.options,'$.friends') WHERE value=?)) AND
      (p.status IN ('scheduled','starting','live') OR (p.status='missed' AND p.ends>?)) ORDER BY p.starts`)
      .all(user.id, user.id, Date.now() - day) as unknown as Party[];
    return {
      canPost: this.canPost(user.role), canPing: user.role === 'admin' && !!this.ctx.config.discord.roleId,
      maxMinutes: this.maxMinutes,
      parties: parties.filter(p => p.host === user.id || (friends.has(p.host) && !p.disabled)).map(p => {
        const o = options(p);
        const mine = p.host === user.id;
        return { id: p.id, name: o.name, note: o.note, host: p.username, mine, starts: p.starts, ends: p.ends,
          status: p.status, auto: o.auto, early: o.early ?? 0, discord: o.discord, access: o.access, issue: mine ? p.issue : null,
          tank: p.tank && this.ctx.tanks.role(p.tank, user.id) ? p.tank : null };
      }),
    };
  }
  private notify(p: Party, text?: string) {
    const friends = new Set(friendIds(this.ctx.db, p.host));
    const recipients = options(p).friends.filter(id => friends.has(id));
    for (const id of [p.host, ...recipients]) this.ctx.hub.send(id, { type: 'party.changed', text });
  }
  private queue(p: Party, kind: string, due: number) {
    if (p.webhook_id) this.ctx.db.prepare('INSERT OR REPLACE INTO party_jobs(party,kind,due) VALUES (?,?,?)').run(p.id, kind, due);
  }
  private schedule(p: Party, now: number) {
    this.ctx.db.prepare('DELETE FROM party_jobs WHERE party=?').run(p.id);
    this.queue(p, 'announcement', now);
    for (const m of options(p).reminders) {
      const due = p.starts - m * minute;
      if (due > now) this.ctx.db.prepare('INSERT INTO party_jobs(party,kind,due) VALUES (?,?,?)').run(p.id, 'reminder-' + m, due);
    }
  }
  create(user: SessionUser, dates: number[], opts: PartyOptions) {
    const { db, tanks } = this.ctx;
    const now = Date.now();
    const o = { ...opts, name: opts.name.trim(), note: opts.note.trim() };
    if (!o.auto) o.early = 0;
    if (!o.name || o.duration + (o.early ?? 0) > this.maxMinutes) throw new TankError('Check the name and duration, including early opening time', 400);
    if (dates.some(t => t <= now || t > now + 365 * day)) throw new TankError('Choose a future date within one year', 400);
    if (o.discord && !this.canPost(user.role)) throw new TankError('Discord announcements are unavailable', 403);
    if ((o.access !== 'private' || o.ping) && !o.discord) throw new TankError('Enable Discord before choosing Discord options', 400);
    if (o.ping && (user.role !== 'admin' || !this.ctx.config.discord.roleId)) throw new TankError('Role mentions are unavailable', 403);
    const friends = new Set(friendIds(db, user.id));
    if (o.friends.some(id => !friends.has(id))) throw new TankError('Choose current friends only', 400);
    tanks.validateSettings(o);
    const count = db.prepare("SELECT count(*) n FROM watch_parties WHERE host=? AND status='scheduled'").get(user.id);
    if (Number(count?.n) + dates.length > 32) throw new TankError('Up to 32 upcoming parties per host', 409);
    const parties = transaction(db, () => dates.map(starts => {
      const id = randomUUID();
      db.prepare('INSERT INTO watch_parties(id,host,starts,ends,options,webhook_id) VALUES (?,?,?,?,?,?)')
        .run(id, user.id, starts, starts + o.duration * minute, JSON.stringify(o), o.discord ? this.discord.id : null);
      const p = this.get(id)!;
      this.schedule(p, now);
      return p;
    }));
    this.notify(parties[0], `@${user.username} scheduled “${o.name}”`);
    return parties.map(p => p.id);
  }

  change(user: SessionUser, id: string, action: 'cancel' | 'start' | 'move', starts?: number) {
    const p = this.get(id);
    if (!p || p.host !== user.id) throw new TankError('Party not found', 404);
    if (p.status !== 'scheduled') throw new TankError('This party has already started or ended', 409);
    const now = Date.now();
    if (action === 'start') {
      if (now < p.starts - 15 * minute || now >= p.ends) throw new TankError('Open the Tank from 15 minutes before the party', 409);
      return this.open(p);
    }
    transaction(this.ctx.db, () => {
      if (action === 'cancel') this.finish(p, 'cancelled', now);
      else {
        if (!starts || starts <= now || starts > now + 365 * day) throw new TankError('Choose a future date within one year', 400);
        this.ctx.db.prepare('UPDATE watch_parties SET starts=?,ends=?,issue=NULL WHERE id=?')
          .run(starts, starts + options(p).duration * minute, p.id);
        this.schedule(this.get(id)!, now);
      }
    });
    this.notify(p, `“${options(p).name}” was ${action === 'cancel' ? 'cancelled' : 'rescheduled'}`);
  }
  private open(p: Party) {
    const o = options(p);
    const tank = this.ctx.tanks.create(p.host, o.name, o, p);
    this.ctx.db.prepare("DELETE FROM party_jobs WHERE party=? AND kind LIKE 'reminder-%'").run(p.id);
    this.notify(p);
    return tank.id;
  }
  private finish(p: Party, status: 'cancelled' | 'missed' | 'ended', now: number) {
    const { db } = this.ctx;
    db.prepare("UPDATE watch_parties SET status=?, options=json_remove(options,'$.startUrl') WHERE id=?").run(status, p.id);
    db.prepare('DELETE FROM party_jobs WHERE party=?').run(p.id);
    this.queue(p, 'announcement', now);
  }
  private advance(p: Party, now: number) {
    const { db, tanks } = this.ctx;
    const o = options(p);
    if (p.status === 'scheduled') {
      if (p.disabled || now >= p.ends || (o.auto && now >= p.starts + 15 * minute)) {
        this.finish(p, p.disabled ? 'cancelled' : 'missed', now);
        this.notify(p);
      } else if (o.auto && now >= p.starts - (o.early ?? 0) * minute) {
        try { this.open(p); } catch (err) {
          if (!(err instanceof TankError)) throw err;
          if (p.issue !== err.message) db.prepare('UPDATE watch_parties SET issue=? WHERE id=?').run(err.message, p.id);
        }
      }
      return;
    }
    const tank = p.tank && tanks.get(p.tank);
    if (!tank || tank.status === 'closed') {
      this.finish(p, p.status === 'live' ? 'ended' : 'missed', now);
      this.notify(p);
    } else if (p.status === 'starting' && tank.status === 'open') {
      if (tank.host_id === p.host) tanks.inviteFriends(tank.id, p.host, o.friends);
      transaction(db, () => {
        db.prepare("UPDATE watch_parties SET status='live', options=json_remove(options,'$.startUrl') WHERE id=?").run(p.id);
        this.queue(p, 'announcement', now);
        this.queue(p, 'open', now);
      });
      this.notify(p, `“${o.name}” is open`);
    }
  }
  private advanceParties(now: number) {
    const { db } = this.ctx;
    const active = db.prepare(query + " WHERE p.status IN ('scheduled','starting','live') AND (p.status!='scheduled' OR p.starts<=? OR u.disabled=1)")
      .all(now + 10 * minute) as unknown as Party[];
    for (const p of active) this.advance(p, now);
    db.prepare("DELETE FROM watch_parties WHERE status IN ('ended','missed','cancelled') AND ends<?").run(now - 7 * day);
  }
  private async processJobs(now: number) {
    const { db } = this.ctx;
    const jobs = db.prepare('SELECT * FROM party_jobs WHERE due<=? ORDER BY due,id LIMIT 20').all(now) as unknown as
      Array<{id: number; party: string; kind: string; due: number; attempts: number}>;
    for (const job of jobs) {
      if (this.stopping) break;
      if (!db.prepare('SELECT 1 FROM party_jobs WHERE id=?').get(job.id)) continue;
      const p = this.get(job.party)!;
      const o = options(p);
      const remove = () => db.prepare('DELETE FROM party_jobs WHERE id=?').run(job.id);
      const reminder = job.kind.startsWith('reminder-');
      const main = job.kind === 'announcement';
      const finished = ['ended','cancelled','missed'].includes(p.status);
      if (reminder) {
        if (p.status !== 'scheduled' || now >= p.starts || now - job.due > 10 * minute) { remove(); continue; }
        if (!job.attempts) this.notify(p, `“${o.name}” starts in ${Math.ceil((p.starts - now) / minute)} minutes`);
      }
      if (!p.webhook_id || (finished && !p.message_id)) { remove(); continue; }
      if ((!finished && (!this.canPost(p.role) || p.disabled)) || p.webhook_id !== this.discord.id) {
        recordActivity(db, p.username, 'Discord delivery skipped · configuration or permissions changed', p.id);
        db.prepare('UPDATE watch_parties SET issue=? WHERE id=?').run('Discord configuration or permission changed', p.id);
        remove();
        continue;
      }
      if (job.kind === 'open' && (!p.tank || this.ctx.tanks.get(p.tank)?.status !== 'open')) { remove(); continue; }
      const invite = job.kind === 'open' && o.access !== 'private' && p.tank && this.ctx.tanks.get(p.tank)?.host_id === p.host
        ? this.ctx.tanks.createCode(p.tank, p.host, { maxUses: 20, hidePreview: true, membersOnly: o.access === 'members' }) : null;
      const title = reminder ? 'Reminder' : job.kind === 'open' || p.status === 'live' ? 'Tank open'
        : finished ? ({ ended: 'Ended', missed: 'Did not start', cancelled: 'Cancelled' } as Record<string,string>)[p.status]
        : p.message_id ? 'Rescheduled' : 'Watch party';
      const start = Math.floor(p.starts / 1000);
      const sentAt = Date.now();
      const result = await this.discord.deliver({
        title: title + ' · ' + safe(o.name),
        description: `Hosted by ${safe(p.username)}\n<t:${start}:F> · ${o.duration} min${!finished && p.status === 'scheduled' ? ' · <t:' + start + ':R>' : ''}\n${safe(o.note)}`,
        link: finished ? undefined : this.ctx.config.publicUrl + (invite ? '/join/' + invite.code : '/'),
        join: !!invite, ping: o.ping && p.role === 'admin' && !finished, messageId: main ? p.message_id : null,
      });
      const kind = reminder ? 'reminder' : job.kind;
      if (result.ok) {
        if (main) db.prepare('UPDATE watch_parties SET message_id=? WHERE id=?').run(result.id, p.id);
        if (invite) this.ctx.hub.send(p.host, { type: 'party.changed' });
        recordActivity(db, p.username, 'Discord ' + kind + ' delivered', p.id);
        remove();
      } else {
        if (invite) db.prepare('UPDATE tank_invites SET revoked_at=? WHERE id=?').run(now, invite.id);
        // A reschedule or cancellation can replace a job while the request is in flight.
        if (!db.prepare('SELECT 1 FROM party_jobs WHERE id=?').get(job.id)) continue;
        recordActivity(db, p.username, 'Discord ' + kind + ' failed · ' + result.error, p.id);
        if (result.delay && job.attempts < 4) {
          db.prepare('UPDATE party_jobs SET due=?, attempts=attempts+1 WHERE id=?')
            .run(now + (Date.now() - sentAt) + result.delay * 2 ** job.attempts, job.id);
        } else {
          db.prepare('UPDATE watch_parties SET issue=? WHERE id=?').run(result.error, p.id);
          remove();
        }
      }
    }
  }
}
