import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAudioTiming } from '../src/clip-timing.ts';

function box(type: string, ...content: Buffer[]) {
  const bytes = Buffer.concat([Buffer.alloc(8), ...content]);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4);
  return bytes;
}

function track(handler: string, runs: [number, number][]) {
  const entries = Buffer.alloc(8 + 8 * runs.length);
  entries.writeUInt32BE(runs.length, 4);
  runs.forEach(([count, delta], i) => {
    entries.writeUInt32BE(count, 8 + 8 * i);
    entries.writeUInt32BE(delta, 12 + 8 * i);
  });
  return box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from(handler)),
    box('minf', box('stbl', box('stts', entries)))));
}

test('zero-duration AAC packets get distinct timestamps without shifting later audio or changing video', () => {
  const video = track('vide', [[1, 0], [1, 3000]]);
  const header = Buffer.concat([video, track('soun', [[3, 0], [1, 1024], [1, 1024]])]);
  assert.equal(normalizeAudioTiming(header), 3);
  assert.deepEqual(header, Buffer.concat([video, track('soun', [[3, 1], [1, 1021], [1, 1024]])]));
  assert.equal(normalizeAudioTiming(header), 0);
});

test('a final duplicate borrows from the preceding sample and incomplete tables are skipped', () => {
  const audio = track('soun', [[1, 1024], [1, 0]]);
  assert.equal(normalizeAudioTiming(audio.subarray(0, -1)), 0);
  assert.equal(normalizeAudioTiming(audio), 1);
  assert.deepEqual(audio, track('soun', [[1, 1023], [1, 1]]));
});
