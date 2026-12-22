/**
 * ALERTAS DE TSUNAMI EN LOS GRUPOS Y EL CANAL DE WHATSAPP Y EN DISCORD
 *
 * Se difunden las alertas oficiales (CAT-SEMAR y PTWC) que incluyen costas de México: el aviso, cada boletín nuevo y el
 * fin de la alerta. Los simulacros nunca se envían a los grupos.
 */

import type { TsunamiAlert, TsunamiArea, TsunamiLevel } from '../tsunami/bulletins';
import type { TsunamiState } from '../tsunami/tsunami-service';
import { DATE_FORMAT, HOUR_FORMAT, type OutgoingMessage, type ReporterState } from './quake-reporter';
import { renderReportImage } from './report-image';

// La tabla de alturas por estado puede publicarse poco después del primer boletín: se espera para no exagerar el peligro
const SETTLE_MS = 60_000;
// Los centros de alerta dan horas un poco distintas para el mismo sismo
const SAME_QUAKE_MS = 10 * 60_000;
const MAX_REMEMBERED = 20;

const LEVELS: TsunamiLevel[] = ['minor', 'advisory', 'unknown', 'warning', 'major'];
const LEVEL_TEXT: Record<TsunamiLevel, string> = {
  major: 'peligro extremo',
  warning: 'peligro alto',
  unknown: 'posible peligro',
  advisory: 'precaución',
  minor: 'cambio leve del mar',
};
const SOURCES: Record<'CAT' | 'PTWC', string> = {
  CAT: 'Centro de Alerta de Tsunamis de la Secretaría de Marina (https://diredimoat.semar.gob.mx/cat/)',
  PTWC: 'Centro de Alerta de Tsunamis del Pacífico (https://www.tsunami.gov/)',
};

export interface SentTsunami {
  quakeMs: number;
  magnitude: number;
  place: string;
  // Último boletín enviado y el peligro que marcaba para México
  bulletin: string;
  sentMs: number;
  ended: boolean;
}

const rank = (level: TsunamiLevel) => LEVELS.indexOf(level);
const list = (items: string[]) => new Intl.ListFormat('es', { type: 'conjunction' }).format(items);
const metres = (value: number) => `${Number(value.toFixed(2))} m`;
const quakeMs = (alert: TsunamiAlert) => Date.parse(alert.quake.time);

function mexicanAreas(alert: TsunamiAlert): TsunamiArea[] {
  return alert.areas.filter((area) => area.country === 'MX').sort((a, b) => rank(b.level) - rank(a.level));
}

function mexicanLevel(alert: TsunamiAlert): TsunamiLevel {
  return mexicanAreas(alert)[0]?.level ?? alert.level;
}

function areaLine(area: TsunamiArea): string {
  const details = [LEVEL_TEXT[area.level], area.heightM !== null ? `olas de hasta ${metres(area.heightM)}` : 'altura por confirmar'];
  if (area.arrival) details.push(`llegada estimada ${HOUR_FORMAT.format(Date.parse(area.arrival))}`);
  if (area.observedM !== null) details.push(`medido ${metres(area.observedM)}${area.observedPlace ? ` en ${area.observedPlace}` : ''}`);
  return `• ${area.name}: ${details.join(', ')}`;
}

export function buildTsunamiMessage(alert: TsunamiAlert, heading = 'Alerta de tsunami'): OutgoingMessage {
  const mexican = mexicanAreas(alert);
  const minor = mexican.filter((area) => area.level === 'minor');
  const abroad = alert.areas.filter((area) => area.country !== 'MX' && area.level !== 'minor');
  const sources = [...new Set(alert.bulletins.map(({ source }) => source))];
  const level = LEVEL_TEXT[mexicanLevel(alert)];
  const lines = [
    `*${heading}*`,
    `${level[0].toUpperCase()}${level.slice(1)} en las costas de México`,
    `Sismo M ${alert.quake.magnitude.toFixed(1)}: ${alert.quake.place}`,
    `Hora del sismo: ${DATE_FORMAT.format(quakeMs(alert))} (centro de México)`,
    ...(mexican.length > 0 ? ['', '*Costas de México*'] : []),
    ...mexican.filter((area) => area.level !== 'minor').map(areaLine),
    ...(minor.length > 0 ? [`• ${list(minor.map(({ name }) => name))}: ${LEVEL_TEXT.minor}, menos de 0.3 m`] : []),
    ...(abroad.length > 0 ? ['', `Otros países con peligro: ${list(abroad.map(({ name, level }) => `${name} (${LEVEL_TEXT[level]})`))}`] : []),
    '',
    alert.instruction
      ? `Indicación del Centro de Alerta de Tsunamis: ${alert.instruction}`
      : 'Recomendación: aléjate de la playa y sigue las indicaciones de Protección Civil.',
    '',
    `Fuente: ${list(sources.map((source) => SOURCES[source]))}. Difundido por SismosMex; todos los créditos corresponden a los centros de alerta.`,
  ];
  const message: OutgoingMessage = { text: lines.join('\n') };
  try {
    message.picture = renderReportImage({
      latitude: alert.quake.lat,
      longitude: alert.quake.lon,
      magnitude: alert.quake.magnitude,
      depth: alert.quake.depthKm,
      place: alert.quake.place,
      timeText: `${DATE_FORMAT.format(quakeMs(alert))} (centro de México)`,
      title: heading,
      intensity: 0,
      intensityText: '',
      tsunami: { coast: alert.coast, areas: alert.areas },
    });
  } catch (err) {
    console.error('[WhatsApp] No se pudo crear la imagen de la alerta de tsunami; va sin ella:', err);
  }
  return message;
}

