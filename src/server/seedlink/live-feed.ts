/**
 * Datos en vivo de las estaciones hacia los monitores, sin gastar de más.
 *
 * Cada paquete SeedLink (uno por canal, cada 1-4 s) generaba un mensaje para cada página abierta: unos 10 GB al día
 * por página. Aquí se juntan por estación y se mandan en un solo mensaje por segundo:
 *  - Las estaciones de México y Guatemala salen cada segundo; las demás cada pocos segundos.
 *  - Una estación disparada, con sacudida o que sube de intensidad sale de inmediato, sin esperar su turno.
 *  - Entre envíos se conserva el pico (PGA e intensidad) para no perder un golpe corto.
 *  - Solo viajan los campos que usa el monitor.
 */

export interface StationPacketMessage {
  station: string;
  network?: string;
  channel?: string;
  endTime?: string;
  pga?: number;
  pgaStr?: string;
  amp?: number;
  ampStr?: string;
  delay?: string;
  delaySec?: number;
  intensity?: number;
  shaking?: boolean;
  staLta?: { ratio?: number; triggered?: boolean; [key: string]: unknown };
  status?: string;
  serverSource?: string;
  [key: string]: unknown;
}

export interface FeedIntervals {
  /** Estaciones de México y Guatemala */
  priorityMs: number;
  /** Las demás */
  otherMs: number;
}

/** Páginas a la vista */
export const VISIBLE_INTERVALS: FeedIntervals = { priorityMs: 1000, otherMs: 4000 };
/** Pestañas en segundo plano: lo urgente sigue llegando al instante, el resto más espaciado */
export const HIDDEN_INTERVALS: FeedIntervals = { priorityMs: 5000, otherMs: 20000 };

interface SentState {
  atMs: number;
  intensity: number;
  status: string;
  serverSource: string;
}

/** Deja solo lo que usa el monitor (tabla de estaciones, mapa e intensidades) */
export function slimStationPacket(msg: StationPacketMessage): StationPacketMessage {
  return {
    station: msg.station,
    network: msg.network,
    channel: msg.channel,
    endTime: msg.endTime,
    pga: msg.pga,
    pgaStr: msg.pgaStr,
    amp: msg.amp,
    ampStr: msg.ampStr,
    delay: msg.delay,
    delaySec: msg.delaySec,
    intensity: msg.intensity,
    shaking: msg.shaking,
    staLta: { ratio: msg.staLta?.ratio, triggered: Boolean(msg.staLta?.triggered) },
    status: msg.status,
    serverSource: msg.serverSource,
  };
}

/** Une dos paquetes de la misma estación: los datos del más reciente con el pico de ambos */
function mergePackets(prev: StationPacketMessage, next: StationPacketMessage): StationPacketMessage {
  const merged = { ...next, staLta: { ...next.staLta } };
  if ((prev.pga ?? 0) > (next.pga ?? 0)) {
    merged.pga = prev.pga;
    merged.pgaStr = prev.pgaStr;
    merged.amp = prev.amp;
    merged.ampStr = prev.ampStr;
  }
  merged.intensity = Math.max(prev.intensity ?? 0, next.intensity ?? 0);
  merged.shaking = Boolean(prev.shaking || next.shaking);
  merged.staLta.triggered = Boolean(prev.staLta?.triggered || next.staLta?.triggered);
  merged.staLta.ratio = Math.max(prev.staLta?.ratio ?? 0, next.staLta?.ratio ?? 0);
  return merged;
}

export class StationFeed {
  private readonly pending = new Map<string, StationPacketMessage>();
  private readonly urgent = new Set<string>();
  private readonly sent = new Map<string, SentState>();

  constructor(
    private readonly intervals: FeedIntervals,
    private readonly isPriority: (station: string) => boolean,
  ) {}

  /** Guarda el paquete; devuelve true si la estación debe salir ya (disparo, sacudida, sube la intensidad o cambia de estado) */
  push(msg: StationPacketMessage): boolean {
    const slim = slimStationPacket(msg);
    const prev = this.pending.get(slim.station);
    const next = prev ? mergePackets(prev, slim) : slim;
    this.pending.set(slim.station, next);

    const last = this.sent.get(slim.station);
    const isUrgent = Boolean(next.staLta?.triggered || next.shaking)
      || (next.intensity ?? 0) > (last?.intensity ?? 0)
      || (last !== undefined && next.status !== last.status);
    if (isUrgent) this.urgent.add(slim.station);
    return isUrgent;
  }

  /** Lo que toca mandar ahora. Con onlyUrgent, solo las estaciones que no pueden esperar */
  take(nowMs: number, onlyUrgent = false): StationPacketMessage[] {
    const out: StationPacketMessage[] = [];
    for (const [station, msg] of this.pending) {
      const last = this.sent.get(station);
      const interval = this.isPriority(station) ? this.intervals.priorityMs : this.intervals.otherMs;
      const due = this.urgent.has(station) || (!onlyUrgent && (!last || nowMs - last.atMs >= interval - 50));
      if (!due) continue;
      // El servidor de origen casi nunca cambia: se manda solo cuando cambia
      const item = last && last.serverSource === msg.serverSource ? { ...msg, serverSource: undefined } : msg;
      out.push(item);
      this.sent.set(station, {
        atMs: nowMs,
        intensity: msg.intensity ?? 0,
        status: msg.status ?? '',
        serverSource: msg.serverSource ?? last?.serverSource ?? '',
      });
      this.pending.delete(station);
      this.urgent.delete(station);
    }
    return out;
  }

  /** Una página que vuelve al frente recibe todo de nuevo (el servidor de origen incluido) */
  reset(): void {
    this.sent.clear();
  }
}
