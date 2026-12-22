/**
 * REPORTES DE SISMOS Y ALERTAS DE TSUNAMI EN CANALES DE DISCORD, Y SUS COMANDOS
 *
 * Usa las mismas reglas que el canal de WhatsApp: todos los sismos de México, también los preliminares del monitor, los
 * fuertes del extranjero y las alertas oficiales de tsunami. Las simulaciones nunca se envían. Cuando llegan los datos
 * del SSN, el reporte preliminar se corrige en el mismo mensaje.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { INTENSITY_COLORS, ZERO_INTENSITY_COLOR } from '../../../desing/scripts/quake-colors.js';
import type { DetectedEarthquake } from '../seedlink/earthquake-types';
import { buildDrill, type TsunamiState } from '../tsunami/tsunami-service';
import {
  buildReport, channelRules, DATE_FORMAT, QuakeReporter, reportIntensity, ROMAN, testQuake, type Audience, type OutgoingMessage, type SentReport,
} from '../whatsapp/quake-reporter';
import { buildTsunamiMessage, TsunamiReporter, type SentTsunami } from '../whatsapp/tsunami-reporter';
import { DiscordError, parseWebhooks, sendToDiscord, type DiscordEmbed, type DiscordWebhook } from './discord-webhook';

const MONITOR_URL = 'https://m.sismosmex.com/';
const TSUNAMI_COLOR = '#d1126b';
// El límite de Discord es 4096
const MAX_DESCRIPTION = 4000;
const PAUSE_MS = 500;
// El servidor en la nube publica en cuanto tiene el webhook; en una computadora hay que activarlo, para no repetir
const HOSTED = Boolean(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME);

export const DISCORD_HELP = `  discord               - Estado de los reportes de Discord
  discord prueba        - Publica un reporte de prueba ("discord prueba tsunami", una alerta de tsunami de prueba)
  discord activar       - Empieza a publicar todos los sismos de México, los del extranjero desde M 6.5 y las alertas de tsunami
  discord magnitud [m]  - Magnitud mínima que se publica (0: todos los sismos)
  discord pausar        - Deja de publicar`;

interface DiscordState {
  enabled: boolean;
  // 0: todos los sismos de México
  minMagnitude: number;
  sent: SentReport[];
  tsunamis: SentTsunami[];
}

/** En Railway va en el volumen del servicio, para no repetir reportes al actualizar */
function defaultDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.RAILWAY_VOLUME_MOUNT_PATH || path.join(os.homedir(), '.sismosmex'), 'discord');
}

const color = (hex: string) => parseInt(hex.slice(1), 16);
const plain = (line: string) => line.replace(/^[*_]+|[*_]+$/g, '');
/** De las negritas y cursivas de WhatsApp a las de Discord */
const markdown = (text: string) => text.replace(/\*([^*\n]+)\*/g, '**$1**').replace(/^_(.+)_$/gm, '*$1*');

/** La tarjeta de Discord, con el mismo contenido que el mensaje de WhatsApp */
export function buildEmbed({ text, quake }: OutgoingMessage): DiscordEmbed {
  const [first, ...rest] = text.trim().split('\n');
  const title = plain(first);
  const event = quake?.event;
  if (event) {
    const intensity = reportIntensity(event);
    const seconds = Math.round(event.timeEpoch / 1000);
    return {
      title,
      url: MONITOR_URL,
      // <t:...:R> lo convierte cada Discord en "hace 3 minutos"
      description: `**${event.location}**\n${DATE_FORMAT.format(event.timeEpoch)} (centro de México), <t:${seconds}:R>`,
      color: color(intensity ? INTENSITY_COLORS[intensity] : ZERO_INTENSITY_COLOR),
      fields: [
        { name: 'Profundidad', value: `${Math.round(event.depth)} km`, inline: true },
        ...(intensity ? [{ name: 'Intensidad máxima estimada', value: ROMAN[intensity], inline: true }] : []),
      ],
      // La última línea del reporte: el crédito al SSN o el aviso de que es preliminar
      footer: { text: plain(rest[rest.length - 1]) },
    };
  }
  const isWarning = /tsunami/i.test(title) && !/^fin/i.test(title);
  return {
    title,
    url: MONITOR_URL,
    description: markdown(rest.join('\n').trim()).slice(0, MAX_DESCRIPTION),
    color: color(isWarning ? TSUNAMI_COLOR : ZERO_INTENSITY_COLOR),
  };
}

