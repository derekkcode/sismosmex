/**
 * ASOCIACIÓN DE LLEGADAS P: ¿QUÉ LECTURAS DE LA RED PROVIENEN DE UN MISMO SISMO?
 *
 * En una red real siempre hay lecturas de ruido mezcladas con las de un sismo. En lugar de encadenar estaciones vecinas (un
 * solo evento de ruido contamina el grupo y lo inutiliza) se buscan hipocentros y se mide cuánta evidencia tiene cada uno:
 *
 *   evidencia = suma de las llegadas que el hipocentro explica (más peso cuanto más claras y mejor ajustan)
 *             - estaciones en silencio: cercanas, con datos, por las que la onda P ya debió pasar y no registraron nada
 *
 * Las estaciones en silencio son información tan valiosa como las que dispararon (Rydelek y Pujol, 2004; Horiuchi et al.,
 * 2005): con solo cuatro llegadas hay muchos epicentros posibles, pero casi todos exigirían disparos que no ocurrieron.
 *
 * La búsqueda parte de cada lectura como primera llegada del sismo, recorre una malla polar de epicentros y profundidades a
 * su alrededor y refina los mejores. Es lógica pura: sin relojes ni estado.
 */

import { greatCircleKm, moveOnGlobe } from './gq-geo.js';
import { EARTH_RADIUS_KM, calculateTravelTime1D, elevationCorrectionSec } from './travel-time.js';

export interface AssociationPick {
  key: string;
  /** Los sensores a menos de unos km entre sí comparten sitio y cuentan como una sola evidencia */
  siteId: number;
  lat: number;
  lon: number;
  elevationM: number;
  pWaveMs: number;
  /** Claridad de la lectura (0 - 1) */
  weight: number;
}

export interface AssociationStation {
  key: string;
  siteId: number;
  lat: number;
  lon: number;
  elevationM: number;
  /** Intervalo de datos continuos de la estación */
  activeSinceMs: number;
  dataUntilMs: number;
  /** Cuánto pesa su silencio (0 - 1): un acelerómetro calla ante sismos que un sismómetro sí registra */
  silenceWeight: number;
  /** ¿Tenía un evento abierto cerca de ese instante? Entonces su silencio no dice nada: la onda pudo quedar oculta */
  isBusyAt: (timeMs: number) => boolean;
}

export interface Hypocenter {
  lat: number;
  lon: number;
  depthKm: number;
  originMs: number;
}

export interface Association extends Hypocenter {
  score: number;
  /** Llegadas que el hipocentro explica (la mejor de cada estación) */
  picks: AssociationPick[];
  /** Sitios independientes entre esas llegadas */
  sites: number;
  /** Estaciones en silencio que contradicen el hipocentro */
  silent: AssociationStation[];
  /** Evidencia en contra acumulada por las estaciones en silencio */
  silencePenalty: number;
}

export interface AssociatorParams {
  /** Tolerancia de una llegada: base (s) más una fracción del tiempo de viaje (incertidumbre del modelo de velocidades) */
  toleranceSec: number;
  toleranceFraction: number;
  minSites: number;
  /** Radio (km) de la malla alrededor de la primera estación en disparar */
  searchRadiusKm: number;
  silencePenalty: number;
  /** Margen (s) entre la llegada esperada y el último dato de la estación para darla por silenciosa */
  silenceMarginSec: number;
  /** Penalización por profundidad: las fuentes someras son más frecuentes */
  depthPenaltyPer100Km: number;
  /** Penalización por alejarse de la primera estación en disparar (por cada 100 km) */
  distancePenaltyPer100Km: number;
}

export const DEFAULT_ASSOCIATOR_PARAMS: AssociatorParams = {
  toleranceSec: 1.5,
  toleranceFraction: 0.02,
  minSites: 4,
  searchRadiusKm: 320,
  silencePenalty: 0.5,
  silenceMarginSec: 3,
  depthPenaltyPer100Km: 0.15,
  distancePenaltyPer100Km: 0.1,
};

export interface SearchOptions {
  /** Lecturas que pueden ser la primera llegada del sismo buscado (por defecto, todas) */
  seeds?: AssociationPick[];
  /** Lecturas nuevas o que cambiaron: solo se buscan hipocentros que expliquen alguna */
  news?: ReadonlySet<AssociationPick>;
  /** No se exploran grupos de lecturas que ni sumándose todas alcanzarían esta evidencia */
  minScore?: number;
}

