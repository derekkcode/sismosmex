/**
 * SIMULACIÓN REALISTA DE UN SISMO
 *
 * `sim 6.8 16.85 -99.90 20 2017-09-19 13:14:40` reproduce en todos los monitores un sismo como lo viviría la red:
 * - Las ondas P y S llegan a cada estación real según el modelo de tiempos de viaje del monitor.
 * - Cada estación detecta la P con un pequeño error de lectura y entrega sus datos con su propio retraso.
 * - El localizador del monitor calcula el epicentro solo con las llegadas que ya tiene, así que el primer reporte
 *   tiene el error de un sismo real y se corrige conforme llegan más estaciones.
 * - La magnitud crece mientras las estaciones ven más ruptura y llega la onda S, como en un sistema de alerta real.
 * Con fecha pasada, los monitores cargan el historial de ese día y arrancan 15 s antes del sismo, con el reloj en esa
 * fecha. Nada de esto toca el detector real, el historial guardado ni los reportes de WhatsApp.
 * Pueden correr varias a la vez (hasta 5): un `sim` sin fecha se suma a las que ya corren, con el mismo reloj.
 */

import {
  expectedPgaGal,
  gaussian,
  greatCircleKm,
  hashUnit,
  magnitudeFromPga,
  magnitudeSeenAfter,
  MAX_SCENARIO_DISTANCE_KM,
  P_AMPLITUDE_RATIO,
  riseSec,
  seededRandom,
  siteFactor,
  stationArrival,
} from '../../../desing/scripts/quake-scenario.js';
import { HypocenterSolution, locateHypocenter } from './gq-hypocenter.js';
import { resolveLocationName } from './location-names.js';
import { SeismicDspEngine } from './seismic-dsp.js';
import { DetectedEarthquake, generateDisplayId, SeismicCandidate, StationTriggerRecord } from './earthquake-types.js';
import { planTsunami, tsunamiAlertAt, type TsunamiPlan } from '../tsunami/tsunami-scenario';
import type { TsunamiAlert } from '../tsunami/bulletins';
import { ReplayPlayer } from './event-replay';
import type { EventRecording } from './event-recorder';

export const DEFAULT_SIM_LATITUDE = 16.85;
export const DEFAULT_SIM_LONGITUDE = -99.9;
export const DEFAULT_SIM_DEPTH_KM = 15;
/** Con fecha pasada, los monitores arrancan este tiempo antes del sismo */
export const PAST_LEAD_MS = 15_000;
/** Sin fecha, el sismo ocurre un instante después de la orden, para que todos los monitores lo vean desde el inicio */
export const NOW_LEAD_MS = 2_000;
/** El monitor archiva el sismo a los 300 s de su origen; la simulación termina justo después */
export const SIMULATION_LENGTH_MS = 305_000;
/** Al terminar el sismo, el reloj salta a este tiempo antes de la alerta de tsunami */
export const TSUNAMI_LEAD_MS = 10_000;
/** Días de historial que se cargan antes de una fecha pasada */
export const HISTORY_DAYS = 7;

const MEXICO_TIME_ZONE = 'America/Mexico_City';
const MIN_DECLARE_STATIONS = 4;
const MAX_LOCATION_UNCERTAINTY_KM = 150;
/** Con más llegadas el epicentro ya no mejora y cada búsqueda cuesta más */
const MAX_LOCATE_PICKS = 40;
const LOCATE_INTERVAL_MS = 1_000;
/** Con muchas llegadas el epicentro casi no cambia: se busca con menos frecuencia */
const SLOW_LOCATE_INTERVAL_MS = 3_000;
const SLOW_LOCATE_PICKS = 15;
const REPORT_GAP_MS = 3_000;
const CONFIRMED_REPORT_GAP_MS = 6_000;
/** La onda P sola no distingue sismos más grandes que esto: la magnitud se dispara hasta que llega la S */
const P_SATURATION_MAGNITUDE = 6.6;
/** Reporte final con los datos exactos del sismo, como la revisión del SSN */
const OFFICIAL_REPORT_MS = 120_000;
const NOT_DETECTED_MS = 90_000;
const HISTORY_TIMEOUT_MS = 8_000;
const HISTORY_LIMIT = 50;

export interface SimulationRequest {
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  /** Hora de origen; null para ahora mismo */
  originMs: number | null;
}

export type ParsedSimulation = { ok: true; request: SimulationRequest } | { ok: false; error: string };

export interface SimStation {
  code: string;
  network: string;
  channel: string;
  lat: number;
  lon: number;
  elevationM: number;
  site: string;
  state: string;
  /** Retraso de sus datos (s) cuando está transmitiendo */
  delaySec?: number;
}

export interface SimScenario {
  id: string;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  originMs: number;
}

export type SimulatedEarthquake = DetectedEarthquake & { isSimulation: true; simulationId: string };

export type SimulationMessage =
  | { type: 'candidate'; candidate: SeismicCandidate | null }
  | { type: 'report'; event: SimulatedEarthquake };

interface SimPick {
  station: SimStation;
  arrival: ReturnType<typeof stationArrival>;
  /** Llegada P leída por la estación, con su error de lectura */
  pickMs: number;
  sMs: number;
  latencyMs: number;
  /** Momento en que el servidor ya tiene la llegada */
  availableMs: number;
}

// ===========================================================================
// COMANDO
// ===========================================================================

function zoneOffsetMs(ms: number): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: MEXICO_TIME_ZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(ms));
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
    return asUtc - Math.floor(ms / 1000) * 1000;
  } catch {
    return -6 * 3_600_000;
  }
}

