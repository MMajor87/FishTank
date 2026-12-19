import type { DB } from './db.ts';
import type { Orchestrator } from './orchestrator.ts';

const minute = 60_000;
const retention = 7 * 24 * 60;

export class ResourceHistory {
  private previous = new Map<string, number>();
  private lastAt = 0;
  private busy = false;
  private db: DB;
  private orch: Pick<Orchestrator, 'stats'>;

  constructor(db: DB, orch: Pick<Orchestrator, 'stats'>) {
    this.db = db;
    this.orch = orch;
  }

  async sample(now = Date.now()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const tanks = this.db.prepare("SELECT id FROM tanks WHERE status='open'").all() as { id: string }[];
      const readings = await Promise.all(tanks.map(({ id }) => this.orch.stats(id).catch(() => null)));
      const next = new Map<string, number>();
      const elapsed = now - this.lastAt;
      let cpu = 0, memory = 0, traffic = 0;
      let complete = true, comparable = true;
      for (const [i, { id }] of tanks.entries()) {
        const stats = readings[i];
        if (!stats) {
          complete = comparable = false;
          continue;
        }
        cpu += stats.cpuPercent / 100;
        memory += stats.memoryMb;
        const bytes = stats.networkBytes;
        const previous = this.previous.get(id);
        if (bytes !== undefined) next.set(id, bytes);
        if (bytes === undefined || previous === undefined || bytes < previous || elapsed <= 0 || elapsed > 2 * minute) {
          comparable = false;
        } else traffic += (bytes - previous) * 8 / elapsed / 1000;
      }
      this.previous = next;
      this.lastAt = now;
      const at = Math.floor(now / minute);
      this.db.prepare(`INSERT OR REPLACE INTO resource_history(minute,cores,memory_mb,mbps,saved_bytes)
        SELECT ?,?,?,?,COALESCE(SUM(size_bytes),0) FROM recordings WHERE status='ready'`)
        .run(at, complete ? cpu : null, complete ? memory : null, comparable ? traffic : null);
      this.db.prepare('DELETE FROM resource_history WHERE minute <= ?').run(at - retention);
    } finally {
      this.busy = false;
    }
  }
}

export function history(db: DB, hours: 1 | 24 | 168, now = Date.now()) {
  const step = hours === 1 ? 1 : hours === 24 ? 10 : 60;
  const end = Math.floor(now / minute);
  const start = end - hours * 60 + 1;
  const samples = db.prepare(`SELECT CAST((minute - ?) / ? AS INTEGER) AS bucket,
    AVG(cores) AS cores, AVG(memory_mb) AS memoryMb, AVG(mbps) AS mbps, AVG(saved_bytes) AS savedBytes
    FROM resource_history WHERE minute BETWEEN ? AND ? GROUP BY bucket ORDER BY bucket`)
    .all(start, step, start, end);
  return { start: start * minute, step: step * minute, samples };
}
