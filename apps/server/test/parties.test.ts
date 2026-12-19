import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { createSession, SESSION_COOKIE } from '../src/sessions.ts';
import { FakeOrchestrator } from './fake-orchestrator.ts';

const endpoint = 'https://discord.com/api/webhooks/123456789012345678/local_test_token_never_sent';
const role = '987654321098765432';
const minute = 60000;

async function fixture(t: TestContext, enabled = true) {
  const db = openDb(':memory:');
  const origin = 'https://watch.example.org';
  const config = loadConfig({ APP_ORIGIN: origin, DISCORD_WEBHOOK_URL: enabled ? endpoint : '', DISCORD_ROLE_ID: role });
  const calls: { url: string; method: string; body: any }[] = [];
  const replies: Response[] = [];
  const orchestrator = new FakeOrchestrator();
  const discordFetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init!.method!, body: JSON.parse(String(init!.body)) });
    assert.equal(init!.redirect, 'error');
    return replies.shift() ?? Response.json({ id: String(calls.length) });
  };
  const build = () => buildApp({ db, config, orchestrator }, { logger: false, discordFetch: discordFetch as typeof fetch });
  let app = await build();
  t.after(async () => { await app.close(); db.close(); });
  const user = (username: string, admin = false) => {
    const id = randomUUID();
    db.prepare("INSERT INTO users(id,username,display_name,role,created_at,password_hash) VALUES (?,?,?,?,?,'unused')")
      .run(id, username, username, admin ? 'admin' : 'member', Date.now());
    const cookie = SESSION_COOKIE + '=' + createSession(db, id, 1);
    return { id, call: (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path = '', payload?: object) =>
      app.inject({ method, url: '/api' + (path.startsWith('/admin') || path.startsWith('/tanks/') ? path : '/parties' + path), headers: { origin, cookie }, payload }) };
  };
  const host = user('host', true), friend = user('friend'), other = user('other');
  const [lo, hi] = [host.id, friend.id].sort();
  db.prepare("INSERT INTO friendships(user_low_id,user_high_id,status,requested_by,created_at,accepted_at) VALUES (?,?,'accepted',?,?,?)")
    .run(lo, hi, host.id, Date.now(), Date.now());
  const starts = Date.now() + 90 * minute;
  const draft = { name: 'Movie night', note: '@everyone <@123> popcorn', dates: [starts], duration: 90, auto: true,
    discord: enabled, access: 'private', ping: false, friendsCanJoin: false, friends: [friend.id], reminders: [60, 15],
    startUrl: 'https://example.org/private', screen: '1280x720@24' };
  const schedule = async (overrides: object = {}) => {
    const res = await host.call('POST', '', { ...draft, ...overrides });
    assert.equal(res.statusCode, 201, res.body);
    return res.json().ids[0] as string;
  };
  return { get app() { return app; }, db, calls, config, replies, host, friend, other, starts, draft, schedule,
    restart: async () => { await app.close(); app = await build(); } };
}

test('Discord is opt-in, enforces posting permissions and never returns secrets', async t => {
  const { app, host, friend, other, calls, draft } = await fixture(t);
  assert.equal((await app.inject({ url: '/api/parties' })).statusCode, 401);
  assert.equal((await friend.call('POST', '', { ...draft, friends: [] })).statusCode, 403);
  assert.equal((await host.call('POST', '', { ...draft, friends: [other.id] })).statusCode, 400);
  assert.equal((await host.call('POST', '', { ...draft, startUrl: 'file:///tmp' })).statusCode, 400);
  assert.equal((await friend.call('POST', '/admin/discord/test')).statusCode, 403);
  assert.equal((await host.call('POST', '/admin/discord/test')).statusCode, 200);
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: [], roles: [] });
  assert.ok(!(await host.call('GET', '/admin/overview')).body.includes(endpoint));
  assert.throws(() => loadConfig({ DISCORD_WEBHOOK_URL: endpoint.replace('discord.com', 'discord.com.invalid') }));
  assert.throws(() => loadConfig({ DISCORD_WEBHOOK_URL: endpoint + '?thread_id=1' }));
});

