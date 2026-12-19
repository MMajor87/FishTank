import { open } from 'node:fs/promises';

// MediaMTX's flat MP4 clips can contain AAC packets with identical decode times.
// FFmpeg normalizes these when remuxing completed recordings. Clips skip that step.
// Only edit the audio sample deltas in the temporary clip, never the media payload.
function* boxes(buf: Buffer, from = 0, end = buf.length) {
  for (let pos = from; pos + 8 <= end;) {
    const size = buf.readUInt32BE(pos);
    if (size < 8 || pos + size > end) return;
    yield { type: buf.toString('ascii', pos + 4, pos + 8), start: pos + 8, end: pos + size };
    pos += size;
  }
}

export function normalizeAudioTiming(moov: Buffer): number {
  function child(parent: { start: number; end: number }, type: string) {
    for (const box of boxes(moov, parent.start, parent.end)) if (box.type === type) return box;
  }
  let fixed = 0;
  for (const track of boxes(moov)) {
    if (track.type !== 'trak') continue;
    const media = child(track, 'mdia');
    if (!media) continue;
    const handler = child(media, 'hdlr');
    if (!handler || handler.end - handler.start < 12 || moov.toString('ascii', handler.start + 8, handler.start + 12) !== 'soun') continue;
    const info = child(media, 'minf');
    const table = info && child(info, 'stbl');
    const timing = table && child(table, 'stts');
    if (!timing || timing.end - timing.start < 8) continue;
    const entries = moov.readUInt32BE(timing.start + 4);
    if (timing.start + 8 + entries * 8 !== timing.end) continue;
    // stts is run-length encoded. Give each zero-length sample one audio tick
    // and borrow the same total from a nearby run without changing the box size.
    let debt = 0;
    let donor = 0;
    for (let p = timing.start + 8; p < timing.end; p += 8) {
      const count = moov.readUInt32BE(p);
      const delta = moov.readUInt32BE(p + 4);
      if (!count) continue;
      if (!delta) {
        moov.writeUInt32BE(1, p + 4);
        fixed += count;
        debt += count;
      } else if (count === 1 && delta > 1) {
        donor = p + 4;
        const repay = Math.min(debt, delta - 1);
        moov.writeUInt32BE(delta - repay, donor);
        debt -= repay;
      }
    }
    if (debt && donor && moov.readUInt32BE(donor) > debt) moov.writeUInt32BE(moov.readUInt32BE(donor) - debt, donor);
  }
  return fixed;
}

export async function normalizeClip(path: string) {
  const file = await open(path, 'r+');
  try {
    const header = Buffer.alloc(8);
    const { size } = await file.stat();
    for (let at = 0, n = 0; at + 8 <= size && n < 64; n++) {
      if ((await file.read(header, 0, 8, at)).bytesRead !== 8) return;
      const length = header.readUInt32BE(0);
      if (length < 8 || at + length > size) return;
      if (header.toString('ascii', 4) === 'moov') {
        if (length > 8 * 1024 * 1024) return;
        const moov = Buffer.alloc(length - 8);
        if ((await file.read(moov, 0, moov.length, at + 8)).bytesRead !== moov.length) return;
        if (normalizeAudioTiming(moov)) {
          const result = await file.write(moov, 0, moov.length, at + 8);
          if (result.bytesWritten !== moov.length) throw new Error('Incomplete clip header write');
        }
        return;
      }
      at += length;
    }
  } finally {
    await file.close();
  }
}
