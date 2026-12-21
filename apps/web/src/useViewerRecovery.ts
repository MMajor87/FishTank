import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type TankDetail } from './api.ts';

// Let Neko repair short interruptions first. A replacement frame needs a new
// authenticated ticket, never a replay of the original iframe URL.
export function useViewerRecovery(
  id: string,
  src: string | null,
  replace: (detail: TankDetail) => void,
  denied: () => void,
) {
  const frame = useRef<HTMLIFrameElement>(null);
  const attempts = useRef(0);
  const retry = useRef(() => {});
  const [notice, setNotice] = useState('');
  const callbacks = useRef({ replace, denied });
  callbacks.current = { replace, denied };

  useEffect(() => {
    if (!src) return;
    const origin = new URL(src, location.href).origin;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    let recovering = false;
    let reportsHealth = false;
    let stopped = false;

    function cancel() {
      clearTimeout(timer);
      timer = undefined;
      controller?.abort();
      controller = undefined;
    }

    function schedule(delay: number) {
      recovering = true;
      if (!navigator.onLine) {
        setNotice('Offline. Waiting for your connection to return.');
        return;
      }
      if (attempts.current >= 4 && !delay) {
        setNotice('Could not reconnect to the viewer.');
        return;
      }
      setNotice('Reconnecting to the viewer…');
      timer = window.setTimeout(refresh, delay);
    }

    async function refresh() {
      timer = undefined;
      if (stopped || controller) return;
      if (!navigator.onLine || attempts.current >= 4) return schedule(0);
      attempts.current++;
      const request = new AbortController();
      controller = request;
      try {
        const detail = await api.tank(id, AbortSignal.any([request.signal, AbortSignal.timeout(10000)]));
        if (request.signal.aborted) return;
        if (detail.tank.status === 'closed' || detail.embedUrl) {
          callbacks.current.replace(detail);
          return;
        }
      } catch (err) {
        if (request.signal.aborted) return;
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
          callbacks.current.denied();
          return;
        }
      } finally {
        if (controller === request) controller = undefined;
      }
      schedule(attempts.current >= 4 ? 0 : 2000 * 2 ** (attempts.current - 1));
    }

    function onMessage(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      if (event.data === 'fishtank:playing') {
        reportsHealth = true;
        cancel();
        attempts.current = 0;
        recovering = false;
        setNotice('');
      } else if (event.data === 'fishtank:interrupted' && !recovering) {
        schedule(12000);
      }
    }
    function offline() {
      // Stock Neko has no health bridge and handles its own reconnects.
      if (!reportsHealth && !recovering) return;
      cancel();
      schedule(0);
    }
    function online() {
      if (!recovering) return;
      cancel();
      attempts.current = 0;
      schedule(5000);
    }
    retry.current = () => {
      cancel();
      attempts.current = 0;
      schedule(0);
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    // A replacement frame may fail before its viewer script can run.
    if (attempts.current) schedule(25000);
    return () => {
      stopped = true;
      cancel();
      window.removeEventListener('message', onMessage);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [id, src]);

  return { frame, notice, retry: () => retry.current() };
}
