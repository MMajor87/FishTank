import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import dgram from 'node:dgram';
import assert from 'node:assert/strict';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const local = '127.0.0.1';
const image = docker('build', '-q', process.env.FT_TEST_VIEWER_DIR || 'viewer');
const pass = randomUUID();
const cid = docker(
  'run',
  '--rm',
  '-d',
  '--gpus',
  '1',
  '-e',
  'NVIDIA_DRIVER_CAPABILITIES=compute,video,utility',
  '-e',
  'FT_ADAPTIVE=1',
  '-e',
  'FT_NVENC=1',
  '-e',
  'NEKO_DESKTOP_SCREEN=1280x720@30',
  '-e',
  'NEKO_MAX_FPS=30',
  '-e',
  'NEKO_SESSION_COOKIE_ENABLED=true',
  '-e',
  'NEKO_MEMBER_MULTIUSER_USER_PASSWORD=' + pass,
  '-e',
  'NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD=' + randomUUID(),
  '-e',
  'NEKO_WEBRTC_NAT1TO1=' + local,
  '-e',
  'NEKO_WEBRTC_UDPMUX=59484',
  '-p',
  local + '::8080',
  '-p',
  local + ':59484:59484/udp',
  image,
);
let browser;
// Both viewers connect locally. Redirect just the second viewer's UDP candidate
// through a bounded queue to simulate congestion without changing host networking.
let closed = false;
const relay = dgram.createSocket('udp4');
try {
  const url = 'http://' + docker('port', cid, '8080/tcp');
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'msedge',
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  for (let i = 0; i < 45; i++) {
    if (
      await fetch(url + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(1000);
  }
  assert.match(docker('exec', cid, 'grep', 'FishTank', '/var/log/neko/neko.log'), /NVENC adaptive/);
  let interrupted = false, dropped = 0;
  let client,
    limit = 0,
    next = 0;
  await new Promise((resolve) => relay.bind(0, local, resolve));
  relay.on('message', (msg, from) => {
    if (interrupted) { dropped++; return; }
    if (from.port !== 59484) {
      client = from.port;
      relay.send(msg, 59484, local);
    } else if (client) {
      const now = performance.now();
      if (limit && next - now > 150) return;
      next = limit ? Math.max(now, next) + (msg.length * 8) / limit : now;
      const port = client;
      setTimeout(() => {
        if (!closed) relay.send(msg, port, local);
      }, next - now);
    }
  });
  const pages = [];
  for (const username of ['normal', 'limited']) {
    const page = await browser.newPage();
    pages.push(page);
    const login = await page.request.post(url + '/api/login', { data: { username, password: pass } });
    assert.ok(login.ok(), String(login.status()));
    await page.addInitScript(() => {
      const Original = RTCPeerConnection;
      window.RTCPeerConnection = class extends Original {
        constructor(...args) {
          super(...args);
          window.initialPeer ??= this;
          window.pc = this;
        }
      };
    });
    if (username === 'limited')
      await page.addInitScript((port) => {
        const add = RTCPeerConnection.prototype.addIceCandidate;
        RTCPeerConnection.prototype.addIceCandidate = function (c) {
          if (c?.candidate) c = { ...c, candidate: c.candidate.replace(' 59484 ', ' ' + port + ' ') };
          return add.call(this, c);
        };
      }, relay.address().port);
    page.on('websocket', (ws) =>
      ws.on('framereceived', ({ payload }) => {
        const m = JSON.parse(payload);
        if (m.event === 'signal/video') console.log(username, m.payload.id, m.payload.auto);
      }),
    );
    await page.goto(url);
    await sleep(2500);
    await page.mouse.click(500, 300);
  }
  // A moving test pattern in the isolated X display keeps bitrate measurable.
  spawn(
    'docker',
    [
      'exec',
      '-u',
      'neko',
      '-e',
      'DISPLAY=:99.0',
      cid,
      'python3',
      '-c',
      `
import ctypes as c, time, random
x=c.CDLL('libX11.so.6')
x.XOpenDisplay.restype=c.c_void_p
d=c.c_void_p(x.XOpenDisplay(None))
root=x.XDefaultRootWindow(d)
w=x.XCreateSimpleWindow(d,root,0,0,1280,720,0,0,0)
# Keep the test pattern above Firefox even when the browser finishes loading late.
class Attributes(c.Structure):
    _fields_ = [(k, c.c_ulong) for k in ('bg','pixel','border','border_pixel')] + [
        ('bit_gravity',c.c_int), ('win_gravity',c.c_int), ('backing_store',c.c_int),
        ('planes',c.c_ulong), ('backing_pixel',c.c_ulong), ('save_under',c.c_int),
        ('events',c.c_long), ('propagate',c.c_long), ('override_redirect',c.c_int),
        ('colormap',c.c_ulong), ('cursor',c.c_ulong)]
attrs=Attributes(override_redirect=1)
x.XChangeWindowAttributes(d,w,1<<9,c.byref(attrs))
x.XMapRaised(d,w)
x.XCreateGC.restype=c.c_void_p
gc=c.c_void_p(x.XCreateGC(d,w,0,None))
while True:
    x.XRaiseWindow(d,w)
    for i in range(100):
        x.XSetForeground(d,gc,random.randrange(1<<24))
        x.XFillRectangle(d,w,gc,random.randrange(1200),random.randrange(650),80,70)
    x.XFlush(d)
    time.sleep(.033)
`,
    ],
    { stdio: 'inherit' },
  );
  if (process.env.FT_TEST_VIEWER_DIR) {
    const page = pages[0];
    await page.waitForFunction(async () => [...(await window.pc.getStats()).values()]
      .some(r => r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 160));
    docker('exec', cid, 'grep', '-q', 'switching live video to CPU', '/var/log/neko/neko.log');
    assert.equal(await page.evaluate(() => window.pc === window.initialPeer), true, 'peer replaced during failover');
    console.log('NVENC failure switched live video to CPU on the original peer.');
  }
  const sizes = () =>
    Promise.all(
      pages.map((p) =>
        p.evaluate(async () => {
          const video = [...(await window.pc.getStats())]
            .map(([, v]) => v)
            .find((v) => v.type === 'inbound-rtp' && v.kind === 'video');
          return [video?.frameHeight, video?.framesDecoded, video?.bytesReceived];
        }),
      ),
    );
  async function waitForPlayback(label, accept, timeout) {
    const end = Date.now() + timeout;
    let previous;
    while (Date.now() < end) {
      await sleep(2000);
      const current = await sizes();
      const [normal, limited] = current;
      if (label !== 'initial') assert.equal(normal[0], 720, 'unlimited viewer changed quality');
      if (
        previous &&
        (label !== 'initial' || normal[2] - previous[0][2] > 500000) &&
        normal[0] === 720 &&
        accept(limited[0]) &&
        previous[1][0] === limited[0] &&
        current.every((row, i) => row[1] > previous[i][1] + 5)
      ) {
        console.log(label, 'decoded heights', normal[0], limited[0]);
        return;
      }
      previous = current;
    }
    assert.fail(label + ' playback timed out ' + JSON.stringify(previous));
  }
  await waitForPlayback('initial', (h) => h === 720, 30000);
  assert.ok(client, 'limited viewer bypassed UDP relay');
  const viewer = pages[1];
  await viewer.getByText('Connection', { exact: true }).first().click();
  const quality = viewer.getByRole('combobox', { name: 'Quality', exact: true });
  assert.equal(await quality.inputValue(), 'auto');
  for (const [mode, height] of [['low', 360], ['medium', 540], ['high', 720]]) {
    await quality.selectOption(mode);
    await waitForPlayback(mode, h => h === height, 20000);
    assert.equal(await quality.inputValue(), mode);
    assert.ok(await quality.isEnabled());
  }
  await quality.selectOption('auto');
  await viewer.getByText('Currently high', { exact: true }).waitFor({ timeout: 8000 });
  limit = 1250;
  await waitForPlayback('limited', (h) => h === 360 || h === 540, 60000);
  limit = 0;
  await waitForPlayback('recovered', (h) => h === 720, 90000);
  // Drop traffic in both directions without closing either browser or the Tank.
  interrupted = true;
  await sleep(2000);
  const before = await sizes();
  await sleep(6000);
  const during = await sizes();
  assert.ok(dropped > 0, 'no traffic passed through the interrupted relay');
  // Neko can replace the peer during an outage. Its fresh stats may be empty.
  assert.ok(!during[1][2] || during[1][2] === before[1][2], 'limited viewer still receiving packets');
  assert.ok(during[0][1] > before[0][1], 'unrelated viewer stopped decoding');
  interrupted = false;
  await waitForPlayback('reconnected', h => [360, 540, 720].includes(h), 60000);
} finally {
  await browser?.close();
  closed = true;
  relay.close();
  docker('rm', '-f', cid);
}