const DEPTHS_KM = [10, 25, 45, 75, 120, 180];
// Una llegada puede preceder a la primera estación del grupo por error de lectura
const EARLY_SLACK_MS = 2000;
const LINK_SPEED_KM_S = 5.0;
const MAX_PICK_DISTANCE_KM = 900;
// La malla es gruesa: primero se busca con una tolerancia holgada y después se exige la normal
const COARSE_SLACK = 1.6;
const SCAN_CANDIDATES = 8;
const SCAN_SEPARATION_KM = 25;
const REFINE_CANDIDATES = 2;
// Cuánta evidencia puede ganar, como mucho, un punto de la malla al refinarlo
const REFINE_GAIN = 1;
const REFINE_STAGES = [
  { slack: COARSE_SLACK, fromKm: 16, toKm: 4 },
  { slack: 1, fromKm: 8, toKm: 1.5 },
];

const KM_PER_DEG = 111.19;

/** Llegada que un hipocentro explica, con su aporte a la evidencia */
interface Inlier {
  pick: AssociationPick;
  residualSec: number;
  distKm: number;
  value: number;
}

interface QuietStation {
  station: AssociationStation;
  distKm: number;
}

function unitVector(lat: number, lon: number): [number, number, number] {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;
  return [Math.cos(phi) * Math.cos(lam), Math.cos(phi) * Math.sin(lam), Math.sin(phi)];
}

/** Malla polar (km, grados): densa cerca del centro y cada vez más abierta */
function polarGrid(radiusKm: number): Array<[number, number]> {
  const points: Array<[number, number]> = [[0, 0]];
  for (let r = 8, step = 8; r <= radiusKm; step = Math.min(35, step * 1.22), r += step) {
    const count = Math.max(6, Math.round((2 * Math.PI * r) / step));
    for (let i = 0; i < count; i++) points.push([r, (360 * i) / count]);
  }
  return points;
}

/** Desplazamientos (km, acimut, km de profundidad) que se prueban alrededor del mejor punto */
function refineTrials(step: number): Array<[number, number, number]> {
  const trials: Array<[number, number, number]> = [[0, 0, step], [0, 0, -step]];
  for (let k = 0; k < 8; k++) trials.push([step, k * 45, 0]);
  return trials;
}

export class PickAssociator {
  public readonly params: AssociatorParams;
  private readonly grid: Array<[number, number]>;
  private readonly gridCache = new Map<string, Float64Array>();

  constructor(params: Partial<AssociatorParams> = {}) {
    this.params = { ...DEFAULT_ASSOCIATOR_PARAMS, ...params };
    this.grid = polarGrid(this.params.searchRadiusKm);
  }

  public toleranceSec(travelSec: number): number {
    return this.params.toleranceSec + this.params.toleranceFraction * travelSec;
  }

  /**
   * Mejor hipocentro que explica parte de las lecturas, o null si ninguno reúne `minSites` sitios.
   * Con muchas estaciones siempre hay lecturas de ruido recientes: `options` limita la búsqueda a lo que pudo cambiar.
   */
  public search(picks: AssociationPick[], stations: AssociationStation[], options: SearchOptions = {}): Association | null {
    const { seeds = picks, news, minScore = 0 } = options;
    let best: Association | null = null;
    for (const seed of seeds) {
      const group = picks.filter((p) => this.couldFollow(seed, p));
      const changed = news && !news.has(seed) ? group.filter((p) => news.has(p)) : null;
      if (changed?.length === 0) continue;
      const weightBySite = new Map<number, number>();
      for (const p of group) weightBySite.set(p.siteId, Math.max(weightBySite.get(p.siteId) ?? 0, p.weight));
      if (weightBySite.size < this.params.minSites) continue;
      let reachable = 0;
      for (const weight of weightBySite.values()) reachable += weight;
      if (reachable < minScore) continue;
      const toBeat = Math.max(minScore, best?.score ?? 0) - REFINE_GAIN;
      for (const start of this.scanAround(seed, group, changed, stations, toBeat)) {
        const refined = this.refine(start, group, stations);
        if (refined.sites >= this.params.minSites && (!best || refined.score > best.score)) best = refined;
      }
    }
    return best;
  }

