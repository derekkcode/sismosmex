/**
 * REPORTES DE SISMOS EN GRUPOS DE WHATSAPP, Y SUS COMANDOS EN LA CONSOLA DEL SERVIDOR
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { DetectedEarthquake } from '../seedlink/earthquake-types';
import { buildReport, QuakeReporter, type ReporterState } from './quake-reporter';
import { WhatsAppClient, type WhatsAppGroup } from './whatsapp-client';

const DEFAULT_STATE = { enabled: false, minMagnitude: 4.5 };
const MAX_GROUPS = 3;

// Para la prueba, si aún no hay sismos en el historial
const EXAMPLE_QUAKE: Partial<DetectedEarthquake> = { latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 5.2, maxIntensity: 4, location: 'Sismo de ejemplo, costa de Oaxaca' };

const HELP = `  whatsapp vincular     - Muestra el código QR para vincular el número
  whatsapp grupos       - Lista los grupos del número vinculado
  whatsapp grupo [n]    - Elige hasta 3 grupos para los reportes (ej: whatsapp grupo 1 4 5)
  whatsapp magnitud [m] - Magnitud mínima que se reporta (ej: whatsapp magnitud 4.5)
  whatsapp prueba       - Envía un reporte de prueba al propio número, no a los grupos
  whatsapp activar      - Empieza a enviar reportes a los grupos
  whatsapp pausar       - Deja de enviar reportes
  whatsapp desvincular  - Cierra la sesión de WhatsApp`;

export class WhatsAppReports {
  private readonly dir: string;
  private readonly state: ReporterState;
  private readonly reporter: QuakeReporter;
  private readonly client: WhatsAppClient;
  private listedGroups: WhatsAppGroup[] = [];
  private started = false;

  // Fuera del proyecto: la sesión no debe llegar a GitHub ni sincronizarse en la nube con la carpeta
  constructor(dir = process.env.WHATSAPP_DIR || path.join(os.homedir(), '.sismosmex', 'whatsapp')) {
    this.dir = dir;
    this.state = this.load();
    this.client = new WhatsAppClient(path.join(dir, 'sesion'), (jid) => this.state.groups.some(({ id }) => id === jid), () => void this.reporter.flush());
    this.reporter = new QuakeReporter(this.state, () => this.save(), (groupId, message) => this.client.send(groupId, message));
  }

  /** Solo el servidor lo llama: hasta entonces no hay conexión ni reportes */
  start(): void {
    this.started = true;
    if (this.client.isLinked) this.client.connect().catch((err) => console.warn(`[WhatsApp] No se pudo conectar: ${err.message}`));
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
      case 'vincular':
        if (this.client.status === 'conectado') return '[WhatsApp] Ya está conectado.';
        await this.client.connect();
        return '[WhatsApp] Conectando...';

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
          `[WhatsApp] Estado: ${this.client.status}`,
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
