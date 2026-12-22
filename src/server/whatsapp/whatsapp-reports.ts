/**
 * REPORTES DE SISMOS Y ALERTAS DE TSUNAMI EN GRUPOS Y EN UN CANAL DE WHATSAPP, Y SUS COMANDOS
 *
 * Los comandos se escriben en la consola del servidor o por WhatsApp: en el chat del número vinculado consigo mismo o
 * desde el número de un administrador. Los mensajes de cualquier otro número no se atienden.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { generateDisplayId, type DetectedEarthquake } from '../seedlink/earthquake-types';
import { infoCommand, InfoMessages } from '../seedlink/info-messages';
import { buildDrill, type TsunamiState } from '../tsunami/tsunami-service';
import { buildReport, channelAudience, QuakeReporter, testQuake, type ReporterState } from './quake-reporter';
import { buildTsunamiMessage, channelTsunamiAudience, TsunamiReporter } from './tsunami-reporter';
import { WhatsAppClient, type WhatsAppGroup } from './whatsapp-client';

const DEFAULT_STATE = { enabled: false, minMagnitude: 4.5 };
const MAX_GROUPS = 3;
// Servidor en la nube (Railway): ahí no hay consola y es el que debe enviar los reportes
const HOSTED = Boolean(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME);
const CHAT_ACTIONS = ['estado', 'ayuda', 'vincular', 'grupos', 'grupo', 'magnitud', 'prueba', 'activar', 'pausar', 'canal', 'admins', 'admin', 'desvincular', 'alerta', 'info', 'sismos', 'cancelar', 'borrar', 'discord'];
// Duración de la alerta sísmica que se dispara por WhatsApp (segundos)
const ALERT_SECONDS = { default: 45, min: 5, max: 300 };
// Sismos del historial que lista el comando "sismos"
const LIST_RECENT = 10;
const SHORT_DATE = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// Los títulos de los reportes que se envían a los grupos
const REPORT_TITLE = /^\*(Sismo M|Actualización: (sismo|alerta de tsunami)|Corrección\*|Alerta de tsunami|Fin de la alerta de tsunami)/;

const CHANNEL_HELP = `  whatsapp canal [enlace] - Elige el canal del número con su enlace (https://whatsapp.com/channel/...)
  whatsapp canal activar - Publica en el canal todos los sismos de México, los preliminares del monitor y los del extranjero desde M 6.5
  whatsapp canal magnitud [m] - Magnitud mínima del canal (0: todos los sismos)
  whatsapp canal prueba - Publica un reporte de prueba en el canal
  whatsapp canal pausar - Deja de publicar en el canal ("whatsapp canal quitar" lo olvida)`;

const HELP = `  whatsapp vincular [número] - Vincula el número con un código QR, o con un código de 8 letras si das el número
  whatsapp grupos       - Lista los grupos del número vinculado
  whatsapp grupo [n]    - Elige hasta 3 grupos para los reportes (ej: whatsapp grupo 1 4 5)
  whatsapp grupo prueba [n] - Elige el grupo de prueba ("whatsapp grupo prueba quitar" lo quita)
  whatsapp magnitud [m] - Magnitud mínima que se reporta (ej: whatsapp magnitud 4.5)
  whatsapp prueba       - Envía un reporte de prueba al grupo de prueba o, si no hay, a quien lo pide
  whatsapp prueba tsunami - Lo mismo, con una alerta de tsunami de prueba
  whatsapp activar      - Empieza a enviar reportes y alertas de tsunami a los grupos
  whatsapp pausar       - Deja de enviar reportes
${CHANNEL_HELP}
  whatsapp alerta [s]   - Hace sonar la alerta sísmica en los monitores conectados (45 s; "alerta stop" la detiene).
                          No se envía a los grupos ni al canal
  whatsapp info [mensaje] [duración] [color] - Pone un mensaje bajo el reloj de los monitores y el narrador lo lee
                          (ej: info Mantenimiento a las 10 pm 5m azul; "info stop" lo quita). No se envía a los grupos
  whatsapp sismos       - Sismos en curso y los últimos del historial, con su código
  whatsapp cancelar [código] - Cancela un sismo en curso (sin código, el único en curso o las simulaciones;
                          "cancelar todos"): suena la desconfirmación y, si ya se reportó a los grupos, les llega una corrección
  whatsapp borrar [código] - Quita un sismo del historial, sin sonido ni mensajes ("borrar todo" vacía el historial)
  whatsapp admins       - Números que pueden dar comandos por WhatsApp
  whatsapp admin agregar [número] - Agrega un administrador (también: admin quitar [número])
  whatsapp desvincular  - Cierra la sesión de WhatsApp
Por WhatsApp se escriben igual, sin la palabra whatsapp: en el chat del número consigo mismo o desde un administrador.`;

// La misma lista para WhatsApp: por secciones, con cada comando como se escribe en el chat (sin "whatsapp" delante)
const CHAT_HELP = `*Comandos* (escríbelos tal cual)

*Sismos*
• \`sismos\` — los sismos en curso y los últimos, con su código
• \`cancelar [código]\` — cancela un sismo en curso; sin código, el único en curso o las simulaciones (\`cancelar todos\` cancela todos). Suena la desconfirmación y, si ya se reportó, los grupos reciben una corrección
• \`borrar [código]\` — lo quita del historial, sin sonido ni mensajes (\`borrar todo\` vacía el historial)
• \`alerta [segundos]\` — hace sonar la alerta sísmica en los monitores conectados (45 s si no pones cuántos); \`alerta stop\` la detiene. No llega a los grupos ni al canal
• \`info [mensaje] [duración] [color]\` — pone un mensaje bajo el reloj de los monitores y el narrador lo lee (ej. \`info Mantenimiento a las 10 pm 5m azul\`; 30 s y amarillo si no los pones). Colores: amarillo, naranja, rojo, verde, azul, celeste, morado, rosa, blanco, gris o negro. \`info stop\` lo quita

*Reportes en los grupos*
• \`activar\` / \`pausar\` — empieza o deja de enviar los reportes y las alertas de tsunami
• \`magnitud [m]\` — magnitud mínima que se reporta (ej. \`magnitud 4.5\`)
• \`grupos\` — lista los grupos del número
• \`grupo [n]\` — elige hasta 3 grupos (ej. \`grupo 1 4 5\`)
• \`grupo prueba [n]\` — elige el grupo de prueba (\`grupo prueba quitar\` lo quita)
• \`prueba\` / \`prueba tsunami\` — envía un reporte o una alerta de tsunami de prueba

*Canal*
• \`canal [enlace]\` — elige el canal con su enlace
• \`canal activar\` / \`canal pausar\` — publica o deja de publicar (\`canal quitar\` lo olvida)
• \`canal magnitud [m]\` — magnitud mínima del canal (0: todos los sismos)
• \`canal prueba\` — publica un reporte de prueba

*Discord*
• \`discord\` — estado de los reportes de Discord
• \`discord activar\` / \`discord pausar\` — publica o deja de publicar
• \`discord magnitud [m]\` — magnitud mínima (0: todos los sismos)
• \`discord prueba\` / \`discord prueba tsunami\` — publica una prueba

*Número*
• \`estado\` o \`ayuda\` — muestra este mensaje
• \`admins\` — quién puede dar comandos
• \`admin agregar [número]\` / \`admin quitar [número]\`
• \`desvincular\` — cierra la sesión de WhatsApp`;

// En las respuestas por WhatsApp los ejemplos van sin la palabra "whatsapp" ("whatsapp canal prueba" → "canal prueba")
const CONSOLE_PREFIX = new RegExp(`\\bwhatsapp (?=(${CHAT_ACTIONS.join('|')})\\b)`, 'g');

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

/** El mismo número escrito de distintas formas: en México WhatsApp antepone un 1 a los celulares (521...) */
export function phoneKey(value: string): string {
  const digits = value.replace(/\D/g, '');
  return /^521\d{10}$/.test(digits) ? `52${digits.slice(3)}` : digits;
}