  /** Evidencia a favor de un hipocentro dado; `slack` multiplica la tolerancia de las llegadas */
  public evaluate(h: Hypocenter, picks: AssociationPick[], stations: AssociationStation[], slack = 1): Association {
    let originMs = h.originMs;
    let inliers = this.explained(h.lat, h.lon, h.depthKm, originMs, picks, slack * 1.4);
    // El tiempo de origen se recentra con las llegadas que explica y se vuelve a contar
    for (let pass = 0; pass < 2 && inliers.length > 0; pass++) {
      const residuals = inliers.map((x) => x.residualSec).sort((a, b) => a - b);
      originMs += residuals[(residuals.length - 1) >> 1] * 1000;
      inliers = this.explained(h.lat, h.lon, h.depthKm, originMs, picks, slack);
    }

    inliers.sort((a, b) => a.distKm - b.distKm);
    const quiet = this.quietStations(h, originMs, inliers, stations);
    return { lat: h.lat, lon: h.lon, depthKm: h.depthKm, originMs, ...this.weigh(h, inliers, quiet) };
  }

  /**
   * Evidencia de un sismo ya declarado. Un sismo pequeño solo se registra hasta cierta distancia: más allá, una coincidencia
   * suelta entre estaciones en silencio no debe contar en su contra. Es la mejor evidencia neta entre los alcances posibles.
   */
  public evidence(h: Association, stations: AssociationStation[]): number {
    const inliers = this.explained(h.lat, h.lon, h.depthKm, h.originMs, h.picks, 1).sort((a, b) => a.distKm - b.distKm);
    const quiet = this.quietStations(h, h.originMs, inliers, stations);
    let best = h.score;
    for (let count = inliers.length - 1; count >= this.params.minSites; count--) {
      best = Math.max(best, this.weigh(h, inliers.slice(0, count), quiet).score);
    }
    return best;
  }

  /** Evidencia neta de un conjunto de llegadas (ordenadas por distancia) frente a las estaciones en silencio */
  private weigh(h: Hypocenter, inliers: Inlier[], quiet: QuietStation[]): Omit<Association, keyof Hypocenter> {
    const bySite = new Map<number, number>();
    for (const x of inliers) bySite.set(x.pick.siteId, Math.max(bySite.get(x.pick.siteId) ?? 0, x.value));
    let score = 0;
    for (const value of bySite.values()) score += value;
    score -= (h.depthKm / 100) * this.params.depthPenaltyPer100Km;
    if (inliers.length > 0) score -= (inliers[0].distKm / 100) * this.params.distancePenaltyPer100Km;

    const silent: AssociationStation[] = [];
    let silencePenalty = 0;
    if (inliers.length > 0) {
      const medianKm = inliers[(inliers.length - 1) >> 1].distKm;
      const farthestKm = inliers[inliers.length - 1].distKm;
      const penaltyBySite = new Map<number, number>();
      for (const { station, distKm } of quiet) {
        if (distKm >= farthestKm || bySite.has(station.siteId)) continue;
        const nearness = distKm <= medianKm ? 1 : (farthestKm - distKm) / Math.max(1, farthestKm - medianKm);
        const penalty = this.params.silencePenalty * station.silenceWeight * nearness;
        if (penalty <= 0) continue;
        silent.push(station);
        penaltyBySite.set(station.siteId, Math.max(penaltyBySite.get(station.siteId) ?? 0, penalty));
      }
      for (const value of penaltyBySite.values()) silencePenalty += value;
    }
    return { score: score - silencePenalty, picks: inliers.map((x) => x.pick), sites: bySite.size, silent, silencePenalty };
  }

  /** Ajusta un hipocentro conocido a las lecturas actuales sin alejarse de él */
  public improve(h: Hypocenter, picks: AssociationPick[], stations: AssociationStation[]): Association {
    return this.refine(h, picks, stations);
  }