export class DiscordReports {
  private readonly webhooks: DiscordWebhook[];
  private readonly invalid: number;
  private readonly state: DiscordState;
  private readonly reporter: QuakeReporter;
  private readonly tsunamis: TsunamiReporter;
  private started = false;

  constructor(
    links = process.env.DISCORD_WEBHOOK_URL ?? '',
    private readonly dir = defaultDir(),
    private readonly request: typeof fetch = (...args) => fetch(...args),
    settleMs?: number
  ) {
    ({ webhooks: this.webhooks, invalid: this.invalid } = parseWebhooks(links));
    this.state = this.load();
    const isEnabled = () => this.state.enabled && this.webhooks.length > 0;
    const audience: Audience = {
      ...channelRules,
      tag: 'Discord',
      label: 'en Discord',
      isEnabled,
      targets: () => this.webhooks.map(({ id }) => id),
      sent: () => this.state.sent,
      minMagnitude: () => this.state.minMagnitude,
    };
    this.reporter = new QuakeReporter(null, () => this.save(), (id, message) => this.deliver(id, message), PAUSE_MS, audience);
    this.tsunamis = new TsunamiReporter(null, () => this.save(), (message) => this.reporter.broadcast(message), settleMs,
      { tag: 'Discord', isEnabled, sent: () => this.state.tsunamis });
  }

  /** Solo el servidor lo llama: hasta entonces no se publica nada */
  start(): void {
    this.started = true;
    if (this.invalid > 0) console.warn('[Discord] DISCORD_WEBHOOK_URL no parece un enlace de webhook: debe empezar con https://discord.com/api/webhooks/');
    if (this.webhooks.length > 0) console.log(`[Discord] ${this.status.replace(/^Discord: /, '')}`);
  }

  handleEvent(event: DetectedEarthquake): void {
    this.safely(() => this.reporter.handleEvent(event));
  }

  handleCancelled(eventId: string): void {
    this.safely(() => this.reporter.handleCancelled(eventId));
  }

  /** Alertas oficiales de tsunami vigentes */
  handleTsunami(state: TsunamiState): void {
    this.safely(() => this.tsunamis.handleState(state));
  }

  /** Un comando de la consola o de WhatsApp; devuelve la respuesta */
  async command([action = '', value = '']: string[], history: DetectedEarthquake[]): Promise<string> {
    const verb = action.toLowerCase();
    if (this.webhooks.length === 0) {
      return 'Discord: sin configurar. En tu servidor de Discord abre Editar canal > Integraciones > Webhooks, crea uno, copia su enlace y ponlo ' +
        'en la variable DISCORD_WEBHOOK_URL del servidor. No compartas ese enlace: quien lo tenga puede publicar en el canal.';
    }
    switch (verb) {
      case '':
      case 'estado':
      case 'ayuda':
        return `${this.status}\n${DISCORD_HELP}`;

      case 'activar':
        this.state.enabled = true;
        this.save();
        return this.status;

      case 'pausar':
        this.reporter.clear();
        this.tsunamis.clear();
        this.state.enabled = false;
        this.save();
        return this.status;

      case 'magnitud': {
        const magnitude = value ? Number(value.replace(',', '.')) : NaN;
        if (!(magnitude >= 0 && magnitude <= 9)) return 'Escribe una magnitud de 0 a 9 (0: todos los sismos), por ejemplo: discord magnitud 3';
        this.state.minMagnitude = magnitude;
        this.save();
        return this.status;
      }

      case 'prueba': {
        const message = value.toLowerCase() === 'tsunami' ? this.tsunamiTest() : this.quakeTest(history);
        const results = await Promise.allSettled(this.webhooks.map((webhook) => this.post(webhook, message)));
        const failed = results.flatMap((result) => (result.status === 'rejected' ? [(result.reason as Error).message] : []));
        if (failed.length > 0) return `No se pudo publicar la prueba en ${failed.length} de ${results.length} canales de Discord: ${failed.join('; ')}.`;
        return `Prueba publicada en Discord (${this.channels}).`;
      }

      default:
        return `No entendí "discord ${action}". Los comandos son:\n${DISCORD_HELP}`;
    }
  }

