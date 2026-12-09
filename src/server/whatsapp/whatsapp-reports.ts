/**
 * REPORTES DE SISMOS EN GRUPOS DE WHATSAPP, Y SUS COMANDOS
 *
 * Los comandos se escriben en la consola del servidor o, donde no hay consola (Railway), en el chat del número
 * vinculado consigo mismo.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { DetectedEarthquake } from '../seedlink/earthquake-types';
import { buildReport, QuakeReporter, type ReporterState } from './quake-reporter';
import { WhatsAppClient, type WhatsAppGroup } from './whatsapp-client';

const DEFAULT_STATE = { enabled: false, minMagnitude: 4.5 };
const MAX_GROUPS = 3;
const ON_RAILWAY = Boolean(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME);
// Nombre de este servidor en las respuestas, por si el número está vinculado en dos
const SERVER_NAME = ON_RAILWAY ? 'Railway' : 'computadora';
const CHAT_ACTIONS = ['estado', 'ayuda', 'vincular', 'grupos', 'grupo', 'magnitud', 'prueba', 'activar', 'pausar', 'desvincular'];
// Los títulos de los reportes que se envían a los grupos
const REPORT_TITLE = /^\*(Sismo M|Actualización: sismo|Corrección\*)/;

// Para la prueba, si aún no hay sismos en el historial
const EXAMPLE_QUAKE: Partial<DetectedEarthquake> = { latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 5.2, maxIntensity: 4, location: 'Sismo de ejemplo, costa de Oaxaca' };

const HELP = `  whatsapp vincular [número] - Vincula el número con un código QR, o con un código de 8 letras si das el número
  whatsapp grupos       - Lista los grupos del número vinculado
  whatsapp grupo [n]    - Elige hasta 3 grupos para los reportes (ej: whatsapp grupo 1 4 5)
  whatsapp magnitud [m] - Magnitud mínima que se reporta (ej: whatsapp magnitud 4.5)
  whatsapp prueba       - Envía un reporte de prueba al propio número, no a los grupos
  whatsapp activar      - Empieza a enviar reportes a los grupos
  whatsapp pausar       - Deja de enviar reportes
  whatsapp desvincular  - Cierra la sesión de WhatsApp
En el chat del número consigo mismo se escriben igual, sin la palabra whatsapp.`;

/** En Railway la sesión va en el volumen del servicio, para que no se pierda al actualizar */
export function defaultWhatsAppDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WHATSAPP_DIR) return env.WHATSAPP_DIR;
  if (env.RAILWAY_VOLUME_MOUNT_PATH) return path.join(env.RAILWAY_VOLUME_MOUNT_PATH, 'whatsapp');
  // Fuera del proyecto: la sesión no debe llegar a GitHub ni sincronizarse en la nube con la carpeta
  return path.join(os.homedir(), '.sismosmex', 'whatsapp');
}

/** Número con código de país, solo dígitos; vacío si no lo parece */
export function normalizePhone(value: string): string {
  const digits = value.replace(/[\s()+-]/g, '');
  return /^\d{11,15}$/.test(digits) ? digits : '';
}

/** Un comando escrito en el chat del número consigo mismo; null si es otra cosa (una nota, un reporte de prueba) */
export function parseChatCommand(text: string): { action: string; values: string[] } | null {
  const words = text.trim().split(/\s+/);
  const addressed = words[0]?.toLowerCase() === 'whatsapp';
  if (addressed) words.shift();
  const action = (words.shift() ?? 'estado').toLowerCase();
  if (!CHAT_ACTIONS.includes(action) && !addressed) return null;
  return { action, values: words };
}

export class WhatsAppReports {
  private readonly dir: string;
  private readonly state: ReporterState;
  private readonly reporter: QuakeReporter;
  private readonly client: WhatsAppClient;
  private listedGroups: WhatsAppGroup[] = [];
  private started = false;
  private getHistory: () => DetectedEarthquake[] = () => [];

  constructor(dir = defaultWhatsAppDir()) {
    this.dir = dir;
    this.state = this.load();
    this.client = new WhatsAppClient(path.join(dir, 'sesion'), (jid) => this.state.groups.some(({ id }) => id === jid), {
      onOpen: () => void this.reporter.flush(),
      onOwnChatMessage: (text, chat) => void this.chatCommand(text, chat),
      onOwnGroupMessage: (text) => void this.reportFromAnotherServer(text),
    });
    this.reporter = new QuakeReporter(this.state, () => this.save(), (groupId, message) => this.client.send(groupId, message));
  }

