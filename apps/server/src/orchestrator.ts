import { gpuCapacity, gpuSlots, queryGpu } from './gpu.ts';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import Docker from 'dockerode';
import { screenFps, type TankConfig } from './config.ts';
import { readFileSync } from 'node:fs';
import { START_PAGE_PATH, firefoxUserJs, startPageHtml, withFishTankPolicies } from './startpage.ts';
import { tarFiles, untarFirstFile } from './tar.ts';

/**
 * How the app talks to a Tank's Neko. Current Tanks have only an API token: each person gets
 * their own Neko login (created through the API, with per-person permissions). Tanks started
 * by older versions use two shared passwords (Neko "multiuser") until they're drained.
 */
export interface TankCredentials {
  apiToken?: string;
  /** Legacy shared passwords. */
  userPassword?: string;
  adminPassword?: string;
  /** Started with FishTank's broadcast pipeline, so it can be recorded. */
  recordable?: boolean;
}

/** A person's Neko login inside one Tank. */
export interface NekoMember {
  username: string;
  password: string;
  displayName: string;
  /** Absolute image URL shown in Neko's member list (null = Neko's generated avatar). */
  avatarUrl: string | null;
  /** host = Neko admin; member = may be handed control; guest = watch only. */
  kind: 'host' | 'member' | 'guest';
}

export interface TankSpec {
  expiresAt?: number;
  startUrl?: string;
  screen?: string;
  apiToken: string;
  id: string;
  udpPort: number;
  /** Shown on the Tank browser's start page. */
  name: string;
}

export interface TankStats {
  /** Percent of one CPU core (e.g. 250 = 2.5 cores). */
  cpuPercent: number;
  memoryMb: number;
  networkBytes?: number;
}

export interface ManagedContainer {
  tankId: string;
  containerId: string;
  running: boolean;
}

/** Everything FishTank needs from Docker. Swapped for a fake in tests. */
export interface Orchestrator {
  gpuStatus?(): Promise<ReturnType<typeof gpuCapacity>>;
  ensureImage(): Promise<void>;
  /** Pulls the latest Tank image (security updates for the browser). New Tanks use it. */
  pullImage(): Promise<void>;
  /** Creates and starts the Tank container; resolves with its container id. */
  start(spec: TankSpec): Promise<string>;
  /** Resolves once Neko answers HTTP, rejects after the timeout. */
  waitReady(tankId: string, timeoutMs: number): Promise<void>;
  /** Force-removes the container (no-op if it's already gone). */
  destroy(tankId: string): Promise<void>;
  list(): Promise<ManagedContainer[]>;
  /** Reads Neko passwords back from a running container, so Tanks survive app restarts. */
  credentials(tankId: string): Promise<TankCredentials | null>;
  /** Disconnects and removes a user's Neko sessions. Returns how many were removed. (Legacy Tanks.) */
  disconnectUser(tankId: string, username: string, apiToken: string): Promise<number>;
  /**
   * Logs a person in to Neko from the server and returns the session token (Neko's session
   * cookie value), so the browser never needs the password. Null if the Tank doesn't use
   * cookie sessions (started by an older version).
   */
  login(tankId: string, username: string, password: string): Promise<string | null>;
  /** Creates a person's Neko login (no-op if it already exists). */
  ensureMember(tankId: string, apiToken: string, member: NekoMember): Promise<void>;
  /** Updates a person's Neko profile (name, avatar, permissions) in place. */
  updateMember(tankId: string, apiToken: string, member: NekoMember): Promise<void>;
  /** Deletes a person's Neko login, which also ends their Neko session. */
  removeMember(tankId: string, apiToken: string, username: string): Promise<void>;
  /** One-shot resource usage for the admin dashboard (null if unavailable). */
  stats(tankId: string): Promise<TankStats | null>;
  /** A JPEG of the Tank's screen, via Neko's API (null if unavailable). */
  screenshot(tankId: string, apiToken: string): Promise<Buffer | null>;
  /**
   * Makes Neko push its screen and audio to an RTMP URL (recording). Rejects with a
   * BroadcastError; status 422 means it is already broadcasting.
   */
  startBroadcast(tankId: string, apiToken: string, url: string): Promise<void>;
  /** Stops Neko's broadcast (no-op if it isn't broadcasting). */
  stopBroadcast(tankId: string, apiToken: string): Promise<void>;
  /** The Tank container's IP on the Tank network (null if it isn't running there). */
  address(tankId: string): Promise<string | null>;
}

