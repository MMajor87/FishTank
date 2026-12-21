// FishTank controls live inside the viewer so requests use its authenticated
// Neko session. The server decides who controls the desktop and receives media.
document.addEventListener('DOMContentLoaded', () => {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    :host { font: 600 13px/1.4 system-ui; color: white }
    [hidden] { display:none !important }
    aside { position:fixed; top:8px; right:8px; z-index:2147483645; text-align:right; max-width:80vw }
    button, output { color:inherit; font:inherit; background:#102b3cef; border:1px solid #65cfc6;
      border-radius:9px; padding:7px 12px; box-shadow:0 2px 8px #0005 }
    button { cursor:pointer }
    button:hover { background:#1a4857 }
    button[aria-pressed=true] { background:#7c3814; border-color:#ffd696 }
    output:not(:empty) { display:block; margin-top:6px; max-width:260px }
    output:empty { display:none }
    section { position:fixed; inset:0; background:#071724; display:grid; place-content:center;
      z-index:2147483644; text-align:center; padding:12px; font-size:16px }
    strong { font-size:24px; color:#78ecd2 }
  </style>
  <aside><button hidden type="button">Close shutter</button><output role="status"></output></aside>
  <section hidden><strong>Shutter closed</strong>Sharing will resume when the controller reopens it.</section>`;
  document.body.append(host);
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
      button.textContent = closed ? 'Shutter closed · Resume sharing' : 'Close shutter';
      if (changing || closed || !state.controller) warning = '';
      notice.textContent = closed && state.controller ? 'Only you can see and hear the stream.' : warning;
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