  /** Solo el servidor lo llama: hasta entonces no hay conexión ni reportes */
  start(getHistory: () => DetectedEarthquake[] = () => []): void {
    this.started = true;
    this.getHistory = getHistory;
    const fail = (err: Error) => console.warn(`[WhatsApp] No se pudo conectar: ${err.message}`);
    if (this.client.isLinked) {
      this.client.connect().catch(fail);
      return;
    }
    // Sin consola (Railway) el número se vincula solo al arrancar, con un código en los registros
    if (!process.env.WHATSAPP_NUMERO) return;
    const phone = normalizePhone(process.env.WHATSAPP_NUMERO);
    if (!phone) {
      console.warn('[WhatsApp] WHATSAPP_NUMERO debe tener el código de país y solo números, por ejemplo 5215512345678.');
      return;
    }
    if (ON_RAILWAY && !process.env.WHATSAPP_DIR && !process.env.RAILWAY_VOLUME_MOUNT_PATH) {
      console.warn('[WhatsApp] El servicio no tiene volumen: la sesión se perderá en cada despliegue. Agrega un volumen en Railway.');
    }
    this.client.link(phone).catch(fail);
  }

  handleEvent(event: DetectedEarthquake): void {
    if (!this.started) return;
    try {
      this.reporter.handleEvent(event);
    } catch (err) {
      // Un fallo aquí no debe afectar la detección
      console.error('[WhatsApp] Error al preparar el reporte:', err);
    }
  }

  handleCancelled(eventId: string): void {
    if (this.started) this.reporter.handleCancelled(eventId);
  }

  async command([action = '', ...values]: string[], history: DetectedEarthquake[]): Promise<void> {
    try {
      console.log(`\n${await this.run(action.toLowerCase(), values, history)}`);
    } catch (err) {
      console.log(`\n[WhatsApp] ${(err as Error).message}`);
    }
  }

  private async run(action: string, values: string[], history: DetectedEarthquake[]): Promise<string> {
    switch (action) {
      case 'vincular': {
        if (this.client.status === 'conectado') return '[WhatsApp] Ya está conectado.';
        const phone = normalizePhone(values.join(''));
        if (values.length > 0 && !phone) return '[WhatsApp] Escribe el número con código de país y solo números, por ejemplo: whatsapp vincular 5215512345678';
        await this.client.link(phone);
        return phone ? '[WhatsApp] Pidiendo el código de vinculación...' : '[WhatsApp] Conectando...';
      }

      case 'grupos':
        if (values.length > 0) return this.run('grupo', values, history);
        this.listedGroups = await this.client.groups();
        if (this.listedGroups.length === 0) return '[WhatsApp] El número vinculado no está en ningún grupo.';
        return ['[WhatsApp] Grupos:', ...this.listedGroups.map(({ name, members }, i) => `  ${i + 1}. ${name} (${members} personas)`), 'Elige hasta 3 con sus números, por ejemplo: whatsapp grupo 1 4 5'].join('\n');

      case 'grupo': {
        const numbers = [...new Set(values.join(' ').split(/[\s,]+/).filter((value) => /^\d+$/.test(value)))];
        const chosen = numbers.map((number) => this.listedGroups[Number(number) - 1]);
        if (chosen.length === 0 || chosen.includes(undefined as never)) return '[WhatsApp] Primero escribe "whatsapp grupos" y luego "whatsapp grupo" con números de la lista.';
        if (chosen.length > MAX_GROUPS) return `[WhatsApp] Se pueden elegir hasta ${MAX_GROUPS} grupos.`;
        // Cambiar de grupos siempre pausa: nada llega a los nuevos hasta activarlos
        this.reporter.clear();
        Object.assign(this.state, { groups: chosen.map(({ id, name }) => ({ id, name })), enabled: false });
        this.save();
        return ['[WhatsApp] Grupos elegidos:', ...chosen.map(({ name, members }) => `  - ${name} (${members} personas)`), 'Para empezar a enviar reportes escribe: whatsapp activar'].join('\n');
      }

      case 'magnitud': {
        const magnitude = Number(values[0]?.replace(',', '.'));
        if (!(magnitude >= 2 && magnitude <= 9)) return '[WhatsApp] Escribe una magnitud de 2 a 9, por ejemplo: whatsapp magnitud 4.5';
        this.state.minMagnitude = magnitude;
        this.save();
        return `[WhatsApp] Se reportarán los sismos desde M ${magnitude}.`;
      }

      case 'prueba': {
        const event = history.find(({ status, isInter }) => status === 'CONFIRMED' && !isInter) ?? { ...EXAMPLE_QUAKE, timeEpoch: Date.now() } as DetectedEarthquake;
        await this.client.send(await this.client.ownChat(), buildReport(event, 'PRUEBA: sismo'));
        return '[WhatsApp] Reporte de prueba enviado al chat del propio número.';
      }

      case 'activar':
        if (this.state.groups.length === 0) return '[WhatsApp] Primero elige los grupos: whatsapp grupos';
        this.state.enabled = true;
        this.save();
        return `[WhatsApp] Reportes activados para sismos desde M ${this.state.minMagnitude} en: ${this.groupNames}.`;

      case 'pausar':
        this.reporter.clear();
        this.state.enabled = false;
        this.save();
        return '[WhatsApp] Reportes en pausa.';

      case 'desvincular':
        this.reporter.clear();
        Object.assign(this.state, { enabled: false, groups: [] });
        this.save();
        await this.client.unlink();
        return '[WhatsApp] Número desvinculado.';

      case '':
        return [
          `[WhatsApp] Estado: ${this.client.status}${this.client.linkedNumber ? ` (número ${this.client.linkedNumber})` : ''}`,
          `  Grupos: ${this.groupNames || 'sin elegir'}`,
          `  Reportes: ${this.state.enabled ? `activados desde M ${this.state.minMagnitude}` : 'en pausa'}`,
          HELP,
        ].join('\n');

      default:
        return `[WhatsApp] No entendí "${action}". Los comandos son:\n${HELP}`;
    }
  }

