import type { Config } from './config.ts';
import type { DB } from './db.ts';

/** Callers supply a username and a safe label or object ID, never request bodies. */
export function recordActivity(db: DB, actor: string | null, action: string, target = '') {
  const entry = db.prepare('INSERT INTO activity(at,actor,action,target) VALUES (?,?,?,?)')
    .run(Date.now(), actor, action, target);
  db.prepare('DELETE FROM activity WHERE id <= ?').run(Number(entry.lastInsertRowid) - 1000);
}

export function maintenanceEnabled(db: DB) {
  return db.prepare("SELECT value FROM settings WHERE key='maintenance'").get()?.value === '1';
}

/** Only compare operational settings. Credentials, addresses and filesystem paths are excluded. */
export function checkSettings(db: DB, config: Config) {
  const { tanks, recording } = config;
  const current = {
    maxTanks: tanks.maxTanks, maxPerHost: tanks.maxPerHost, screen: tanks.screen,
    idleMinutes: tanks.idleMinutes, maxHours: tanks.maxHours, recordingEnabled: recording.enabled,
    keepDays: recording.keepDays, minFreeGb: recording.minFreeGb, quotaGb: recording.quotaGb,
    pruneOldest: recording.pruneOldest,
  };
  const old = db.prepare("SELECT value FROM settings WHERE key='activityConfig'").get();
  if (old) {
    const previous = JSON.parse(String(old.value));
    for (const [key, value] of Object.entries(current)) {
      if (previous[key] !== value) recordActivity(db, null, 'Configuration changed', `${key} · ${previous[key]} → ${value}`);
    }
  }
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('activityConfig',?)").run(JSON.stringify(current));
}