/** Un comando escrito por WhatsApp; null si es otra cosa (una nota, un reporte de prueba), salvo con `strict` */
export function parseChatCommand(text: string, strict = false): { action: string; values: string[] } | null {
  const words = text.trim().split(/\s+/);
  const addressed = strict || words[0]?.toLowerCase() === 'whatsapp';
  if (words[0]?.toLowerCase() === 'whatsapp') words.shift();
  const action = (words.shift() ?? 'estado').toLowerCase();
  if (!CHAT_ACTIONS.includes(action) && !addressed) return null;
  return { action, values: words };
}

export interface RunningSimulation {
  number: number;
  code: string;
  magnitude: number;
  location: string;
}

/** Lo que necesitan los comandos sismos, cancelar y borrar; lo conecta el servidor */
export interface QuakeControl {
  active(): DetectedEarthquake[];
  history(): DetectedEarthquake[];
  /** Cancela las simulaciones (sin código, todas; con el código de su sismo o su número, solo esa). Devuelve cuántas */
  stopSimulation(code?: string): number | boolean;
  /** Simulaciones en curso, para listarlas en "sismos" */
  simulations?(): RunningSimulation[];
  cancel(code?: string): { cancelled: boolean; message: string };
  remove(code: string): { removed?: DetectedEarthquake; matches: DetectedEarthquake[] };
  clearAll(): number;
}

