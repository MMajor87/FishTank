import { useEffect, useState } from 'react';
import { api, ApiError, type PartyDraft, type PartyList, type PartySettings, type Relations } from './api.ts';
import { Link, navigate } from './router.tsx';
import { useRealtimeEvent } from './realtime.ts';

function localTime(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function toggle<T>(list: T[], item: T) {
  return list.includes(item) ? list.filter(i => i !== item) : [...list, item];
}
type Props = { presets: PartySettings[]; maintenance: boolean; onChange: () => void };

export function Parties({ presets, maintenance, onChange }: Props) {
  const [data, setData] = useState<PartyList | null>(null);
  const [relations, setRelations] = useState<Relations | null>(null);
  const friends = relations?.friends ?? [];
  const loadFriends = () => api.relations().then(r => {
    setRelations(r);
    setInvitees(ids => ids.filter(id => r.friends.some(f => f.id === id)));
  }, () => setError('Could not load friends.'));
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState('');
  const [newTime, setNewTime] = useState('');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [preset, setPreset] = useState('');
  const [start, setStart] = useState('');
  const [duration, setDuration] = useState(120);
  const [weeks, setWeeks] = useState(1);
  const [auto, setAuto] = useState(true);
  const [early, setEarly] = useState(0);
  const [invitees, setInvitees] = useState<string[]>([]);
  const [reminders, setReminders] = useState([60, 15]);
  const [discord, setDiscord] = useState(false);
  const [access, setAccess] = useState<PartyDraft['access']>('private');
  const [ping, setPing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => { api.parties().then(setData, () => setError('Could not load upcoming parties.')); };
  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, []);
  useRealtimeEvent(e => {
    if (editing && (e.type === 'friends.changed' || e.type === 'connected')) void loadFriends();
    if (e.type === 'party.changed' || e.type === 'connected' || e.type === 'friends.changed') {
      load();
      if (e.type === 'party.changed') onChange();
    }
  });
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await fn(); load(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not update the party.'); }
    finally { setBusy(false); }
  }
  const selected = presets.find(p => p.name === preset);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <div className="parties group">
    <div className="card-head">
      <h2>Watch parties</h2>
      <button type="button" disabled={!data || busy} aria-expanded={editing} onClick={() => {
        if (!editing && data) {
          setDuration(Math.min(120, data.maxMinutes));
          setStart(localTime(Date.now() + 3600000));
          void loadFriends();
        }
        setEditing(!editing);
      }}>{editing ? 'Close form' : 'Schedule party'}</button>
    </div>
    {editing && data && <form className="party-form stack" onSubmit={e => {
      e.preventDefault();
      const dates = Array.from({ length: weeks }, (_, week) => {
        const date = new Date(start);
        return date.setDate(date.getDate() + 7 * week);
      });
      if (discord && !confirm(`Send ${weeks} announcement(s) and the selected reminders to Discord?${access === 'guests' ? ' Anyone with the live link can join.' : access === 'members' ? ' Any signed-in member with the live link can join.' : ''}`)) return;
      void act(async () => {
        await api.schedule({ name, dates, duration, note, auto, early: auto ? early : 0, friends: invitees, reminders, discord,
          access: discord ? access : 'private', ping: discord && ping, friendsCanJoin: selected?.friendsCanJoin ?? false,
          startUrl: selected?.startUrl || undefined, screen: selected?.screen || undefined });
        setEditing(false); setDiscord(false); setPing(false); setAccess('private'); setInvitees([]);
        setWeeks(1); setName(''); setNote(''); setPreset('');
      });
    }}>
      <label>Party name<input required maxLength={40} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>Invitation message<input maxLength={300} value={note} onChange={e => setNote(e.target.value)} /></label>
      <label>Starts · {zone}<input type="datetime-local" required value={start} onChange={e => setStart(e.target.value)} /></label>
      <div className="party-fields">
        <label>Duration in minutes<input type="number" min={5} max={data.maxMinutes} required value={duration || ''}
          onChange={e => setDuration(Number(e.target.value))} /></label>
        <label>Repeat<select value={weeks} onChange={e => setWeeks(Number(e.target.value))}>
          {Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>{i ? `Weekly · ${i + 1} dates` : 'Once'}</option>)}
        </select></label>
      </div>
      <label>Tank preset<select value={preset} onChange={e => setPreset(e.target.value)}>
        <option value="">Default · invite only</option>
        {presets.map(p => <option key={p.name}>{p.name}</option>)}
      </select></label>
      {selected && <small>Settings and starting URL are copied to the server. Friend drop-in is {selected.friendsCanJoin ? 'on' : 'off'}.</small>}
      <label className="row"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />Open the Tank automatically</label>
      {auto && <label>Open Tank<select value={early} onChange={e => setEarly(Number(e.target.value))}>
        <option value="0">At the start</option>
        <option value="5">5 minutes early</option>
        <option value="10">10 minutes early</option>
      </select></label>}
      <small className="muted">The Tank closes at the scheduled end or earlier under normal idle and lifetime limits. You can open it up to 15 minutes early.</small>
      {friends.length > 0 && <fieldset><legend>Invite friends</legend>
        {relations?.groups.map(g => <button type="button" className="small-btn group-invite" key={g.id}
          disabled={g.members.every(id => invitees.includes(id))}
          onClick={() => {
            const ids = [...new Set([...invitees, ...g.members])];
            if (ids.length > 50) return setError('Select up to 50 friends per party.');
            setError('');
            setInvitees(ids);
          }}>Add {g.name} ({g.members.length})</button>)}
        {friends.map(f => <label key={f.id} className="row"><input type="checkbox" checked={invitees.includes(f.id)} disabled={invitees.length >= 50 && !invitees.includes(f.id)}
          onChange={() => setInvitees(toggle(invitees, f.id))} />{f.displayName} (@{f.username})</label>)}
      </fieldset>}
      <fieldset><legend>Remind me and invited friends</legend>
        <div className="party-fields">{[1440, 60, 30, 15].map(m => <label className="row" key={m}>
          <input type="checkbox" checked={reminders.includes(m)} onChange={() => setReminders(toggle(reminders, m))} />
          {m === 1440 ? '1 day' : m === 60 ? '1 hour' : m + ' minutes'}
        </label>)}</div>
        <small className="muted">Reminders appear in FishTank while connected and in Discord if enabled below.</small>
      </fieldset>
      {data.canPost && <fieldset><legend>Discord</legend>
        <label className="row"><input type="checkbox" checked={discord} onChange={e => setDiscord(e.target.checked)} />Announce in Discord and post reminders</label>
        {discord && <>
          <label>When the Tank opens
            <select value={access} onChange={e => setAccess(e.target.value as PartyDraft['access'])}>
              <option value="private">Link to FishTank only</option>
              <option value="members">Invite signed-in members</option>
              <option value="guests">Invite members and guests</option>
            </select>
          </label>
          <small>{access === 'private' ? 'Members still need Tank access.' : 'The live invite can be forwarded. Up to 20 uses, no screenshot preview.'}</small>
          {data.canPing && <label className="row"><input type="checkbox" checked={ping} onChange={e => setPing(e.target.checked)} />Mention the configured role on new posts</label>}
        </>}
      </fieldset>}
      <button className="primary" disabled={busy}>Save schedule</button>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
    {!editing && data?.parties.length === 0 && <p className="muted small">No upcoming parties.</p>}
    {data?.parties.map(p => <article className="party" key={p.id}>
      <strong>{p.name}</strong> · @{p.host} <span className="badge">{p.status}</span>
      <p>{new Date(p.starts).toLocaleString()} – {new Date(p.ends).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
      {p.note && <p>{p.note}</p>}
      <p className="small muted">{p.auto ? (p.early ? `Opens ${p.early} minutes early` : 'Automatic start') : 'Host opens the Tank'}{p.discord && (p.access === 'guests' ? ' · Discord guest link' : p.access === 'members' ? ' · Discord member link' : ' · Discord announcement')}</p>
      {p.issue && <p className="error">{p.issue}</p>}
      {p.tank && <Link to={'/t/' + p.tank}>Enter Tank</Link>}
      {p.mine && p.status === 'scheduled' && <div className="party-actions">
        {!maintenance && Date.now() >= p.starts - 900000 && <button disabled={busy} onClick={() => act(async () => {
          const result = await api.openParty(p.id);
          navigate('/t/' + result.tankId);
        })}>Open now</button>}
        {moving === p.id ? <>
          <input type="datetime-local" aria-label="New start time" value={newTime} onChange={e => setNewTime(e.target.value)} />
          <button disabled={busy || !newTime} onClick={() => act(async () => {
            await api.moveParty(p.id, new Date(newTime).getTime()); setMoving('');
          })}>Save time</button>
          <button onClick={() => setMoving('')}>Back</button>
        </> : <button disabled={busy} onClick={() => { setMoving(p.id); setNewTime(localTime(p.starts)); }}>Reschedule</button>}
        <button className="link danger" disabled={busy} onClick={() => {
          if (confirm(`Cancel “${p.name}” on ${new Date(p.starts).toLocaleString()}?`)) void act(() => api.cancelParty(p.id));
        }}>Cancel party</button>
      </div>}
    </article>)}
  </div>;
}