  private quakeTest(history: DetectedEarthquake[]): OutgoingMessage {
    const event = testQuake(history);
    return { ...buildReport(event, 'PRUEBA: sismo'), quake: { key: event.id, stage: 'report', event } };
  }

  private tsunamiTest(): OutgoingMessage {
    const message = buildTsunamiMessage(buildDrill(), 'PRUEBA: alerta de tsunami');
    const [title, ...rest] = message.text.split('\n');
    return { ...message, text: [title, '_Esto es una prueba: no hay ninguna alerta de tsunami vigente._', ...rest].join('\n') };
  }

  private get channels(): string {
    return this.webhooks.length === 1 ? '1 canal' : `${this.webhooks.length} canales`;
  }

  private get status(): string {
    if (!this.state.enabled) return `Discord: en pausa (${this.channels}). Para publicar los reportes escribe: discord activar`;
    const { minMagnitude } = this.state;
    return `Discord: publicando en ${this.channels} ${minMagnitude > 0 ? `los sismos de México desde M ${minMagnitude}` : 'todos los sismos de México'}, ` +
      'los del extranjero desde M 6.5 y las alertas de tsunami.';
  }

  /** Un fallo aquí no debe afectar la detección ni los demás envíos */
  private safely(action: () => void): void {
    if (!this.started) return;
    try {
      action();
    } catch (err) {
      console.error('[Discord] Error al preparar el reporte:', err);
    }
  }

  private post(webhook: DiscordWebhook, message: OutgoingMessage, messageId?: string): Promise<string> {
    return sendToDiscord(webhook, buildEmbed(message), { image: message.picture?.image, messageId, request: this.request });
  }

  /** Publica un mensaje de la cola; si es de un sismo ya publicado, corrige ese mensaje en lugar de repetirlo */
  private async deliver(webhookId: string, message: OutgoingMessage): Promise<void> {
    const webhook = this.webhooks.find(({ id }) => id === webhookId);
    if (!webhook) return;
    const { quake } = message;
    const report = quake && this.state.sent.find(({ id }) => id === quake.key);
    if (!quake || !report) {
      await this.post(webhook, message);
      return;
    }

    const previous = report.messages?.[webhookId];
    // Un reporte que se quedó en cola no debe salir después de su corrección, ni la corrección de algo que nadie vio
    if (quake.stage === 'report' ? previous || report.cancelled : quake.stage === 'cancelled' && !previous) return;
    if (previous) {
      try {
        await this.post(webhook, message, previous);
        // Editar no avisa a nadie: la cancelación también se publica aparte
        if (quake.stage === 'update') return;
      } catch (err) {
        // Alguien borró el mensaje: se publica de nuevo
        if (!(err instanceof DiscordError && err.status === 404)) throw err;
      }
    }
    const messageId = await this.post(webhook, message);
    if (quake.stage === 'cancelled') return;
    report.messages = { ...report.messages, [webhookId]: messageId };
    this.save();
  }

  private get file(): string {
    return path.join(this.dir, 'reportes.json');
  }

  private load(): DiscordState {
    const initial: DiscordState = { enabled: HOSTED, minMagnitude: 0, sent: [], tsunamis: [] };
    try {
      return { ...initial, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      return initial;
    }
  }

  private save(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }
}
