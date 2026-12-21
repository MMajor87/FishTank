import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { DockerOrchestrator } from '../src/orchestrator.ts';

const secret = 'temporary-test-key';
const urls = 'turn:relay.example.com:3478?transport=udp, turns:relay.example.com:443?transport=tcp';

test('TURN is optional and invalid or partial settings fail without echoing credentials', () => {
  assert.equal(loadConfig({}).tanks.turn, null);
  assert.throws(() => loadConfig({ TANK_TURN_URLS: urls }), /TANK_TURN_SECRET/);
  for (const value of ['', 'https://invalid', 'turn:user:pass@host', 'turns:relay?transport=udp',
    'turn:relay:0', 'turn:relay:65536', 'turn:bad host', 'turn:relay?transport=sctp']) {
    assert.throws(() => loadConfig({ TANK_TURN_URLS: value, TANK_TURN_SECRET: secret }),
      (err: Error) => err.message.includes('TURN') && !err.message.includes(secret));
  }
});

test('Tank launch gives only temporary credentials to frontend ICE and keeps direct UDP', async () => {
  const cfg = loadConfig({ TANK_TURN_URLS: urls, TANK_TURN_SECRET: secret }).tanks;
  assert.ok(!JSON.stringify(cfg).includes(secret));
  const orch = new DockerOrchestrator(cfg, null);
  let env: string[] = [];
  Object.assign(orch, {
    installStartPage: async () => {},
    docker: { async createContainer(body: { Env: string[] }) {
      env = body.Env;
      return { id: 'test', async start() {} };
    } },
  });
  const expiresAt = Date.now() + 3600000;
  await orch.start({ id: 'test', name: 'test', apiToken: 'token', udpPort: 59000, expiresAt });
  assert.ok(!env.join(' ').includes(secret));
  assert.ok(env.includes('NEKO_WEBRTC_UDPMUX=59000'));
  assert.ok(env.includes('NEKO_WEBRTC_ICELITE=1'));
  const prefix = 'NEKO_WEBRTC_ICESERVERS_FRONTEND=';
  const [server] = JSON.parse(env.find(s => s.startsWith(prefix))!.slice(prefix.length));
  assert.deepEqual(server.urls, urls.split(', '));
  assert.equal(server.username, Math.ceil(expiresAt / 1000) + 60 + ':test');
  assert.ok(server.credential);
  assert.notEqual(server.credential, cfg.turn!('other', expiresAt).credential);
});