function endMessage(sent: SentTsunami): OutgoingMessage {
  return {
    text: [
      '*Fin de la alerta de tsunami*',
      `Los centros de alerta ya no indican peligro de tsunami para las costas de México por el sismo M ${sent.magnitude.toFixed(1)} ` +
        `de las ${HOUR_FORMAT.format(sent.quakeMs)} (${sent.place}).`,
      'Sigue atento a las indicaciones de Protección Civil.',
    ].join('\n'),
  };
}

/** Lo que cambia entre boletines y amerita una actualización: el boletín principal y el peligro para México */
function bulletinKey(alert: TsunamiAlert): string {
  const main = alert.bulletins.find(({ source }) => source === 'CAT') ?? alert.bulletins[0];
  return `${main?.source}-${main?.kind}-${main?.number}-${mexicanLevel(alert)}`;
}

/** Los grupos, el canal o Discord, y las alertas que ya recibieron */
export interface TsunamiAudience {
  // Al inicio de los registros; por omisión, WhatsApp
  tag?: string;
  isEnabled: () => boolean;
  sent: () => SentTsunami[];
}

export function groupsTsunamiAudience(state: ReporterState): TsunamiAudience {
  return { isEnabled: () => state.enabled && state.groups.length > 0, sent: () => (state.tsunamis ??= []) };
}

export function channelTsunamiAudience(state: ReporterState): TsunamiAudience {
  return { isEnabled: () => Boolean(state.channel?.enabled), sent: () => state.channel?.tsunamis ?? [] };
}

export class TsunamiReporter {
  private alerts: TsunamiAlert[] = [];
  private readonly waiting = new Map<number, NodeJS.Timeout>();
  // Alertas enviadas que siguen vigentes desde que arrancó el servidor; al terminar se avisa a los grupos
  private readonly present = new Set<SentTsunami>();

  /**
   * @param state ajustes y alertas ya enviadas; `save` los guarda
   * @param broadcast pone un mensaje en la cola de los grupos o del canal
   * @param audience los grupos (por omisión), el canal o Discord
   */
  constructor(
    state: ReporterState | null,
    private readonly save: () => void,
    private readonly broadcast: (message: OutgoingMessage) => void,
    private readonly settleMs = SETTLE_MS,
    private readonly audience: TsunamiAudience = groupsTsunamiAudience(state!)
  ) {}

  private get tag(): string {
    return `[${this.audience.tag ?? 'WhatsApp'}]`;
  }

  handleState({ alerts }: TsunamiState): void {
    if (!this.isEnabled) return;
    // Los simulacros y las simulaciones nunca se envían
    this.alerts = alerts.filter((alert) => !alert.drill && !alert.simulated && alert.affectsMexico);
    const current = new Set<SentTsunami>();
    for (const alert of this.alerts) {
      const sent = this.findSent(alert);
      if (!sent) {
        this.wait(alert);
        continue;
      }
      current.add(sent);
      this.present.add(sent);
      const bulletin = bulletinKey(alert);
      if (sent.bulletin === bulletin && !sent.ended) continue;
      Object.assign(sent, { bulletin, ended: false });
      this.save();
      console.log(`${this.tag} Enviando actualización de la alerta de tsunami: M ${alert.quake.magnitude}, ${alert.quake.place}.`);
      this.broadcast(buildTsunamiMessage(alert, 'Actualización: alerta de tsunami'));
    }

    for (const sent of this.present) {
      if (current.has(sent)) continue;
      this.present.delete(sent);
      sent.ended = true;
      this.save();
      console.log(`${this.tag} Terminó la alerta de tsunami del sismo M ${sent.magnitude}, ${sent.place}.`);
      this.broadcast(endMessage(sent));
    }
    for (const [ms, timer] of this.waiting) {
      if (this.alerts.some((alert) => Math.abs(quakeMs(alert) - ms) <= SAME_QUAKE_MS)) continue;
      clearTimeout(timer);
      this.waiting.delete(ms);
    }
  }

  /** Deja de enviar lo que estaba en espera */
  clear(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    this.present.clear();
  }

  private get isEnabled(): boolean {
    return this.audience.isEnabled();
  }

  private get sent(): SentTsunami[] {
    return this.audience.sent();
  }

  private findSent(alert: TsunamiAlert): SentTsunami | undefined {
    return this.sent.find((sent) => Math.abs(sent.quakeMs - quakeMs(alert)) <= SAME_QUAKE_MS);
  }

  private wait(alert: TsunamiAlert): void {
    const ms = quakeMs(alert);
    if ([...this.waiting.keys()].some((waiting) => Math.abs(waiting - ms) <= SAME_QUAKE_MS)) return;
    const timer = setTimeout(() => {
      this.waiting.delete(ms);
      const latest = this.alerts.find((candidate) => Math.abs(quakeMs(candidate) - ms) <= SAME_QUAKE_MS);
      if (latest && this.isEnabled && !this.findSent(latest)) this.announce(latest);
    }, this.settleMs);
    timer.unref?.();
    this.waiting.set(ms, timer);
  }

  private announce(alert: TsunamiAlert): void {
    const sent: SentTsunami = {
      quakeMs: quakeMs(alert),
      magnitude: alert.quake.magnitude,
      place: alert.quake.place,
      bulletin: bulletinKey(alert),
      sentMs: Date.now(),
      ended: false,
    };
    this.sent.push(sent);
    this.sent.splice(0, Math.max(0, this.sent.length - MAX_REMEMBERED));
    this.present.add(sent);
    this.save();
    console.log(`${this.tag} Enviando alerta de tsunami: M ${alert.quake.magnitude}, ${alert.quake.place}.`);
    this.broadcast(buildTsunamiMessage(alert));
  }
}
