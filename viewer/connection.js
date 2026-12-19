// Run before the Neko client. Keep the peer and its raw stats inside this frame.
(() => {
  if (!window.RTCPeerConnection) return;
  let peer, previous, timer;
  window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
    construct(target, args, ctor) {
      const pc = Reflect.construct(target, args, ctor);
      pc.addEventListener('track', ({ track }) => {
        if (track.kind !== 'video') return;
        peer = pc;
        previous = undefined;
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
    </style><details><summary>Connection</summary><output></output></details>`;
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
        const prev = previous;
        previous = video;
        const elapsed = video.timestamp - prev?.timestamp;
        const rate = prev?.id === video.id && elapsed > 0 && video.bytesReceived >= prev.bytesReceived
          ? (video.bytesReceived - prev.bytesReceived) * 8 / elapsed / 1000 : NaN;
        const lost = Math.max(0, video.packetsLost);
        const loss = lost * 100 / (video.packetsReceived + lost);
        const size = video.frameWidth && video.frameHeight ? video.frameWidth + ' × ' + video.frameHeight : '—';
        out.textContent = [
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
