import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { DB } from './db.ts';

const NAME = /^fishtank-\d{8}-\d{6}\.sqlite$/;
const DAY = 24 * 60 * 60 * 1000;

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listBackups(dir: string): Array<{ path: string; mtime: number }> {
  try {
    return readdirSync(dir)
      .filter((f) => NAME.test(f))
      .map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

/** Exercise a restore without touching the running database or its WAL. */
export function verifyBackup(path: string, scratch: string): void {
  copyFileSync(path, scratch);
  const restored = new DatabaseSync(scratch, { readOnly: true });
  try {
    if (restored.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
        restored.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('Backup integrity check failed');
    }
    restored.prepare('SELECT id FROM users LIMIT 1').get();
  } finally {
    restored.close();
  }
}

/** Writes a consistent copy of the live database (VACUUM INTO) and keeps the newest `keep`. */
export function backupDatabase(db: DB, dir: string, keep: number): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `fishtank-${stamp()}.sqlite`);
  const work = mkdtempSync(join(dir, '.verify-'));
  try {
    const pending = join(work, 'snapshot.sqlite');
    db.exec(`VACUUM INTO '${pending.replace(/'/g, "''")}'`);
    verifyBackup(pending, join(work, 'restore.sqlite'));
    renameSync(pending, path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const old of listBackups(dir).slice(keep)) unlinkSync(old.path);
  return path;
}

/** Backs up now if the newest backup is a day old (or missing), then checks hourly. */
export function scheduleBackups(db: DB, dir: string, keep: number, log: FastifyBaseLogger): NodeJS.Timeout {
  const tick = () => {
    const newest = listBackups(dir)[0];
    if (newest && Date.now() - newest.mtime < DAY) return;
    try {
      log.info({ path: backupDatabase(db, dir, keep) }, 'database backup written');
    } catch (err) {
      log.error({ err }, 'database backup failed');
    }
  };
  tick();
  const t = setInterval(tick, 60 * 60 * 1000);
  t.unref();
  return t;
}