  private get groupNames(): string {
    return this.state.groups.map(({ name }) => name).join(', ');
  }

  /** Comando escrito en el chat del número consigo mismo; la respuesta llega al mismo chat */
  private async chatCommand(text: string, chat: string): Promise<void> {
    const command = parseChatCommand(text);
    if (!command) return;
    const { action, values } = command;
    console.log(`[WhatsApp] Comando desde el chat del número: ${action}`);
    const reply = (answer: string) => this.client.send(chat, { text: answer.replace(/^\[WhatsApp\]/, `[SismosMex · ${SERVER_NAME}]`) });
    try {
      if (action === 'vincular') return await reply('[WhatsApp] Este número ya está vinculado.');
      // Después de desvincular ya no se puede responder
      if (action === 'desvincular') await reply('[WhatsApp] Desvinculando el número...');
      const answer = await this.run(['estado', 'ayuda'].includes(action) ? '' : action, values, this.getHistory());
      if (action !== 'desvincular') await reply(answer);
    } catch (err) {
      await reply(`[WhatsApp] ${(err as Error).message}`).catch(() => {});
    }
  }

  /**
   * El mismo número envió un reporte a los grupos desde otro servidor. Para que no lleguen repetidos, la computadora le
   * deja los envíos a Railway
   */
  private async reportFromAnotherServer(text: string): Promise<void> {
    if (!REPORT_TITLE.test(text) || !this.state.enabled) return;
    if (ON_RAILWAY) {
      console.warn('[WhatsApp] Otro servidor con este mismo número también envía reportes a los grupos: pausa los reportes de ese servidor.');
      return;
    }
    this.reporter.clear();
    this.state.enabled = false;
    this.save();
    const notice = '[WhatsApp] Otro servidor con este mismo número ya envía reportes a los grupos. Los de esta computadora se pausaron para que no lleguen repetidos.';
    console.warn(notice);
    await this.client.send(await this.client.ownChat(), { text: notice.replace('[WhatsApp]', '[SismosMex · computadora]') }).catch(() => {});
  }

  private get file(): string {
    return path.join(this.dir, 'reportes.json');
  }

  private load(): ReporterState {
    try {
      return { ...DEFAULT_STATE, groups: [], sent: [], ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      return { ...DEFAULT_STATE, groups: [], sent: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }
}