test('scheduled Discord party survives restart, sends one reminder and issues a private guest code only when open', async t => {
  const f = await fixture(t);
  const { host, friend, other, calls, starts, schedule } = f;
  const id = await schedule({ access: 'guests', ping: true });
  assert.equal((await other.call('GET')).json().parties.length, 0);
  assert.equal((await friend.call('GET')).json().parties[0].id, id);
  assert.equal((await friend.call('DELETE', '/' + id)).statusCode, 404);
  await f.app.parties.tick();
  assert.equal(calls[0].url, endpoint + '?wait=true');
  assert.equal(calls[0].body.content, '<@&' + role + '>');
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: [], roles: [role] });
  assert.doesNotMatch(JSON.stringify(calls), /private|TANK-|@everyone/);
  await f.restart();
  const tick = (now: number) => f.app.parties.tick(now);
  await Promise.all([tick(starts - 60 * minute), tick(starts - 60 * minute)]);
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.embeds[0].title, /Reminder/);
  await tick(starts);
  await tick(starts + 5000);
  const party = (await host.call('GET')).json().parties[0];
  assert.equal(party.status, 'live');
  assert.equal(f.app.tanks.invitesFor(friend.id).length, 1);
  assert.equal(f.app.tanks.get(party.tank)?.friends_can_join, 0);
  assert.equal(calls.length, 4);
  assert.equal(calls[2].method, 'PATCH');
  assert.equal(calls[2].url, endpoint + '/messages/1');
  const code = JSON.stringify(calls[3]).match(/TANK-[A-Z0-9-]+/)![0];
  assert.equal(f.app.tanks.findCode(code)?.tankId, party.tank);
  assert.equal(await f.app.tanks.shareInfo(code), null);
  assert.equal(f.app.tanks.previewForCode(code), null);
  assert.ok(!(await host.call('GET', '/admin/overview')).body.includes(code));
  await f.app.tanks.close(party.tank, 'test');
  await tick(starts + 10000);
  assert.equal(f.app.tanks.findCode(code), null);
  assert.match(calls.at(-1)!.body.embeds[0].title, /Ended/);
});

test('reschedule replaces pending jobs, cancellation updates the original message and stops future reminders', async t => {
  const { host, schedule, starts, app, calls } = await fixture(t);
  const id = await schedule();
  await app.parties.tick();
  const next = starts + 3 * 60 * minute;
  assert.equal((await host.call('PATCH', '/' + id, { starts: next })).statusCode, 200);
  await app.parties.tick(starts);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'PATCH');
  assert.match(calls[1].body.embeds[0].title, /Rescheduled/);
  assert.equal((await host.call('DELETE', '/' + id)).statusCode, 200);
  await app.parties.tick(next);
  assert.match(calls[2].body.embeds[0].title, /Cancelled/);
  assert.equal(calls.length, 3);
  assert.equal((await host.call('GET')).json().parties.length, 0);
});

test('failed webhook retries without affecting maintenance or creating duplicate Tanks', async t => {
  const { schedule, starts, app, calls, replies, db, host } = await fixture(t);
  replies.push(new Response('failed', { status: 503 }));
  await schedule();
  await app.parties.tick();
  await app.parties.tick(Date.now() + 20000);
  assert.equal(calls.length, 2);
  db.prepare("INSERT INTO settings VALUES ('maintenance','1')").run();
  await app.parties.tick(starts);
  assert.match((await host.call('GET')).json().parties[0].issue, /Maintenance/);
  db.prepare("DELETE FROM settings WHERE key='maintenance'").run();
  await app.parties.tick(starts + 5000);
  await app.parties.tick(starts + 10000);
  assert.equal(app.tanks.listFor(host.id).length, 1);
  assert.doesNotMatch(JSON.stringify(calls), /TANK-/);
});

