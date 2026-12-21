// FishTank controls live inside the viewer so requests use its authenticated
// Neko session. The server decides who controls the desktop and receives media.
document.addEventListener('DOMContentLoaded', () => {
  const host = document.createElement('li');
  host.className = 'ft-shutter';
  const container = document.createElement('div');
  host.append(container);
  const root = container.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    :host { font: 600 13px/1.4 system-ui; color: white }
    [hidden] { display:none !important }
    :host { display:flex; align-items:center }
    aside { position:fixed; bottom:58px; right:8px; z-index:2147483645; text-align:right; max-width:80vw; pointer-events:none }
    button, output { color:inherit; font:inherit; background:#102b3cef; border:1px solid #65cfc6;
      border-radius:9px; padding:7px 12px; box-shadow:0 2px 8px #0005 }
    button { cursor:pointer; display:flex; align-items:center; justify-content:center; width:34px; height:34px;
      padding:0; color:#bdece9; border-color:transparent; background:transparent; box-shadow:none }
    :host([data-floating]) button { background:#102b3c }
    button:disabled { opacity:.55 }
    button:hover { background:#1a4857 }
    button[aria-pressed=true] { background:#7c3814; color:#ffd696; border-color:#ffd696 }
    button[aria-pressed=false] .slash { display:none }
    output:not(:empty) { display:block; margin-top:6px; max-width:260px }
    output:empty { display:none }
    section { position:fixed; inset:0; background:#071724; display:grid; place-content:center;
      z-index:2147483644; text-align:center; padding:12px; font-size:16px }
    strong { font-size:24px; color:#78ecd2 }
  </style>
  <button hidden type="button" aria-label="Close shutter" title="Close shutter">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
      <path class="slash" d="M3 3L21 21"/>
    </svg>
  </button>
  <aside><output role="status"></output></aside>
  <section hidden><strong>Shutter closed</strong>Sharing will resume when the controller reopens it.</section>`;
  // Neko remounts its controls on reconnect and hides the bar in full mobile mode.
  function placeShutter() {
    const bar = document.querySelector('#neko [data-testid="room-bar"]');
    const controls = bar?.querySelector('[data-testid="mute"]')?.closest('ul');
    const toolbar = bar?.offsetHeight && controls;
    const parent = toolbar || document.body;
    container.toggleAttribute('data-floating', !toolbar);
    if (host.parentNode !== parent) parent.append(host);
  }
  placeShutter();
  new MutationObserver(placeShutter).observe(document.body, { childList:true, subtree:true });
  window.addEventListener('resize', placeShutter);
  new MutationObserver(placeShutter).observe(document.documentElement, { attributes:true, attributeFilter:['class'] });
  const button = root.querySelector('button');
  const notice = root.querySelector('output');
  const cover = root.querySelector('section');
  let closed = false, busy = false, timer, warning = '';
  async function sync(target) {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    const changing = typeof target === 'boolean';
    if (changing) {
      button.disabled = true;
      notice.textContent = target ? 'Closing… Wait before typing.' : 'Reopening…';
    }
    try {
      const response = await fetch(new URL('./api/room/shutter', location.href), {
        cache: 'no-store', signal: AbortSignal.timeout(4000),
        ...(changing && { method: 'POST', headers: { 'Content-Type':'application/json', 'X-FishTank-Shutter':'1' },
          body: JSON.stringify({ closed: target }) }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const state = await response.json();
      if (typeof state.closed !== 'boolean' || typeof state.controller !== 'boolean') throw new Error();
      closed = state.closed;
      cover.hidden = !closed || state.controller;
      button.hidden = !state.controller;
      button.disabled = false;
      button.setAttribute('aria-pressed', String(closed));
      button.title = closed ? 'Resume sharing' : 'Close shutter';
      button.setAttribute('aria-label', button.title);
      if (changing || closed || !state.controller) warning = '';
      notice.textContent = closed && state.controller ? 'Shutter closed. Only you can see and hear the stream.' : warning;
    } catch (error) {
      button.disabled = true;
      if (changing || closed || !button.hidden) {
        warning = error.message === '409' ? 'Stop recording before closing the shutter.' : 'Shutter unconfirmed. Do not enter credentials.';
        notice.textContent = warning;
      }
    } finally {
      busy = false;
      timer = setTimeout(sync, 1500);
    }
  }
  button.onclick = () => {
    if (closed && !confirm('Resume video and audio for everyone? Make sure sensitive information is off screen.')) return;
    void sync(!closed);
  };
  void sync();
});
