/**
 * GRABACIÓN DE LOS SISMOS REALES PARA REPRODUCIRLOS IDÉNTICOS
 * Mientras ocurre un sismo que detectó el monitor se guarda, con su hora, todo lo que recibieron los monitores: los
 * datos de cada estación, el posible sismo, cada reporte, las cancelaciones y las alertas, además de la señal de las
 * estaciones más cercanas para el visor Swarm y la alerta de tsunami si la hubo. Empieza con lo que pasó en los 90 s
 * previos a la detección y termina 5 min después del origen (o 1 min después del último reporte).
 */
import { greatCircleKm } from './gq-geo';
import type { StationWaveform, WaveformSegment } from './waveform-store';
import type { TsunamiAlert } from '../tsunami/bulletins';
import type { TsunamiState } from '../tsunami/tsunami-service';

/** Mensajes de los monitores que forman parte de lo que pasó en un sismo */
export const RECORDED_TYPES = new Set([
  'seismic_data', 'station_batch_update', 'seismic_candidate', 'earthquake_detected', 'earthquake_cancelled',
  'narrator_speak', 'trigger_alerta_sismica', 'stop_alerta_sismica', 'sismosmp_signal',
]);
const PRE_BUFFER_MS = 90_000;
const BEFORE_ORIGIN_MS = 60_000;
const AFTER_ORIGIN_MS = 300_000;
const AFTER_LAST_REPORT_MS = 60_000;
const MAX_LENGTH_MS = 15 * 60_000;
/** Un reporte de un sismo más viejo que esto (por ejemplo, del SSN) no inicia una grabación */
const MAX_START_AGE_MS = 120_000;
const WAVEFORM_BEFORE_MS = 20_000;
const WAVEFORM_AFTER_MS = 180_000;
const WAVEFORM_STATIONS = 15;
const WAVEFORM_RADIUS_KM = 600;
/** La señal se guarda a lo más con 50 muestras por segundo (el visor la muestra filtrada de 1 a 10 Hz) */
const MAX_STORED_RATE = 50;

export interface RecordedMessage {
  /** Hora (ms) en que el servidor lo envió */
  t: number;
  m: any;
}

export interface RecordedSegment {
  /** Inicio respecto al origen del sismo (ms) */
  t: number;
  rate: number;
  threshold: number;
  /** Aceleración en Int16 (base64) y la escala para regresar a gal */
  scale: number;
  accel: string;
  /** STA/LTA por muestra en centésimas, Uint16 (base64) */
  staLta: string;
}

export interface RecordedWaveform {
  station: string;
  channel: string;
  segments: RecordedSegment[];
}

export interface RecordingSummary {
  id: string;
  displayId: string | null;
  originMs: number;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  location: string;
  reports: number;
  createdAt: string;
  sizeBytes?: number;
}

export interface EventRecording {
  version: 1;
  summary: RecordingSummary;
  startMs: number;
  endMs: number;
  /** Estado de las estaciones al empezar a grabar */
  stations: any[];
  messages: RecordedMessage[];
  waveforms: RecordedWaveform[];
  tsunami: { t: number; alert: TsunamiAlert | null }[];
}

// ===========================================================================
// SEÑAL COMPRIMIDA
// ===========================================================================

/** Reduce la señal a 50 muestras por segundo: promedio de la aceleración y máximo del STA/LTA de cada grupo */
function decimate(segment: WaveformSegment): { rate: number; accel: number[]; staLta: number[] } {
  const factor = Math.max(1, Math.ceil(segment.sampleRate / MAX_STORED_RATE));
  if (factor === 1) return { rate: segment.sampleRate, accel: segment.accelGal, staLta: segment.staLta };
  const accel: number[] = [];
  const staLta: number[] = [];
  for (let i = 0; i < segment.accelGal.length; i += factor) {
    const group = segment.accelGal.slice(i, i + factor);
    accel.push(group.reduce((sum, value) => sum + value, 0) / group.length);
    staLta.push(Math.max(...segment.staLta.slice(i, i + factor).map((value) => value || 0)));
  }
  return { rate: segment.sampleRate / factor, accel, staLta };
}

