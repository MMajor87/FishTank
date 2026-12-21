import type { TankConfig } from './config.ts';

export interface GpuSample {
  utilization: number | null;
  encoderLoad: number | null;
  usedMiB: number | null;
  totalMiB: number | null;
  sessions: number | null;
}

export function parseGpu(raw: string): GpuSample | null {
  const fields = raw.trim().split(',');
  if (fields.length !== 5) return null;
  const [utilization, usedMiB, totalMiB, sessions, encoderLoad] = fields.map(field => {
    const n = Number(field.trim());
    return field.trim() && Number.isSafeInteger(n) && n >= 0 ? n : null;
  });
  if ([utilization, usedMiB, totalMiB, sessions, encoderLoad].every(v => v === null)) return null;
  // Some Windows/WSL drivers report zero sessions even while NVENC is busy.
  return { utilization, usedMiB, totalMiB, encoderLoad,
    sessions: sessions === 0 && encoderLoad ? null : sessions };

}

export async function queryGpu(): Promise<GpuSample | null> {
  try {
    const response = await fetch('http://gpu-monitor:9187/sample', { signal: AbortSignal.timeout(1500), redirect: 'error' });
    return response.ok ? parseGpu(await response.text()) : null;
  } catch {
    return null;
  }
}

export function gpuSlots(cfg: TankConfig) {
  return (cfg.adaptive ? 3 : 1) + (cfg.broadcastPipeline ? 1 : 0);
}

export function gpuCapacity(cfg: TankConfig, reserved: number | null, sample: GpuSample | null) {
  const limit = cfg.gpuSessions ?? 0;
  const required = gpuSlots(cfg);
  // Active sessions include FishTank's own encodes. Never add them to reservations twice.
  const available = !limit || (reserved !== null && Math.max(reserved, sample?.sessions ?? 0) + required <= limit);
  return { limit, required, reserved, available, sample, monitoring: !!cfg.gpuMonitor };
}
