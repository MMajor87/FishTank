import type { Config } from './config.ts';

export type Notice = {
  title: string;
  description: string;
  link?: string;
  join?: boolean;
  ping?: boolean;
  messageId?: string | null;
};

export type Delivery = { ok: true; id: string } | { ok: false; error: string; delay?: number };

/** Only the validated, operator-configured endpoint can receive messages. No redirects or raw errors. */
export class DiscordWebhook {
  private options: Config['discord'];
  private send: typeof fetch;
  private pausedUntil = 0;
  constructor(options: Config['discord'], send: typeof fetch = fetch) {
    this.options = options;
    this.send = send;
  }

  get id() { return this.options.webhook?.split('/').at(-2) ?? null; }

  async deliver(notice: Notice): Promise<Delivery> {
    const { webhook, roleId } = this.options;
    if (!webhook) return { ok: false, error: 'Discord is disabled' };
    if (this.pausedUntil > Date.now()) return { ok: false, error: 'Discord rate limit', delay: this.pausedUntil - Date.now() };
    const mention = notice.ping && roleId && !notice.messageId ? roleId : null;
    const url = webhook + (notice.messageId ? '/messages/' + notice.messageId : '?wait=true');
    const body = {
      content: mention ? `<@&${mention}>` : '',
      allowed_mentions: { parse: [], roles: mention ? [mention] : [] },
      embeds: [{
        color: 0x299d95, title: notice.title, description: notice.description,
        ...(notice.link ? { fields: [{ name: 'FishTank', value: `[${notice.join ? 'Join Tank' : 'Open FishTank'}](${notice.link})` }] } : {}),
      }],
    };
    try {
      const response = await this.send(url, {
        method: notice.messageId ? 'PATCH' : 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (response.status === 429) {
        const seconds = Number((await response.json()).retry_after);
        const delay = Number.isFinite(seconds) ? Math.max(1000, Math.ceil(seconds * 1000)) : 60000;
        this.pausedUntil = Date.now() + delay;
        return { ok: false, error: 'Discord rate limit', delay };
      }
      if (!response.ok) return { ok: false, error: 'Discord HTTP ' + response.status, delay: response.status >= 500 ? 15000 : undefined };
      const result = await response.json();
      if (typeof result.id === 'string' && /^\d+$/.test(result.id)) return { ok: true, id: result.id };
      return { ok: false, error: 'Invalid Discord confirmation' };
    } catch {
      return { ok: false, error: 'Discord unreachable', delay: 15000 };
    }
  }
}
