import { useState } from 'react';
import { api, ApiError, type TankDetail } from './api.ts';

export function RoomActivities({ detail, me, refresh }: { detail: TankDetail; me: string; refresh: () => void }) {
  const { poll, readyCheck: check, tank } = detail;
  const manage = detail.role === 'host' || detail.coHost;
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!manage && !poll && !check) return null;
  const viewers = (detail.members ?? []).filter(m => m.watching);
  const votes = poll?.counts.reduce((a, b) => a + b, 0) ?? 0;
  const ready = viewers.filter(m => check?.answers[m.id]).length;

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not send your response. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="activities" className="card activities">
      {manage && <div className="activity-actions">
        {(!poll || poll.closed) && !editing && (
          <button className="small-btn" onClick={() => setEditing(true)}>New poll</button>
        )}
        {!check && <button className="small-btn" disabled={busy}
          onClick={() => act(() => api.manageRound(tank.id, { kind: 'ready' }))}>Start ready check</button>}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      {manage && editing && (!poll || poll.closed) && (
        <form onSubmit={e => {
          e.preventDefault();
          void act(async () => {
            await api.manageRound(tank.id, { kind: 'poll', question, options });
            setQuestion('');
            setOptions(['', '']);
            setEditing(false);
          });
        }}>
          <label>Poll question
            <input value={question} onChange={e => setQuestion(e.target.value)} required maxLength={160}
              placeholder="What should we watch?" />
          </label>
          {options.map((value, i) => (
            <div className="poll-input" key={i}>
              <input aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} required maxLength={80}
                value={value} onChange={e => setOptions(options.map((v, j) => i === j ? e.target.value : v))} />
              {options.length > 2 && <button type="button" className="small-btn" aria-label={`Remove option ${i + 1}`}
                onClick={() => setOptions(options.filter((_, j) => i !== j))}>-</button>}
            </div>
          ))}
          {options.length < 6 && <button type="button" className="link small"
            onClick={() => setOptions([...options, ''])}>+ Add option</button>}
          <div className="activity-actions">
            <button className="primary small-btn" disabled={busy}>Start poll</button>
            <button type="button" className="small-btn" onClick={() => { setEditing(false); setError(''); }}>Cancel</button>
          </div>
        </form>
      )}
      {check && <section>
        <h3>Ready check</h3>
        <p role="status">{ready} of {viewers.length} ready{ready > 0 && ready === viewers.length ? ' - everyone is ready!' : ''}</p>
        <div className="activity-actions">
          {[true, false].map(value => (
            <button key={String(value)} className="small-btn" disabled={busy} aria-pressed={check.answers[me] === value}
              onClick={() => act(() => api.respondToRound(tank.id, check.id, value))}>{value ? "I'm ready" : 'Not yet'}</button>
          ))}
        </div>
        <ul className="ready-list small">
          {viewers.map(m => <li key={m.id}><span>{m.displayName}</span>
            <span>{check.answers[m.id] === undefined ? 'Waiting' : check.answers[m.id] ? 'Ready' : 'Not yet'}</span>
          </li>)}
        </ul>
        {manage && <button className="link small" disabled={busy}
          onClick={() => act(() => api.manageRound(tank.id, { kind: 'ready', endId: check.id }))}>End ready check</button>}
      </section>}
      {poll && <section>
        <h3>{poll.closed ? 'Poll results' : 'Live poll'}</h3>
        <p>{poll.question}</p>
        {poll.options.map((option, i) => (
          <button key={i} className="poll-choice" disabled={busy || poll.closed} aria-pressed={poll.choice === i}
            onClick={() => act(() => api.respondToRound(tank.id, poll.id, i))}>
            <span>{option}</span><strong>{poll.counts[i]}</strong>
          </button>
        ))}
        <div className="activity-actions">
          <span className="muted small" role="status">{votes} {votes === 1 ? 'vote' : 'votes'}</span>
          {manage && !poll.closed && <button className="link small" disabled={busy}
            onClick={() => act(() => api.manageRound(tank.id, { kind: 'poll', endId: poll.id }))}>Close poll</button>}
        </div>
      </section>}
    </section>
  );
}
