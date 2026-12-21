import WebSocket from 'ws';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../apps/server/src/app.ts';
import { loadConfig } from '../apps/server/src/config.ts';
import { openDb } from '../apps/server/src/db.ts';
import { DockerOrchestrator } from '../apps/server/src/orchestrator.ts';
import { createSession, SESSION_COOKIE } from '../apps/server/src/sessions.ts';

const id = process.argv[2]!;
const apiToken = process.env.CHECK_TOKEN!;
const config = loadConfig({ RECORDING_ENABLED: 'true', RECORDING_MIN_FREE_GB: '0',
  RECORDER_RTMP: 'rtmp://10.247.82.5:1935', RECORDER_ADDRESS: '10.247.82.5',
  RECORDER_PLAYBACK: 'http://10.247.82.5:9996', RECORDING_PUBLISHER_CIDR: '10.247.82.128/25' });
const db = openDb(':memory:');
const orch = new DockerOrchestrator(config.tanks, null);
// The launcher owns lifecycle. Reconcile the one real container like an app restart.
orch.list = async () => [{ tankId: id, containerId: id, running: true }];
orch.credentials = async () => ({ apiToken, recordable: true });
const app = await buildApp({ config, db, orchestrator: orch });
app.log.level = 'warn';
const now = Date.now();
const host = randomUUID(), member = randomUUID();
for (const [uid, username, role] of [[host, 'first', 'admin'], [member, 'second', 'member']] as const) {
  db.prepare('INSERT INTO users(id,username,display_name,password_hash,role,created_at) VALUES (?,?,?,?,?,?)')
    .run(uid, username, username, 'unused', role, now);
}
db.prepare("INSERT INTO tanks(id,name,host_id,status,udp_port,created_at,last_active_at,expires_at) VALUES (?,'Check',?,'open',59000,?,?,?)")
  .run(id, host, now, now, now + 3600000);
