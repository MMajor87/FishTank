import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

export type TurnServer = { urls: string[]; username: string; credential: string };

// Keep the long-lived TURN REST key out of Docker creates and serialized configuration.
export function turnProvider(env: NodeJS.ProcessEnv) {
  const raw = env.TANK_TURN_URLS?.trim();
  const secret = env.TANK_TURN_SECRET;
  if (!raw && !secret) return null;
  if (!raw || !secret?.trim()) throw new Error('Set both TANK_TURN_URLS and TANK_TURN_SECRET');

  const urls = [...new Set(raw.split(',').map(s => s.trim()))];
  for (const url of urls) {
    const match = /^(turns?):(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(url);
    if (!match) throw new Error('Invalid TURN URL in TANK_TURN_URLS');
    const [, scheme, host, port, transport] = match;
    const valid = host.startsWith('[') ? isIP(host.slice(1, -1)) === 6 :
      host.length <= 253 && host.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
    if (!valid || (port && (+port < 1 || +port > 65535)) || (scheme === 'turns' && transport === 'udp')) {
      throw new Error('Invalid TURN endpoint in TANK_TURN_URLS');
    }
  }

  return (tankId: string, expiresAt: number): TurnServer => {
    // coturn REST authentication. Allow one minute of clock skew at the end of the Tank.
    const username = Math.ceil(expiresAt / 1000) + 60 + ':' + tankId;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    return { urls, username, credential };
  };
}
