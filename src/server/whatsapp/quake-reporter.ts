/**
 * QUÉ SISMOS SE REPORTAN A LOS GRUPOS Y AL CANAL DE WHATSAPP Y A DISCORD, CUÁNDO Y CON QUÉ TEXTO
 *
 * A los grupos van los sismos que publica el SSN. Solo si el monitor detecta y confirma uno fuerte se adelanta un
 * reporte preliminar, que se actualiza cuando llegan los datos del SSN. El canal y Discord reciben todos los sismos de
 * México, también los preliminares del monitor, y los fuertes del extranjero. Las simulaciones nunca se envían: un mensaje a
 * cientos de personas no se puede retirar.
 */

import { estimatedIntensity, isSsnReport } from '../../../desing/scripts/quake-colors.js';
import type { DetectedEarthquake } from '../seedlink/earthquake-types';
import { greatCircleKm } from '../seedlink/gq-geo';
import { distanceToMexicoKm, renderReportImage } from './report-image';
import type { SentTsunami } from './tsunami-reporter';

// La primera magnitud suele ser menor que la final: se espera a que lleguen las ondas S
const SETTLE_MS = 45_000;
const MAX_AGE_MS = 60 * 60_000;
const MAX_QUEUE_MS = 15 * 60_000;
const MEXICO_MARGIN_KM = 150;
// Lo que detecta el monitor solo se envía, sin esperar al SSN, si rebasa esta magnitud
const MONITOR_ABOVE_MAGNITUDE = 5;
// Un sismo fuera de México solo interesa si es fuerte
const ABROAD_MIN_MAGNITUDE = 6;
// En un enjambre los sismos menores no saturan al grupo
const MAX_PER_HOUR = 10;
// El canal: los sismos del extranjero desde esta magnitud, y más mensajes por hora
const CHANNEL_ABROAD_MIN_MAGNITUDE = 6.5;
const CHANNEL_MAX_PER_HOUR = 30;
const ALWAYS_MAGNITUDE = 5.5;
// Los grupos reciben el mensaje uno tras otro, no de golpe
const GROUP_PAUSE_MS = 3000;
const RETRY_MS = 60_000;
const MAX_REMEMBERED = 100;

// Los datos del SSN se difunden con su crédito
const SSN_CREDIT = 'Esta información fue obtenida del sitio oficial del Servicio Sismológico Nacional (http://www.ssn.unam.mx/) ' +
  'y difundida por el servicio de SismosMex. Todos los créditos corresponden al SSN.';