for (const uid of [host, member]) db.prepare('INSERT INTO tank_members (tank_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(id, uid, uid === host ? 'host' : 'guest', now);
const headers = { origin: config.publicUrl, cookie: SESSION_COOKIE + '=' + createSession(db, host, 1) };
const url = '/api/tanks/' + id + '/recording';
async function until(check: () => boolean) {
  const end = Date.now() + 30000;
  while (!check()) {
    assert.ok(Date.now() < end, 'Timed out waiting for recorder');
    await sleep(500);
    await app.recordings.tick();
  }
}
try {
  await app.listen({ host: '0.0.0.0', port: 3000 });
  await orch.waitReady(id, 45000);
  await app.tanks.reconcile();
  const script = await fetch('http://tank-' + id + ':8080/' + id + '/connection.js');
  assert.match(await script.text(), /getStats/);
  for (const uid of [host, member]) assert.ok(await app.tanks.nekoSession(id, uid));
  const session = await app.tanks.nekoSession(id, host);
  assert.ok(session && 'cookie' in session);
  const socket = new WebSocket(`ws://tank-${id}:8080/${id}/api/ws`, {
    headers: { Cookie: 'NEKO_SESSION=' + session.cookie },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No adaptive offer')), 12000);
      const steps = ['medium', 'low', 'medium', 'high'];
      let switching = false;
      socket.on('close', () => {
        clearTimeout(timeout);
        reject(new Error('Closed before quality changes completed'));
      });
      socket.on('error', reject);
      function select(id: string) {
        const type = steps.length > 2 ? 'lower' : 'higher';
        // Let each real GStreamer pipeline start before tearing it down for the next level.
        setTimeout(() => socket.send(JSON.stringify({ event: 'signal/video', payload: { selector: { id, type } } })), 500);
      }
      socket.on('message', data => {
        const { event, payload } = JSON.parse(data.toString());
        if (event === 'system/init') {
          assert.deepEqual(payload.webrtc.videos, ['high', 'medium', 'low']);
          socket.send(JSON.stringify({ event: 'signal/request', payload: { video: { auto: true }, audio: {} } }));
        }
        if (event === 'signal/provide') {
          assert.equal(payload.video.auto, true);
          assert.match(payload.sdp, /H264/i);
          assert.equal(payload.video.id, 'high');
          switching = true;
          select('high');
        } else if (switching && event === 'signal/video' && payload.id === steps[0]) {
          assert.equal(payload.auto, true);
          steps.shift();
          if (steps.length) select(payload.id);
          else {
            clearTimeout(timeout);
            resolve();
          }
        }
      });
    });
    console.log('Neko offered adaptive H.264 and switched high -> medium -> low -> medium -> high.');
  } finally { socket.close(); }
  const started = await app.inject({ method: 'POST', url, headers, payload: { audience: 'participants' } });
  assert.equal(started.statusCode, 201, started.body);
  const room = `http://tank-${id}:8080/${id}/api/room/`;
  const auth = { Cookie: 'NEKO_SESSION=' + session.cookie };
  const take = await fetch(room + 'control/take', { method: 'POST', headers: auth });
  assert.ok(take.ok, await take.text());
  const shutter = await fetch(room + 'shutter', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'X-FishTank-Shutter': '1' },
    body: JSON.stringify({ closed: true }),
  });
  assert.equal(shutter.status, 409, await shutter.text());
  console.log('Active recording prevents shutter closure.');
  const rid = started.json().recording.id;
  const row = () => app.recordings.get(rid)!;
  const firstKey = row().key_hash;
  await app.tanks.transferHost(id, host, member);
  for (const uid of [member, host]) assert.ok(await app.tanks.nekoSession(id, uid));
  for (const username of ['first', 'second']) {
    const res = await fetch(`http://tank-${id}:8080/${id}/api/members/${username}`, {
      headers: { authorization: 'Bearer ' + apiToken },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal((data.profile ?? data).is_admin, username === 'second', 'Neko role after handoff');
  }
  console.log('Broadcast started, host transferred and both members signed back in.');
  await sleep(8000);
  const clip = await app.inject({ method: 'POST', url: '/api/tanks/' + id + '/clip', headers });
  assert.equal(clip.statusCode, 201, clip.body);
  await orch.stopBroadcast(id, apiToken);
  await until(() => row().key_hash !== firstKey);
  console.log('Clip saved, interrupted broadcast restarted with a new key.');
  await sleep(6000);
  const stopped = await app.inject({ method: 'DELETE', url, headers });
  assert.equal(stopped.statusCode, 200, stopped.body);
  await until(() => row().status === 'ready');
  const parts = JSON.parse(row().parts!);
  assert.equal(parts.length, 2);
  for (const part of [0, 1]) {
    const video = '/api/recordings/' + rid + '/video?part=' + part;
    assert.equal((await app.inject({ url: video })).statusCode, 401);
    assert.equal((await app.inject({ url: video, headers: { ...headers, range: 'bytes=0-15' } })).statusCode, 206);
  }
  console.log('Both parts finalized and authenticated byte ranges passed.');
  const second = await app.inject({ method: 'POST', url, headers });
  assert.equal(second.statusCode, 201, second.body);
  const reserveId = second.json().recording.id;
  await sleep(6000);
  // Simulate crossing the reserve without consuming disk space on the host.
  config.recording.minFreeGb = Number.MAX_SAFE_INTEGER;
  await app.recordings.tick();
  assert.equal(app.recordings.activeFor(id), null);
  assert.equal(app.tanks.get(id)?.status, 'open');
  await until(() => app.recordings.get(reserveId)?.status === 'ready');
  assert.equal((await app.inject({ method: 'POST', url, headers })).statusCode, 507);
  console.log('Disk reserve stopped and finalized a real broadcast while keeping the Tank open.');
} finally {
  await app.close();
  db.close();
}