test('Discord throttling defers delivery across restart and never repeats the local reminder', async t => {
  const f = await fixture(t);
  await f.schedule();
  await f.app.parties.tick();
  const due = f.starts - 60 * minute;
  f.replies.push(Response.json({ retry_after: 12 }, { status: 429 }));
  await f.app.parties.tick(due);
  assert.equal(f.calls.length, 2);
  const job = f.db.prepare("SELECT due,attempts FROM party_jobs WHERE kind='reminder-60'").get()!;
  assert.ok(Number(job.due) >= due + 12000);
  assert.equal(job.attempts, 1);
  await f.restart();
  const notifications: string[] = [];
  f.app.hub.send = (_, event) => { if (event.type === 'party.changed' && event.text) notifications.push(event.text); };
  await f.app.parties.tick(due + 11000);
  assert.equal(f.calls.length, 2);
  await f.app.parties.tick(Number(job.due));
  assert.equal(f.calls.length, 3);
  assert.equal(notifications.length, 0);
});

test('live Discord invites enforce membership, use limits, authorisation and revocation after a failed post', async t => {
  const { app, host, friend, other, calls, replies } = await fixture(t);
  const tank = app.tanks.create(host.id, 'Live room');
  await new Promise(resolve => setImmediate(resolve));
  const path = '/tanks/' + tank.id + '/discord';
  const invite = { access: 'members', maxUses: 2 };
  assert.equal((await other.call('POST', path, invite)).statusCode, 403);
  assert.equal((await host.call('POST', path, invite)).statusCode, 200);
  const code = JSON.stringify(calls[0]).match(/TANK-[A-Z0-9-]+/)![0];
  assert.equal(app.tanks.codeInfo(code)?.membersOnly, true);
  assert.equal((await app.inject({ method: 'POST', url: '/api/tank-codes/' + code + '/guest',
    headers: { origin: 'https://watch.example.org' } })).statusCode, 403);
  assert.equal(app.tanks.redeemCode(code, friend.id), tank.id);
  assert.equal(app.tanks.listCodes(tank.id, host.id)[0].uses, 1);
  replies.push(new Response('invalid webhook', { status: 404 }));
  assert.equal((await host.call('POST', path, { access: 'guests', maxUses: 3 })).statusCode, 502);
  const failedCode = JSON.stringify(calls[1]).match(/TANK-[A-Z0-9-]+/)![0];
  assert.equal(app.tanks.findCode(failedCode), null);
  assert.equal(app.tanks.listCodes(tank.id, host.id).length, 1);
  await app.tanks.close(tank.id, 'test');
});

test('early opening observes the configured lead and never forwards an existing party to a different webhook', async t => {
  const { schedule, starts, app, calls, config, host } = await fixture(t);
  await schedule({ early: 5, access: 'members' });
  await app.parties.tick();
  config.discord.webhook = endpoint.replace('123456789012345678', '333333333333333333');
  await app.parties.tick(starts - 6 * minute);
  assert.equal(app.tanks.listFor(host.id).length, 0);
  await app.parties.tick(starts - 5 * minute);
  await app.parties.tick(starts - 4 * minute);
  assert.equal(app.tanks.listFor(host.id).length, 1);
  assert.equal(calls.length, 1);
  assert.match((await host.call('GET')).json().parties[0].issue, /configuration/);
});

test('manual series works without Discord and only the host can open an occurrence', async t => {
  const { schedule, starts, app, host, friend, calls } = await fixture(t, false);
  const id = await schedule({ auto: false, dates: [starts, starts + 7 * 86400000] });
  assert.equal((await host.call('GET')).json().parties.length, 2);
  assert.equal((await host.call('POST', '/' + id + '/start')).statusCode, 409);
  await host.call('PATCH', '/' + id, { starts: Date.now() + minute });
  assert.equal((await friend.call('POST', '/' + id + '/start')).statusCode, 404);
  assert.equal((await host.call('POST', '/' + id + '/start')).statusCode, 200);
  await app.parties.tick();
  assert.equal(app.tanks.invitesFor(friend.id).length, 1);
  assert.equal(calls.length, 0);
});
