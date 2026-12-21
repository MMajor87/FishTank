// Run before the Neko client. Keep the peer and its raw stats inside this frame.
(() => {
  if (!window.RTCPeerConnection) return;
  let peer, previous, timer, lifetime;
  const levels = ['high', 'medium', 'low'];
  let choice = 'auto', confirmed = 'auto', sendQuality, qualityPanel, select, status;
  let enabled = false, pending, message = '';
  function renderQuality() {
    if (!select) return;
    qualityPanel.hidden = !enabled;
    select.value = choice;
    select.disabled = !!pending;
    status.textContent = message;
  }
  function acknowledge(video) {
    if (!levels.includes(video?.id)) return;
    const mode = video.auto ? 'auto' : video.id;
    if (pending && mode !== choice) return;
    clearTimeout(pending);
    pending = undefined;
    confirmed = choice = mode;
    message = video.auto ? 'Currently ' + video.id : 'Fixed for you';
    renderQuality();
  }
  window.ftQuality = {
    request() {
      return choice === 'auto' ? { auto: true } : { auto: false, selector: { type: 'exact', id: choice } };
    },
    bind(session) {
      const offOffer = session.on('signal/provide', ({ video }) => {
        // A fixed-quality Tank has no estimator and uses a single unnamed level.
        enabled = levels.includes(video?.id);
        acknowledge(video);
        renderQuality();
      });
      const offVideo = session.on('signal/video', acknowledge);
      sendQuality = mode => {
        choice = mode;
        message = 'Switching...';
        pending = setTimeout(() => {
          pending = undefined;
          choice = confirmed;
          message = 'Change unconfirmed. Try again.';
          renderQuality();
        }, 5000);
        renderQuality();
        session.send('signal/video', window.ftQuality.request());
      };
      return () => {
        offOffer();
        offVideo();
        clearTimeout(pending);
        pending = sendQuality = undefined;
        enabled = false;
        renderQuality();
      };
    },
  };
  window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
    construct(target, args, ctor) {
      const pc = Reflect.construct(target, args, ctor);
      pc.addEventListener('track', ({ track }) => {
        if (track.kind !== 'video') return;
        lifetime?.abort();
        lifetime = new AbortController();
        peer = pc;
        previous = undefined;
        // Only send health signals. No credentials, media or WebRTC stats leave this frame.
        const report = () => {
          if (peer !== pc || parent === window) return;
          if (['disconnected', 'failed', 'closed'].includes(pc.connectionState) || track.readyState === 'ended') {
            parent.postMessage('fishtank:interrupted', '*');
          } else if (pc.connectionState === 'connected' && !track.muted) {
            parent.postMessage('fishtank:playing', '*');
          }
        };
        pc.addEventListener('connectionstatechange', report);
        track.addEventListener('ended', report);
        track.addEventListener('unmute', report);
        window.addEventListener('online', report, { signal: lifetime.signal });
        report();
      });
      return pc;
    },
  });

  document.addEventListener('DOMContentLoaded', () => {
    // Keep Neko's existing PiP button and run the request in its own frame
    // so the browser sees the original user gesture on the actual video.
    const pipSelector = '#neko button[aria-label="Picture-in-Picture"], #neko button[data-ft-pip]';
    function syncPip() {
      const button = document.querySelector(pipSelector);
      if (!button) return;
      const active = !!document.pictureInPictureElement;
      button.dataset.ftPip = '';
      button.title = active ? 'Return video to Tank' : 'Picture-in-Picture';
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', String(active));
    }
    document.addEventListener('enterpictureinpicture', syncPip, true);
    document.addEventListener('leavepictureinpicture', syncPip, true);
    const feedback = document.createElement('div');
    feedback.className = 'ft-playback-message';
    feedback.setAttribute('role', 'status');
    document.body.append(feedback);
    let dismiss;
    document.addEventListener('click', async event => {
      if (!event.target.closest?.(pipSelector)) return;
      event.stopPropagation();
      event.preventDefault();
      feedback.textContent = '';
      clearTimeout(dismiss);
      const video = document.querySelector('#neko video');
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
        syncPip();
      } catch {
        feedback.textContent = video?.readyState >= 2
          ? 'Picture-in-picture unavailable. Check your browser permissions.'
          : 'Wait for playback to start, then try again.';
        dismiss = setTimeout(() => { feedback.textContent = ''; }, 5000);
      }
    }, true);

    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { color:#f3fbff; font:13px/1.6 system-ui; font-variant-numeric:tabular-nums }
      button, summary { display:flex; align-items:center; justify-content:center; gap:6px;
        box-sizing:border-box; height:34px; padding:0 10px; border-radius:8px; cursor:pointer;
        border:1px solid #31536a; color:#bdece9; font:inherit; background:#102b3c }
      button[hidden] { display:none }
      button:hover, summary:hover, details[open] summary { background:#194359; border-color:#62cabe }
      summary::-webkit-details-marker { display:none }
      button, details { position:fixed; bottom:6px; z-index:2147483646 }
      button { left:8px }
      details { right:8px }
      .stats { position:absolute; right:0; bottom:42px; max-height:calc(100dvh - 62px);
        overflow:auto; padding-top:8px; border-radius:10px; background:#081826f7;
        border:1px solid #426679; box-shadow:0 6px 20px #0006 }
      :host([full]) button { top:3px; bottom:auto; left:50%; transform:translateX(-50%) }
      :host([full]) details { top:48px; bottom:auto; right:auto; left:8px }
      :host([full]) .stats { bottom:auto; top:40px; left:0; right:auto; max-height:calc(100dvh - 100px) }
      @media (max-width:480px) {
        button, summary { height:38px; width:40px; padding:0 }
        button { left:4px; bottom:4px }
        details { right:4px; bottom:4px }
        .caption { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
      }
      output { display:block; white-space:pre; padding:0 12px 9px }
      .quality { padding:3px 12px 8px }
      select { margin-left:8px; padding:5px; color:inherit; background:#163449; border:1px solid #6396ac; border-radius:5px }
      small { display:block; color:#89e8db }
    </style>
    <button type="button" hidden aria-label="More tools" title="More tools">
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
        <path d="M2 5h16M2 10h16M2 15h16"/>
      </svg><span class="caption">More tools</span>
    </button>
    <details><summary title="Connection">
      <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
        <path d="M2 14v-3M6 14V8M10 14V5M14 14V2"/>
      </svg><span class="caption">Connection</span>
    </summary>
    <div class="stats">
      <div class="quality" hidden>
        <label>Quality<select>
          <option value="auto">Auto</option><option value="high">High</option>
          <option value="medium">Medium</option><option value="low">Low</option>
        </select></label>
        <small role="status"></small>
      </div><output></output></div></details>`;
    qualityPanel = root.querySelector('.quality');
    select = root.querySelector('select');
    status = root.querySelector('small');
    select.addEventListener('change', () => sendQuality?.(select.value));
    renderQuality();
    const panel = root.querySelector('details');
    const toggle = root.querySelector('button');
    function setCompact(compact) {
      document.documentElement.classList.toggle('ft-compact', compact);
      host.toggleAttribute('full', !compact);
      const label = compact ? 'More tools' : 'Compact view';
      toggle.querySelector('.caption').textContent = toggle.title = label;
      toggle.setAttribute('aria-label', label);
      panel.open = false;
      window.dispatchEvent(new Event('resize'));
    }
    // Leave unknown client layouts intact if a Neko update changes the controls.
    function attach() {
      if (!document.querySelector('#neko [data-testid="room-bar"] > :last-child > :nth-child(2) [data-testid="mute"]')) return;
      observer.disconnect();
      toggle.hidden = false;
      setCompact(true);
    }
    const observer = new MutationObserver(attach);
    const app = document.getElementById('root');
    if (app) observer.observe(app, { childList:true, subtree:true });
    attach();
    toggle.addEventListener('click', () => setCompact(host.hasAttribute('full')));
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && panel.open) {
        e.stopPropagation();
        panel.open = false;
        root.querySelector('summary').focus();
      }
    });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !document.fullscreenElement && !event.defaultPrevented && parent !== window) {
        parent.postMessage('fishtank:exit-theater', '*');
      }
    });
    const out = root.querySelector('output');
    const fmt = (n, unit, digits = 0) => Number.isFinite(n) ? n.toFixed(digits) + unit : '—';
    async function sample() {
      const pc = peer;
      try {
        if (!pc || pc.connectionState !== 'connected') {
          previous = undefined;
          out.textContent = 'Waiting for video…';
          return;
        }
        const stats = await pc.getStats();
        if (pc !== peer || !panel.open) return;
        const rows = [...stats.values()];
        const video = rows.find(r => r.type === 'inbound-rtp' && r.kind === 'video');
        if (!video) {
          out.textContent = 'Waiting for video…';
          return;
        }
        const transport = stats.get(video.transportId);
        const pair = stats.get(transport?.selectedCandidatePairId) ??
          rows.find(r => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded');
        const local = stats.get(pair?.localCandidateId);
        const remote = stats.get(pair?.remoteCandidateId);
        const relay = [local, remote].find(c => c?.candidateType === 'relay');
        const route = relay ? 'TURN' + (relay.relayProtocol ? ' (' + relay.relayProtocol.toUpperCase() + ')' : '')
          : local && remote ? 'Direct' : 'Unknown';
        const prev = previous;
        previous = video;
        const elapsed = video.timestamp - prev?.timestamp;
        const rate = prev?.id === video.id && elapsed > 0 && video.bytesReceived >= prev.bytesReceived
          ? (video.bytesReceived - prev.bytesReceived) * 8 / elapsed / 1000 : NaN;
        const lost = Math.max(0, video.packetsLost);
        const loss = lost * 100 / (video.packetsReceived + lost);
        const size = video.frameWidth && video.frameHeight ? video.frameWidth + ' × ' + video.frameHeight : '—';
        out.textContent = [
          'Route   ' + route,
          'Round trip   ' + fmt(pair?.currentRoundTripTime * 1000, ' ms'),
          'Video   ' + size,
          'Bitrate   ' + fmt(rate, ' Mbps', 2),
          'Packet loss   ' + fmt(loss, '%', 2),
          'Dropped frames   ' + fmt(video.framesDropped, ''),
        ].join('\n');
      } catch {
        out.textContent = 'Statistics unavailable';
      }
    }
    panel.addEventListener('toggle', () => {
      clearInterval(timer);
      previous = undefined;
      if (panel.open) {
        void sample();
        timer = setInterval(sample, 2000);
      }
    });
  });
})();