export class BroadcastError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export const containerName = (tankId: string) => `tank-${tankId}`;
/** Neko's session cookie name (its default). The app sets it per Tank path on the Tank origin. */
export const NEKO_SESSION_COOKIE = 'NEKO_SESSION';
/** Neko serves under /<tankId> so one Tank origin can route to many containers by path. */
export const tankPathPrefix = (tankId: string) => `/${tankId}`;

const LABEL_MANAGED = 'fishtank.managed';
const LABEL_TANK = 'fishtank.tank';
const USER_PW = 'NEKO_MEMBER_MULTIUSER_USER_PASSWORD';
const ADMIN_PW = 'NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD';
const API_TOKEN = 'NEKO_SESSION_API_TOKEN';
const BROADCAST_PIPELINE = 'NEKO_CAPTURE_BROADCAST_PIPELINE';
const NEKO_MEMBERS_FILE = '/tmp/neko-members.json';
const GPU_SLOTS = 'fishtank.gpu-sessions';
const TANK_CAP_DROP = ['NET_RAW', 'MKNOD', 'AUDIT_WRITE'];
const FIREFOX_POLICIES = '/usr/lib/firefox/distribution/policies.json';
const NEKO_PROFILE = 'home/neko/.mozilla/firefox/profile.default';
const NEKO_UID = 1000;

export class DockerOrchestrator implements Orchestrator {
  private docker: Docker;
  private cfg: TankConfig;
  private warn: (obj: object, msg: string) => void;

  constructor(cfg: TankConfig, dockerHost: string | null, warn: (obj: object, msg: string) => void = () => {}) {
    this.cfg = cfg;
    this.warn = warn;
    if (dockerHost) {
      const url = new URL(dockerHost);
      this.docker = new Docker({ protocol: url.protocol.replace(':', '') as 'http' | 'https', host: url.hostname, port: Number(url.port || 2375) });
    } else {
      this.docker = new Docker();
    }
  }

  async ensureImage(): Promise<void> {
    try {
      await this.docker.getImage(this.cfg.image).inspect();
    } catch (err) {
      if (statusOf(err) !== 404) throw err;
      await this.pullImage();
    }
  }

  async pullImage(): Promise<void> {
    const stream = await this.docker.pull(this.cfg.image);
    await new Promise<void>((resolve, reject) =>
      this.docker.modem.followProgress(stream, (e: Error | null) => (e ? reject(e) : resolve())),
    );
  }

  private gpuQueue = Promise.resolve();

  private async reservedSessions() {
    try {
      const rows = await this.docker.listContainers({ filters: JSON.stringify({ label: [`${LABEL_MANAGED}=true`] }) });
      let total = 0;
      for (const row of rows) {
        const value = row.Labels[GPU_SLOTS];
        if (value === undefined) {
          // Tanks created before reservation labels were added.
          const info = await this.docker.getContainer(row.Id).inspect();
          const env = info.Config.Env ?? [];
          if (env.includes('FT_NVENC=1')) {
            total += (env.includes('FT_ADAPTIVE=1') ? 3 : 1) + Number(env.some(e => e.startsWith('FT_NVENC_BROADCAST=')));
          }
        } else total += Number(value);
      }
      return total;
    } catch {
      return null;
    }
  }

  async gpuStatus() {
    const [reserved, sample] = await Promise.all([
      this.reservedSessions(), this.cfg.gpuMonitor ? queryGpu() : null,
    ]);
    return gpuCapacity(this.cfg, reserved, sample);
  }

