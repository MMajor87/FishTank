import type { FastifyInstance } from 'fastify';
import { requireUser } from '../app.ts';
import type { PartyOptions } from '../parties.ts';

const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };
const timestamp = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const flag = { type: 'boolean' };
const limits = { rateLimit: { max: 12, timeWindow: '10 minutes' } };

export async function partyRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireUser);
  app.get('/parties', async req => app.parties.list(req.user!));
  app.post<{ Body: PartyOptions & { dates: number[] } }>('/parties', {
    config: limits,
    schema: { body: {
      type: 'object', additionalProperties: false,
      required: ['dates','duration','name','note','auto','friends','reminders','discord','access','ping','friendsCanJoin'],
      properties: {
        dates: { type: 'array', items: timestamp, uniqueItems: true, minItems: 1, maxItems: 8 },
        duration: { type: 'integer', minimum: 5, maximum: 2880 },
        early: { enum: [0, 5, 10] },
        name: { type: 'string', minLength: 1, maxLength: 40 }, note: { type: 'string', maxLength: 300 },
        friends: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', format: 'uuid' } },
        reminders: { type: 'array', uniqueItems: true, maxItems: 4, items: { enum: [15, 30, 60, 1440] } },
        startUrl: { type: 'string', maxLength: 2048 },
        screen: { enum: ['854x480@24', '1280x720@24', '1280x720@30', '1920x1080@30'] },
        auto: flag, friendsCanJoin: flag, discord: flag, access: { enum: ['private', 'members', 'guests'] }, ping: flag,
      },
    } },
  }, async (req, reply) => {
    const { dates, ...options } = req.body;
    return reply.code(201).send({ ids: app.parties.create(req.user!, dates, options) });
  });
  type Id = { Params: { id: string } };
  app.post<Id & { Body: { access: 'members' | 'guests'; maxUses: number } }>('/tanks/:id/discord', {
    config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
    schema: { params, body: {
      type: 'object', required: ['access', 'maxUses'], additionalProperties: false,
      properties: { access: { enum: ['members', 'guests'] }, maxUses: { type: 'integer', minimum: 1, maximum: 20 } },
    } },
  }, async req => {
    await app.parties.invite(req.params.id, req.user!, req.body.access, req.body.maxUses);
    return { ok: true };
  });
  app.patch<Id & { Body: { starts: number } }>('/parties/:id', {
    config: limits, schema: { params, body: { type: 'object', required: ['starts'], additionalProperties: false, properties: { starts: timestamp } } },
  }, async req => {
    app.parties.change(req.user!, req.params.id, 'move', req.body.starts);
    return { ok: true };
  });
  app.delete<Id>('/parties/:id', { schema: { params } }, async req => {
    app.parties.change(req.user!, req.params.id, 'cancel');
    return { ok: true };
  });
  app.post<Id>('/parties/:id/start', { config: limits, schema: { params } }, async req => ({
    tankId: app.parties.change(req.user!, req.params.id, 'start'),
  }));
}