  /** ¿Puede `p` ser otra llegada de un sismo cuya primera llegada es `seed`? */
  private couldFollow(seed: AssociationPick, p: AssociationPick): boolean {
    if (p === seed) return true;
    const lateMs = p.pWaveMs - seed.pWaveMs;
    if (p.key === seed.key || lateMs < -EARLY_SLACK_MS) return false;
    const distKm = greatCircleKm(seed.lat, seed.lon, p.lat, p.lon);
    return distKm <= MAX_PICK_DISTANCE_KM && lateMs <= (distKm / LINK_SPEED_KM_S) * 1000 + EARLY_SLACK_MS;
  }

  /**
   * Los mejores puntos de la malla alrededor de la primera estación.
   * @param changed Si se indica, solo interesan los puntos que explican alguna de estas lecturas
   * @param toBeat Evidencia por debajo de la cual un punto no merece refinarse
   */
  private scanAround(
    seed: AssociationPick,
    group: AssociationPick[],
    changed: AssociationPick[] | null,
    stations: AssociationStation[],
    toBeat: number
  ): Hypocenter[] {
    const found: Array<{ point: number; depthKm: number; originMs: number; value: number }> = [];
    // Orden: la primera estación, las lecturas que el punto debe explicar y el resto (que así casi nunca se calcula)
    const required = changed?.length ?? 0;
    const isChanged = new Set(changed ?? []);
    const ordered = [seed, ...(changed ?? []), ...group.filter((p) => p !== seed && !isChanged.has(p))];
    const n = ordered.length;
    const points = this.gridAround(seed);
    const unit = Float64Array.from(ordered.flatMap((p) => unitVector(p.lat, p.lon)));
    const elevSec = Float64Array.from(ordered, (p) => elevationCorrectionSec(p.elevationM));
    const lateSec = Float64Array.from(ordered, (p) => (p.pWaveMs - seed.pWaveMs) / 1000);
    const dist = new Float64Array(n);

    for (let k = 0; k < this.grid.length; k++) {
      const x = points[3 * k];
      const y = points[3 * k + 1];
      const z = points[3 * k + 2];
      const measure = (from: number, to: number) => {
        for (let i = from; i < to; i++) {
          const dx = x - unit[3 * i];
          const dy = y - unit[3 * i + 1];
          const dz = z - unit[3 * i + 2];
          dist[i] = 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(dx * dx + dy * dy + dz * dz) / 2));
        }
      };
      measure(0, 1 + required);
      let measured = required === 0;
      if (measured) measure(1, n);
      for (const depthKm of DEPTHS_KM) {
        const seedTravelSec = calculateTravelTime1D(dist[0], depthKm, 'P') + elevSec[0];
        let value = seed.weight;
        let hits = 1;
        for (let i = 1; i < n; i++) {
          if (i === 1 + required && required > 0) {
            if (hits === 1) break;
            if (!measured) {
              measure(1 + required, n);
              measured = true;
            }
          }
          if (hits + n - i < this.params.minSites) break;
          const travelSec = calculateTravelTime1D(dist[i], depthKm, 'P') + elevSec[i];
          const misfit = Math.abs(lateSec[i] + seedTravelSec - travelSec) / (this.toleranceSec(travelSec) * COARSE_SLACK);
          if (misfit >= 1) continue;
          value += ordered[i].weight * (1 - 0.5 * misfit * misfit);
          hits++;
        }
        if (hits < this.params.minSites) continue;
        value -= (depthKm / 100) * this.params.depthPenaltyPer100Km + (this.grid[k][0] / 100) * this.params.distancePenaltyPer100Km;
        if (value < toBeat) continue;
        found.push({ point: k, depthKm, originMs: seed.pWaveMs - seedTravelSec * 1000, value });
      }
    }
    // Los mejores puntos, separados entre sí, se comparan con toda la evidencia (incluido el silencio de las estaciones)
    found.sort((a, b) => b.value - a.value);
    const distinct: Hypocenter[] = [];
    for (const { point, depthKm, originMs } of found) {
      if (distinct.length >= SCAN_CANDIDATES) break;
      const [lat, lon] = moveOnGlobe(seed.lat, seed.lon, ...this.grid[point]);
      const h = { lat, lon, depthKm, originMs };
      if (distinct.every((c) => greatCircleKm(c.lat, c.lon, h.lat, h.lon) > SCAN_SEPARATION_KM)) distinct.push(h);
    }
    return distinct
      .map((h) => ({ h, score: this.evaluate(h, group, stations, COARSE_SLACK).score }))
      .filter((x) => x.score >= toBeat)
      .sort((a, b) => b.score - a.score)
      .slice(0, REFINE_CANDIDATES)
      .map((x) => x.h);
  }

  /** Puntos de la malla alrededor de una estación, como vectores unitarios (no cambian: se calculan una vez) */
  private gridAround(station: { key: string; lat: number; lon: number }): Float64Array {
    const id = `${station.key}@${station.lat},${station.lon}`;
    let points = this.gridCache.get(id);
    if (!points) {
      points = Float64Array.from(this.grid.flatMap(([km, az]) => unitVector(...moveOnGlobe(station.lat, station.lon, km, az))));
      this.gridCache.set(id, points);
    }
    return points;
  }

  /** Búsqueda local por pasos decrecientes sobre epicentro y profundidad */
  private refine(start: Hypocenter, picks: AssociationPick[], stations: AssociationStation[]): Association {
    let best = this.evaluate(start, picks, stations, COARSE_SLACK);
    for (const { slack, fromKm, toKm } of REFINE_STAGES) {
      best = this.evaluate(best, picks, stations, slack);
      for (let step = fromKm; step >= toKm; ) {
        const center = best;
        for (const [distKm, azimuth, dz] of refineTrials(step)) {
          const depthKm = Math.max(0, Math.min(230, center.depthKm + dz));
          const [lat, lon] = distKm > 0 ? moveOnGlobe(center.lat, center.lon, distKm, azimuth) : [center.lat, center.lon];
          const result = this.evaluate({ lat, lon, depthKm, originMs: center.originMs }, picks, stations, slack);
          if (result.score > best.score + 1e-6) best = result;
        }
        if (best === center) step /= 2;
      }
    }
    return best;
  }

  /** Llegadas dentro de la tolerancia (multiplicada por `slack`): la mejor de cada estación, con su aporte */
  private explained(
    lat: number,
    lon: number,
    depthKm: number,
    originMs: number,
    picks: AssociationPick[],
    slack: number
  ): Inlier[] {
    const byStation = new Map<string, Inlier>();
    for (const pick of picks) {
      const distKm = greatCircleKm(lat, lon, pick.lat, pick.lon);
      const travelSec = calculateTravelTime1D(distKm, depthKm, 'P') + elevationCorrectionSec(pick.elevationM);
      const residualSec = (pick.pWaveMs - originMs) / 1000 - travelSec;
      const misfit = Math.abs(residualSec) / (this.toleranceSec(travelSec) * slack);
      if (misfit >= 1) continue;
      const value = pick.weight * (1 - 0.5 * misfit * misfit);
      const other = byStation.get(pick.key);
      if (!other || value > other.value) byStation.set(pick.key, { pick, residualSec, distKm, value });
    }
    return [...byStation.values()];
  }

  /** Estaciones con datos, dentro del alcance de las que dispararon, por las que la onda P debió pasar y no registraron nada */
  private quietStations(h: Hypocenter, originMs: number, inliers: Inlier[], stations: AssociationStation[]): QuietStation[] {
    const result: QuietStation[] = [];
    if (inliers.length === 0) return result;
    const farthestKm = inliers[inliers.length - 1].distKm;
    const heard = new Set(inliers.map((x) => x.pick.key));
    const reachLat = farthestKm / KM_PER_DEG;
    const reachLon = reachLat / Math.max(0.2, Math.cos((h.lat * Math.PI) / 180) * 0.97);
    for (const station of stations) {
      if (Math.abs(station.lat - h.lat) > reachLat || Math.abs(station.lon - h.lon) > reachLon || heard.has(station.key)) continue;
      const distKm = greatCircleKm(h.lat, h.lon, station.lat, station.lon);
      if (distKm >= farthestKm) continue;
      const expectedMs = originMs + (calculateTravelTime1D(distKm, h.depthKm, 'P') + elevationCorrectionSec(station.elevationM)) * 1000;
      if (station.activeSinceMs > expectedMs || station.dataUntilMs < expectedMs + this.params.silenceMarginSec * 1000) continue;
      if (!station.isBusyAt(expectedMs)) result.push({ station, distKm });
    }
    return result;
  }
}