  async start(spec: TankSpec): Promise<string> {
    if (!this.cfg.nvenc) return this.launch(spec, false);
    // Serialize admission through Docker start so simultaneous requests see prior reservations.
    if (!this.cfg.gpuSessions) return this.startGpu(spec);
    const pending = this.gpuQueue.then(async () => {
      const status = await this.gpuStatus();
      if (status.available) return this.startGpu(spec);
      this.warn({ tankId: spec.id, status }, 'GPU capacity unavailable, using CPU encoding');
      return this.launch(spec, false);
    });
    this.gpuQueue = pending.then(() => {}, () => {});
    return pending;
  }

  private async startGpu(spec: TankSpec): Promise<string> {
    try {
      return await this.launch(spec, true);
    } catch (err) {
      this.warn({ err, tankId: spec.id }, 'GPU launch failed, retrying with CPU encoding');
    }
    return this.launch(spec, false);
  }

  private async launch(spec: TankSpec, gpu: boolean): Promise<string> {
    const c = this.cfg;
    const udp = `${spec.udpPort}/udp`;
    const publicIp = await resolvePublicIp(c.publicHost);
    const relay = c.turn?.(spec.id, spec.expiresAt ?? Date.now() + c.maxHours * 3600000);
    const container = await this.docker.createContainer({
      name: containerName(spec.id),
      Image: c.image,
      Labels: { [LABEL_MANAGED]: 'true', [LABEL_TANK]: spec.id, [GPU_SLOTS]: String(gpu ? gpuSlots(c) : 0) },
      Env: [
        ...(c.adaptive ? ['FT_ADAPTIVE=1'] : []),
        ...(gpu ? ['NVIDIA_DRIVER_CAPABILITIES=compute,video,utility', 'FT_NVENC=1'] : []),
        ...(gpu && c.broadcastPipeline ? [`FT_NVENC_BROADCAST=${c.broadcastPipeline(spec.screen ?? c.screen, true)}`] : []),
        `NEKO_DESKTOP_SCREEN=${spec.screen ?? c.screen}`,
        // Capture at the screen's refresh rate. Neko's default is 25 fps, which against a
        // 30 Hz screen repeats/drops a frame several times a second (visible jitter).
        `NEKO_MAX_FPS=${screenFps(spec.screen ?? c.screen)}`,
        // One Neko login per person, created by the app through the API (see ensureMember),
        // kept in a file inside the container that dies with it.
        'NEKO_MEMBER_PROVIDER=file',
        `NEKO_MEMBER_FILE_PATH=${NEKO_MEMBERS_FILE}`,
        'NEKO_MEMBER_FILE_HASH=true',
        // Session in a cookie (set by the app per Tank path), so passwords never go in URLs.
        'NEKO_SESSION_COOKIE_ENABLED=true',
        `${API_TOKEN}=${spec.apiToken}`,
        `NEKO_WEBRTC_UDPMUX=${spec.udpPort}`,
        'NEKO_WEBRTC_ICELITE=1',
        ...(relay ? [`NEKO_WEBRTC_ICESERVERS_FRONTEND=${JSON.stringify([relay])}`] : []),
        `NEKO_WEBRTC_NAT1TO1=${publicIp}`,
        `NEKO_SERVER_PATH_PREFIX=${tankPathPrefix(spec.id)}`,
        'NEKO_SERVER_PROXY=true',
        // Viewers use external voice apps: no mic/webcam upstream into the Tank.
        'NEKO_CAPTURE_MICROPHONE_ENABLED=false',
        'NEKO_CAPTURE_WEBCAM_ENABLED=false',
        // Guests can't take control until the host hands it over or unlocks it.
        'NEKO_SESSION_LOCKED_CONTROLS=true',
        // No dragging files from viewers' computers into the Tank browser.
        'NEKO_DESKTOP_UPLOAD_DROP=false',
        // Browser clock matches the home IP's region (UTC next to a US IP looks like a bot).
        ...(c.timezone ? [`TZ=${c.timezone}`] : []),
        // Recording: how Neko encodes a broadcast. No URL or autostart here; the app starts a
        // broadcast through the API only while a recording runs (docs/RECORDING.md).
        ...(c.broadcastPipeline ? [`${BROADCAST_PIPELINE}=${c.broadcastPipeline(spec.screen ?? c.screen)}`] : []),
      ],
      ExposedPorts: { [udp]: {} },
      // The image's own healthcheck calls /health, but with a path prefix it lives under it.
      Healthcheck: {
        Test: ['CMD-SHELL', `wget -q -O /dev/null http://localhost:8080${tankPathPrefix(spec.id)}/health || exit 1`],
        Interval: 10e9,
        Timeout: 5e9,
        Retries: 8,
      },
      HostConfig: {
        ...(gpu ? { DeviceRequests: [{ Driver: 'nvidia', Count: 1, Capabilities: [['gpu']] }] } : {}),
        NetworkMode: c.network,
        PortBindings: { [udp]: [{ HostPort: String(spec.udpPort) }] },
        ShmSize: 2 * 1024 ** 3,
        NanoCpus: Math.round(c.cpus * 1e9),
        Memory: Math.round(c.memoryGb * 1024 ** 3),
        SecurityOpt: ['no-new-privileges:true'],
        // Capabilities a Tank never needs. NET_RAW matters most: Tanks share a bridge with the
        // app and Caddy, and raw sockets would allow ARP spoofing there (iptables can't stop it).
        CapDrop: TANK_CAP_DROP,
        // Fork-bomb guard. An idle Tank uses ~300 threads; heavy browsing stays well under this.
        PidsLimit: 2048,
        RestartPolicy: { Name: 'no' },
        // No volumes: the browser profile lives in the container and dies with it.
      },
    });
    try {
      await this.installStartPage(container, spec.name, spec.startUrl);
    } catch (err) {
      // Nice-to-have: the Tank still works with Firefox's default homepage.
      this.warn({ err, tankId: spec.id }, 'could not install tank start page');
    }
    try {
      await container.start();
    } catch (err) {
      // A rejected GPU runtime can leave the Tank name reserved. Never force-remove a running Tank.
      if (gpu) await container.remove();
      throw err;
    }
    return container.id;
  }