export function encodeSegment(segment: WaveformSegment, originMs: number): RecordedSegment {
  const { rate, accel, staLta } = decimate(segment);
  const peak = Math.max(1e-9, ...accel.map((value) => Math.abs(value)));
  const scale = peak / 32767;
  const accelInts = Int16Array.from(accel, (value) => Math.round(value / scale));
  const ratioInts = Uint16Array.from(staLta, (value) => Math.min(65535, Math.max(0, Math.round((value || 0) * 100))));
  return {
    t: Math.round(segment.startMs - originMs),
    rate,
    threshold: segment.thresholdRatio,
    scale,
    accel: Buffer.from(accelInts.buffer).toString('base64'),
    staLta: Buffer.from(ratioInts.buffer).toString('base64'),
  };
}

export function decodeSegment(recorded: RecordedSegment, originMs: number): WaveformSegment {
  const accelBytes = Buffer.from(recorded.accel, 'base64');
  const ratioBytes = Buffer.from(recorded.staLta, 'base64');
  const accel = new Int16Array(accelBytes.buffer, accelBytes.byteOffset, accelBytes.length / 2);
  const ratios = new Uint16Array(ratioBytes.buffer, ratioBytes.byteOffset, ratioBytes.length / 2);
  return {
    startMs: originMs + recorded.t,
    sampleRate: recorded.rate,
    accelGal: Array.from(accel, (value) => Number((value * recorded.scale).toPrecision(4))),
    staLta: Array.from(ratios, (value) => value / 100),
    thresholdRatio: recorded.threshold,
  };
}

// ===========================================================================
// GRABADOR
// ===========================================================================

/** Quita del mensaje lo que los monitores no usan (detalles internos del STA/LTA y la clase de ruido) */
function leanMessage(message: any): any {
  if (message.type !== 'seismic_data') return message;
  const { noiseClass: _noise, staLta, ...rest } = message;
  return { ...rest, staLta: staLta ? { ratio: staLta.ratio, triggered: staLta.triggered } : undefined };
}

const isSimulated = (message: any) =>
  Boolean(message.simulationId || message.event?.simulationId || message.event?.isSimulation);

interface ActiveRecording {
  mainId: string;
  originMs: number;
  startedAt: number;
  latitude: number;
  longitude: number;
  lastReportAt: number;
  messages: RecordedMessage[];
  stations: any[];
  waveforms: Map<string, Map<string, WaveformSegment[]>>;
  tsunami: { t: number; alert: TsunamiAlert | null }[];
}

export interface RecorderDeps {
  /** Estado de todas las estaciones (el del servidor) */
  stations: () => any[];
  /** Señal reciente de una estación (los últimos 65 s) */
  waveforms: (station: string) => StationWaveform;
  save: (recording: EventRecording) => Promise<unknown>;
  minMagnitude?: number;
  now?: () => number;
  log?: (text: string) => void;
}

export class EventRecorder {
  private buffer: RecordedMessage[] = [];
  private active: ActiveRecording | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Último estado enviado de cada estación: de las actualizaciones en bloque solo se guardan las que cambian */
  private readonly lastStations = new Map<string, string>();

