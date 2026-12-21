import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireUser, type RouteCtx } from '../app.ts';
import { transaction } from '../db.ts';
import { deleteFriendship, getFriendship, getUserSummary, isBlocked, listRelations, pair } from '../friends.ts';

const MAX_OUTGOING_PENDING = 50;
// Same message for "no such user" and "that user blocked you", so blocks aren't revealed.
const NO_SUCH_USER = 'No user with that username';
const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const userIdParams = {
  type: 'object',
  required: ['userId'],
  properties: { userId: { type: 'string', pattern: UUID } },
} as const;

type UserIdParams = { Params: { userId: string } };

export async function friendRoutes(app: FastifyInstance, { db, hub, tanks }: RouteCtx) {
  app.addHook('preHandler', requireUser);

  const changed = (userId: string, extra: { reason?: 'request' | 'accepted'; byId?: string } = {}) => {
    const by = extra.byId ? getUserSummary(db, extra.byId) ?? undefined : undefined;
    hub.send(userId, { type: 'friends.changed', reason: extra.reason, by });
  };

  app.get('/friends', async (req) => {
    const me = req.user!.id;
    const groups = db.prepare(`
      SELECT g.id, g.name, json_group_array(CASE WHEN m.lo = g.owner THEN m.hi ELSE m.lo END)
        FILTER (WHERE m.lo IS NOT NULL) AS members
      FROM friend_groups g LEFT JOIN friend_group_members m ON g.id = m.group_id
      WHERE g.owner = ? GROUP BY g.id ORDER BY g.name`).all(me);
    return {
      ...listRelations(db, me, (id) => hub.isOnline(id), (id) => tanks.watchingFor(me, id)),
      groups: groups.map(g => ({ id: g.id, name: g.name, members: JSON.parse(String(g.members)) })),
    };
  });

  app.post<{ Body: { id?: string; name: string; members: string[] } }>('/friends/groups', {
    schema: { body: {
      type: 'object', additionalProperties: false, required: ['name', 'members'],
      properties: {
        id: { type: 'string', pattern: UUID },
        name: { type: 'string', minLength: 1, maxLength: 60 },
        members: { type: 'array', uniqueItems: true, minItems: 1, maxItems: 50, items: { type: 'string', pattern: UUID } },
      },
    } },
  }, async (req, reply) => {
    const me = req.user!.id;
    const { id, members } = req.body;
    const name = req.body.name.trim();
    if (!name) return reply.code(400).send({ error: 'Enter a group name' });
    const groups = db.prepare('SELECT id, name FROM friend_groups WHERE owner = ?').all(me);
    if (id && !groups.some(g => g.id === id)) return reply.code(404).send({ error: 'Group not found' });
    if (!id && groups.length >= 50) return reply.code(409).send({ error: 'You can save up to 50 groups' });
    if (groups.some(g => g.id !== id && String(g.name).toLowerCase() === name.toLowerCase())) {
      return reply.code(409).send({ error: 'You already have a group with that name' });
    }
    if (members.some(uid => getFriendship(db, me, uid)?.status !== 'accepted')) {
      return reply.code(400).send({ error: 'Choose current friends only' });
    }
    const groupId = id ?? randomUUID();
    transaction(db, () => {
      if (id) {
        db.prepare('UPDATE friend_groups SET name = ? WHERE id = ?').run(name, id);
        db.prepare('DELETE FROM friend_group_members WHERE group_id = ?').run(id);
      } else {
        db.prepare('INSERT INTO friend_groups (id, owner, name) VALUES (?, ?, ?)').run(groupId, me, name);
      }
      const add = db.prepare('INSERT INTO friend_group_members (group_id, lo, hi) VALUES (?, ?, ?)');
      for (const uid of members) add.run(groupId, ...pair(me, uid));
    });
    changed(me);
    return { id: groupId };
  });

  app.delete<{ Params: { id: string } }>('/friends/groups/:id', async (req, reply) => {
    const me = req.user!.id;
    const result = db.prepare('DELETE FROM friend_groups WHERE id = ? AND owner = ?').run(req.params.id, me);
    if (!result.changes) return reply.code(404).send({ error: 'Group not found' });
    changed(me);
    return { ok: true };
  });

  // Send a request by username. If they already asked you, this accepts it instead.
  app.post<{ Body: { username: string } }>(
    '/friends/requests',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
      schema: {
        body: {
          type: 'object',
          required: ['username'],
          additionalProperties: false,
          properties: { username: { type: 'string', minLength: 1, maxLength: 64 } },
        },
      },
    },
    async (req, reply) => {
      const me = req.user!.id;
      const target = db
        .prepare('SELECT id, disabled FROM users WHERE username = ? AND guest_tank_id IS NULL')
        .get(req.body.username.trim()) as { id: string; disabled: number } | undefined;

      if (!target || target.disabled || isBlocked(db, target.id, me)) return reply.code(404).send({ error: NO_SUCH_USER });
      if (target.id === me) return reply.code(400).send({ error: "You can't friend yourself" });
      if (isBlocked(db, me, target.id)) return reply.code(409).send({ error: 'You blocked this user. Unblock them first.' });

      const existing = getFriendship(db, me, target.id);
      if (existing?.status === 'accepted') return reply.code(409).send({ error: "You're already friends" });
      if (existing && existing.requested_by === me) return reply.code(409).send({ error: 'Request already sent' });

      const [lo, hi] = pair(me, target.id);
      if (existing) {
        // They asked first: mutual request → friends.
        db.prepare("UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE user_low_id = ? AND user_high_id = ?").run(Date.now(), lo, hi);
        changed(target.id, { reason: 'accepted', byId: me });
        return { status: 'accepted' };
      }

      const { n } = db
        .prepare("SELECT COUNT(*) AS n FROM friendships WHERE status = 'pending' AND requested_by = ?")
        .get(me) as { n: number };
      if (n >= MAX_OUTGOING_PENDING) return reply.code(429).send({ error: 'Too many pending requests' });

      db.prepare(
        "INSERT INTO friendships (user_low_id, user_high_id, status, requested_by, created_at) VALUES (?, ?, 'pending', ?, ?)",
      ).run(lo, hi, me, Date.now());
      changed(target.id, { reason: 'request', byId: me });
      return reply.code(201).send({ status: 'pending' });
    },
  );

  app.post<UserIdParams>('/friends/requests/:userId/accept', { schema: { params: userIdParams } }, async (req, reply) => {
    const me = req.user!.id;
    const other = req.params.userId;
    const row = getFriendship(db, me, other);
    if (row?.status !== 'pending' || row.requested_by !== other) return reply.code(404).send({ error: 'No pending request from that user' });
    const [lo, hi] = pair(me, other);
    db.prepare("UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE user_low_id = ? AND user_high_id = ?").run(Date.now(), lo, hi);
    changed(other, { reason: 'accepted', byId: me });
    return { ok: true };
  });

  // Decline an incoming request or cancel an outgoing one.
  app.delete<UserIdParams>('/friends/requests/:userId', { schema: { params: userIdParams } }, async (req, reply) => {
    if (!deleteFriendship(db, req.user!.id, req.params.userId, 'pending')) return reply.code(404).send({ error: 'No pending request' });
    changed(req.params.userId);
    return { ok: true };
  });

  app.delete<UserIdParams>('/friends/:userId', { schema: { params: userIdParams } }, async (req, reply) => {
    if (!deleteFriendship(db, req.user!.id, req.params.userId, 'accepted')) return reply.code(404).send({ error: 'Not friends' });
    changed(req.params.userId);
    return { ok: true };
  });

  // Blocking removes any friendship or request and hides you from them.
  app.post<{ Body: { userId: string } }>(
    '/blocks',
    {
      schema: {
        body: { type: 'object', required: ['userId'], additionalProperties: false, properties: { userId: { type: 'string', pattern: UUID } } },
      },
    },
    async (req, reply) => {
      const me = req.user!.id;
      const other = req.body.userId;
      if (other === me) return reply.code(400).send({ error: "You can't block yourself" });
      if (!getUserSummary(db, other)) return reply.code(404).send({ error: 'User not found' });
      const hadRelation = transaction(db, () => {
        db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(me, other, Date.now());
        return deleteFriendship(db, me, other);
      });
      if (hadRelation) changed(other);
      return { ok: true };
    },
  );

  app.delete<UserIdParams>('/blocks/:userId', { schema: { params: userIdParams } }, async (req, reply) => {
    const res = db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(req.user!.id, req.params.userId);
    if (res.changes === 0) return reply.code(404).send({ error: 'Not blocked' });
    return { ok: true };
  });
}
