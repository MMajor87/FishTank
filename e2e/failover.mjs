// Inject a genuine GStreamer streaming error only in a temporary viewer build.
// The production plugin has no environment flag or runtime fault trigger.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'ft-failover-'));
try {
  cpSync('viewer', dir, { recursive: true });
  const source = join(dir, 'ftenc.c');
  const original = readFileSync(source, 'utf8');
  const injected = original
    // Simulate a recording worker that accepts input but stops producing output.
    .replace('gboolean recording, cpu;', 'gboolean recording, cpu; guint submitted;')
    .replace('  if (GST_VIDEO_CODEC_FRAME_IS_FORCE_KEYFRAME',
      '  if (self->recording && !self->cpu && ++self->submitted >= 120) return TRUE;\n  if (GST_VIDEO_CODEC_FRAME_IS_FORCE_KEYFRAME')
    .replace('bitrate=%u ! "', 'bitrate=%u ! %s "')
    .replace('self->bitrate, self->recording ?', 'self->bitrate, cpu ? "" : "identity error-after=120 !", self->recording ?');
  assert.match(injected, /identity error-after=120/);
  assert.match(injected, /submitted >= 120/);
  writeFileSync(source, injected);
  for (const test of ['containers', 'adaptive']) {
    execFileSync(process.execPath, ['e2e/' + test + '.mjs'], {
      env: { ...process.env, TANK_ENCODER: 'nvenc', TEST_NVENC_FALLBACK: '0', FT_TEST_VIEWER_DIR: dir },
      stdio: 'inherit',
    });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
