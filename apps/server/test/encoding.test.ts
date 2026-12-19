import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { DockerOrchestrator } from '../src/orchestrator.ts';

const env = { TANK_ENCODER: 'nvenc', TANK_IMAGE: 'localhost/fishtank-viewer:dev', RECORDING_ENABLED: 'true' };

test('GPU encoding requires the probe image and preserves CPU defaults', () => {
  assert.equal(loadConfig({}).tanks.nvenc, false);
  assert.throws(() => loadConfig({ TANK_ENCODER: 'nvenc' }), /TANK_IMAGE/);
  assert.equal(loadConfig({}).tanks.adaptive, false);
  assert.equal(loadConfig(env).tanks.adaptive, true);
  assert.equal(loadConfig({ ...env, TANK_ADAPTIVE: 'false' }).tanks.adaptive, false);
  const pipeline = loadConfig(env).tanks.broadcastPipeline!;
  assert.match(pipeline(), /x264enc/);
  assert.match(pipeline('1920x1080@60', true), /nvh264enc .*bitrate=2500 gop-size=120/);
});

for (const failure of ['create', 'start']) {
  test('GPU ' + failure + ' failure retries once without GPU access', async () => {
    const orch = new DockerOrchestrator(loadConfig(env).tanks, null);
    const events: string[] = [];
    Object.assign(orch, {
      installStartPage: async () => {},
      docker: {
        async createContainer(body: { HostConfig: { DeviceRequests?: unknown }; Env: string[] }) {
          const gpu = !!body.HostConfig.DeviceRequests;
          assert.ok(body.Env.includes('FT_ADAPTIVE=1'));
          events.push(gpu ? 'gpu' : 'cpu');
          assert.equal(body.Env.some(v => v.startsWith('FT_NVENC_BROADCAST=')), gpu);
          assert.ok(body.Env.some(v => v.startsWith('NEKO_CAPTURE_BROADCAST_PIPELINE=') && v.includes('x264enc')));
          if (gpu && failure === 'create') throw new Error('no driver');
          return {
            id: 'ok',
            async start() { if (gpu) throw new Error('no GPU'); },
            async remove() { events.push('removed'); },
          };
        },
      },
    });
    assert.equal(await orch.start({ name: 'test', id: '1', udpPort: 59000, apiToken: 'test' }), 'ok');
    assert.deepEqual(events, failure === 'create' ? ['gpu', 'cpu'] : ['gpu', 'removed', 'cpu']);
  });
}
