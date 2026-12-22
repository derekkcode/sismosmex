/**
 * ENVÍO DE MENSAJES A UN CANAL DE DISCORD CON SU WEBHOOK
 *
 * El enlace del webhook es como una contraseña: quien lo tenga puede publicar en el canal. Nunca se escribe en los
 * registros ni en los errores.
 */

const HOSTS = ['discord.com', 'ptb.discord.com', 'canary.discord.com', 'discordapp.com'];
const TIMEOUT_MS = 20_000;
// Con demasiados mensajes seguidos Discord dice cuánto esperar
const MAX_TRIES = 3;
const MAX_WAIT_MS = 15_000;

export interface DiscordWebhook {
  id: string;
  token: string;
  // Si el enlace termina en ?thread_id=..., se publica en ese hilo
  threadId: string;
}

export interface DiscordEmbed {
  title: string;
  url?: string;
  description: string;
  color: number;
  fields?: { name: string; value: string; inline: boolean }[];
  footer?: { text: string };
  image?: { url: string };
}

export class DiscordError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Los enlaces de la variable DISCORD_WEBHOOK_URL, separados por comas o espacios */
export function parseWebhooks(value: string): { webhooks: DiscordWebhook[]; invalid: number } {
  const webhooks = new Map<string, DiscordWebhook>();
  const links = value.split(/[\s,;]+/).filter(Boolean);
  let invalid = 0;
  for (const link of links) {
    const url = URL.canParse(link) ? new URL(link) : null;
    const [, id, token] = url?.pathname.match(/^\/api(?:\/v\d+)?\/webhooks\/(\d+)\/([\w-]+)\/?$/) ?? [];
    if (url?.protocol !== 'https:' || !HOSTS.includes(url.hostname) || !id) {
      invalid++;
      continue;
    }
    webhooks.set(id, { id, token, threadId: url.searchParams.get('thread_id')?.replace(/\D/g, '') ?? '' });
  }
  return { webhooks: [...webhooks.values()], invalid };
}

function explain(status: number): string {
  if (status === 401 || status === 404) return 'el webhook o el mensaje ya no existe (revisa DISCORD_WEBHOOK_URL)';
  if (status === 429) return 'demasiados mensajes seguidos';
  return `Discord respondió ${status}`;
}

/** Publica un mensaje o, con `messageId`, edita uno ya publicado. Devuelve el id del mensaje */
export async function sendToDiscord(
  { id, token, threadId }: DiscordWebhook,
  embed: DiscordEmbed,
  { image, messageId = '', request = fetch }: { image?: Buffer; messageId?: string; request?: typeof fetch } = {}
): Promise<string> {
  const query = new URLSearchParams({ ...(messageId ? {} : { wait: 'true' }), ...(threadId ? { thread_id: threadId } : {}) });
  const url = `https://discord.com/api/v10/webhooks/${id}/${token}${messageId ? `/messages/${messageId}` : ''}?${query}`;
  const payload = {
    embeds: [image ? { ...embed, image: { url: 'attachment://sismo.jpg' } } : embed],
    // Al editar, la imagen anterior se quita si no está en esta lista
    attachments: image ? [{ id: 0, filename: 'sismo.jpg', description: embed.title }] : [],
    // El texto de un reporte nunca menciona a nadie
    allowed_mentions: { parse: [] },
  };

  for (let attempt = 1; ; attempt++) {
    const body = new FormData();
    body.set('payload_json', JSON.stringify(payload));
    if (image) body.set('files[0]', new Blob([new Uint8Array(image)], { type: 'image/jpeg' }), 'sismo.jpg');
    const response = await request(url, {
      method: messageId ? 'PATCH' : 'POST',
      body,
      headers: { 'User-Agent': 'DiscordBot (https://sismosmex.com, 1.1)' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const answer = await response.json().catch(() => ({})) as { id?: string; retry_after?: number };
    if (response.ok) return answer.id ?? messageId;
    const waitMs = Math.ceil((answer.retry_after ?? 1) * 1000);
    if (response.status !== 429 || attempt >= MAX_TRIES || waitMs > MAX_WAIT_MS) throw new DiscordError(response.status, explain(response.status));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
