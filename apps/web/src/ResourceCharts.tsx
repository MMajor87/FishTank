import { useEffect, useState } from 'react';
import { api, type ResourceHistory } from './api.ts';

const metrics = [
  ['cores', 'Tank CPU', 'cores', 1],
  ['memoryMb', 'Tank memory', 'MiB', 1],
  ['mbps', 'Network in + out', 'Mbps', 1],
  ['savedBytes', 'Saved recordings', 'GiB', 1024 ** 3],
] as const;

function format(n: number | null | undefined, unit: string, divisor: number) {
  if (n == null) return '—';
  const value = n / divisor;
  return (value > 0 && value < 0.01 ? '<0.01' : value.toLocaleString(undefined, { maximumFractionDigits: 2 })) + ' ' + unit;
}

export function ResourceCharts() {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<ResourceHistory | null>(null);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    const load = () => api.resources(hours).then(history => {
      if (active) { setData(history); setError(false); }
    }, () => { if (active) setError(true); });
    void load();
    const timer = setInterval(load, 60_000);
    return () => { active = false; clearInterval(timer); };
  }, [hours]);

  const count = data ? hours * 3600000 / data.step : 0;
  const index = selected ?? data?.samples.at(-1)?.bucket ?? 0;
  const current = data?.samples.find(s => s.bucket === index);
  const time = (i: number) => data ? new Date(data.start + data.step * i).toLocaleString(undefined, {
    ...(hours > 1 ? { month: 'short', day: 'numeric' } as const : {}),
    hour: 'numeric', minute: '2-digit',
  }) : '';
  return (
    <section className="card resources">
      <div className="card-head">
        <h2>Resource history</h2>
        <select aria-label="History range" value={hours} onChange={e => {
          setSelected(null); setData(null); setError(false); setHours(Number(e.target.value));
        }}>
          <option value={1}>Last hour</option>
          <option value={24}>Last 24 hours</option>
          <option value={168}>Last 7 days</option>
        </select>
      </div>
      {error && <p className="error">Could not refresh resource history.</p>}
      {!data ? !error && <p>Loading…</p> : !data.samples.length ? <p>No samples in this range yet.</p> : <>
        <p className="small muted">{data.step / 60000}-minute averages across open Tanks. Storage includes saved clips. Tap a chart or move the slider to inspect an interval. Gaps indicate missing readings.</p>
        <div className="resource-grid">
          {metrics.map(([key, label, unit, divisor]) => {
            const values = data.samples.flatMap(s => s[key] == null ? [] : [s[key]]);
            const peak = values.length ? Math.max(...values) : null;
            return <div key={key} className="metric">
              <h3>{label}</h3>
              <div className="metric-values">
                <strong>{format(current?.[key], unit, divisor)}</strong>
                <small>Peak {format(peak, unit, divisor)}</small>
              </div>
              <svg viewBox={`0 0 ${count} 64`} preserveAspectRatio="none" aria-hidden="true"
                onPointerDown={event => {
                  const r = event.currentTarget.getBoundingClientRect();
                  setSelected(Math.max(0, Math.min(count - 1, Math.floor((event.clientX - r.left) / r.width * count))));
                }}>
                {data.samples.map(s => {
                  const v = s[key];
                  if (v == null) return null;
                  const h = Math.max(1, 61 * v / (peak || 1));
                  return <rect key={s.bucket} x={s.bucket} y={64 - h} width=".9" height={h} fill="currentColor" />;
                })}
                <path d={`M${index + 0.5} 0v64`} stroke="var(--text)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              </svg>
            </div>;
          })}
        </div>
        <input type="range" aria-label="Inspect resource history" aria-valuetext={time(index)} min={0} max={count - 1}
          value={index} onChange={e => setSelected(Number(e.target.value))} />
        <div className="history-time small">
          <span>{time(0)}</span>
          <output aria-live="polite">{time(index)}{data.step > 60000 && ` – ${new Date(data.start + data.step * (index + 1) - 60000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`}{!current && ' · No data'}</output>
          <button className="link" onClick={() => setSelected(null)}>Latest</button>
        </div>
      </>}
    </section>
  );
}
