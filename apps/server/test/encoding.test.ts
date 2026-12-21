import { gpuCapacity, gpuSlots, parseGpu } from '../src/gpu.ts';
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


test('GPU sample handles unsupported fields and capacity accounts for observed usage', () => {
  const cfg = loadConfig({ ...env, TANK_GPU_SESSIONS: '8', COMPOSE_PROFILES: 'gpu' }).tanks;
  assert.equal(cfg.gpuMonitor, true);
  assert.throws(() => loadConfig({ ...env, TANK_GPU_SESSIONS: '-1' }), /TANK_GPU_SESSIONS/);
  const sample = parseGpu('23, 512, 8192, 4, 8\n');
  assert.deepEqual(sample, { utilization: 23, usedMiB: 512, totalMiB: 8192, encoderLoad: 8, sessions: 4 });
  assert.equal(parseGpu('0, 512, 8192, 0, 3')?.sessions, null);
  assert.equal(parseGpu('0, 512, 8192, 0, 0')?.sessions, 0);
  assert.equal(parseGpu('invalid'), null);
  assert.equal(parseGpu('[N/A], 512, 8192, [N/A], 2')?.sessions, null);
  assert.equal(gpuCapacity(cfg, 4, sample).available, true);
  assert.equal(gpuCapacity(cfg, 0, parseGpu('23, 512, 8192, 5, 3')).available, false);
  assert.equal(gpuCapacity(cfg, 5, null).available, false);
  assert.equal(gpuCapacity(cfg, null, sample).available, false);
  assert.equal(gpuSlots(cfg), 4);
  assert.equal(gpuSlots({ ...cfg, adaptive: false, broadcastPipeline: null }), 1);
});

test('concurrent starts share a session budget and releasing a Tank frees its reservation', async () => {
  const cfg = loadConfig({ ...env, TANK_GPU_SESSIONS: '4' }).tanks;
  const orch = new DockerOrchestrator(cfg, null);
  const rows: { Labels: Record<string, string> }[] = [];
  const assignments: boolean[] = [];
  Object.assign(orch, {
    installStartPage: async () => {},
    docker: {
      listContainers: async () => [...rows],
      async createContainer(body: { Labels: Record<string, string>; HostConfig: { DeviceRequests?: unknown } }) {
        assignments.push(!!body.HostConfig.DeviceRequests);
        return { id: 'test', async start() { rows.push({ Labels: body.Labels }); } };
      },
    },
  });
  const start = (id: string) => orch.start({ name: 'test', id, udpPort: 59000, apiToken: 'test' });
  await Promise.all([start('one'), start('two')]);
  assert.deepEqual(assignments, [true, false]);
  assert.equal((await orch.gpuStatus()).reserved, 4);
  rows.shift();
  await start('three');
  assert.deepEqual(assignments, [true, false, true]);
});
