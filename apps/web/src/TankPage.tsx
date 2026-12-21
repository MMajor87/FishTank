import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type Recording, type Relations, type TankCode, type TankDetail, type TankMember, type TankRecording } from './api.ts';
import { RecBadge, TimerPicker, clock, span, stopAtFor, timeOfDay, useNow, type TimerChoice } from './recording.tsx';
import { sendRealtime, useRealtimeEvent } from './realtime.ts';
import { Link, navigate } from './router.tsx';
import { Avatar } from './Avatar.tsx';
import { useViewerRecovery } from './useViewerRecovery.ts';
import { RoomActivities } from './RoomActivities.tsx';
import { SideCard } from './SideCard.tsx';

const REASONS: Record<string, string> = {
  'drained by host': 'The host drained this Tank.',
  idle: 'This Tank was drained because nobody was watching.',
  'time limit': 'This Tank reached its time limit.',
  'failed to start': "This Tank couldn't start. Try creating it again.",
  'closed by an admin': 'An admin closed this Tank.',
};

export function TankPage({ id, me, asGuest = false }: { id: string; me: string; asGuest?: boolean }) {
  const [detail, setDetail] = useState<TankDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [theater, setTheater] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('ft.tankPanel') === 'collapsed';
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem('ft.tankPanel', c ? 'open' : 'collapsed');
      } catch {
        /* storage unavailable: just don't remember */
      }
      return !c;
    });
  // Keep the same iframe across updates except when a handoff requires a new Neko session.
  const [src, setSrc] = useState<string | null>(null);
  const sessionRole = useRef<TankDetail['role']>(undefined);

  const load = () =>
    api.tank(id).then(
      (d) => {
        setDetail(d);
        if (d.embedUrl && sessionRole.current !== d.role) {
          sessionRole.current = d.role;
          setSrc(d.embedUrl);
        }
      },
      (e) => e instanceof ApiError && e.status === 404 && setNotFound(true),
    );

  useEffect(() => {
    load();
  }, [id]);

  // Your friends and requests: drives the members' right-click menu and the invite list.
  const [rel, setRel] = useState<Relations | null>(null);
  const loadRelations = () => (asGuest ? Promise.resolve() : api.relations().then(setRel, () => {}));
  useEffect(() => {
    loadRelations();
  }, []);

  const status = detail?.tank.status;
  const viewer = useViewerRecovery(id, status === 'open' && !removed && !notFound ? src : null, (d) => {
    setDetail(d);
    sessionRole.current = d.role;
    setSrc(d.embedUrl ?? null);
  }, () => setNotFound(true));

  useEffect(() => {
    if (!theater || !src) return;
    const origin = new URL(src, location.href).origin;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) setTheater(false);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin === origin && event.source === viewer.frame.current?.contentWindow &&
          event.data === 'fishtank:exit-theater') setTheater(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('message', onMessage);
    };
  }, [theater, src, viewer.frame]);

  // Tell the server this tab is watching (drives idle detection and "watching" badges).
  useEffect(() => {
    if (status !== 'open') return;
    sendRealtime({ type: 'tank.join', tankId: id });
    return () => sendRealtime({ type: 'tank.leave' });
  }, [id, status]);

  useRealtimeEvent((e) => {
    if (e.type === 'connected' && status === 'open') {
      sendRealtime({ type: 'tank.join', tankId: id });
      load();
    }
    if (e.type === 'tank.updated' && e.tankId === id && e.reconnect) sessionRole.current = undefined;
    if ((e.type === 'tank.updated' || e.type === 'tank.closed' || e.type === 'tank.round' || e.type === 'tank.recording') && e.tankId === id) load();
    if (e.type === 'tank.removed' && e.tankId === id) setRemoved(true);
    if (e.type === 'friends.changed') loadRelations();
  });

  if (removed)
    return (
      <main className="page">
        <section className="card">
          <h2>You were removed from this Tank</h2>
          <p className="muted">Ask the host for a new invite if that was a mistake.</p>
          <Link to="/">← Back home</Link>
        </section>
      </main>
    );
  if (notFound)
    return (
      <main className="page">
        <section className="card">
          <h2>Tank not found</h2>
          <p className="muted">It may have been drained, or you haven't been invited.</p>
          <Link to="/">← Back home</Link>
        </section>
      </main>
    );
  if (!detail) return <div className="center muted">Finding the Tank…</div>;

  if (status === 'closed')
    return (
      <main className="page">
        <section className="card">
          <h2>{detail.tank.name}</h2>
          <p>{REASONS[detail.tank.closeReason ?? ''] ?? 'This Tank has been drained.'}</p>
          <p className="muted small">Everything that happened in its browser, including logins, was wiped.</p>
          <Link to="/">← Back home</Link>
        </section>
      </main>
    );

  const isHost = detail.role === 'host';
  const watchingCount = (detail.members ?? []).filter((m) => m.watching).length;
  const rec = detail.recording ?? null;
  const prompt = detail.readyCheck && detail.readyCheck.answers[me] === undefined ? 'Ready check'
    : detail.poll && !detail.poll.closed && detail.poll.choice === null ? 'Vote in poll' : null;

  return (
    <div className={`tank-layout${collapsed ? ' collapsed' : ''}${theater ? ' theater' : ''}`}>
      <div className="tank-stage">
        {prompt && (collapsed || theater) && (
          <button className="round-prompt small-btn" onClick={() => {
            setTheater(false);
            setCollapsed(false);
            requestAnimationFrame(() => document.getElementById('activities')?.scrollIntoView({ block: 'nearest' }));
          }}>{prompt}</button>
        )}
        {rec?.active && (
          <div className="stage-rec">
            <RecBadge startedAt={rec.active.startedAt} stopAt={rec.active.stopAt} />
          </div>
        )}
        {status === 'open' && src ? (
          <>
            {viewer.notice && <div className="viewer-recovery" role="status">
              {viewer.notice}
              <button className="small-btn" onClick={viewer.retry}>Retry now</button>
            </div>}
            <iframe
              key={src}
              ref={viewer.frame}
              className="tank-frame"
              src={src}
              title={`Tank: ${detail.tank.name}`}
              allow="autoplay; fullscreen; picture-in-picture; clipboard-read; clipboard-write"
              referrerPolicy="no-referrer"
            />
          </>
        ) : (
          <div className="tank-filling">
            <div className="bubbles" aria-hidden>
              🫧
            </div>
            <p>Filling the tank…</p>
            <p className="muted small">Starting a fresh browser just for this room. This takes a few seconds.</p>
          </div>
        )}
      </div>

      <div className="tank-rail">
        <button
          className="rail-toggle"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls="tank-side"
          title={collapsed ? 'Show room panel' : 'Hide room panel'}
        >
          <span aria-hidden>{collapsed ? '‹' : '›'}</span>
          <span className="sr-only rail-label">{collapsed ? 'Show room panel' : 'Hide room panel'}</span>
        </button>
        <button
          type="button"
          className="theater-toggle"
          aria-pressed={theater}
          title={theater ? 'Exit theater mode (Esc)' : 'Theater mode'}
          onClick={() => setTheater(value => !value)}
        >
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d={theater ? 'M2 7h5V2m6 0v5h5M2 13h5v5m6 0v-5h5' : 'M7 3H2v5m16 0V3h-5M2 12v5h5m6 0h5v-5'} />
          </svg>
          <span>{theater ? 'Exit theater mode' : 'Theater mode'}</span>
        </button>
        {collapsed && rec?.active && <span className="rec-dot rail-rec" title="Being recorded" />}
        {collapsed && (
          <span className="rail-count" title={`${watchingCount} watching`}>
            <span className="dot on" aria-hidden />
            {watchingCount}
          </span>
        )}
      </div>

      <aside className="tank-side" id="tank-side" hidden={collapsed || theater}>
        {status === 'open' && <RoomActivities detail={detail} me={me} refresh={load} />}
        <SideCard
          id="room"
          title={detail.tank.name}
          aside={
            <Link to="/" className="small">
              Home
            </Link>
          }
        >
          <p className="muted small">
            {isHost
              ? "You are the host. Open More tools in the viewer to hand over browser control or unlock it for members. Temporary guests can only watch."
              : asGuest
                ? "You're watching as a guest, so you can't control the browser. Your guest pass ends when you close this page or the Tank is drained."
                : 'The host controls the browser. Ask them to hand you control.'}{' '}
            Logins inside this browser are visible to everyone in the room and are wiped when it's drained.
          </p>
          {detail.coHost && <p className="small">You are a co-host. You can invite your friends and remove viewers other than the host and co-hosts.</p>}
          <Members detail={detail} me={me} tankId={id} isHost={isHost} rel={rel} onChange={load} onFriendsChange={loadRelations} />
        </SideCard>

        {rec && (rec.active || rec.canRecord) && <RecordingCard tankId={id} rec={rec} friends={rel?.friends ?? []} onChange={load} />}

        {rec?.canShare && <WatchTogetherCard tankId={id} rec={rec} guests={(detail.members ?? []).filter((m) => m.isGuest).length} />}

        {(isHost || detail.coHost) && <InvitePanel key={detail.role} tankId={id} detail={detail} rel={rel} onInvited={load} />}

        <div className="card">
          {isHost ? (
            <>
              <button
                className="danger-btn"
                onClick={async () => {
                  if (!confirm('Drain this Tank? The browser and everything in it (logins, history) is destroyed for everyone.')) return;
                  await api.drainTank(id).catch(() => {});
                  load();
                }}
              >
                Drain the Tank
              </button>
              <p className="muted small">Closes automatically after {detail.tank.idleMinutes} minutes with nobody watching.</p>
            </>
          ) : (
            <button
              onClick={async () => {
                if (!confirm(asGuest ? 'Leave? Your guest pass ends and you would need a new link to come back.' : 'Leave this Tank? You may need a new invite to come back.')) return;
                await api.leaveTank(id).catch(() => {});
                if (!asGuest) navigate('/');
              }}
            >
              Leave Tank
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

/**
 * Recording (admins): start with an optional timer, change the timer, stop. Everyone else in the
 * Tank sees that it's being recorded, by whom and until when.
 */
function RecordingCard({ tankId, rec, friends, onChange }: { tankId: string; rec: TankRecording; friends: Relations['friends']; onChange: () => void }) {
  const [audience, setAudience] = useState('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [choice, setChoice] = useState<TimerChoice>('none');
  const [at, setAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [clipping, setClipping] = useState(false);
  const [clipNote, setClipNote] = useState('');
  const active = rec.active;
  const clip = async () => {
    setClipping(true);
    setClipNote('');
    setError('');
    try {
      const r = await api.clip(tankId);
      setClipNote(`Saved a ${Math.round(r.clip.durationMs / 1000)}-second clip. It's under Recordings.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the clip');
    } finally {
      setClipping(false);
    }
  };
  const now = useNow(!!active?.stopAt, 15_000);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      setEditing(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
      onChange();
    }
  };
  /** The picked stop time, checked against the longest a recording may run. */
  const picked = (startedAt: number) => {
    const t = Date.now();
    const r = stopAtFor(choice, at, t, startedAt + rec.maxHours * 3_600_000);
    if ('error' in r) {
      setError(r.error);
      return undefined;
    }
    return r.stopAt;
  };

  if (!active) {
    return (
      <SideCard id="record" title="Record">
        {!rec.supported ? (
          <p className="muted small">This Tank was opened before recording was turned on. Drain it and open a new one to record.</p>
        ) : (
          <>
            <p className="muted small">
              Everyone sees the recording notice. Recordings and clips are kept for up to {rec.keepDays} days.
            </p>
            <label>Who can replay this?
              <select value={audience} onChange={e => setAudience(e.target.value)}>
                <option value="all">All accounts and shared Tanks</option>
                <option value="participants">Accounts here at the start</option>
                <option value="friends">Me and selected friends</option>
              </select>
            </label>
            {audience === 'friends' && <div className="stack">
              {!friends.length && <small>Add a friend first.</small>}
              {friends.map(f => <label className="row" key={f.id}>
                <input type="checkbox" checked={selected.includes(f.id)}
                  onChange={e => setSelected(e.target.checked ? [...selected, f.id] : selected.filter(id => id !== f.id))} />
                {f.displayName} (@{f.username})
              </label>)}
            </div>}
            {audience !== 'all' && <p className="small muted">The audience is fixed when recording starts. Clips use the same audience. Shared playback is disabled.</p>}
            <TimerPicker choice={choice} at={at} onChoice={setChoice} onAt={setAt} />
            <button
              className="rec-btn"
              disabled={busy || (audience === 'friends' && !selected.length)}
              onClick={() => {
                const stopAt = picked(Date.now());
                if (stopAt !== undefined) void run(() => api.startRecording(tankId, stopAt, audience === 'friends' ? selected : audience));
              }}
            >
              <span className="rec-dot" aria-hidden /> {busy ? 'Starting…' : 'Record'}
            </button>
          </>
        )}
        {error && <p className="error">{error}</p>}
      </SideCard>
    );
  }

  return (
    <SideCard id="record" title="Recording" className="rec-card" aside={<RecBadge startedAt={active.startedAt} compact />}>
      <p className="muted small">
        Started by {active.startedBy}.{' '}
        {active.stopAt ? (
          <>
            Stops at <strong>{timeOfDay(active.stopAt)}</strong> ({active.stopAt > now ? `in ${span(active.stopAt - now)}` : 'now'}).
          </>
        ) : (
          <>No timer: it runs until someone stops it or the Tank closes.</>
        )}
      </p>
      {rec.canClip && (
        <>
          <button className="clip-btn" disabled={clipping} onClick={clip} title={`Save the last ${rec.clipSeconds} seconds as its own clip`}>
            ✂ {clipping ? 'Saving clip…' : `Clip the last ${rec.clipSeconds === 60 ? 'minute' : `${rec.clipSeconds} seconds`}`}
          </button>
          {clipNote && (
            <p className="muted small">
              {clipNote} <Link to="/recordings">Open Recordings</Link>
            </p>
          )}
        </>
      )}
      {rec.canRecord && (
        <>
          {editing ? (
            <div className="stack">
              <TimerPicker choice={choice} at={at} onChoice={setChoice} onAt={setAt} label="New timer" />
              <div className="row">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    const stopAt = picked(active.startedAt);
                    if (stopAt !== undefined) void run(() => api.setRecordingTimer(tankId, stopAt));
                  }}
                >
                  Save timer
                </button>
                <button disabled={busy} onClick={() => (setEditing(false), setError(''))}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button className="link small" onClick={() => setEditing(true)}>
              {active.stopAt ? 'Change timer' : 'Set a timer'}
            </button>
          )}
          <button
            className="danger-btn"
            disabled={busy}
            onClick={() => {
              if (confirm('Stop recording? The recording is saved and appears under Recordings.')) void run(() => api.stopRecording(tankId));
            }}
          >
            ■ Stop recording
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </SideCard>
  );
}

/**
 * Watch together: unrestricted finished recordings appear on the Tank's Recordings page,
 * so whoever has control can play one on the Tank's screen for everyone here, guests included.
 * "Open in Tank" sends one there from this panel, and it opens by itself if that page is open.
 */
function WatchTogetherCard({ tankId, rec, guests }: { tankId: string; rec: TankRecording; guests: number }) {
  const [all, setAll] = useState<Recording[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const loadAll = () => {
    api.recordings().then(
      (r) => setAll(r.recordings.filter((x) => x.status === 'ready' && !x.restricted)),
      () => setAll([]),
    );
  };
  useEffect(loadAll, []);
  useRealtimeEvent((e) => {
    if (e.type === 'recordings.changed') loadAll();
  });
  const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

  const open = async () => {
    if (!pick) return;
    if (guests > 0 && !confirm(`${guests === 1 ? 'A guest is' : `${guests} guests are`} in this Tank and will see the recording too. Open it?`)) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      await api.shareRecording(tankId, pick);
      setNote("Sent. It opens by itself if the Tank's Recordings page is open; otherwise click Recordings in the Tank's browser.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SideCard id="watch" title="Watch together">
      <p className="muted small">
        Unrestricted recordings can be played for everyone here{guests > 0 ? ', guests included' : ''}. In the Tank's browser,
        click <strong>Recordings</strong> on the bookmarks bar (or go to <code>{rec.tankUrl}</code>) and pick one.
      </p>
      {all === null ? (
        <p className="muted small">Loading recordings…</p>
      ) : all.length === 0 ? (
        <p className="muted small">No finished recordings yet.</p>
      ) : (
        <div className="row timer-row">
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Recording to open in the Tank">
            <option value="">Pick a recording…</option>
            {all.map((r) => (
              <option key={r.id} value={r.id}>
                {r.tankName} · {when(r.startedAt)} · {clock(r.durationMs ?? 0)}
              </option>
            ))}
          </select>
          <button className="primary" disabled={busy || !pick} onClick={open} title="Opens it on the Tank's screen right away">
            ▶ Open in Tank
          </button>
        </div>
      )}
      {note && <p className="muted small">{note}</p>}
      {error && <p className="error">{error}</p>}
    </SideCard>
  );
}

type Relation = 'friend' | 'sent' | 'received' | 'blocked' | 'none';

function relationTo(rel: Relations | null, userId: string): Relation {
  if (!rel) return 'none';
  if (rel.friends.some((f) => f.id === userId)) return 'friend';
  if (rel.outgoing.some((f) => f.id === userId)) return 'sent';
  if (rel.incoming.some((f) => f.id === userId)) return 'received';
  if (rel.blocked.some((f) => f.id === userId)) return 'blocked';
  return 'none';
}

function Members({
  detail,
  me,
  tankId,
  isHost,
  rel,
  onChange,
  onFriendsChange,
}: {
  detail: TankDetail;
  me: string;
  tankId: string;
  isHost: boolean;
  rel: Relations | null;
  onChange: () => void;
  onFriendsChange: () => void;
}) {
  const members = detail.members ?? [];
  const [menu, setMenu] = useState<{ member: TankMember; x: number; y: number } | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const canBefriend = rel !== null && members.some((m) => m.id !== me && !m.isGuest && relationTo(rel, m.id) === 'none');

  const openMenu = (e: React.MouseEvent<HTMLLIElement>, member: TankMember) => {
    if (member.id === me || member.isGuest || rel === null) return; // own row, guests, and guest viewers keep the browser's menu
    e.preventDefault();
    // The keyboard menu key reports (0,0): anchor to the row instead.
    const r = e.currentTarget.getBoundingClientRect();
    const fromKeyboard = e.clientX === 0 && e.clientY === 0;
    setMenu({ member, x: fromKeyboard ? r.left + 24 : e.clientX, y: fromKeyboard ? r.bottom : e.clientY });
  };

  const befriend = async (m: TankMember, relation: Relation) => {
    setMenu(null);
    try {
      if (relation === 'received') {
        await api.acceptFriend(m.id);
        setNote({ text: `You and ${m.displayName} are now friends.` });
      } else {
        const r = await api.sendFriendRequest(m.username);
        setNote({ text: r.status === 'accepted' ? `You and ${m.displayName} are now friends.` : `Friend request sent to ${m.displayName}.` });
      }
    } catch (e) {
      setNote({ text: e instanceof ApiError ? e.message : 'Could not send the friend request', error: true });
    }
    onFriendsChange();
  };

  return (
    <div className="group">
      <h3>In this Tank ({members.length})</h3>
      {canBefriend && <p className="muted small desktop-hint">Right-click someone to add them as a friend.</p>}
      <ul className="people">
        {members.map((m) => (
          <li key={m.id} onContextMenu={(e) => openMenu(e, m)} tabIndex={m.id === me || m.isGuest || rel === null ? undefined : 0}>
            <span className={`dot ${m.watching ? 'on' : ''}`} title={m.watching ? 'Watching' : 'Not watching'} />
            <Avatar name={m.displayName} url={m.avatarUrl} seed={m.id} />
            <span className="person" title={m.displayName}>
              {m.displayName}
              {m.id === me && <span className="muted small"> (you)</span>}
            </span>
            {m.coHost && <span className="badge">co-host</span>}
            {m.role === 'host' && <span className="badge">host</span>}
            {m.isGuest && <span className="badge" title="No account: watch only, removed when they leave">guest</span>}
            {m.id !== me && !m.isGuest && rel && ['none', 'received'].includes(relationTo(rel, m.id)) && (
              <button className="small-btn touch-friend" onClick={() => befriend(m, relationTo(rel, m.id))}>
                {relationTo(rel, m.id) === 'received' ? 'Accept friend request' : 'Add friend'}
              </button>
            )}
            {isHost && !m.isGuest && m.role !== 'host' && (
              <button className="link small" onClick={async () => {
                const message = m.coHost
                  ? `Remove co-host permissions from ${m.displayName}? Existing invitations stay valid.`
                  : `Make ${m.displayName} a co-host? They can invite their friends and remove ordinary viewers.`;
                if (!confirm(message)) return;
                try {
                  await api.setCoHost(tankId, m.id, !m.coHost);
                  onChange();
                } catch (e) {
                  setNote({ text: e instanceof ApiError ? e.message : 'Could not change co-host permissions', error: true });
                }
              }}>{m.coHost ? 'Revoke co-host' : 'Make co-host'}</button>
            )}
            {isHost && !m.isGuest && m.role !== 'host' && (
              <button className="link small" onClick={async () => {
                if (!confirm(`Make ${m.displayName} the host? You will both reconnect. Friend drop-in will turn off and co-host permissions will reset. Existing invitations stay valid.`)) return;
                try {
                  await api.transferHost(tankId, m.id);
                  onChange();
                } catch (e) {
                  setNote({ text: e instanceof ApiError ? e.message : 'Could not transfer this Tank', error: true });
                }
              }}>Make host</button>
            )}
            {(isHost || (detail.coHost && !m.coHost)) && m.role !== 'host' && m.id !== me && (
              <button
                className="link danger small"
                onClick={async () => {
                  if (!confirm(`Remove ${m.displayName} from this Tank? Their stream is cut off immediately.${m.isGuest ? ' Their guest pass ends.' : ''}`)) return;
                  await api.removeTankMember(tankId, m.id).catch(e =>
                    setNote({ text: e instanceof ApiError ? e.message : 'Could not remove member', error: true }));
                  onChange();
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {note && <p className={note.error ? 'error' : 'muted small'}>{note.text}</p>}
      {menu && (
        <FriendMenu
          x={menu.x}
          y={menu.y}
          member={menu.member}
          relation={relationTo(rel, menu.member.id)}
          onAdd={(relation) => befriend(menu.member, relation)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

const MENU_LABELS: Record<Relation, string> = {
  none: 'Add friend',
  received: 'Accept friend request',
  friend: 'Already friends',
  sent: 'Friend request sent',
  blocked: "You blocked them",
};

function FriendMenu({
  x,
  y,
  member,
  relation,
  onAdd,
  onClose,
}: {
  x: number;
  y: number;
  member: TankMember;
  relation: Relation;
  onAdd: (relation: Relation) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    // Keep it on screen, then focus the item so Enter/Escape work.
    const el = ref.current;
    if (el) {
      const { width, height } = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(x, innerWidth - width - 8)), top: Math.max(8, Math.min(y, innerHeight - height - 8)) });
      el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
    const outside = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    // Clicks inside the Tank iframe never reach this document; the window losing focus covers them.
    addEventListener('pointerdown', outside, true);
    addEventListener('contextmenu', outside, true);
    addEventListener('keydown', key);
    addEventListener('blur', onClose);
    addEventListener('resize', onClose);
    addEventListener('scroll', onClose, true);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('contextmenu', outside, true);
      removeEventListener('keydown', key);
      removeEventListener('blur', onClose);
      removeEventListener('resize', onClose);
      removeEventListener('scroll', onClose, true);
    };
  }, [x, y]);

  const actionable = relation === 'none' || relation === 'received';
  return (
    <div ref={ref} className="context-menu" role="menu" aria-label={member.displayName} style={pos}>
      <div className="context-menu-title" title={`@${member.username}`}>
        {member.displayName}
      </div>
      <button role="menuitem" disabled={!actionable} aria-disabled={!actionable} onClick={() => onAdd(relation)}>
        {MENU_LABELS[relation]}
      </button>
    </div>
  );
}

function InvitePanel({ tankId, detail, rel, onInvited }: { tankId: string; detail: TankDetail; rel: Relations | null; onInvited: () => void }) {
  const [link, setLink] = useState<{ id: string; link: string; code: string; maxUses: number } | null>(null);
  const [codes, setCodes] = useState<TankCode[]>([]);
  const owner = detail.role === 'host';
  const loadCodes = () => {
    if (owner) void api.tankCodes(tankId).then((r) => setCodes(r.codes), () => {});
  };
  useRealtimeEvent(e => { if (e.type === 'party.changed') loadCodes(); });
  // Members change when someone uses a link, so refresh the use counts with them.
  useEffect(() => {
    loadCodes();
  }, [tankId, detail.members?.length]);
  const [maxUses, setMaxUses] = useState(1);
  const [audience, setAudience] = useState('members');
  const [delivery, setDelivery] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const memberIds = new Set((detail.members ?? []).map((m) => m.id));
  const pending = new Set(detail.pendingInvitees ?? []);
  const candidates = (rel?.friends ?? []).filter((f) => !memberIds.has(f.id));

  const [inviting, setInviting] = useState(false);
  const invite = async (userIds: string[]) => {
    setInviting(true);
    setError('');
    try {
      await api.inviteToTank(tankId, userIds);
      await onInvited();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not invite');
    } finally {
      setInviting(false);
    }
  };

  const makeLink = async () => {
    setError('');
    try {
      setLink(await api.createTankCode(tankId, maxUses));
      setCopied(false);
      loadCodes();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not create a link');
    }
  };

  const revoke = async (c: TankCode) => {
    if (!confirm(`Revoke the link ending in ${c.hint ?? '…'}? Nobody new can join with it. People who already joined stay.`)) return;
    setError('');
    try {
      await api.revokeTankCode(tankId, c.id);
      if (link?.id === c.id) setLink(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not revoke');
    }
    loadCodes();
  };

  return (
    <SideCard id="invite" title="Invite">
      {owner && <label className="check-row">
        <input
          type="checkbox"
          checked={!!detail.tank.friendsCanJoin}
          onChange={async (e) => {
            setError('');
            try {
              await api.setFriendsCanJoin(tankId, e.target.checked);
              onInvited();
            } catch (err) {
              setError(err instanceof ApiError ? err.message : 'Could not change that');
            }
          }}
        />
        <span>
          Friends can drop in
          <span className="muted small block">
            {detail.tank.friendsCanJoin ? 'Your friends see this Tank on their home page and can join without an invite.' : 'New viewers need an invitation or link.'}
          </span>
        </span>
      </label>}
      <div className="group">
        <h3>Friends</h3>
        {rel?.groups.map(g => {
          const recipients = candidates.filter(f => g.members.includes(f.id) && !pending.has(f.id));
          if (!recipients.length) return null;
          return <button key={g.id} className="small-btn group-invite" disabled={inviting} onClick={() => {
            const names = recipients.map(f => '@' + f.username).join(', ');
            if (confirm(`Invite ${g.name} to this Tank?\n\n${names}`)) void invite(recipients.map(f => f.id));
          }}>Invite {g.name} ({recipients.length})</button>;
        })}
        {candidates.length === 0 ? (
          <p className="muted small">{rel && rel.friends.length === 0 ? 'Add friends on the home page first.' : 'All your friends are here.'}</p>
        ) : (
          <ul className="people">
            {candidates.map((f) => (
              <li key={f.id}>
                <span className={`dot ${f.online ? 'on' : ''}`} />
                <Avatar name={f.displayName} url={f.avatarUrl} seed={f.id} size={24} />
                <span className="person" title={f.displayName}>{f.displayName}</span>
                {pending.has(f.id) ? (
                  <span className="muted small">Invited</span>
                ) : (
                  <button className="small-btn" disabled={inviting} onClick={() => invite([f.id])}>
                    Invite
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {owner && <div className="group">
        <h3>Invite link</h3>
        <p className="muted small">Regular links also let people watch as temporary guests.</p>
        <div className="row">
          <select value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} aria-label="How many people can use it">
            <option value={1}>1 person</option>
            <option value={3}>3 people</option>
            <option value={5}>5 people</option>
            <option value={10}>10 people</option>
          </select>
          <button onClick={makeLink}>Create link</button>
        </div>
        {detail.canAnnounce && detail.tank.status === 'open' && <div className="stack">
          <label>Discord invite
            <select value={audience} onChange={e => setAudience(e.target.value)}>
              <option value="members">Signed-in members only</option>
              <option value="guests">Members and guests</option>
            </select>
          </label>
          <button disabled={delivery === 'Sending…'} onClick={async () => {
            if (!confirm(`Post an invite to Discord for ${audience === 'members' ? 'signed-in members' : 'anyone with the link'}? Maximum uses: ${maxUses}.`)) return;
            setDelivery('Sending…');
            try {
              await api.discordInvite(tankId, audience, maxUses);
              setDelivery('Invite sent to Discord.');
              loadCodes();
            } catch (e) {
              setDelivery(e instanceof ApiError ? e.message : 'Could not send invite.');
            }
          }}>Send invite to Discord</button>
          {delivery && <p className="small" role="status">{delivery}</p>}
        </div>}
        {link && (
          <div className="fresh">
            <div className="mono">{link.code}</div>
            <div className="row">
              <input readOnly value={link.link} onFocus={(e) => e.target.select()} className="mono small" />
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(link.link);
                  setCopied(true);
                }}
              >
                {copied ? 'Copied ✓' : 'Copy'}
              </button>
            </div>
            <p className="muted small">
              Good for {link.maxUses} {link.maxUses === 1 ? 'person' : 'people'}, until the Tank is drained.
            </p>
          </div>
        )}
        {codes.length > 0 && (
          <>
            <h3>Active links</h3>
            <ul className="people">
              {codes.map((c) => (
                <li key={c.id}>
                  {c.discord && <span className="badge">Discord · {c.discord === 'members' ? 'members' : 'guests allowed'}</span>}
                  <span className="person mono small">…{c.hint ?? '????'}</span>
                  <span className="muted small">
                    {c.uses}/{c.maxUses} used
                  </span>
                  <button className="small-btn" onClick={() => revoke(c)}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>}
      {error && <p className="error">{error}</p>}
    </SideCard>
  );
}