const quakeCode = (e: DetectedEarthquake) => (e.displayId || generateDisplayId(e.id)).toUpperCase().replace(/^#/, '');
const sameQuake = (code: string) => {
  const clean = code.trim().toUpperCase().replace(/^#/, '');
  return (e: DetectedEarthquake) => quakeCode(e) === clean || (e.id || '').toUpperCase() === clean;
};
function quakeLine(e: DetectedEarthquake): string {
  const tag = e.status === 'PRELIMINARY' ? ' (preliminar)' : e.confirmationBasis === 'SSN' ? ' (SSN)' : '';
  return `  ${quakeCode(e)} · M ${Number(e.magnitude || 0).toFixed(1)}, ${e.location}, ${SHORT_DATE.format(e.timeEpoch || Date.now())}${tag}`;
}

export class WhatsAppReports {
  private readonly dir: string;
  private readonly state: ReporterState;
  private readonly reporter: QuakeReporter;
  private readonly tsunamis: TsunamiReporter;
  private readonly channelReporter: QuakeReporter;
  private readonly channelTsunamis: TsunamiReporter;
  private readonly client: WhatsAppClient;
  private listedGroups: WhatsAppGroup[] = [];
  private started = false;
  private getHistory: () => DetectedEarthquake[] = () => [];
  /** Hace sonar (segundos) o detiene (0) la alerta sísmica en los monitores conectados; lo conecta el servidor */
  onSeismicAlert: (seconds: number) => void = () => {};
  /** El mensaje informativo de los monitores (comando info); lo conecta el servidor */
  infoMessages = new InfoMessages(() => {});
  /** El comando discord, para manejar esos reportes sin consola; lo conecta el servidor */
  onDiscord: (values: string[]) => Promise<string> = async () => 'El servidor no está listo.';
  /** Sismos del monitor para los comandos sismos, cancelar y borrar; lo conecta el servidor */
  quakeControl: QuakeControl = {
    active: () => [],
    history: () => [],
    stopSimulation: () => false,
    cancel: () => ({ cancelled: false, message: 'El servidor no está listo.' }),
    remove: () => ({ matches: [] }),
    clearAll: () => 0,
  };

  constructor(dir = defaultWhatsAppDir()) {
    this.dir = dir;
    this.state = this.load();
    const isWatchedGroup = (jid: string) => this.state.groups.some(({ id }) => id === jid) || this.state.testGroup?.id === jid;
    this.client = new WhatsAppClient(path.join(dir, 'sesion'), isWatchedGroup, {
      onOpen: () => {
        void this.reporter.flush();
        void this.channelReporter.flush();
      },
      onOwnChatMessage: (text, chat) => void this.chatCommand(text, chat),
      onOwnGroupMessage: (text) => void this.reportFromAnotherServer(text),
      // Cualquier otro número se ignora sin responder
      onDirectMessage: (text, chat, sender) => void (this.isAdmin(sender) && this.chatCommand(text, chat, true)),
    });
    this.reporter = new QuakeReporter(this.state, () => this.save(), (groupId, message) => this.client.send(groupId, message));
    this.tsunamis = new TsunamiReporter(this.state, () => this.save(), (message) => this.reporter.broadcast(message));
    // El canal tiene sus propias reglas y su propia cola
    this.channelReporter = new QuakeReporter(this.state, () => this.save(), (jid, message) => this.client.send(jid, message), undefined, channelAudience(this.state));
    this.channelTsunamis = new TsunamiReporter(this.state, () => this.save(), (message) => this.channelReporter.broadcast(message), undefined, channelTsunamiAudience(this.state));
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
    if (HOSTED && !process.env.WHATSAPP_DIR && !process.env.RAILWAY_VOLUME_MOUNT_PATH) {
      console.warn('[WhatsApp] El servidor no tiene un volumen: la sesión se perderá en cada actualización.');
    }
    this.client.link(phone).catch(fail);
  }

  handleEvent(event: DetectedEarthquake): void {
    if (!this.started) return;
    for (const reporter of [this.reporter, this.channelReporter]) {
      try {
        reporter.handleEvent(event);
      } catch (err) {
        // Un fallo aquí no debe afectar la detección ni a los demás envíos
        console.error('[WhatsApp] Error al preparar el reporte:', err);
      }
    }
  }

  handleCancelled(eventId: string): void {
    if (!this.started) return;
    this.reporter.handleCancelled(eventId);
    this.channelReporter.handleCancelled(eventId);
  }

  /** Alertas oficiales de tsunami vigentes */
  handleTsunami(state: TsunamiState): void {
    if (!this.started) return;
    for (const reporter of [this.tsunamis, this.channelTsunamis]) {
      try {
        reporter.handleState(state);
      } catch (err) {
        console.error('[WhatsApp] Error al preparar la alerta de tsunami:', err);
      }
    }
  }

  /** Administradores de la variable WHATSAPP_ADMINS y los agregados con "whatsapp admin agregar" */
  isAdmin(phone: string): boolean {
    return this.admins.some(({ key }) => key === phoneKey(phone));
  }

  private get admins(): { number: string; key: string; fixed: boolean }[] {
    const fixed = (process.env.WHATSAPP_ADMINS ?? '').split(/[,;]/).map(normalizePhone).filter(Boolean);
    return [...fixed.map((number) => ({ number, fixed: true })), ...this.state.admins.map((number) => ({ number, fixed: false }))]
      .map((admin) => ({ ...admin, key: phoneKey(admin.number) }));
  }

  async command([action = '', ...values]: string[], history: DetectedEarthquake[]): Promise<void> {
    try {
      console.log(`\n${await this.run(action.toLowerCase(), values, history)}`);
    } catch (err) {
      console.log(`\n[WhatsApp] ${(err as Error).message}`);
    }
  }

  /** @param chat el chat de WhatsApp que pidió el comando; la prueba llega ahí si no hay grupo de prueba */
  private async run(action: string, values: string[], history: DetectedEarthquake[], chat = ''): Promise<string> {
    switch (action) {
      case 'vincular': {
        if (this.client.status === 'conectado') return '[WhatsApp] Ya está conectado.';
        const phone = normalizePhone(values.join(''));
        if (values.length > 0 && !phone) return '[WhatsApp] Escribe el número con código de país y solo números, por ejemplo: whatsapp vincular 5215512345678';
        await this.client.link(phone);
        return phone ? '[WhatsApp] Pidiendo el código de vinculación...' : '[WhatsApp] Conectando...';
      }

      case 'grupos':
        if (values.length > 0) return this.run('grupo', values, history, chat);
        this.listedGroups = await this.client.groups();
        if (this.listedGroups.length === 0) return '[WhatsApp] El número vinculado no está en ningún grupo.';
        return ['[WhatsApp] Grupos:', ...this.listedGroups.map(({ name, members }, i) => `  ${i + 1}. ${name} (${members} personas)`), 'Elige hasta 3 con sus números, por ejemplo: whatsapp grupo 1 4 5'].join('\n');

      case 'grupo': {
        if (values[0]?.toLowerCase() === 'prueba') return this.chooseTestGroup(values[1] ?? '');
        const numbers = [...new Set(values.join(' ').split(/[\s,]+/).filter((value) => /^\d+$/.test(value)))];
        const chosen = numbers.map((number) => this.listedGroups[Number(number) - 1]);
        if (chosen.length === 0 || chosen.includes(undefined as never)) return '[WhatsApp] Primero escribe "whatsapp grupos" y luego "whatsapp grupo" con números de la lista.';
        if (chosen.length > MAX_GROUPS) return `[WhatsApp] Se pueden elegir hasta ${MAX_GROUPS} grupos.`;
        // Cambiar de grupos siempre pausa: nada llega a los nuevos hasta activarlos
        this.clearPending();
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
        if (values[0]?.toLowerCase() === 'tsunami') return this.sendTsunamiTest(chat);
        const { testGroup } = this.state;
        await this.client.send(testGroup?.id || chat || await this.client.ownChat(), buildReport(testQuake(history), 'PRUEBA: sismo'));
        return `[WhatsApp] Reporte de prueba enviado ${testGroup ? `al grupo de prueba "${testGroup.name}"` : chat ? 'a este chat' : 'al chat del propio número'}.`;
      }

      case 'activar':
        if (this.state.groups.length === 0) return '[WhatsApp] Primero elige los grupos: whatsapp grupos';
        this.state.enabled = true;
        this.save();
        return `[WhatsApp] Reportes activados para sismos desde M ${this.state.minMagnitude} y alertas de tsunami en: ${this.groupNames}.`;

      case 'pausar':
        this.clearPending();
        this.state.enabled = false;
        this.save();
        return '[WhatsApp] Reportes en pausa.';

      case 'canal':
        return this.channelCommand(values, history);

      case 'alerta': {
        if (['stop', 'detener'].includes(values[0]?.toLowerCase() ?? '')) {
          this.onSeismicAlert(0);
          return '[WhatsApp] Alerta sísmica detenida en los monitores.';
        }
        const seconds = values[0] ? Math.round(Number(values[0])) : ALERT_SECONDS.default;
        if (!(seconds >= ALERT_SECONDS.min && seconds <= ALERT_SECONDS.max)) {
          return `[WhatsApp] Escribe los segundos, de ${ALERT_SECONDS.min} a ${ALERT_SECONDS.max} (ej: alerta 45), o "alerta stop" para detenerla.`;
        }
        this.onSeismicAlert(seconds);
        return `[WhatsApp] Alerta sísmica sonando en los monitores conectados durante ${seconds} s. No se envía a los grupos. Para detenerla: alerta stop`;
      }

      case 'info':
        return `[WhatsApp] ${infoCommand(values, this.infoMessages)}`;

      case 'discord':
        return `[WhatsApp] ${await this.onDiscord(values)}`;

      case 'sismos':
        return this.quakeList();

      case 'cancelar':
        return this.cancelQuake(values);

      case 'borrar':
        return this.removeQuake(values);

      case 'admins':
        return this.adminList();

      case 'admin': {
        const verb = values[0]?.toLowerCase();
        const number = normalizePhone(values.slice(1).join(''));
        if (!['agregar', 'quitar'].includes(verb) || !number) return '[WhatsApp] Escribe el número con código de país, por ejemplo: whatsapp admin agregar 528331234567 (o admin quitar)';
        const key = phoneKey(number);
        if (verb === 'agregar' && !this.isAdmin(number)) this.state.admins.push(number);
        if (verb === 'quitar') {
          if (this.admins.some((admin) => admin.key === key && admin.fixed)) return '[WhatsApp] Ese número está en la variable WHATSAPP_ADMINS: quítalo de ahí.';
          this.state.admins = this.state.admins.filter((admin) => phoneKey(admin) !== key);
        }
        this.save();
        return this.adminList();
      }

      case 'desvincular':
        this.clearPending();
        this.clearChannel();
        Object.assign(this.state, { enabled: false, groups: [], channel: null });
        this.save();
        await this.client.unlink();
        return '[WhatsApp] Número desvinculado.';

      case '': {
        const status = [
          ['Grupos', this.groupNames || 'sin elegir'],
          ['Grupo de prueba', this.state.testGroup?.name ?? 'ninguno (las pruebas llegan a quien las pide)'],
          ['Canal', this.state.channel ? `${this.state.channel.name} (${this.state.channel.enabled ? 'publicando' : 'en pausa'})` : 'sin elegir'],
          ['Administradores', String(this.admins.length)],
          ['Reportes', this.state.enabled ? `activados desde M ${this.state.minMagnitude}, y alertas de tsunami` : 'en pausa'],
        ];
        const connection = `${this.client.status}${this.client.linkedNumber ? ` (número ${this.client.linkedNumber})` : ''}`;
        // Por WhatsApp: el estado en viñetas y la lista de comandos por secciones
        if (chat) return [`[WhatsApp] *Estado:* ${connection}`, ...status.map(([label, value]) => `• ${label}: ${value}`), '', CHAT_HELP].join('\n');
        return [`[WhatsApp] Estado: ${connection}`, ...status.map(([label, value]) => `  ${label}: ${value}`), HELP].join('\n');
      }

      default:
        return `[WhatsApp] No entendí "${action}". Los comandos son:\n${chat ? `\n${CHAT_HELP}` : HELP}`;
    }
  }

  /** Deja de enviar lo que estaba en espera */
  private clearPending(): void {
    this.reporter.clear();
    this.tsunamis.clear();
  }

  /** Con los boletines del sismo de Chiapas de julio de 2026 */
  private async sendTsunamiTest(chat: string): Promise<string> {
    const message = buildTsunamiMessage(buildDrill(), 'PRUEBA: alerta de tsunami');
    const [title, ...rest] = message.text.split('\n');
    message.text = [title, '_Esto es una prueba: no hay ninguna alerta de tsunami vigente._', ...rest].join('\n');
    const { testGroup } = this.state;
    await this.client.send(testGroup?.id || chat || await this.client.ownChat(), message);
    return `[WhatsApp] Alerta de tsunami de prueba enviada ${testGroup ? `al grupo de prueba "${testGroup.name}"` : chat ? 'a este chat' : 'al chat del propio número'}.`;
  }

  private get groupNames(): string {
    return this.state.groups.map(({ name }) => name).join(', ');
  }

  private clearChannel(): void {
    this.channelReporter.clear();
    this.channelTsunamis.clear();
  }

  private get channelScope(): string {
    const min = this.state.channel?.minMagnitude ?? 0;
    return `${min > 0 ? `los sismos de México desde M ${min}` : 'todos los sismos de México'}, con los reportes preliminares del monitor y sus ` +
      'actualizaciones, los sismos del extranjero desde M 6.5 y las alertas de tsunami';
  }

  private async channelCommand([verb = '', ...values]: string[], history: DetectedEarthquake[]): Promise<string> {
    const invite = verb.match(/whatsapp\.com\/channel\/([\w-]+)/i)?.[1];
    if (invite) return this.chooseChannel(invite);
    const { channel } = this.state;
    const action = verb.toLowerCase();
    if (!channel) {
      return action ? '[WhatsApp] Primero elige el canal con su enlace, por ejemplo: whatsapp canal https://whatsapp.com/channel/...' : `[WhatsApp] Canal: sin elegir. Los comandos del canal son:\n${CHANNEL_HELP}`;
    }
    switch (action) {
      case '':
        return [
          `[WhatsApp] Canal: ${channel.name}`,
          ...(channel.link ? [`  Enlace: ${channel.link}`] : []),
          `  Publicaciones: ${channel.enabled ? `activadas: ${this.channelScope}` : 'en pausa'}`,
        ].join('\n');

      case 'activar':
        channel.enabled = true;
        this.save();
        return `[WhatsApp] El canal "${channel.name}" recibirá ${this.channelScope}.`;

      case 'pausar':
        this.clearChannel();
        channel.enabled = false;
        this.save();
        return '[WhatsApp] Publicaciones del canal en pausa.';

      case 'magnitud': {
        const value = values[0]?.replace(',', '.') ?? '';
        const magnitude = value ? Number(value) : NaN;
        if (!(magnitude >= 0 && magnitude <= 9)) return '[WhatsApp] Escribe una magnitud de 0 a 9 (0: todos los sismos), por ejemplo: whatsapp canal magnitud 3';
        channel.minMagnitude = magnitude;
        this.save();
        return `[WhatsApp] El canal recibirá ${this.channelScope}.`;
      }

      case 'prueba': {
        const withPicture = await this.client.publish(channel.id, buildReport(testQuake(history), 'PRUEBA: sismo'));
        return withPicture
          ? `[WhatsApp] WhatsApp confirmó el reporte de prueba en el canal "${channel.name}".`
          : `[WhatsApp] Se publicó el reporte de prueba en el canal "${channel.name}", pero WhatsApp no aceptó la imagen: salió solo el texto.`;
      }

      case 'quitar':
        this.clearChannel();
        this.state.channel = null;
        this.save();
        return '[WhatsApp] Sin canal: ya no se publicará en él.';

      default:
        return `[WhatsApp] No entendí "canal ${verb}". Los comandos del canal son:\n${CHANNEL_HELP}`;
    }
  }

  /** Solo se puede publicar en un canal del que el número es dueño o administrador */
  private async chooseChannel(invite: string): Promise<string> {
    const found = await this.client.channel(invite);
    if (!found) return '[WhatsApp] No encontré ese canal: revisa el enlace.';
    if (found.isAdmin === false) {
      return `[WhatsApp] El número del bot no es administrador del canal "${found.name}". Crea el canal desde WhatsApp en el teléfono del chip, o agrega el número como administrador.`;
    }
    const previous = this.state.channel;
    this.clearChannel();
    this.state.channel = previous?.id === found.id
      ? { ...previous, name: found.name, link: found.link || previous.link }
      : { id: found.id, name: found.name, link: found.link, enabled: false, minMagnitude: 0, sent: [], tsunamis: [] };
    this.save();
    return `[WhatsApp] Canal elegido: ${found.name}. Para empezar a publicar escribe: whatsapp canal activar`;
  }

  private chooseTestGroup(value: string): string {
    if (value.toLowerCase() === 'quitar') {
      this.state.testGroup = null;
      this.save();
      return '[WhatsApp] Sin grupo de prueba: las pruebas llegarán a quien las pida.';
    }
    const group = /^\d+$/.test(value) ? this.listedGroups[Number(value) - 1] : undefined;
    if (!group) return '[WhatsApp] Primero escribe "whatsapp grupos" y luego "whatsapp grupo prueba" con un número de la lista.';
    this.state.testGroup = { id: group.id, name: group.name };
    this.save();
    return `[WhatsApp] Grupo de prueba: ${group.name}. Para enviarle un reporte de prueba escribe: whatsapp prueba`;
  }

  /** Sismos en curso y los últimos del historial, con el código que usan cancelar y borrar */
  private quakeList(): string {
    const active = this.quakeControl.active();
    const activeIds = new Set(active.map((e) => e.id));
    const recent = this.quakeControl.history().filter((e) => !activeIds.has(e.id))
      .sort((a, b) => (b.timeEpoch || 0) - (a.timeEpoch || 0)).slice(0, LIST_RECENT);
    const simulations = this.quakeControl.simulations?.() ?? [];
    return [
      active.length > 0 ? '[WhatsApp] Sismos en curso:' : '[WhatsApp] No hay sismos en curso.',
      ...active.map(quakeLine),
      ...(simulations.length > 0
        ? ['Simulaciones en curso:', ...simulations.map((s) => `  ${s.code} · M ${s.magnitude.toFixed(1)}, ${s.location} (simulación ${s.number})`)]
        : []),
      ...(recent.length > 0 ? ['Últimos del historial:', ...recent.map(quakeLine)] : ['El historial está vacío.']),
      'Para cancelar uno en curso: cancelar [código]. Para quitarlo del historial: borrar [código]',
    ].join('\n');
  }

  /** Cancela un sismo en curso como la consola: desconfirmación en los monitores y corrección si ya se reportó */
  private cancelQuake([code = '']: string[]): string {
    const active = this.quakeControl.active();
    const all = /^(todos|todo)$/i.test(code);
    const note = 'Sonó la desconfirmación en los monitores; si ya se había reportado a los grupos, les llega una corrección.';
    const simulationsCancelled = (count: number) => count === 1
      ? '[WhatsApp] Simulación cancelada: en los monitores su sismo aparece como cancelado.'
      : `[WhatsApp] ${count} simulaciones canceladas: en los monitores sus sismos aparecen como cancelados.`;
    if (!code || all) {
      const stopped = Number(this.quakeControl.stopSimulation());
      if (active.length === 0) return stopped ? simulationsCancelled(stopped) : '[WhatsApp] No hay sismos en curso. Para quitar uno del historial: borrar [código] (los códigos los da "sismos").';
      if (active.length > 1 && !all) return ['[WhatsApp] Hay varios sismos en curso; escribe cuál (o "cancelar todos"):', ...active.map(quakeLine)].join('\n');
      return `[WhatsApp] ${this.quakeControl.cancel(all ? undefined : active[0].id).message} ${note}`;
    }
    // Con el código de su sismo (o su número), solo esa simulación
    const simulation = Number(this.quakeControl.stopSimulation(code));
    if (simulation) return simulationsCancelled(simulation);
    const target = active.find(sameQuake(code));
    if (!target) {
      return this.quakeControl.history().some(sameQuake(code))
        ? `[WhatsApp] El sismo ${code} ya no está en curso. Para quitarlo del historial: borrar ${code}`
        : `[WhatsApp] No encontré el sismo ${code}. Escribe "sismos" para ver los códigos.`;
    }
    return `[WhatsApp] ${this.quakeControl.cancel(target.id).message} ${note}`;
  }

  /** Quita un sismo del historial sin sonido ni mensajes; "borrar todo confirmar" vacía el historial */
  private removeQuake([code = '', confirm = '']: string[]): string {
    if (!code) return '[WhatsApp] Escribe el código del sismo, por ejemplo: borrar 7F2K (los códigos los da "sismos"). Para vaciar el historial: borrar todo';
    if (/^(todo|todos)$/i.test(code)) {
      const count = this.quakeControl.history().length;
      if (count === 0) return '[WhatsApp] El historial ya está vacío.';
      if (confirm.toLowerCase() !== 'confirmar') return `[WhatsApp] Esto borra los ${count} sismos del historial y no se puede deshacer. Para confirmarlo escribe: borrar todo confirmar`;
      return `[WhatsApp] Historial borrado: ${this.quakeControl.clearAll()} sismos.`;
    }
    if (this.quakeControl.active().some(sameQuake(code))) return `[WhatsApp] El sismo ${code} sigue en curso: para retirarlo usa cancelar ${code}`;
    const { removed, matches } = this.quakeControl.remove(code);
    if (removed) return `[WhatsApp] Se quitó del historial:\n${quakeLine(removed)}\nNo sonó nada ni se avisó a los grupos.`;
    if (matches.length > 1) return ['[WhatsApp] Ese código es de varios sismos; escribe el id completo:', ...matches.map((e) => `  ${e.id}`)].join('\n');
    return `[WhatsApp] No encontré el sismo ${code} en el historial. Escribe "sismos" para ver los códigos.`;
  }

  private adminList(): string {
    const { admins } = this;
    if (admins.length === 0) return '[WhatsApp] No hay administradores. Agrega uno con: whatsapp admin agregar [número]';
    return ['[WhatsApp] Pueden dar comandos por WhatsApp:', ...admins.map(({ number, fixed }) => `  +${number}${fixed ? ' (variable WHATSAPP_ADMINS)' : ''}`)].join('\n');
  }

  /** Comando por WhatsApp; la respuesta llega al mismo chat. En el chat consigo mismo las notas no son comandos */
  private async chatCommand(text: string, chat: string, fromAdmin = false): Promise<void> {
    const command = parseChatCommand(text, fromAdmin);
    if (!command) return;
    const { action, values } = command;
    console.log(`[WhatsApp] Comando por WhatsApp${fromAdmin ? ' de un administrador' : ''}: ${action}`);
    const reply = (answer: string) => this.client.send(chat, { text: answer.replace(/^\[WhatsApp\]/, '[SismosMex]').replace(CONSOLE_PREFIX, '') });
    try {
      if (action === 'vincular') return await reply('[WhatsApp] Este número ya está vinculado.');
      // Después de desvincular ya no se puede responder
      if (action === 'desvincular') await reply('[WhatsApp] Desvinculando el número...');
      const answer = await this.run(['estado', 'ayuda'].includes(action) ? '' : action, values, this.getHistory(), chat);
      if (action !== 'desvincular') await reply(answer);
    } catch (err) {
      await reply(`[WhatsApp] ${(err as Error).message}`).catch(() => {});
    }
  }

  /**
   * El mismo número envió un reporte a los grupos desde otro servidor. Para que no lleguen repetidos, la computadora le
   * deja los envíos al servidor en la nube
   */
  private async reportFromAnotherServer(text: string): Promise<void> {
    if (!REPORT_TITLE.test(text) || !this.state.enabled) return;
    if (HOSTED) {
      console.warn('[WhatsApp] Otro servidor con este mismo número también envía reportes a los grupos: pausa los reportes de ese servidor.');
      return;
    }
    this.clearPending();
    this.clearChannel();
    this.state.enabled = false;
    if (this.state.channel) this.state.channel.enabled = false;
    this.save();
    const notice = '[WhatsApp] Otro servidor con este mismo número ya envía reportes a los grupos. Los de esta computadora se pausaron para que no lleguen repetidos.';
    console.warn(notice);
    await this.client.send(await this.client.ownChat(), { text: notice.replace('[WhatsApp]', '[SismosMex]') }).catch(() => {});
  }

  private get file(): string {
    return path.join(this.dir, 'reportes.json');
  }

  private load(): ReporterState {
    try {
      return { ...DEFAULT_STATE, groups: [], testGroup: null, admins: [], sent: [], tsunamis: [], channel: null, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      return { ...DEFAULT_STATE, groups: [], testGroup: null, admins: [], sent: [], tsunamis: [], channel: null };
    }
  }

  private save(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }
}