  /** Before Firefox first starts: add our homepage + bookmark tiles to the image's policies. */
  private async installStartPage(container: Docker.Container, tankName: string, startUrl?: string): Promise<void> {
    const archive = await container.getArchive({ path: FIREFOX_POLICIES });
    const chunks: Buffer[] = [];
    for await (const chunk of archive as AsyncIterable<Buffer>) chunks.push(chunk);
    const current = untarFirstFile(Buffer.concat(chunks));
    const base = current ? JSON.parse(current.toString('utf8')) : {};
    // With recording on, a Recordings tile opens the Tank-side page of recordings shared to this Tank.
    const tiles = [...this.cfg.startTiles, { title: 'Spinning wheel', url: 'file:///opt/fishtank/wheel.html' }];
    if (this.cfg.recordingsUrl) tiles.push({ title: 'Recordings', url: this.cfg.recordingsUrl });
    const policies = Buffer.from(JSON.stringify(withFishTankPolicies(base, tiles, this.cfg.trustedSites, this.cfg.recordingsUrl ? [new URL(this.cfg.recordingsUrl).origin] : [], startUrl), null, 2));
    const page = Buffer.from(startPageHtml(tankName, tiles));

    await container.putArchive(
      tarFiles([
        { name: FIREFOX_POLICIES.slice(1), data: policies },
        { name: 'opt/fishtank', dir: true },
        { name: START_PAGE_PATH.slice(1), data: page },
        { name: 'opt/fishtank/wheel.html', data: readFileSync(new URL('./wheel.html', import.meta.url)) },
        // SponsorBlock opens a welcome tab on first install unless its storage says it was
        // already installed. Firefox imports this legacy storage file on the extension's first run.
        ...(this.cfg.webglGpu
          ? [{ name: NEKO_PROFILE + '/user.js', data: Buffer.from(firefoxUserJs(this.cfg.webglGpu)), uid: NEKO_UID, gid: NEKO_UID }]
          : []),
        { name: NEKO_PROFILE + '/browser-extension-data', dir: true, uid: NEKO_UID, gid: NEKO_UID },
        { name: NEKO_PROFILE + '/browser-extension-data/sponsorBlocker@ajay.app', dir: true, uid: NEKO_UID, gid: NEKO_UID },
        {
          name: NEKO_PROFILE + '/browser-extension-data/sponsorBlocker@ajay.app/storage.js',
          data: Buffer.from(JSON.stringify({ alreadyInstalled: true })),
          uid: NEKO_UID,
          gid: NEKO_UID,
        },
      ]),
      { path: '/' },
    );
  }