  constructor(private readonly deps: RecorderDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private log(text: string): void {
    (this.deps.log ?? console.log)(`[Grabación] ${text}`);
  }

  get isRecording(): boolean {
    return this.active !== null;
  }

  /** Cada mensaje que se envía a los monitores */
  capture(message: any): void {
    if (!message || !RECORDED_TYPES.has(message.type) || isSimulated(message)) return;
    const now = this.now();
    let lean = leanMessage(message);
    if (lean.type === 'station_batch_update') {
      const changed = (lean.stations ?? []).filter((station: any) => {
        const text = JSON.stringify(station);
        if (this.lastStations.get(station.code) === text) return false;
        this.lastStations.set(station.code, text);
        return true;
      });
      if (changed.length === 0) return;
      lean = { ...lean, stations: changed };
    }
    const entry = { t: now, m: lean };
    this.buffer.push(entry);
    while (this.buffer.length > 0 && now - this.buffer[0].t > PRE_BUFFER_MS) this.buffer.shift();

    if (this.active) {
      this.active.messages.push(entry);
      if (lean.type === 'earthquake_detected' && lean.event) this.active.lastReportAt = now;
    } else if (lean.type === 'earthquake_detected' && lean.event && now - Number(lean.event.timeEpoch) < MAX_START_AGE_MS) {
      this.start(lean.event, now);
    }
    this.checkEnd(now);
  }

  /** Señal de una estación (la misma que se guarda para el visor Swarm) */
  captureWaveform(station: string, channel: string, segment: WaveformSegment, coords?: { lat: number; lon: number }): void {
    const active = this.active;
    if (!active || !coords || greatCircleKm(active.latitude, active.longitude, coords.lat, coords.lon) > WAVEFORM_RADIUS_KM) return;
    // Solo lo que se guarda al final (origen -20 s a +180 s): antes se juntaban hasta 15 min de todas las estaciones
    // cercanas y la memoria llegaba al límite del servidor
    if (segment.startMs < active.originMs - WAVEFORM_BEFORE_MS || segment.startMs > active.originMs + WAVEFORM_AFTER_MS) return;
    let channels = active.waveforms.get(station);
    if (!channels) active.waveforms.set(station, (channels = new Map()));
    const segments = channels.get(channel) ?? [];
    segments.push(segment);
    channels.set(channel, segments);
  }

  /** Alertas de tsunami vigentes durante la grabación (las del mismo sismo) */
  captureTsunami(state: TsunamiState): void {
    const active = this.active;
    if (!active) return;
    const alert = state.alerts.find((candidate) => !candidate.drill && !candidate.simulated &&
      Math.abs(Date.parse(candidate.quake.time) - active.originMs) < 15 * 60_000) ?? null;
    const last = active.tsunami[active.tsunami.length - 1];
    if (JSON.stringify(last?.alert ?? null) !== JSON.stringify(alert)) active.tsunami.push({ t: this.now(), alert });
  }

  private start(event: any, now: number): void {
    const originMs = Number(event.timeEpoch);
    const stations = this.deps.stations();
    const waveforms = new Map<string, Map<string, WaveformSegment[]>>();
    // La señal de los últimos 65 s que ya tenía el servidor
    for (const station of stations) {
      if (!Number.isFinite(station.lat) || greatCircleKm(event.latitude, event.longitude, station.lat, station.lon) > WAVEFORM_RADIUS_KM) continue;
      const recent = this.deps.waveforms(station.code);
      if (recent.channel && recent.segments.length > 0) waveforms.set(station.code, new Map([[recent.channel, [...recent.segments]]]));
    }
    this.active = {
      mainId: event.id,
      originMs,
      startedAt: now,
      latitude: event.latitude,
      longitude: event.longitude,
      lastReportAt: now,
      messages: this.buffer.filter((entry) => entry.t >= originMs - BEFORE_ORIGIN_MS),
      stations: JSON.parse(JSON.stringify(stations)),
      waveforms,
      tsunami: [],
    };
    this.log(`Grabando el sismo ${event.displayId ?? event.id}: M ${event.magnitude}, ${event.location}.`);
    this.timer = setInterval(() => this.checkEnd(this.now()), 5000);
    this.timer.unref?.();
  }

  private checkEnd(now: number): void {
    const active = this.active;
    if (!active) return;
    const endAt = Math.max(active.originMs + AFTER_ORIGIN_MS, active.lastReportAt + AFTER_LAST_REPORT_MS);
    if (now >= endAt || now - active.startedAt >= MAX_LENGTH_MS) this.finish(now);
  }

  /** Cierra la grabación; solo se guarda si el sismo se confirmó y alcanza la magnitud mínima */
  finish(now = this.now()): EventRecording | null {
    const active = this.active;
    if (!active) return null;
    this.active = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;

    const reports = active.messages.filter((entry) => entry.m.type === 'earthquake_detected' && entry.m.event?.id === active.mainId);
    const last = reports[reports.length - 1]?.m.event;
    const cancelled = active.messages.some((entry) => entry.m.type === 'earthquake_cancelled' && entry.m.eventId === active.mainId);
    const confirmed = reports.some((entry) => entry.m.event.status === 'CONFIRMED' || entry.m.event.confirmed === true);
    if (!last || cancelled || !confirmed) {
      this.log(`El sismo ${active.mainId} no se confirmó: la grabación se descarta.`);
      return null;
    }
    const minMagnitude = this.deps.minMagnitude ?? 3.0;
    if (Number(last.magnitude) < minMagnitude) {
      this.log(`M ${last.magnitude} es menor a ${minMagnitude}: la grabación se descarta.`);
      return null;
    }

    const recording: EventRecording = {
      version: 1,
      summary: {
        id: active.mainId,
        displayId: last.displayId ?? null,
        originMs: Number(last.timeEpoch) || active.originMs,
        magnitude: Number(last.magnitude),
        latitude: Number(last.latitude),
        longitude: Number(last.longitude),
        depth: Number(last.depth),
        location: String(last.location ?? ''),
        reports: reports.length,
        createdAt: new Date(now).toISOString(),
      },
      startMs: active.messages[0]?.t ?? active.startedAt,
      endMs: now,
      stations: active.stations,
      messages: active.messages,
      waveforms: this.selectWaveforms(active, last),
      tsunami: active.tsunami,
    };
    this.log(`Sismo ${recording.summary.displayId ?? recording.summary.id} grabado: ${recording.messages.length} mensajes, señal de ${recording.waveforms.length} estaciones.`);
    void this.deps.save(recording).catch((err) => this.log(`No se pudo guardar: ${(err as Error).message}`));
    return recording;
  }

  /** Señal de las estaciones que registraron el sismo y las más cercanas, del origen -20 s a +180 s */
  private selectWaveforms(active: ActiveRecording, event: any): RecordedWaveform[] {
    const coords = new Map(active.stations.map((station: any) => [station.code, station]));
    const recorded = new Set<string>((event.stations ?? []).map((trigger: any) => String(trigger.station ?? trigger.code ?? '').toUpperCase()));
    const distance = (code: string) => {
      const station = coords.get(code);
      return station && Number.isFinite(station.lat) ? greatCircleKm(event.latitude, event.longitude, station.lat, station.lon) : Infinity;
    };
    const chosen = [...active.waveforms.keys()]
      .sort((a, b) => Number(recorded.has(b)) - Number(recorded.has(a)) || distance(a) - distance(b))
      .slice(0, WAVEFORM_STATIONS);
    const fromMs = active.originMs - WAVEFORM_BEFORE_MS;
    const toMs = active.originMs + WAVEFORM_AFTER_MS;
    return chosen.flatMap((station) => {
      const channels = [...active.waveforms.get(station)!];
      const best = this.deps.waveforms(station).channel;
      const [channel, segments] = channels.find(([name]) => name === best) ??
        channels.sort((a, b) => b[1].length - a[1].length)[0];
      const seen = new Set<number>();
      const inWindow = segments
        .filter((segment) => segment.startMs >= fromMs && segment.startMs <= toMs && !seen.has(segment.startMs) && seen.add(segment.startMs))
        .sort((a, b) => a.startMs - b.startMs);
      return inWindow.length > 0 ? [{ station, channel, segments: inWindow.map((segment) => encodeSegment(segment, active.originMs)) }] : [];
    });
  }
}
