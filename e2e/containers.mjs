// Only this launcher talks to Docker. Test containers have no Docker socket or published ports.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../apps/server/src/config.ts';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const id = randomUUID();
const name = 'ft-check-' + id;
const token = randomUUID();
const app = 'fishtank-app:local';
const recorder = 'bluenviron/mediamtx:1.22.1-ffmpeg';
const temp = mkdtempSync(join(tmpdir(), name));
const cleanup = [];
const gpu = process.env.TANK_ENCODER === 'nvenc';
const probeFallback = process.env.TEST_NVENC_FALLBACK === '1';
const pipeline = loadConfig({ RECORDING_ENABLED: 'true' }).tanks.broadcastPipeline;
function start(...args) {
  const cid = docker('run', '-d', '--network', name, ...args);
  cleanup.unshift(['rm', '-f', cid]);
  return cid;
}
try {
  const viewer = docker('build', '-q', process.env.FT_TEST_VIEWER_DIR || 'viewer');
  docker('network', 'create', '--internal', '--subnet', '10.247.82.0/24', name);
  cleanup.push(['network', 'rm', name]);
  docker('volume', 'create', name);
  cleanup.push(['volume', 'rm', name]);
  const volume = name + ':/recordings';
  docker('run', '--rm', '--network', 'none', '-v', volume, app, 'mkdir', '-p', '/recordings/raw', '/recordings/ready');
  for (const file of ['entrypoint.sh', 'mediamtx.yml', 'event.sh', 'remux.sh']) {
    writeFileSync(join(temp, file), readFileSync(join('recorder', file), 'utf8').replaceAll('10.88.2.2', '10.247.82.2').replaceAll('\r\n', '\n'));
  }
  const rec = start('--ip', '10.247.82.5', '-v', volume, '-v', temp + ':/recorder:ro', '--user', '1000:1000',
    '--entrypoint', 'sh', recorder, '/recorder/entrypoint.sh');
  const neko = start('--ip', '10.247.82.130', '--network-alias', 'tank-' + id, '--shm-size', '1g',
    '-e', 'NEKO_SERVER_PATH_PREFIX=/' + id, '-e', 'NEKO_SESSION_API_TOKEN=' + token,
    '-e', 'NEKO_MEMBER_PROVIDER=file', '-e', 'NEKO_MEMBER_FILE_PATH=/tmp/neko-members.json',
    '-e', 'NEKO_MEMBER_FILE_HASH=true', '-e', 'NEKO_SESSION_COOKIE_ENABLED=true',
    '-e', 'FT_ADAPTIVE=1', '-e', 'NEKO_DESKTOP_SCREEN=1280x720@30', '-e', 'NEKO_MAX_FPS=30',
    '-e', 'NEKO_WEBRTC_UDPMUX=59000', '-e', 'NEKO_WEBRTC_NAT1TO1=10.247.82.130',
    '-e', 'NEKO_CAPTURE_BROADCAST_PIPELINE=' + pipeline(),
    ...(gpu && !probeFallback ? ['--gpus', '1'] : []),
    ...(gpu || probeFallback ? ['-e', 'NVIDIA_DRIVER_CAPABILITIES=compute,video,utility',
      '-e', 'FT_NVENC=1', '-e', 'FT_NVENC_BROADCAST=' + pipeline(undefined, true)] : []), viewer);
  try {
    console.log('Testing Neko and MediaMTX on', name);
    const runner = docker('create', '--network', name, '--ip', '10.247.82.2', '-v', volume,
      '-v', resolve('apps/server/src') + ':/app/apps/server/src:ro',
      '-v', resolve('e2e') + ':/app/e2e:ro', '-e', 'CHECK_TOKEN=' + token, app,
      'node', 'e2e/recording.ts', id);
    cleanup.unshift(['rm', '-f', runner]);
    execFileSync('docker', ['start', '-a', runner], { stdio: 'inherit', timeout: 150000 });
    if (docker('inspect', '-f', '{{.State.ExitCode}}', runner) !== '0') throw new Error('Test app failed');
    execFileSync('docker', ['exec', rec, 'sh', '-ec', `
      set -- /recordings/ready/*/*.mp4
      test "$#" -eq 4
      for f do
        echo "Checking $(basename "$f")"
        ffprobe -v error -show_entries stream=codec_name,duration,time_base -of csv=p=0 "$f"
        for stream in v a; do
          ffprobe -v error -select_streams "$stream" -show_packets -show_entries packet=dts -of csv=p=0 "$f" |
            awk -v stream="$stream" 'NR > 1 && $1 <= prev { if (bad < 5) print "Invalid:", NR,prev,$1; bad++ } { prev=$1 } END {print stream, "repeated or decreasing packet DTS:", bad+0; if (!NR || bad) exit 1}'
        done
        ffmpeg -v error -xerror -i "$f" -map 0:v -map 0:a -fps_mode passthrough -enc_time_base:v demux -f null -
      done`], { stdio: 'inherit' });
    if (gpu || probeFallback) docker('exec', neko, 'grep', '-q',
      probeFallback ? 'FishTank NVENC probe failed, using CPU' : 'FishTank encoder selected NVENC', '/var/log/neko/neko.log');
    if (process.env.FT_TEST_VIEWER_DIR) {
      docker('exec', neko, 'grep', '-q', 'switching recording to CPU', '/var/log/neko/neko.log');
    }
    console.log('All parts decoded with video and audio.');
  } catch (err) {
    for (const cid of [rec, neko]) console.error(docker('logs', '--tail', '20', cid).replace(/\?key=[\w-]+/g, '?key=redacted'));
    throw err;
  }
} finally {
  for (const args of cleanup) {
    try { docker(...args); } catch { process.exitCode = 1; }
  }
  rmSync(temp, { recursive: true, force: true });
}