  async stats(tankId: string): Promise<TankStats | null> {
    try {
      const s = (await this.docker.getContainer(containerName(tankId)).stats({ stream: false })) as unknown as {
        cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number };
        precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
        memory_stats: { usage?: number; stats?: { inactive_file?: number; cache?: number } };
        networks?: Record<string, { rx_bytes: number; tx_bytes: number }>;
      };
      const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
      const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0);
      const cpus = s.cpu_stats.online_cpus ?? 1;
      const cpuPercent = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
      const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.cache ?? 0;
      const memoryMb = Math.max(0, (s.memory_stats.usage ?? 0) - cache) / 1024 / 1024;
      const networkBytes = s.networks && Object.values(s.networks).reduce((n, net) => n + net.rx_bytes + net.tx_bytes, 0);
      return { cpuPercent: Math.round(cpuPercent), memoryMb: Math.round(memoryMb), networkBytes };
    } catch {
      return null;
    }
  }

  async waitReady(tankId: string, timeoutMs: number): Promise<void> {
    const url = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/health`;
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
        if (res.ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 750));
    }
    throw new Error(`Tank ${tankId} did not become ready within ${timeoutMs}ms`);
  }

  async destroy(tankId: string): Promise<void> {
    try {
      await this.docker.getContainer(containerName(tankId)).remove({ force: true });
    } catch (err) {
      if (statusOf(err) !== 404) throw err;
    }
  }

  async list(): Promise<ManagedContainer[]> {
    const rows = await this.docker.listContainers({ all: true, filters: JSON.stringify({ label: [`${LABEL_MANAGED}=true`] }) });
    return rows
      .filter((r) => r.Labels?.[LABEL_TANK])
      .map((r) => ({ tankId: r.Labels[LABEL_TANK]!, containerId: r.Id, running: r.State === 'running' }));
  }

  async screenshot(tankId: string, apiToken: string): Promise<Buffer | null> {
    const url = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/room/screen/shot.jpg?quality=45`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${apiToken}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok || !res.headers.get('content-type')?.startsWith('image/jpeg')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= 2_000_000 ? buf : null;
  }

  async startBroadcast(tankId: string, apiToken: string, url: string): Promise<void> {
    const res = await fetch(`http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/room/broadcast/start`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new BroadcastError(`neko broadcast start failed: ${res.status}`, res.status);
  }

  async stopBroadcast(tankId: string, apiToken: string): Promise<void> {
    const res = await fetch(`http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/room/broadcast/stop`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    // 422 = not broadcasting, which is what we wanted.
    if (!res.ok && res.status !== 422) throw new BroadcastError(`neko broadcast stop failed: ${res.status}`, res.status);
  }

  async address(tankId: string): Promise<string | null> {
    try {
      const info = await this.docker.getContainer(containerName(tankId)).inspect();
      return info.NetworkSettings?.Networks?.[this.cfg.network]?.IPAddress || null;
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw err;
    }
  }

  async disconnectUser(tankId: string, username: string, apiToken: string): Promise<number> {
    const base = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/sessions`;
    const auth = { authorization: `Bearer ${apiToken}` };
    const res = await fetch(base, { headers: auth, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`neko sessions list failed: ${res.status}`);
    const sessions = (await res.json()) as NekoSession[];
    let removed = 0;
    for (const s of sessions.filter((s) => s.profile?.name === username)) {
      const id = encodeURIComponent(s.id);
      await fetch(`${base}/${id}/disconnect`, { method: 'POST', headers: auth, signal: AbortSignal.timeout(5000) });
      const del = await fetch(`${base}/${id}`, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(5000) });
      if (del.ok) removed++;
    }
    return removed;
  }

  async login(tankId: string, username: string, password: string): Promise<string | null> {
    const url = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/login`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`neko login failed: ${res.status}`);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${NEKO_SESSION_COOKIE}=`));
    const token = cookie?.slice(NEKO_SESSION_COOKIE.length + 1).split(';')[0];
    return token || null;
  }

  async ensureMember(tankId: string, apiToken: string, m: NekoMember): Promise<void> {
    const base = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/members`;
    const headers = { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' };
    const res = await fetch(base, {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: m.username, password: m.password, profile: nekoProfile(m) }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return;
    // Already there (e.g. the app restarted): its password is derived the same way, so just
    // bring the profile (name, avatar, permissions) up to date.
    const existing = await fetch(`${base}/${encodeURIComponent(m.username)}`, { headers, signal: AbortSignal.timeout(5000) });
    if (!existing.ok) throw new Error(`neko member create failed: ${res.status}`);
    await this.updateMember(tankId, apiToken, m);
  }

  async updateMember(tankId: string, apiToken: string, m: NekoMember): Promise<void> {
    const url = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/members/${encodeURIComponent(m.username)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(nekoProfile(m)),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`neko member update failed: ${res.status}`);
  }

  async removeMember(tankId: string, apiToken: string, username: string): Promise<void> {
    const url = `http://${containerName(tankId)}:8080${tankPathPrefix(tankId)}/api/members/${encodeURIComponent(username)}`;
    const res = await fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${apiToken}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok && res.status !== 404) throw new Error(`neko member delete failed: ${res.status}`);
  }

  async credentials(tankId: string): Promise<TankCredentials | null> {
    try {
      const info = await this.docker.getContainer(containerName(tankId)).inspect();
      const env = new Map((info.Config.Env ?? []).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
      const userPassword = env.get(USER_PW);
      const adminPassword = env.get(ADMIN_PW);
      const apiToken = env.get(API_TOKEN);
      if (userPassword && adminPassword) return { userPassword, adminPassword, apiToken }; // legacy Tank
      return apiToken ? { apiToken, recordable: env.has(BROADCAST_PIPELINE) } : null;
    } catch (err) {
      if (statusOf(err) === 404) return null;
      throw err;
    }
  }
}

export { screenFps };

/**
 * Neko's WebRTC stack rejects hostnames in NAT1TO1 ("invalid address rewrite mapping"),
 * so resolve the public host to an IPv4 address when each Tank starts. New Tanks pick up
 * Dynamic DNS changes automatically.
 */
export async function resolvePublicIp(host: string): Promise<string> {
  if (isIP(host)) return host;
  const { address } = await lookup(host, { family: 4 });
  return address;
}

/** Neko permissions per kind of person. Only the host is a Neko admin; guests can never take control. */
export function nekoProfile(m: NekoMember) {
  return {
    name: m.displayName,
    avatar: m.avatarUrl ?? '',
    is_admin: m.kind === 'host',
    can_login: true,
    can_connect: true,
    can_watch: true,
    can_host: m.kind !== 'guest',
    can_share_media: false,
    can_access_clipboard: m.kind !== 'guest',
    sends_inactive_cursor: true,
    can_see_inactive_cursors: false,
  };
}

export interface NekoSession {
  id: string;
  profile?: { name?: string };
}

function statusOf(err: unknown): number | undefined {
  return (err as { statusCode?: number })?.statusCode;
}