/** Hora de la Ciudad de México a milisegundos, con el horario de verano que regía en esa fecha */
export function mexicoTimeToMs(year: number, month: number, day: number, hour: number, minute: number, second: number): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0) + second * 1000;
  const first = guess - zoneOffsetMs(guess);
  return guess - zoneOffsetMs(first);
}

/** Fecha y hora de México de un instante, para mostrarla en la consola */
export function formatMexicoTime(ms: number): string {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: MEXICO_TIME_ZONE,
    dateStyle: 'short',
    timeStyle: 'medium',
    hourCycle: 'h23',
  }).format(new Date(ms));
}

const fail = (error: string): ParsedSimulation => ({ ok: false, error });

/**
 * Lee `sim <magnitud> [latitud longitud] [profundidad] [fecha hora]`. La fecha puede ser 2017-09-19 o 19/09/2017,
 * la hora 13:14:40, en hora de la Ciudad de México (o en UTC si se agrega "UTC"). Acepta paréntesis y comas.
 */
export function parseSimulationArgs(args: string[], nowMs = Date.now()): ParsedSimulation {
  const tokens = args.join(' ').replace(/[(),;]/g, ' ').split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return fail('Escribe al menos la magnitud. Ejemplo: sim 6.8');

  let date: { year: number; month: number; day: number } | null = null;
  let time: { hour: number; minute: number; second: number } | null = null;
  let utc = false;
  const numbers: number[] = [];

  const readTime = (text: string) => {
    const [h, m, s = '0'] = text.split(':');
    return { hour: Number(h), minute: Number(m), second: Number(s) };
  };

  for (const [index, raw] of tokens.entries()) {
    const token = index === 0 ? raw.replace(/^m(?=\d)/i, '') : raw;
    const iso = token.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:t(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?(z)?$/i);
    const latin = token.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (/^(utc|z)$/i.test(token)) {
      utc = true;
    } else if (iso) {
      date = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
      if (iso[4]) time = readTime(iso[4]);
      if (iso[5]) utc = true;
    } else if (latin) {
      date = { year: Number(latin[3]), month: Number(latin[2]), day: Number(latin[1]) };
    } else if (/^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(token)) {
      time = readTime(token);
    } else {
      const value = Number(token);
      if (!Number.isFinite(value)) return fail(`No entendí "${raw}".`);
      numbers.push(value);
    }
  }

  if (numbers.length === 0) return fail('Falta la magnitud. Ejemplo: sim 6.8');
  if (numbers.length === 2) return fail('Escribe la latitud y la longitud juntas. Ejemplo: sim 6.8 16.85 -99.90');
  if (numbers.length > 4) return fail('Sobran números. Orden: magnitud, latitud, longitud, profundidad.');
  const [magnitude, latitude = DEFAULT_SIM_LATITUDE, longitude = DEFAULT_SIM_LONGITUDE, depth = DEFAULT_SIM_DEPTH_KM] = numbers;

  if (magnitude < 1 || magnitude > 9.5) return fail('La magnitud debe estar entre 1 y 9.5.');
  if (Math.abs(latitude) > 90) return fail('La latitud debe estar entre -90 y 90.');
  if (Math.abs(longitude) > 180) return fail('La longitud debe estar entre -180 y 180.');
  if (depth < 0 || depth > 700) return fail('La profundidad debe estar entre 0 y 700 km.');

  let originMs: number | null = null;
  if (date || time) {
    if (!time) return fail('Escribe también la hora. Ejemplo: sim 7.1 18.4 -98.7 57 2017-09-19 13:14:40');
    if (time.hour > 23 || time.minute > 59 || time.second >= 60) return fail('La hora no es válida.');
    if (!date) {
      // Solo la hora: es de hoy, en la Ciudad de México
      const [day, month, year] = new Intl.DateTimeFormat('en-GB', { timeZone: MEXICO_TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' })
        .format(new Date(nowMs)).split('/').map(Number);
      date = { year, month, day };
    }
    const check = new Date(Date.UTC(date.year, date.month - 1, date.day));
    if (check.getUTCMonth() !== date.month - 1 || check.getUTCDate() !== date.day || date.year < 1900) return fail('La fecha no es válida.');
    originMs = utc
      ? Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, 0) + time.second * 1000
      : mexicoTimeToMs(date.year, date.month, date.day, time.hour, time.minute, time.second);
    if (originMs > nowMs) return fail('Esa fecha todavía no llega. Usa una fecha pasada o quítala para simular ahora.');
  }

  return { ok: true, request: { magnitude, latitude, longitude, depth, originMs } };
}

// ===========================================================================
// RED SIMULADA: LLEGADAS, LOCALIZACIÓN Y REPORTES
// ===========================================================================

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const iso = (ms: number) => new Date(Math.round(ms)).toISOString();
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Lo que la red ve del sismo a cada instante. Es determinista: la misma simulación da los mismos reportes, y las
 * pruebas pueden recorrerla sin esperar.
 */
export class SimulationPlanner {
  readonly picks: SimPick[] = [];
  done = false;
  /** true si la red nunca reunió suficientes estaciones para declarar el sismo */
  undetected = false;
  lastReport: SimulatedEarthquake | null = null;
  lastCandidate: SeismicCandidate | null = null;

  private located = 0;
  private lastLocateMs = -Infinity;
  private solution: HypocenterSolution | null = null;
  private candidateKey = '';
  private declaredAtMs: number | null = null;
  private confirmed = false;
  private reportNumber = 0;
  private lastReportMs = -Infinity;

  constructor(readonly scenario: SimScenario, stations: SimStation[], seed = hashUnit(scenario.id)) {
    const random = seededRandom(seed);
    for (const station of stations) {
      if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) continue;
      const arrival = stationArrival(scenario, station);
      if (arrival.distKm > MAX_SCENARIO_DISTANCE_KM) continue;
      // Un Raspberry Shake es mucho más ruidoso que una estación profesional: necesita más señal para disparar
      const minPGal = station.network === 'AM' ? 0.3 : 0.02;
      if (arrival.peakGal * P_AMPLITUDE_RATIO < minPGal) continue;
      const pickErrorSec = gaussian(random) * (0.12 + arrival.distKm * 0.0015);
      const delaySec = Number.isFinite(station.delaySec) && station.delaySec! > 0
        ? Math.min(8, Math.max(1, station.delaySec!))
        : 1.5 + random() * 2.5;
      const pickMs = scenario.originMs + (arrival.pSec + pickErrorSec) * 1000;
      const latencyMs = delaySec * 1000;
      this.picks.push({
        station,
        arrival,
        pickMs,
        sMs: scenario.originMs + arrival.sSec * 1000,
        latencyMs,
        // Más lo que tarda el STA/LTA en reaccionar
        availableMs: pickMs + latencyMs + 400,
      });
    }
    this.picks.sort((a, b) => a.availableMs - b.availableMs);
  }

  /** Avanza la red hasta el instante `t` (hora simulada) y devuelve lo que se difunde */
  advance(t: number): SimulationMessage[] {
    if (this.done) return [];
    const out: SimulationMessage[] = [];
    let count = 0;
    while (count < this.picks.length && this.picks[count].availableMs <= t) count++;
    const available = this.picks.slice(0, count);

    const locateInterval = this.located >= SLOW_LOCATE_PICKS ? SLOW_LOCATE_INTERVAL_MS : LOCATE_INTERVAL_MS;
    if (count >= 3 && count > this.located && this.located < MAX_LOCATE_PICKS && t - this.lastLocateMs >= locateInterval) {
      const used = available.slice(0, MAX_LOCATE_PICKS);
      const solution = locateHypocenter(
        used.map((pick) => ({
          key: pick.station.code,
          pWaveMs: pick.pickMs,
          lat: pick.station.lat,
          lon: pick.station.lon,
          elevationM: pick.station.elevationM,
          maxRatio: 10,
        })),
        { previous: this.solution ? { lat: this.solution.lat, lon: this.solution.lon } : null }
      );
      this.located = used.length;
      this.lastLocateMs = t;
      if (solution) this.solution = solution;
    }

    if (this.declaredAtMs === null) {
      const solution = this.solution;
      const declare = Boolean(solution && solution.correctEvents >= MIN_DECLARE_STATIONS && solution.locationUncertaintyKm <= MAX_LOCATION_UNCERTAINTY_KM);
      const key = declare || count < 2 ? '' : `${count}:${solution ? 1 : 0}`;
      if (key !== this.candidateKey) {
        this.candidateKey = key;
        this.lastCandidate = key ? this.candidate(available) : null;
        out.push({ type: 'candidate', candidate: this.lastCandidate });
      }
      if (!declare) {
        if (t - this.scenario.originMs > NOT_DETECTED_MS) {
          this.done = true;
          this.undetected = true;
        }
        return out;
      }
      this.declaredAtMs = t;
    }

    const event = this.buildEvent(t, available);
    const previous = this.lastReport;
    const changed = !previous ||
      Math.abs(event.latitude - previous.latitude) >= 0.02 ||
      Math.abs(event.longitude - previous.longitude) >= 0.02 ||
      Math.abs(event.depth - previous.depth) >= 3 ||
      // Ya confirmado, un vaivén de 0.1 en la magnitud no amerita otro boletín
      Math.abs(event.magnitude - previous.magnitude) >= (previous.status === 'CONFIRMED' ? 0.15 : 0.05) ||
      event.status !== previous.status;

    const gap = previous?.status === 'CONFIRMED' ? CONFIRMED_REPORT_GAP_MS : REPORT_GAP_MS;
    const official = Boolean(previous) && t - this.scenario.originMs >= OFFICIAL_REPORT_MS;
    const statusChanged = Boolean(previous) && event.status !== previous!.status;

    if (!previous || statusChanged || official || (changed && t - this.lastReportMs >= gap)) {
      if (official) {
        this.makeOfficial(event);
        this.done = true;
      }
      event.reportNumber = ++this.reportNumber;
      this.lastReport = event;
      this.lastReportMs = t;
      out.push({ type: 'report', event });
    }
    return out;
  }

  /** El reporte final trae el epicentro, la profundidad y la magnitud reales, y ya no cambia */
  private makeOfficial(event: SimulatedEarthquake): void {
    const { scenario } = this;
    event.latitude = round(scenario.latitude, 3);
    event.longitude = round(scenario.longitude, 3);
    event.depth = Math.round(scenario.depth);
    event.magnitude = round(scenario.magnitude, 1);
    event.time = iso(scenario.originMs);
    event.timeEpoch = scenario.originMs;
    event.location = resolveLocationName(event.latitude, event.longitude);
    event.status = 'CONFIRMED';
    event.confirmationBasis = 'SSN';
    event.depthFixed = false;
    event.isLocked = true;
  }

  /** Posible sismo aún no declarado: las estaciones que dispararon y, con tres o más, un epicentro tentativo */
  private candidate(available: SimPick[]): SeismicCandidate {
    const solution = this.solution;
    return {
      stationCount: available.length,
      stations: available.map((pick) => pick.station.code),
      firstTriggerTime: iso(Math.min(...available.map((pick) => pick.pickMs))),
      ...(solution && available.length >= 3
        ? { estimate: { latitude: round(solution.lat, 3), longitude: round(solution.lon, 3), originTime: iso(solution.originMs) } }
        : {}),
    };
  }

  private buildEvent(t: number, available: SimPick[]): SimulatedEarthquake {
    const { scenario } = this;
    const solution = this.solution!;
    // Con la onda S en varias estaciones, la magnitud sale de ellas: la P sola subestima los sismos grandes
    const sMagnitudes: number[] = [];
    const pMagnitudes: number[] = [];
    const stations: StationTriggerRecord[] = [];
    let maxPga = 0;
    let sWaveArrivedCount = 0;

    for (const pick of available) {
      const { station, arrival } = pick;
      // El servidor tiene los datos de cada estación hasta su retraso
      const dataEndMs = t - pick.latencyMs;
      const seenSec = Math.max(0.05, (dataEndMs - pick.pickMs) / 1000);
      const sArrived = dataEndMs >= pick.sMs;
      if (sArrived) sWaveArrivedCount++;

      // El suelo de la estación (y el del Valle de México) amplifica lo que registra; el sistema no lo sabe
      const site = arrival.siteAmp ?? siteFactor(station.code);
      const seenMagnitude = Math.min(scenario.magnitude, magnitudeSeenAfter(seenSec));
      const phase = sArrived
        ? Math.min(1, P_AMPLITUDE_RATIO + (1 - P_AMPLITUDE_RATIO) * ((dataEndMs - pick.sMs) / 1000) / riseSec(scenario.magnitude))
        : P_AMPLITUDE_RATIO;
      const observedPga = expectedPgaGal(seenMagnitude, arrival.hypoKm, scenario.depth) * site * phase;
      maxPga = Math.max(maxPga, observedPga);

      // El sistema no conoce el suelo de la estación ni el hipocentro exacto: ahí está su error
      const estimatedKm = greatCircleKm(solution.lat, solution.lon, station.lat, station.lon);
      const estimatedHypoKm = Math.hypot(estimatedKm, solution.depthKm);
      const usable = sArrived ? seenMagnitude : Math.min(seenMagnitude, P_SATURATION_MAGNITUDE);
      if (seenSec >= 0.5) {
        const pga = expectedPgaGal(usable, arrival.hypoKm, scenario.depth) * site;
        (sArrived ? sMagnitudes : pMagnitudes).push(magnitudeFromPga(pga, estimatedHypoKm, solution.depthKm));
      }

      stations.push({
        station: station.code,
        network: station.network,
        channel: station.channel,
        lat: station.lat,
        lon: station.lon,
        elevationM: station.elevationM,
        site: station.site,
        stateName: station.state,
        tP: Math.round(pick.pickMs),
        tP_iso: iso(pick.pickMs),
        ...(sArrived ? { tS: Math.round(pick.sMs), tS_iso: iso(pick.sMs) } : {}),
        sWaveArrived: sArrived,
        distanceKm: round(estimatedKm, 1),
        staLtaRatio: round(Math.min(400, 3 + observedPga / 0.01), 1),
        maxPga: round(observedPga, 3),
        maxAmp: round(observedPga, 3),
      });
    }

    const correct = solution.correctEvents;
    if (!this.confirmed && ((correct >= 6 && sWaveArrivedCount >= 2) || (correct >= MIN_DECLARE_STATIONS && sWaveArrivedCount >= 3))) {
      this.confirmed = true;
    }
    const magnitudes = sMagnitudes.length >= 3 ? sMagnitudes : [...sMagnitudes, ...pMagnitudes];
    const magnitude = magnitudes.length > 0 ? round(Math.max(1, median(magnitudes)), 1) : round(Math.min(scenario.magnitude, 3), 1);
    const latitude = round(solution.lat, 3);
    const longitude = round(solution.lon, 3);

    return {
      id: scenario.id,
      displayId: generateDisplayId(scenario.id),
      time: iso(solution.originMs),
      timeEpoch: Math.round(solution.originMs),
      detectedAt: iso(this.declaredAtMs ?? t),
      latitude,
      longitude,
      depth: Math.round(solution.depthKm),
      magnitude,
      magnitudeType: 'M',
      location: resolveLocationName(latitude, longitude),
      maxPga: round(maxPga, 3),
      maxIntensity: Math.max(1, SeismicDspEngine.pgaToMercalli(maxPga)),
      stationCount: correct,
      stations,
      status: this.confirmed ? 'CONFIRMED' : 'PRELIMINARY',
      source: 'Simulación',
      azimuthalGap: solution.azimuthalGapDeg,
      rmsResidualSec: round(solution.rmsSec, 2),
      clusterLevel: this.confirmed ? 3 : 2,
      sWaveArrivedCount,
      isSWaveConfirmed: sWaveArrivedCount >= 2,
      quality: solution.quality,
      locationUncertaintyKm: round(solution.locationUncertaintyKm, 1),
      depthFixed: solution.depthFixed,
      ...(this.confirmed ? { confirmationBasis: 'S_WAVE' as const } : {}),
      isLocked: false,
      isSimulation: true,
      simulationId: scenario.id,
    };
  }
}

