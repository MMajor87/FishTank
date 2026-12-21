import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../apps/server/src/app.ts';
import { loadConfig } from '../apps/server/src/config.ts';
import { openDb } from '../apps/server/src/db.ts';
import { ensureBootstrapCode } from '../apps/server/src/codes.ts';
import { createSession, SESSION_COOKIE } from '../apps/server/src/sessions.ts';
import { randomUUID } from 'node:crypto';
import { FakeOrchestrator } from '../apps/server/test/fake-orchestrator.ts';

test.use({ channel: process.env.BROWSER_CHANNEL || undefined, hasTouch: true });

test('shared wheel works offline and lands on the announced choice', async ({ page }) => {
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(join(process.cwd(), 'apps/server/src/wheel.html')).href);
  const choices = page.getByRole('textbox');
  const spin = page.getByRole('button', { name: 'Spin the wheel' });
  await choices.fill('Comedy\n comedy ');
  await expect(spin).toBeDisabled();
  const names = ['Comedy', 'Drama', 'Adventure'];
  await choices.fill(names.join('\n'));
  await spin.click();
  const disc = page.locator('canvas');
  const motion = await disc.evaluate(el => {
    const effect = el.getAnimations()[0].effect as KeyframeEffect;
    const [start, end] = effect.getKeyframes().map(k => parseFloat(String(k.transform).slice(7)));
    return { travel: end - start, duration: Number(effect.getTiming().duration) };
  });
  expect(motion.travel).toBeGreaterThanOrEqual(480);
  expect(motion.travel * 1.5 / (motion.duration / 1000)).toBeLessThanOrEqual(225.01);
  await expect(page.locator('output')).toHaveText(/^Winner: /, { timeout: 7000 });
  const angle = await disc.evaluate(el => parseFloat(el.style.transform.slice(7)));
  await expect(page.locator('output')).toHaveText('Winner: ' + names[Math.floor((360 - angle) / 120)]);
  await expect(spin).toBeEnabled();
});

