import { useEffect, useRef, useState } from 'react';

type Result = { name: string; issue?: string };

async function appCheck(signal: AbortSignal): Promise<Result> {
  const name = 'FishTank server';
  try {
    const res = await fetch('/api/health', { signal, cache: 'no-store', credentials: 'omit' });
    if (res.ok && (await res.json()).ok === true) return { name };
  } catch { /* timeout or unavailable */ }
  return { name, issue: navigator.onLine ? 'Check your network and try again. The server may be unavailable.' : 'Reconnect to the internet and try again.' };
}

async function socketCheck(signal: AbortSignal): Promise<Result> {
  const name = 'WebSocket signaling';
  let socket: WebSocket | undefined;
  try {
    const url = new URL('/api/preflight', location.origin);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = socket = new WebSocket(url);
    const codec = await new Promise<string>((resolve, reject) => {
      ws.onmessage = e => resolve(e.data);
      ws.onerror = ws.onclose = () => reject();
      signal.addEventListener('abort', () => reject(), { once: true });
    });
    if (codec !== 'H264' && codec !== 'VP8') throw new Error();
    const codecs = window.RTCRtpReceiver?.getCapabilities?.('video')?.codecs;
    if (codecs && !codecs.some(c => c.mimeType.toLowerCase() === 'video/' + codec.toLowerCase())) {
      return { name: codec + ' video', issue: 'This browser does not advertise the expected codec. Try another updated browser.' };
    }
    return { name };
  } catch {
    return { name, issue: 'Try another network or check whether a proxy or VPN blocks WebSockets.' };
  } finally {
    socket?.close();
  }
}

// Send a local test message. Neither candidate addresses nor media go to a server.
async function rtcCheck(signal: AbortSignal): Promise<Result> {
  const name = 'Local WebRTC';
  if (!window.RTCPeerConnection) return { name, issue: 'Enable WebRTC in your browser or try a current browser.' };
  let sender: RTCPeerConnection | undefined, receiver: RTCPeerConnection | undefined;
  try {
    const a = sender = new RTCPeerConnection({ iceServers: [] });
    const b = receiver = new RTCPeerConnection({ iceServers: [] });
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(), { once: true });
      // Queue candidates until each side has applied its remote description.
      const connect = async () => {
        function forward(from: RTCPeerConnection, to: RTCPeerConnection) {
          const pending: RTCIceCandidate[] = [];
          from.onicecandidate = ({ candidate }) => {
            if (!candidate) return;
            if (to.remoteDescription) to.addIceCandidate(candidate).catch(reject);
            else pending.push(candidate);
          };
          return async () => {
            await to.setRemoteDescription(from.localDescription!);
            for (const candidate of pending) await to.addIceCandidate(candidate);
          };
        }
        const applyOffer = forward(a, b);
        const applyAnswer = forward(b, a);
        const channel = a.createDataChannel('preflight');
        channel.onopen = () => channel.send('check');
        b.ondatachannel = e => {
          e.channel.onmessage = msg => { if (msg.data === 'check') resolve(); };
        };
        await a.setLocalDescription(await a.createOffer());
        await applyOffer();
        await b.setLocalDescription(await b.createAnswer());
        await applyAnswer();
      };
      connect().catch(reject);
    });
    return { name };
  } catch {
    return { name, issue: 'Local WebRTC failed. Check browser privacy settings or try another browser.' };
  } finally {
    sender?.close();
    receiver?.close();
  }
}

export function ConnectionCheck() {
  const active = useRef<AbortController | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  useEffect(() => () => active.current?.abort(), []);

  async function check() {
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setResults([]);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    const rows = await Promise.all([appCheck(signal), socketCheck(signal), rtcCheck(signal)]);
    if (controller.signal.aborted) return;
    active.current = null;
    setResults(rows);
    setRunning(false);
  }

  return (
    <div className="connection-check">
      <button type="button" className="small-btn" disabled={running} onClick={check}>
        {running ? 'Checking connection...' : results.length ? 'Check again' : 'Check connection'}
      </button>
      <div role="status">
        {results.length > 0 && <>
          <strong>{results.some(r => r.issue) ? 'Connection needs attention' : 'Connection checks passed'}</strong>
          <ul>{results.map(r => <li key={r.name}><b>{r.name}</b> {r.issue ?? 'passed'}</li>)}</ul>
          <span className="muted">The live video route and available bandwidth can only be confirmed inside a Tank.</span>
        </>}
      </div>
    </div>
  );
}