// ===========================================================================
// HISTORIAL DE UNA FECHA PASADA
// ===========================================================================

interface UsgsFeature {
  id: string;
  properties: { mag: number | null; time: number; type?: string; magType?: string };
  geometry: { coordinates: [number, number, number] };
}

/**
 * Sismos de los días previos a `beforeMs` en México y alrededores: el catálogo histórico (USGS) y lo que el propio
 * monitor tenga registrado de esas fechas. Si el catálogo no responde, queda solo lo del monitor.
 */
export async function loadHistoryBefore(
  beforeMs: number,
  monitorHistory: DetectedEarthquake[],
  fetchImpl: typeof fetch = fetch
): Promise<DetectedEarthquake[]> {
  const fromMs = beforeMs - HISTORY_DAYS * 86_400_000;
  const own = monitorHistory.filter((event) => event.timeEpoch >= fromMs && event.timeEpoch < beforeMs);

  let catalog: DetectedEarthquake[] = [];
  try {
    const params = new URLSearchParams({
      format: 'geojson',
      starttime: new Date(fromMs).toISOString(),
      endtime: new Date(beforeMs).toISOString(),
      minlatitude: '12',
      maxlatitude: '33.5',
      minlongitude: '-119',
      maxlongitude: '-85',
      minmagnitude: '3.5',
      orderby: 'time',
      limit: String(HISTORY_LIMIT),
    });
    const response = await fetchImpl(`https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`, {
      signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { features?: UsgsFeature[] };
    catalog = (body.features ?? [])
      .filter((feature) => feature.properties.type !== 'explosion' && Number.isFinite(feature.properties.mag))
      .map((feature) => {
        const [longitude, latitude, depth] = feature.geometry.coordinates;
        const magnitude = round(feature.properties.mag!, 1);
        const timeMs = feature.properties.time;
        return {
          id: `hist-${feature.id}`,
          displayId: generateDisplayId(`hist-${feature.id}`),
          time: iso(timeMs),
          timeEpoch: timeMs,
          detectedAt: iso(timeMs),
          latitude: round(latitude, 3),
          longitude: round(longitude, 3),
          depth: Math.max(0, Math.round(depth)),
          magnitude,
          magnitudeType: feature.properties.magType || 'M',
          location: resolveLocationName(latitude, longitude),
          maxPga: 0,
          maxIntensity: 0,
          intensityKnown: false,
          stationCount: 0,
          stations: [],
          status: 'CONFIRMED' as const,
          source: 'Catálogo histórico',
        };
      });
  } catch (err) {
    console.warn(`[Simulación] No se pudo cargar el catálogo histórico: ${(err as Error).message}`);
  }

  // Si el monitor registró el mismo sismo, se queda su registro (trae intensidades)
  const merged = [...own];
  for (const event of catalog) {
    const duplicate = own.some((mine) =>
      Math.abs(mine.timeEpoch - event.timeEpoch) < 60_000 &&
      greatCircleKm(mine.latitude, mine.longitude, event.latitude, event.longitude) < 100);
    if (!duplicate) merged.push(event);
  }
  return merged.sort((a, b) => b.timeEpoch - a.timeEpoch).slice(0, HISTORY_LIMIT);
}

// ===========================================================================
// SIMULACIONES EN CURSO (VARIAS A LA VEZ)
// ===========================================================================

/** Simulaciones a la vez: cada una calcula su propia red */
export const MAX_SIMULATIONS = 5;
/** Una simulación con fecha se suma a las que ya corren si su sismo cae entre 1 min antes y 30 min después de la hora simulada */
const JOIN_BEFORE_MS = 60_000;
const JOIN_AFTER_MS = 30 * 60_000;

export interface SimulationInfo {
  id: string;
  /** Número entre las simulaciones que corren a la vez (1, 2, ...): "sim stop 2" termina solo esa */
  number: number;
  /** Código de su sismo en los monitores: "cancel <código>" la cancela */
  code: string;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  location: string;
  originMs: number;
  originTime: string;
  /** Hora simulada en que arrancan los monitores */
  startMs: number;
  /** Hora real del servidor que corresponde a `startMs` */
  realStartMs: number;
  /** true si es una fecha pasada: los monitores cambian su reloj y su historial */
  past: boolean;
  /** Códigos de las estaciones que registran el sismo, para que los monitores muevan las mismas */
  stations: string[];
  /** true si el sismo generaría un tsunami: la simulación sigue con su alerta hasta que se cancela */
  tsunami: boolean;
  /** Reproducción de un sismo real grabado: los monitores procesan lo grabado como si fuera en vivo */
  replay?: { recordingId: string; displayId: string | null };
}

export type SimulationStopReason = 'stopped' | 'finished' | 'replaced' | 'real' | 'not-detected' | 'cancelled';

export interface SimulationDeps {
  broadcast: (message: object) => void;
  stations: () => SimStation[];
  historyBefore: (beforeMs: number) => Promise<DetectedEarthquake[]>;
  /** Alerta de tsunami de una simulación (null para quitarla); cada simulación tiene la suya */
  tsunami?: (alert: TsunamiAlert | null, simulationId: string) => void;
  /** Estaciones abiertas en el visor Swarm de algún monitor, y cómo enviarles su señal (reproducciones) */
  viewedStations?: () => Iterable<string>;
  sendSwarm?: (station: string, message: object) => void;
  now?: () => number;
  log?: (text: string) => void;
}

interface ActiveSimulation {
  info: SimulationInfo;
  planner: SimulationPlanner | null;
  player: ReplayPlayer | null;
  /** Hasta qué hora ya se envió la señal de cada estación abierta en el visor (reproducciones) */
  swarmSentMs: Map<string, number>;
  tsunami: TsunamiPlan | null;
  tsunamiShown: boolean;
  /** true cuando ya pasó (o no hace falta) el salto del reloj a su alerta de tsunami */
  jumped: boolean;
  /** Hora simulada en que termina: 5 min después del sismo o, si hay tsunami, al cancelarse su alerta */
  endMs: number;
}

/** El reloj y el historial que comparten las simulaciones que corren a la vez */
interface Timeline {
  startMs: number;
  realStartMs: number;
  /** Lo que se adelantó el reloj simulado (salto a la alerta de tsunami) */
  offsetMs: number;
  past: boolean;
  history: DetectedEarthquake[] | null;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export class QuakeSimulation {
  private readonly active = new Map<string, ActiveSimulation>();
  private timeline: Timeline | null = null;
  private timer: NodeJS.Timeout | null = null;
  private nextNumber = 1;
  private startToken = 0;

  constructor(private readonly deps: SimulationDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** Con varias a la vez, cada línea lleva el número de su simulación */
  private labelOf(active: ActiveSimulation): string {
    return this.active.size > 1 || active.info.number > 1 ? ` #${active.info.number}` : '';
  }

  private log(text: string, label = ''): void {
    (this.deps.log ?? console.log)(`[Simulación${label}] ${text}`);
  }

  /** La simulación más reciente, o null */
  get info(): SimulationInfo | null {
    let latest: SimulationInfo | null = null;
    for (const active of this.active.values()) latest = active.info;
    return latest;
  }

  /** Las simulaciones en curso, en el orden en que empezaron */
  list(): SimulationInfo[] {
    return [...this.active.values()].map((active) => active.info);
  }

  /** Una simulación en curso por su número (2 o #2), el código de su sismo o su id */
  find(key: string): SimulationInfo | null {
    const clean = key.trim().toUpperCase().replace(/^#/, '');
    if (!clean) return null;
    return this.list().find((info) => String(info.number) === clean || info.code === clean || info.id.toUpperCase() === clean) ?? null;
  }

  /** Hora simulada del momento actual */
  virtualNow(): number | null {
    const timeline = this.timeline;
    return timeline ? timeline.startMs + (this.now() - timeline.realStartMs) + timeline.offsetMs : null;
  }

  /** Adelanta el reloj simulado de todos los monitores hasta `targetMs` */
  private jumpTo(targetMs: number, id: string): number {
    this.timeline!.offsetMs += targetMs - this.virtualNow()!;
    this.deps.broadcast({ type: 'simulation_clock', id, virtualTime: targetMs, serverTime: this.now() });
    return targetMs;
  }

  /**
   * true si la orden se suma a las simulaciones en curso, con el mismo reloj e historial: sin fecha, o con una
   * cercana a la hora simulada. Las reproducciones van solas
   */
  joinsRunning(request: SimulationRequest): boolean {
    if (this.active.size === 0 || this.list().some((info) => info.replay)) return false;
    if (request.originMs === null) return true;
    const now = this.virtualNow()!;
    return request.originMs >= now - JOIN_BEFORE_MS && request.originMs <= now + JOIN_AFTER_MS;
  }

  /**
   * Inicia una simulación. Sin fecha se suma a las que ya corren: su sismo ocurre a la hora simulada de ese momento.
   * Con otra fecha termina las demás y, primero, carga el historial de esa fecha
   */
  async start(request: SimulationRequest, options: { seed?: number; autoRun?: boolean } = {}): Promise<SimulationInfo | null> {
    const joined = this.joinsRunning(request);
    if (joined && this.active.size >= MAX_SIMULATIONS) {
      this.log(`Ya hay ${MAX_SIMULATIONS} simulaciones a la vez: termina alguna con "sim stop <número>" antes de iniciar otra.`);
      return null;
    }
    if (!joined) this.stop('replaced');
    const token = joined ? this.startToken : ++this.startToken;
    const past = joined ? this.timeline!.past : request.originMs !== null;
    const history = !joined && past ? await this.deps.historyBefore(request.originMs! - PAST_LEAD_MS) : null;
    // Otra orden llegó mientras se cargaba el historial
    if (token !== this.startToken) return null;

    const realStartMs = this.now();
    let originMs: number;
    let startMs: number;
    if (joined) {
      startMs = this.virtualNow()!;
      originMs = request.originMs ?? startMs + NOW_LEAD_MS;
    } else {
      originMs = past ? request.originMs! : realStartMs + NOW_LEAD_MS;
      startMs = past ? originMs - PAST_LEAD_MS : realStartMs;
      this.timeline = { startMs, realStartMs, offsetMs: 0, past, history };
      this.nextNumber = 1;
    }
    const stamp = iso(originMs).replace(/[-:T.Z]/g, '').slice(0, 14);
    const id = `sim-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
    const scenario: SimScenario = { id, magnitude: request.magnitude, latitude: request.latitude, longitude: request.longitude, depth: request.depth, originMs };
    const stations = this.deps.stations();
    const planner = new SimulationPlanner(scenario, stations, options.seed);
    const location = resolveLocationName(request.latitude, request.longitude);
    const tsunamiResult = planTsunami({ ...scenario, place: location });
    const tsunami = 'plan' in tsunamiResult ? tsunamiResult.plan : null;
    const info: SimulationInfo = {
      id,
      number: this.nextNumber++,
      code: generateDisplayId(id),
      magnitude: request.magnitude,
      latitude: request.latitude,
      longitude: request.longitude,
      depth: request.depth,
      location,
      originMs,
      originTime: iso(originMs),
      startMs,
      realStartMs,
      past,
      stations: stations.map((station) => station.code),
      tsunami: tsunami !== null,
    };
    const endMs = Math.max(originMs + SIMULATION_LENGTH_MS, tsunami?.endMs ?? 0);
    const active: ActiveSimulation = { info, planner, player: null, swarmSentMs: new Map(), tsunami, tsunamiShown: false, jumped: false, endMs };
    this.active.set(id, active);
    this.deps.broadcast({ type: 'simulation_start', simulation: info, history, serverTime: realStartMs, ...(joined ? { joined: true } : {}) });
    const label = this.labelOf(active);
    const together = joined ? ` Van ${this.active.size} simulaciones a la vez.` : '';
    this.log(`M ${info.magnitude} en ${info.location} (${info.latitude}, ${info.longitude}), ${info.depth} km, ${formatMexicoTime(originMs)} hora de México. ${planner.picks.length} estaciones lo registrarán.${together}`, label);
    if (tsunami) {
      const top = [...tsunami.mexico].sort((a, b) => b.heightM - a.heightM)[0];
      this.log(`Generaría un tsunami: olas de hasta ${top.heightM.toFixed(2)} m en ${top.name}. La alerta sale a los ${Math.round((tsunami.ptwcFirstMs - originMs) / 60000)} min y se cancela a las ${formatMexicoTime(tsunami.endMs)}.`, label);
    }
    this.run(options.autoRun);
    return info;
  }

  /**
   * Reproduce un sismo real grabado: el reloj y el historial de esa fecha, 15 s antes del origen, y los mismos
   * mensajes que recibieron los monitores, a la misma hora. Va sola: termina las simulaciones en curso
   */
  async startReplay(recording: EventRecording, options: { autoRun?: boolean } = {}): Promise<SimulationInfo | null> {
    this.stop('replaced');
    const token = ++this.startToken;
    const { summary } = recording;
    const history = await this.deps.historyBefore(summary.originMs - PAST_LEAD_MS);
    if (token !== this.startToken) return null;

    const realStartMs = this.now();
    const startMs = summary.originMs - PAST_LEAD_MS;
    const stamp = iso(summary.originMs).replace(/[-:T.Z]/g, '').slice(0, 14);
    const id = `replay-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
    const player = new ReplayPlayer(recording, id);
    this.timeline = { startMs, realStartMs, offsetMs: 0, past: true, history };
    this.nextNumber = 1;
    const info: SimulationInfo = {
      id,
      number: this.nextNumber++,
      code: generateDisplayId(id),
      magnitude: summary.magnitude,
      latitude: summary.latitude,
      longitude: summary.longitude,
      depth: summary.depth,
      location: summary.location,
      originMs: summary.originMs,
      originTime: iso(summary.originMs),
      startMs,
      realStartMs,
      past: true,
      stations: [],
      tsunami: recording.tsunami.some((entry) => entry.alert !== null),
      replay: { recordingId: summary.id, displayId: summary.displayId },
    };
    this.active.set(id, {
      info, planner: null, player, swarmSentMs: new Map(), tsunami: null, tsunamiShown: false,
      jumped: true, endMs: Math.max(recording.endMs, startMs) + 2000,
    });
    this.deps.broadcast({ type: 'simulation_start', simulation: info, history, serverTime: realStartMs });
    // Las estaciones como estaban 15 s antes del sismo
    this.deps.broadcast({ type: 'station_batch_update', stations: player.initialStations(startMs), simulationId: id });
    this.log(`Reproduciendo el sismo grabado ${summary.displayId ?? summary.id}: M ${summary.magnitude}, ${summary.location}, ${formatMexicoTime(summary.originMs)} hora de México (${recording.messages.length} mensajes).`);
    this.run(options.autoRun);
    return info;
  }

  /** Un solo reloj de 250 ms avanza todas las simulaciones */
  private run(autoRun?: boolean): void {
    if (autoRun === false) return;
    if (!this.timer) this.timer = setInterval(() => this.tick(), 250);
    this.tick();
  }

  /** Señal grabada para un monitor que abre una estación en el visor Swarm durante una reproducción */
  replayWaveform(station: string): object | null {
    const active = [...this.active.values()].find((item) => item.player);
    if (!active?.player) return null;
    const t = this.virtualNow()!;
    return { type: 'station_waveform', station, ...active.player.waveformAt(station, t), simulationId: active.info.id };
  }

  /** Envía lo grabado hasta la hora `t`: mensajes, señal de las estaciones abiertas y alerta de tsunami */
  private tickReplay(active: ActiveSimulation, player: ReplayPlayer, t: number): void {
    for (const message of player.next(t)) this.deps.broadcast(message);
    if (this.deps.viewedStations && this.deps.sendSwarm) {
      for (const station of new Set(this.deps.viewedStations())) {
        const sentMs = active.swarmSentMs.get(station) ?? t - 1000;
        const fresh = player.segmentsBetween(station, sentMs, t);
        active.swarmSentMs.set(station, t);
        for (const segment of fresh?.segments ?? []) {
          this.deps.sendSwarm(station, { type: 'swarm_data', station, channel: fresh!.channel, segment, simulationId: active.info.id });
        }
      }
    }
    this.deps.tsunami?.(player.tsunamiAt(t), active.info.id);
    if (t >= active.endMs) this.stop('finished', active.info.id);
  }

  /** Difunde lo que la red de cada simulación vio hasta ahora. Las pruebas lo llaman directamente */
  tick(): void {
    if (this.active.size === 0) return;
    const t = this.jumpToTsunami(this.virtualNow()!);
    for (const active of [...this.active.values()]) {
      // Pudo terminar mientras avanzaban las anteriores
      if (!this.active.has(active.info.id)) continue;
      if (active.player) this.tickReplay(active, active.player, t);
      else this.tickScenario(active, active.planner!, t);
    }
  }

  /**
   * Al terminar los sismos no se espera en blanco: el reloj salta a 10 s antes de la siguiente alerta de tsunami.
   * Mientras el sismo de alguna simulación siga en curso, el reloj no salta
   */
  private jumpToTsunami(t: number): number {
    const scenarios = [...this.active.values()].filter((active) => active.planner);
    if (scenarios.some((active) => t < active.info.originMs + SIMULATION_LENGTH_MS)) return t;
    const waiting = scenarios.filter((active) => active.tsunami && !active.jumped);
    if (waiting.length === 0) return t;
    for (const active of waiting) active.jumped = true;
    const next = waiting
      .map((active) => ({ active, targetMs: active.tsunami!.ptwcFirstMs - TSUNAMI_LEAD_MS }))
      .filter((item) => item.targetMs > t)
      .sort((a, b) => a.targetMs - b.targetMs)[0];
    if (!next) return t;
    const jumped = this.jumpTo(next.targetMs, next.active.info.id);
    this.log(`Terminó el sismo: el reloj salta a las ${formatMexicoTime(jumped)}, 10 s antes de la alerta de tsunami.`, this.labelOf(next.active));
    return jumped;
  }

  private tickScenario(active: ActiveSimulation, planner: SimulationPlanner, t: number): void {
    const label = this.labelOf(active);
    for (const message of planner.advance(t)) {
      if (message.type === 'candidate') {
        this.deps.broadcast({ type: 'seismic_candidate', candidate: message.candidate, serverTime: t, simulationId: active.info.id });
      } else {
        const { event } = message;
        this.deps.broadcast({ type: 'earthquake_detected', event });
        this.log(`Reporte ${event.reportNumber}${event.status === 'CONFIRMED' ? ' (confirmado)' : ''}: M ${event.magnitude}, ${event.location}, ${event.depth} km, ${event.stationCount} estaciones.`, label);
      }
    }
    if (active.tsunami && this.deps.tsunami) {
      const alert = tsunamiAlertAt(active.tsunami, t);
      if (alert && !active.tsunamiShown) {
        active.tsunamiShown = true;
        this.log(`Alerta de tsunami en los monitores (${alert.areas.filter((area) => area.country === 'MX').length} estados de México).`, label);
      }
      this.deps.tsunami(alert, active.info.id);
    }
    if (planner.undetected && !active.tsunami) {
      this.log('La red no reunió suficientes estaciones: el sismo no se habría detectado.', label);
      this.stop('not-detected', active.info.id);
    } else if (t >= active.endMs) {
      this.stop('finished', active.info.id);
    }
  }

  /**
   * Termina las simulaciones, o solo la de `id`. Al terminar la última, los monitores regresan a su reloj e
   * historial reales. `cancelled`: la cancelaron con "cancel" (consola) o "cancelar" (WhatsApp); los monitores
   * muestran su sismo como cancelado
   */
  stop(reason: SimulationStopReason = 'stopped', id?: string): boolean {
    // Sin id también se descarta la que aún cargaba su historial
    if (id === undefined && (reason === 'stopped' || reason === 'cancelled')) this.startToken++;
    const targets = id === undefined ? [...this.active.values()] : [this.active.get(id)].filter((item): item is ActiveSimulation => Boolean(item));
    if (targets.length === 0) return false;
    for (const active of targets) {
      const label = this.labelOf(active);
      this.active.delete(active.info.id);
      if (active.tsunami || active.info.tsunami) this.deps.tsunami?.(null, active.info.id);
      this.deps.broadcast({ type: 'simulation_end', id: active.info.id, reason, serverTime: this.now() });
      const ended = reason === 'finished' ? 'Terminó' : reason === 'cancelled' ? 'Cancelada: los monitores muestran su sismo como cancelado' : 'Detenida';
      const after = this.active.size === 0
        ? 'Los monitores regresan a la hora real.'
        : `${this.active.size === 1 ? 'Sigue' : 'Siguen'} ${plural(this.active.size, 'simulación', 'simulaciones')}.`;
      if (reason !== 'replaced') this.log(`${ended}. ${after}`, label);
    }
    if (this.active.size === 0) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.timeline = null;
      this.nextNumber = 1;
    }
    return true;
  }

  /**
   * Cancela como un sismo real (su sismo queda en los monitores como cancelado): todas, o la del número o código
   * indicado. Devuelve cuántas canceló
   */
  cancel(key?: string): number {
    if (key) {
      const info = this.find(key);
      return info && this.stop('cancelled', info.id) ? 1 : 0;
    }
    const count = this.active.size;
    return this.stop('cancelled') ? count : 0;
  }

  /** Estado para un monitor que se conecta a media simulación: todas las que corren, con su reloj e historial */
  snapshot(): object | null {
    if (this.active.size === 0) return null;
    const simulations = [...this.active.values()].map((active) => {
      const source = active.player ?? active.planner!;
      return { simulation: active.info, event: source.lastReport, candidate: source.lastCandidate };
    });
    const replay = [...this.active.values()].find((active) => active.player);
    return {
      // La primera, como cuando solo había una; las demás se suman con el mismo reloj
      ...simulations[0],
      simulations,
      history: this.timeline?.history ?? null,
      // En una reproducción, las estaciones como están en ese momento de lo grabado
      stations: replay?.player?.currentStations() ?? null,
      serverTime: this.now(),
      virtualTime: this.virtualNow(),
    };
  }
}
