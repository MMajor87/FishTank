import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { turnProvider } from '../apps/server/src/turn.ts';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const net = 'ft-turn-' + randomUUID();
const secret = randomUUID();
const pass = randomUUID();
const memberPass = randomUUID();
const image = docker('build', '-q', 'viewer');
const cleanup = [];
let browser;
function start(...args) {
  const id = docker('run', '--rm', '-d', '--network', net, ...args);
  cleanup.unshift(['rm', '-f', id]);
  return id;
}
try {
  docker('network', 'create', '--subnet', '10.247.83.0/24', net);
  cleanup.push(['network', 'rm', net]);
  const relay = start('--ip', '10.247.83.2', '-p', '127.0.0.1::3478/tcp',
    'coturn/coturn@sha256:71c3c990283385567f11794ee692e3a47b66fd9b0bb39e42afbe776e331dd888',
    '-n', '--no-cli', '--no-tls', '--no-dtls', '--no-udp', '--realm=test.invalid',
    '--use-auth-secret', '--static-auth-secret=' + secret, '--listening-ip=10.247.83.2',
    '--relay-ip=10.247.83.2', '--denied-peer-ip=0.0.0.0-255.255.255.255', '--allowed-peer-ip=10.247.83.3');
  const server = turnProvider({
    TANK_TURN_URLS: 'turn:' + docker('port', relay, '3478/tcp') + '?transport=tcp',
    TANK_TURN_SECRET: secret,
  })(randomUUID(), Date.now() + 120000);
  // No published Tank UDP port. Only coturn can reach the ICE candidate.
  const cid = start('--ip', '10.247.83.3', '-p', '127.0.0.1::8080',
    '-e', 'NEKO_SESSION_COOKIE_ENABLED=true', '-e', 'NEKO_MEMBER_MULTIUSER_USER_PASSWORD=' + memberPass,
    '-e', 'NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD=' + pass,
    '-e', 'NEKO_WEBRTC_NAT1TO1=10.247.83.3', '-e', 'NEKO_WEBRTC_UDPMUX=59484',
    '-e', 'NEKO_WEBRTC_ICELITE=1', '-e', 'NEKO_WEBRTC_ICESERVERS_FRONTEND=' + JSON.stringify([server]),
    '-e', 'NEKO_DESKTOP_SCREEN=1280x720@30', '-e', 'NEKO_MAX_FPS=30', '-e', 'FT_ADAPTIVE=1', image);
  const url = 'http://' + docker('port', cid, '8080/tcp');
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge',
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  for (let i = 0; i < 40; i++) {
    if (await fetch(url + '/health').then(r => r.ok).catch(() => false)) break;
    await sleep(1000);
  }
  const login = await page.request.post(url + '/api/login', { data: { username: 'tester', password: pass } });
  assert.ok(login.ok());
  const relayOnly = () => {
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config) {
        super({ ...config, iceTransportPolicy: 'relay' });
        window.pc = this;
      }
    };
  };
  await page.addInitScript(relayOnly);
  await page.goto(url);
  await page.waitForFunction(async () => {
    if (!window.pc) return false;
    const stats = await window.pc.getStats();
    const rows = [...stats.values()];
    const transport = rows.find(r => r.type === 'transport' && r.selectedCandidatePairId);
    const pair = stats.get(transport?.selectedCandidatePairId);
    const candidate = stats.get(pair?.localCandidateId);
    return candidate?.candidateType === 'relay' && candidate.relayProtocol === 'tcp' &&
      rows.some(r => r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 20);
  }, null, { timeout: 35000 });
  await page.getByText('Connection', { exact: true }).first().click();
  await page.getByText(/Route\s+TURN \(TCP\)/).first().waitFor({ timeout: 8000 });
  await page.getByText('Connection', { exact: true }).first().click();
  await page.evaluate(() => { window.originalPeer = window.pc; });
  if (await page.evaluate(() => document.pictureInPictureEnabled)) {
    await page.getByRole('button', { name: 'Picture-in-Picture', exact: true }).click({ timeout: 5000 });
    await page.waitForFunction(() => !!document.pictureInPictureElement, null, { timeout: 5000 });
    await page.getByRole('button', { name: 'Return video to Tank' }).click({ timeout: 5000 });
    await page.waitForFunction(() => !document.pictureInPictureElement, null, { timeout: 5000 });
    console.log('Picture-in-picture opened and returned to the Tank.');
  }
  const header = page.getByTestId('header');
  const member = page.getByTestId('member').first();
  assert.ok(await header.isHidden() && await member.isHidden());
  assert.ok(await page.getByTestId('mute').isVisible());
  await page.getByRole('button', { name: 'More tools' }).click();
  assert.ok(await header.isVisible() && await member.isVisible());
  assert.ok(await page.getByTestId('lock-control').isVisible());
  await page.getByRole('button', { name: 'Compact view' }).click();
  for (const width of [320, 360, 480, 500, 768, 1080]) {
    await page.setViewportSize({ width, height: 500 });
    const tools = await page.getByRole('button', { name: 'More tools' }).boundingBox();
    const audio = await page.getByRole('slider', { name: 'Volume' }).boundingBox();
    const connection = await page.locator('summary[title="Connection"]').boundingBox();
    const controls = await page.getByTestId('room-bar').locator('ul').filter({ has: page.getByTestId('mute') }).boundingBox();
    assert.ok(tools.x + tools.width <= controls.x && audio.x + audio.width <= connection.x, 'Overlapping controls at ' + width);
    assert.ok(await header.isHidden() && await member.isHidden());
  }
  assert.ok(await page.evaluate(() => window.originalPeer === window.pc && window.pc.connectionState === 'connected'));
  console.log('Compact controls and full tools share one peer at desktop and mobile widths.');
  // Give a regular member control. Even the Tank admin must stop receiving media.
  async function viewer(name) {
    const tab = await browser.newPage();
    const login = await tab.request.post(url + '/api/login', { data: { username: name, password: memberPass } });
    assert.ok(login.ok());
    await tab.addInitScript(relayOnly);
    await tab.goto(url);
    return { tab, id: (await login.json()).id };
  }
  const { tab, id } = await viewer('controller');
  const room = url + '/api/room/';
  const shutter = (p, closed) => p.request.post(room + 'shutter', {
    headers: { 'X-FishTank-Shutter': '1' }, data: { closed },
  });
  const bytes = p => p.evaluate(async () => {
    if (!window.pc) return -1;
    const rows = [...(await window.pc.getStats()).values()];
    return rows.filter(r => r.type === 'inbound-rtp').reduce((n, r) => n + r.bytesReceived, 0);
  });
  await tab.waitForFunction(() => window.pc?.connectionState === 'connected', null, { timeout: 25000 });
  assert.ok((await page.request.post(room + 'control/give/' + id)).ok());
  assert.equal((await shutter(page, true)).status(), 403);
  const shutterButton = tab.getByTestId('room-bar').getByRole('button', { name: 'Close shutter' });
  await shutterButton.waitFor({ timeout: 8000 });
  for (const width of [320, 360, 375, 390, 430, 480, 481, 500, 531, 580, 640, 768, 1080]) {
    await tab.setViewportSize({ width, height: 500 });
    const volume = await tab.getByRole('slider', { name: 'Volume' }).boundingBox();
    const eye = await shutterButton.boundingBox();
    const connection = await tab.locator('summary[title="Connection"]').boundingBox();
    const tools = await tab.getByRole('button', { name: 'More tools' }).boundingBox();
    const controls = await tab.getByTestId('room-bar').locator('ul').filter({ has: tab.locator(".ft-shutter") }).boundingBox();
    assert.ok(tools.x + tools.width <= controls.x && volume.x + volume.width <= eye.x && eye.x + eye.width <= connection.x &&
      eye.y >= 450 && eye.y + eye.height <= 500, 'Shutter layout at ' + width + ': ' + JSON.stringify({ volume, eye, connection }));
  }
  await shutterButton.click({ timeout: 8000 });
  await page.getByText('Shutter closed', { exact: true }).waitFor({ timeout: 8000 });
  await page.request.post(room + 'control/take');
  assert.equal((await shutter(page, false)).status(), 403);
  assert.equal((await (await page.request.get(room + 'control')).json()).host_id, id);
  assert.equal((await page.request.get(room + 'screen/shot.jpg')).status(), 403);
  assert.equal((await page.request.post(room + 'broadcast/start', { data: {} })).status(), 403);
  const late = (await viewer('late')).tab;
  await late.getByText('Shutter closed', { exact: true }).waitFor({ timeout: 8000 });
  await late.waitForFunction(() => window.pc?.connectionState === 'connected', null, { timeout: 25000 });
  const blocked = await bytes(page), live = await bytes(tab);
  await sleep(1800);
  assert.equal(await bytes(page), blocked);
  assert.equal(await bytes(late), 0);
  assert.ok(await bytes(tab) > live);
  tab.once('dialog', d => d.accept());
  await tab.getByRole('button', { name: /Resume sharing/ }).click({ timeout: 5000 });
  await page.getByText('Shutter closed', { exact: true }).waitFor({ state: 'hidden', timeout: 8000 });
  await sleep(1500);
  assert.ok(await bytes(page) > blocked && await bytes(late) > 0);
  console.log('Controller-only shutter blocked media for admin and late viewer, then resumed.');
  console.log('Browser decoded video over an authenticated TCP TURN relay.');
} finally {
  await browser?.close();
  for (const args of cleanup) {
    try { docker(...args); } catch { process.exitCode = 1; }
  }
}
