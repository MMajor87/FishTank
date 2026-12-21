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
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      details { position:fixed; top:12%; right:8px; z-index:2147483647;
        background:#081826eb; color:#f3fbff; border:1px solid #6396ac;
        border-radius:9px; font:13px/1.6 system-ui; font-variant-numeric:tabular-nums }
      summary { cursor:pointer; padding:4px 9px; color:#89e8db }
      output { display:block; white-space:pre; padding:0 12px 9px }
      .quality { padding:3px 12px 8px }
      select { margin-left:8px; padding:5px; color:inherit; background:#163449; border:1px solid #6396ac; border-radius:5px }
      small { display:block; color:#89e8db }
    </style><details><summary>Connection</summary>
      <div class="quality" hidden>
        <label>Quality<select>
          <option value="auto">Auto</option><option value="high">High</option>
          <option value="medium">Medium</option><option value="low">Low</option>
        </select></label>
        <small role="status"></small>
      </div><output></output></details>`;
    qualityPanel = root.querySelector('.quality');
    select = root.querySelector('select');
    status = root.querySelector('small');
    select.addEventListener('change', () => sendQuality?.(select.value));
    renderQuality();
    const panel = root.querySelector('details');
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