export const ROMAN = ['—', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

export interface SentReport {
  id: string;
  sentMs: number;
  timeEpoch: number;
  latitude: number;
  longitude: number;
  magnitude: number;
  fromSsn: boolean;
  cancelled?: boolean;
  // Discord: el mensaje de este sismo en cada canal, para corregirlo ahí mismo
  messages?: Record<string, string>;
}

export interface ReporterState {
  enabled: boolean;
  groups: { id: string; name: string }[];
  // Recibe los reportes de prueba, nunca los reales
  testGroup?: { id: string; name: string } | null;
  // Números agregados con "whatsapp admin agregar"
  admins: string[];
  minMagnitude: number;
  sent: SentReport[];
  // Alertas de tsunami ya enviadas
  tsunamis?: SentTsunami[];
  // Canal de WhatsApp, con sus propias reglas
  channel?: ChannelState | null;
}

export interface ChannelState {
  id: string;
  name: string;
  link: string;
  enabled: boolean;
  // 0: todos los sismos de México
  minMagnitude: number;
  sent: SentReport[];
  tsunamis: SentTsunami[];
}

/** A quién se envían los reportes y con qué reglas */
export interface Audience {
  // Al inicio de los registros; por omisión, WhatsApp
  tag?: string;
  // Para los registros: "a los grupos", "al canal"
  label: string;
  isEnabled: () => boolean;
  targets: () => string[];
  sent: () => SentReport[];
  minMagnitude: () => number;
  // Lo que detecta el monitor solo se envía, sin esperar al SSN, si rebasa esta magnitud
  monitorAbove: number;
  // Un sismo fuera de México solo interesa desde esta magnitud
  abroadMin: number;
  maxPerHour: number;
}

export function groupsAudience(state: ReporterState): Audience {
  return {
    label: 'a los grupos',
    isEnabled: () => state.enabled,
    targets: () => state.groups.map(({ id }) => id),
    sent: () => state.sent,
    minMagnitude: () => state.minMagnitude,
    monitorAbove: MONITOR_ABOVE_MAGNITUDE,
    abroadMin: ABROAD_MIN_MAGNITUDE,
    maxPerHour: MAX_PER_HOUR,
  };
}

// Las reglas del canal de WhatsApp, que también usa Discord
export const channelRules = { monitorAbove: 0, abroadMin: CHANNEL_ABROAD_MIN_MAGNITUDE, maxPerHour: CHANNEL_MAX_PER_HOUR };

export function channelAudience(state: ReporterState): Audience {
  return {
    ...channelRules,
    label: 'al canal',
    isEnabled: () => Boolean(state.channel?.enabled),
    targets: () => (state.channel ? [state.channel.id] : []),
    sent: () => state.channel?.sent ?? [],
    minMagnitude: () => state.channel?.minMagnitude ?? 0,
  };
}

export interface OutgoingMessage {
  text: string;
  picture?: { image: Buffer; thumbnail: Buffer; size: number };
  // De qué sismo es (su id entre los ya reportados), para corregir el mensaje donde se puede editar
  quake?: { key: string; stage: 'report' | 'update' | 'cancelled'; event?: DetectedEarthquake };
}

// Para la prueba, si aún no hay sismos en el historial
const EXAMPLE_QUAKE: Partial<DetectedEarthquake> = { latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 5.2, maxIntensity: 4, location: 'Sismo de ejemplo, costa de Oaxaca' };

/** El último sismo confirmado del historial o, si no hay, uno de ejemplo */
export function testQuake(history: DetectedEarthquake[]): DetectedEarthquake {
  return history.find(({ status, isInter }) => status === 'CONFIRMED' && !isInter) ?? { id: 'ejemplo', ...EXAMPLE_QUAKE, timeEpoch: Date.now() } as DetectedEarthquake;
}

export const DATE_FORMAT = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Mexico_City', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
export const HOUR_FORMAT = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Intensidad del reporte, 0 si no se conoce. Los del SSN llevan la de la tabla por magnitud y profundidad */
export function reportIntensity(event: DetectedEarthquake): number {
  return event.intensityKnown === false && !isSsnReport(event) ? 0 : estimatedIntensity({ ...event, mag: event.magnitude });
}

export function buildReport(event: DetectedEarthquake, heading: string): OutgoingMessage {
  const fromSsn = event.confirmationBasis === 'SSN';
  const intensity = reportIntensity(event);
  const timeText = `${DATE_FORMAT.format(event.timeEpoch)} (centro de México)`;
  const lines = [
    `*${heading} M ${event.magnitude.toFixed(1)}*`,
    event.location,
    '',
    `Hora: ${timeText}`,
    `Profundidad: ${Math.round(event.depth)} km`,
    ...(intensity ? [`Intensidad máxima estimada: ${ROMAN[intensity]}`] : []),
    '',
    fromSsn ? SSN_CREDIT : '_Reporte automático preliminar de SismosMex: los datos pueden cambiar._',
  ];
  const message: OutgoingMessage = { text: lines.join('\n') };
  try {
    message.picture = renderReportImage({
      latitude: event.latitude,
      longitude: event.longitude,
      magnitude: event.magnitude,
      depth: event.depth,
      place: event.location,
      timeText,
      title: fromSsn ? 'Sismo confirmado por el SSN' : 'Reporte preliminar de sismo',
      intensity,
      intensityText: ROMAN[intensity],
    });
  } catch (err) {
    console.error('[WhatsApp] No se pudo crear la imagen; el reporte va sin ella:', err);
  }
  return message;
}

export class QuakeReporter {
  private readonly pending = new Map<string, { event: DetectedEarthquake; timer: NodeJS.Timeout }>();
  private queue: { groupId: string; message: OutgoingMessage; queuedMs: number }[] = [];
  private flushing = false;

  /**
   * @param state ajustes y sismos ya reportados de WhatsApp; `save` los guarda
   * @param send envía un mensaje a un grupo o canal, o falla si no hay conexión
   * @param audience los grupos (por omisión), el canal o Discord, con sus reglas
   */
  constructor(
    state: ReporterState | null,
    private readonly save: () => void,
    private readonly send: (groupId: string, message: OutgoingMessage) => Promise<void>,
    private readonly groupPauseMs = GROUP_PAUSE_MS,
    private readonly audience: Audience = groupsAudience(state!)
  ) {}

  private get tag(): string {
    return `[${this.audience.tag ?? 'WhatsApp'}]`;
  }

  handleEvent(event: DetectedEarthquake): void {
    if (!this.isReportable(event)) return;
    const sent = this.findSent(event);
    if (sent) {
      this.updateWithSsn(event, sent);
      return;
    }
    if (!this.isRelevant(event)) return;

    const fromSsn = event.confirmationBasis === 'SSN';
    const waiting = this.pending.get(event.id);
    if (waiting && !fromSsn) {
      waiting.event = event;
      return;
    }
    if (waiting) clearTimeout(waiting.timer);
    if (fromSsn) {
      this.pending.delete(event.id);
      this.report(event);
      return;
    }
    const timer = setTimeout(() => {
      const latest = this.pending.get(event.id)?.event ?? event;
      this.pending.delete(event.id);
      try {
        if (this.isReportable(latest) && this.isRelevant(latest) && !this.findSent(latest)) this.report(latest);
      } catch (err) {
        // Un fallo aquí no debe detener el servidor
        console.error(`${this.tag} Error al preparar el reporte:`, err);
      }
    }, SETTLE_MS);
    timer.unref();
    this.pending.set(event.id, { event, timer });
  }

  /** Sismo cancelado a mano: ya no se reporta y, si ya se había enviado, se avisa a los grupos */
  handleCancelled(eventId: string): void {
    clearTimeout(this.pending.get(eventId)?.timer);
    this.pending.delete(eventId);
    const sent = this.audience.sent().find(({ id, sentMs }) => id === eventId && Date.now() - sentMs < MAX_AGE_MS);
    if (!sent || !this.audience.isEnabled()) return;
    sent.cancelled = true;
    this.save();
    this.broadcast({
      text: `*Corrección*\nEl sismo M ${sent.magnitude.toFixed(1)} reportado a las ${HOUR_FORMAT.format(sent.sentMs)} fue descartado.`,
      quake: { key: sent.id, stage: 'cancelled' },
    });
  }

  /** Deja de enviar lo que estaba en espera */
  clear(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.queue = [];
  }

  /** Envía lo que está en cola; se llama también al reconectarse WhatsApp */
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    const failed: typeof this.queue = [];
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      if (Date.now() - item.queuedMs >= MAX_QUEUE_MS) {
        console.warn(`${this.tag} Se descartó un mensaje que no se pudo enviar a tiempo.`);
        continue;
      }
      try {
        await this.send(item.groupId, item.message);
        if (this.queue.length > 0 && this.groupPauseMs > 0) await new Promise((resolve) => setTimeout(resolve, this.groupPauseMs));
      } catch (err) {
        // Un grupo que falla no detiene a los demás
        console.warn(`${this.tag} No se pudo enviar el mensaje; se intentará de nuevo: ${(err as Error).message}`);
        if (this.audience.targets().includes(item.groupId)) failed.push(item);
      }
    }
    this.queue.push(...failed);
    this.flushing = false;
    if (failed.length > 0) setTimeout(() => void this.flush(), RETRY_MS).unref();
  }

  /** Confirmado con evidencia y reciente. Las simulaciones y los sismos de otras fuentes no tienen base de confirmación */
  private isReportable(event: DetectedEarthquake): boolean {
    return this.audience.isEnabled() && this.audience.targets().length > 0 &&
      event.status === 'CONFIRMED' && !event.isInter &&
      (['NETWORK', 'S_WAVE', 'SSN'] as unknown[]).includes(event.confirmationBasis) &&
      Date.now() - event.timeEpoch < MAX_AGE_MS;
  }

  private isRelevant(event: DetectedEarthquake): boolean {
    if (event.magnitude < this.audience.minMagnitude()) return false;
    if (event.confirmationBasis !== 'SSN' && event.magnitude <= this.audience.monitorAbove) return false;
    if (event.magnitude >= this.audience.abroadMin) return true;
    return distanceToMexicoKm(event.latitude, event.longitude) <= MEXICO_MARGIN_KM;
  }

  /** El mismo sismo puede cambiar de id al fusionarse con otro o al reiniciar el servidor */
  private findSent(event: DetectedEarthquake): SentReport | undefined {
    return this.audience.sent().find((report) => report.id === event.id || (
      Math.abs(report.timeEpoch - event.timeEpoch) < 60_000 &&
      greatCircleKm(report.latitude, report.longitude, event.latitude, event.longitude) < 150
    ));
  }

  private report(event: DetectedEarthquake): void {
    const now = Date.now();
    const sent = this.audience.sent();
    const lastHour = sent.filter(({ sentMs }) => now - sentMs < 3_600_000).length;
    if (lastHour >= this.audience.maxPerHour && event.magnitude < ALWAYS_MAGNITUDE) {
      console.log(`${this.tag} Sismo ${event.id} M ${event.magnitude} sin reportar: ya se enviaron ${lastHour} en la última hora.`);
      return;
    }
    const message: OutgoingMessage = { ...buildReport(event, 'Sismo'), quake: { key: event.id, stage: 'report', event } };
    sent.push({
      id: event.id,
      sentMs: now,
      timeEpoch: event.timeEpoch,
      latitude: event.latitude,
      longitude: event.longitude,
      magnitude: event.magnitude,
      fromSsn: event.confirmationBasis === 'SSN',
    });
    sent.splice(0, Math.max(0, sent.length - MAX_REMEMBERED));
    this.save();
    console.log(`${this.tag} Reportando ${this.audience.label} el sismo ${event.id}: M ${event.magnitude}, ${event.location}.`);
    this.broadcast(message);
  }

  /** Los datos oficiales de un sismo cuyo reporte preliminar ya se envió */
  private updateWithSsn(event: DetectedEarthquake, sent: SentReport): void {
    if (sent.fromSsn || event.confirmationBasis !== 'SSN') return;
    Object.assign(sent, { fromSsn: true, magnitude: event.magnitude, latitude: event.latitude, longitude: event.longitude });
    this.save();
    this.broadcast({ ...buildReport(event, 'Actualización: sismo'), quake: { key: sent.id, stage: 'update', event } });
  }

  /** Pone un mensaje en la cola de cada grupo */
  broadcast(message: OutgoingMessage): void {
    const queuedMs = Date.now();
    for (const id of this.audience.targets()) this.queue.push({ groupId: id, message, queuedMs });
    void this.flush();
  }
}