test('host schedules, updates and cancels a Discord party, then sends a member-only invite', async ({ page, browser }) => {
  const db = openDb(':memory:');
  const origin = 'http://127.0.0.1:39724';
  const config = loadConfig({ APP_ORIGIN: origin, COOKIE_SECURE: 'false', WEB_DIST: 'apps/web/dist',
    DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123456789012345678/local_test_token_never_sent' });
  const posts: string[] = [];
  const app = await buildApp({ config, db, orchestrator: new FakeOrchestrator() }, {
    logger: false, discordFetch: (async (_url: unknown, init: RequestInit) => {
      posts.push(String(init.body));
      return Response.json({ id: String(posts.length) });
    }) as typeof fetch,
  });
  const loggedOut = await browser.newPage();
  try {
    await app.listen({ host: '127.0.0.1', port: 39724 });
    const uid = randomUUID();
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,role,created_at) VALUES (?,'partyhost','Host','x','admin',?)").run(uid, Date.now());
    const friend = randomUUID();
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,'filmfan','Fan','x',?)").run(friend, Date.now());
    db.prepare("INSERT INTO friendships VALUES (?, ?, 'accepted', ?, ?, ?)").run(...[uid, friend].sort(), uid, Date.now(), Date.now());
    await page.context().addCookies([{ name: SESSION_COOKIE, value: createSession(db, uid, 1), url: origin }]);
    await page.route('http://localhost:8081/**', route => route.fulfill({ contentType: 'text/html', body: 'Test Tank' }));
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(origin);
    await page.getByText('Friend groups (0)').tap();
    await page.getByRole('button', { name: 'New group' }).tap();
    await page.getByLabel('Group name').fill('Film club');
    await page.getByLabel(/@filmfan/).check();
    await page.getByRole('button', { name: 'Save group' }).tap();
    await expect(page.getByRole('button', { name: 'Edit Film club (1)' })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Schedule party' }).tap();
    await page.getByRole('button', { name: 'Add Film club (1)' }).tap();
    await expect(page.locator('fieldset').getByLabel(/@filmfan/)).toBeChecked();
    await page.getByLabel('Party name').fill('Friday films');
    await page.getByLabel('Announce in Discord').check();
    await page.getByLabel('When the Tank opens').selectOption('members');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    page.on('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Save schedule' }).tap();
    await expect(page.locator('.party')).toContainText('Friday films');
    await app.parties.tick();
    expect(posts[0]).toContain('Friday films');
    await page.getByRole('button', { name: 'Reschedule' }).tap();
    const future = new Date(Date.now() + 7200000);
    await page.getByLabel('New start time').fill(new Date(+future - future.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
    await page.getByRole('button', { name: 'Save time' }).tap();
    await expect(page.getByRole('button', { name: 'Reschedule' })).toBeVisible();
    await app.parties.tick();
    expect(posts[1]).toContain('Rescheduled');
    await page.getByRole('button', { name: 'Cancel party' }).tap();
    await expect(page.locator('.party')).toHaveCount(0);
    await app.parties.tick();
    expect(posts[2]).toContain('Cancelled');
    await page.getByRole('button', { name: 'New Tank' }).tap();
    await page.getByRole('button', { name: 'Invite Film club (1)' }).tap();
    await expect(page.getByText('Invited', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Invite Film club (1)' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Send invite to Discord' }).tap();
    await expect(page.getByText('Invite sent to Discord.')).toBeVisible();
    const code = posts[3].match(/TANK-[A-Z0-9-]+/)![0];
    await loggedOut.goto(origin + '/join/' + code);
    await expect(loggedOut.getByLabel('Username')).toBeVisible();
    await expect(loggedOut.getByRole('button', { name: 'Watch as a guest' })).toHaveCount(0);
  } finally {
    await Promise.all([loggedOut.close(), page.close()]);
    const closing = app.close();
    app.server.closeAllConnections();
    await closing;
    db.close();
  }
});

test('fixed video offers hide the manual quality selector', async ({ page }) => {
  await page.addInitScript({ path: 'viewer/connection.js' });
  await page.goto('data:text/html,<main></main>');
  await page.getByText('Connection', { exact: true }).click();
  await page.evaluate(() => {
    const transport = new EventTarget();
    (window as any).ftQuality.bind({
      on(event: string, fn: (payload: unknown) => void) {
        transport.addEventListener(event, e => fn((e as CustomEvent).detail));
        return () => {};
      },
    });
    transport.dispatchEvent(new CustomEvent('signal/provide', { detail: { video: { id: 'main', auto: false } } }));
  });
  await expect(page.locator('select')).toHaveCount(1);
  await expect(page.locator('select')).toBeHidden();
});

async function loopback() {
  const canvas = document.querySelector('canvas')!;
  const ctx = canvas.getContext('2d')!;
  setInterval(() => ctx.fillRect(Math.random() * 300, 0, 5, 5), 100);
  const tx = new RTCPeerConnection();
  const rx = new RTCPeerConnection();
  Object.assign(window, { receiver: rx });
  tx.onicecandidate = e => e.candidate && rx.addIceCandidate(e.candidate);
  rx.onicecandidate = e => e.candidate && tx.addIceCandidate(e.candidate);
  tx.addTrack(canvas.captureStream(10).getVideoTracks()[0]);
  await tx.setLocalDescription(await tx.createOffer());
  await rx.setRemoteDescription(tx.localDescription!);
  await rx.setLocalDescription(await rx.createAnswer());
  await tx.setRemoteDescription(rx.localDescription!);
}

test('viewer reports local WebRTC video statistics', async ({ page }) => {
  await page.addInitScript({ path: 'viewer/connection.js' });
  await page.goto('data:text/html,<canvas width="320" height="180"></canvas>');
  await page.evaluate(loopback);
  await page.getByText('Connection', { exact: true }).click();
  await expect(page.locator('output')).toContainText('320 × 180', { timeout: 12000 });
  await expect(page.locator('output')).toContainText(/Bitrate\s+[\d.]+ Mbps/);
});

test('register, host a Tank, admit a guest, record and play video', async ({ page, browser }, testInfo) => {
  test.setTimeout(100000);
  page.setDefaultTimeout(8000);
  const checkWidth = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  };
  const dir = mkdtempSync(join(tmpdir(), 'ft-browser-'));
  const db = openDb(':memory:');
  const origin = 'http://127.0.0.1:39723';
  const config = loadConfig({ APP_ORIGIN: origin, COOKIE_SECURE: 'false', WEB_DIST: 'apps/web/dist', RECORDING_ENABLED: 'true' });
  Object.assign(config.recording, { dir, minFreeGb: 0, recorderIp: '127.0.0.1' });
  const orchestrator = new FakeOrchestrator();
  orchestrator.recordable = true;
  const app = await buildApp({ config, db, orchestrator }, { logger: false });
  orchestrator.onBroadcastStart = (_, url) => setImmediate(async () => {
    const u = new URL(url);
    const path = u.pathname.slice(1);
    const res = await app.inject({ method: 'POST', url: '/auth/recorder', payload: {
      action: 'publish', path, query: u.search.slice(1), ip: '10.88.2.130', protocol: 'rtmp', user: '', password: '',
    } });
    if (res.statusCode === 204) await app.inject({ method: 'POST', url: '/auth/recorder/event', payload: { event: 'ready', path } });
  });
  const guest = await browser.newPage();
  const member = await browser.newPage();
  try {
    await app.listen({ host: '127.0.0.1', port: 39723 });
    for (const p of [page, guest, member]) {
      await p.route('http://localhost:8081/**', route => route.fulfill({ contentType: 'text/html', body: 'Test Tank' }));
    }
    await page.goto(origin);
    await checkWidth(320, 700);
    await page.getByRole('tab', { name: /sign-up code/ }).click();
    await page.getByPlaceholder(/FISH-/).fill(ensureBootstrapCode(db)!);
    await page.getByLabel('Username').fill('host1');
    await page.getByLabel('Display name').fill('Test Host');
    for (const input of await page.locator('input[type=password]').all()) await input.fill('test passphrase');
    await page.getByText('Create account', { exact: true }).click();
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByText('Connection checks passed')).toBeVisible({ timeout: 9000 });
    await page.route('**/api/health', route => route.abort(), { times: 1 });
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByText('Connection needs attention')).toBeVisible({ timeout: 9000 });
    await expect(page.getByText(/server may be unavailable/)).toBeVisible();
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByText('Connection checks passed')).toBeVisible({ timeout: 9000 });
    await page.getByPlaceholder(/Name your Tank/).fill('Movie night');
    await page.getByText('Tank settings and presets').click();
    await checkWidth(360, 780);
    await page.getByLabel('Starting URL').fill('https://example.org/');
    await page.getByLabel('Video quality').selectOption('1280x720@24');
    await page.getByRole('button', { name: 'Save preset' }).click();
    await page.reload();
    await page.getByText('Tank settings and presets').click();
    await page.getByRole('button', { name: 'Movie night' }).click();
    await expect(page.getByLabel('Starting URL')).toHaveValue('https://example.org/');
    await expect(page.getByLabel('Video quality')).toHaveValue('1280x720@24');
    await page.getByRole('button', { name: 'New Tank' }).click();
    await page.getByRole('button', { name: 'Create link' }).click();
    await guest.addInitScript({ path: 'viewer/connection.js' });
    await guest.route('http://localhost:8081/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<canvas width="320" height="180"></canvas><script>(${loopback.toString()})()</script>`,
    }));
    await guest.goto(await page.locator('.fresh input').inputValue());
    await guest.getByRole('button', { name: 'Check connection' }).click();
    await expect(guest.getByText('Connection checks passed')).toBeVisible({ timeout: 9000 });
    await expect(guest.locator('.tank-frame')).toHaveCount(0);
    await guest.getByRole('button', { name: 'Watch as a guest' }).click();
    await expect(guest.locator('.tank-frame')).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Record', exact: true })).toHaveCount(0);
    // A brief transport failure must not consume another ticket. A sustained one must.
    const frame = guest.locator('.tank-frame');
    const initial = await frame.getAttribute('src');
    const inside = guest.frameLocator('.tank-frame');
    await inside.getByText('Connection', { exact: true }).click();
    await expect(inside.locator('output')).toContainText('320 \u00d7 180', { timeout: 12000 });
    const simulate = (state: string) => inside.locator('canvas').evaluate((_, value) => {
      const pc = (window as any).receiver;
      Object.defineProperty(pc, 'connectionState', { configurable: true, value });
      pc.dispatchEvent(new Event('connectionstatechange'));
    }, state);
    await simulate('disconnected');
    await expect(guest.locator('.viewer-recovery')).toBeVisible();
    await simulate('connected');
    await expect(guest.locator('.viewer-recovery')).toHaveCount(0);
    expect(await frame.getAttribute('src')).toBe(initial);
    await simulate('failed');
    await expect.poll(() => frame.getAttribute('src'), { timeout: 20000 }).not.toBe(initial);
    await expect(guest.locator('.viewer-recovery')).toHaveCount(0, { timeout: 12000 });
    await inside.getByText('Connection', { exact: true }).click();
    await expect(inside.locator('output')).toContainText('320 \u00d7 180', { timeout: 12000 });
    const memberId = randomUUID();
    const tankId = page.url().split('/').pop()!;
    db.prepare("INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,'member2','Second host','x',?)")
      .run(memberId, Date.now());
    db.prepare("INSERT INTO tank_members (tank_id,user_id,role,joined_at) VALUES (?,?,'guest',?)")
      .run(tankId, memberId, Date.now());
    await member.context().addCookies([{ name: SESSION_COOKIE, value: createSession(db, memberId, 1), url: origin }]);
    await member.goto(page.url());
    await expect(member.locator('.tank-frame')).toBeVisible();
    const originalViewer = await member.locator('.tank-frame').getAttribute('src');
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Make co-host', exact: true }).click();
    await expect(member.getByText(/You are a co-host/)).toBeVisible();
    await expect(member.locator('#side-invite')).toBeVisible();
    await expect(member.getByRole('button', { name: 'Create link' })).toHaveCount(0);
    await expect(member.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(1);
    await expect(member.getByRole('button', { name: 'Drain the Tank' })).toHaveCount(0);
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Revoke co-host' }).click();
    await expect(member.locator('#side-invite')).toHaveCount(0);
    expect(await member.locator('.tank-frame').getAttribute('src')).toBe(originalViewer);
    await page.getByRole('button', { name: 'New poll' }).click();
    await page.getByLabel('Poll question').fill('Which movie?');
    await page.getByLabel('Option 1', { exact: true }).fill('Movie A');
    await page.getByLabel('Option 2', { exact: true }).fill('Movie B');
    await page.getByRole('button', { name: 'Start poll' }).click();
    await guest.getByRole('button', { name: /Movie B/ }).click();
    await expect(page.locator('.poll-choice').last().locator('strong')).toHaveText('1');
    await page.getByRole('button', { name: 'Close poll' }).click();
    await expect(guest.getByRole('button', { name: /Movie B/ })).toBeDisabled();
    await page.getByRole('button', { name: 'Start ready check' }).click();
    for (const viewer of [guest, member, page]) await viewer.getByRole('button', { name: "I'm ready" }).click();
    await expect(page.getByText(/everyone is ready/)).toBeVisible();
    await page.getByRole('button', { name: 'End ready check' }).click();
    await expect(guest.locator('.ready-list')).toHaveCount(0);
    await page.getByRole('button', { name: 'Hide room panel' }).tap();
    await expect(page.locator('.tank-side')).toBeHidden();
    const theater = page.getByRole('button', { name: 'Theater mode', exact: true });
    const hostVideo = await page.locator('.tank-frame').elementHandle();
    await theater.tap();
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.locator('.tank-side')).toBeHidden();
    await expect(page.locator('.tank-stage')).toHaveJSProperty('clientHeight', page.viewportSize()!.height);
    await page.keyboard.press('Escape');
    await expect(page.locator('.topbar')).toBeVisible();
    await expect(page.locator('.tank-side')).toBeHidden();
    expect(await hostVideo!.evaluate(el => el.isConnected)).toBe(true);
    await page.getByRole('button', { name: 'Show room panel' }).tap();
    await expect(page.getByRole('button', { name: 'Add friend', exact: true })).toBeVisible();
    await checkWidth(320, 700);
    await checkWidth(844, 390);
    await checkWidth(768, 1024);
    await page.getByLabel('Who can replay this?').selectOption('participants');
    await page.locator('#side-record').getByRole('button', { name: 'Record', exact: true }).click();
    await theater.tap();
    await expect(page.locator('.stage-rec')).toBeVisible();
    await page.getByRole('button', { name: 'Exit theater mode' }).tap();
    await expect(page.locator('.tank-side')).toBeVisible();
    await expect(guest.locator('.stage-rec')).toBeVisible();
    const id = String(db.prepare('SELECT id FROM recordings').get()!.id);
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Make host' }).click();
    await expect(member.getByText(/You are the host/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Make host' })).toHaveCount(0);
    await expect(guest.locator('.stage-rec')).toBeVisible();
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: /Stop recording/ }).click();
    await expect.poll(() => app.recordings.get(id)?.status).toBe('processing');
    const ready = join(dir, 'ready', id);
    mkdirSync(ready, { recursive: true });
    // Two seconds of solid blue, generated with FFmpeg's color source (VP9 in MP4).
    copyFileSync('e2e/blue.mp4', join(ready, '2026-11-17_20-00-00-000000_-0600.mp4'));
    await app.recordings.tick();
    await page.goto(origin + '/recordings/' + id);
    await expect(page.getByText(/Shared playback disabled/)).toBeVisible();
    const video = page.locator('video');
    await video.evaluate((v: HTMLVideoElement) => { v.muted = true; return v.play(); });
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    const minute = Math.floor(Date.now() / 60000);
    const insert = db.prepare('INSERT INTO resource_history VALUES (?,?,?,?,?)');
    for (let n = 0; n < 1440; n++) {
      const load = 2 + Math.sin(n / 40);
      insert.run(minute - n, load, load * 500, load * 3, (1440 - n) * 1000000);
    }
    await checkWidth(360, 780);
    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await page.getByRole('link', { name: 'Admin', exact: true }).tap();
    await expect(page.locator('.metric svg')).toHaveCount(4);
    await checkWidth(320, 700);
    await page.getByLabel('History range').selectOption('1');
    await expect(page.getByLabel('Inspect resource history')).toHaveAttribute('max', '59');
    await expect(page.locator('.metric').first().locator('rect').first()).toBeAttached();
    await page.locator('.metric svg').first().tap();
    await expect(page.getByLabel('Inspect resource history')).not.toHaveValue('59');
    await page.getByRole('button', { name: 'Latest' }).tap();
    await expect(page.getByLabel('Inspect resource history')).toHaveValue(/^(58|59)$/);
    await page.locator('.resources').screenshot({ path: testInfo.outputPath('history-phone.png') });
    await checkWidth(768, 1024);
    await page.getByLabel('History range').selectOption('168');
    await expect(page.getByLabel('Inspect resource history')).toHaveAttribute('max', '167');
    await page.locator('.resources').screenshot({ path: testInfo.outputPath('history-tablet.png') });
    await checkWidth(1280, 800);
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Start maintenance' }).click();
    await expect(page.getByRole('heading', { name: 'Maintenance on' })).toBeVisible();
    await page.getByText(/Activity log · latest/).click();
    await expect(page.getByRole('cell', { name: 'Enabled maintenance' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Started restricted recording' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Transferred host' })).toBeVisible();
    await expect(guest.locator('.tank-frame')).toBeVisible();
    const home = await page.context().newPage();
    await home.goto(origin);
    await expect(home.getByText(/New Tanks are paused/)).toBeVisible();
    await expect(home.getByRole('button', { name: 'New Tank' })).toHaveCount(0);
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'End maintenance' }).click();
    await expect(home.getByRole('button', { name: 'New Tank' })).toBeVisible();
    await home.close();
  } finally {
    await test.step('Disconnect the test browsers', async () => {
      await Promise.all([member.close(), guest.close(), ...page.context().pages().map(p => p.close())]);
    }, { timeout: 8000 });
    await test.step('Stop the isolated server', async () => {
      // Chromium can leave speculative HTTP connections open even after the pages close.
      const closing = app.close();
      app.server.closeAllConnections();
      await closing;
    }, { timeout: 8000 });
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
