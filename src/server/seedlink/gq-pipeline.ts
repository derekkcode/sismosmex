/**
 * CANAL DE DETECCIÓN GLOBALQUAKE: ESTACIONES -> EVENTOS -> GRUPOS -> HIPOCENTRO
 *
 * Orquesta el análisis de eventos por estación (`gq-analysis.ts`), la asociación de llegadas (`gq-associator.ts`), el
 * agrupamiento (`gq-cluster.ts`) y la búsqueda de hipocentro (`gq-hypocenter.ts`). Es lógica pura: no usa relojes, MongoDB
 * ni WebSocket (el tiempo entra por `run(nowMs)`), de modo que se puede probar con señales sintéticas y registros reales.
 *
 * Cada ciclo el asociador busca, entre todas las llegadas libres de la red, un hipocentro con evidencia suficiente (llegadas
 * que explica menos estaciones en silencio que lo contradicen). Se declara sismo localizado solo si además supera las
 * comprobaciones de GlobalQuake (porcentaje de llegadas correctas, mínimo de estaciones, cobertura angular, incertidumbre y
 * llegadas "obvias" ausentes) y no es el frente de un sismo lejano (`gq-wavefront.ts`). Mientras es reciente se vuelve a
 * contrastar con toda la red: puede corregir su ubicación o disolverse. Un grupo coherente de vecinas que no alcanza para
 * localizarse queda como candidato.
 */

import { GqAnalysisParams, GqStationEvent } from './gq-analysis.js';
import { Association, AssociationPick, AssociationStation, AssociatorParams, PickAssociator } from './gq-associator.js';
import {
  ClusterParams,
  DEFAULT_CLUSTER_PARAMS,
  GqCluster,
  GqClusterAnalysis,
  GqQuake,
  GqStation,
  GqStationInfo,
  QuakeRemovalReason,
  assignSites,
  buildNearbyLists,
  depthCorrection,
  expectedRatio,
  hypocentralKm,
  magnitudeFromRatio,
} from './gq-cluster.js';
import { greatCircleKm } from './gq-geo.js';
import {
  DEFAULT_FINDER_SETTINGS,
  FinderSettings,
  HypocenterSolution,
  PickedEvent,
  expectedPArrivalMs,
  locateHypocenter,
} from './gq-hypocenter.js';
import { PlaneWave, planeResidualSec, teleseismicFront } from './gq-wavefront.js';
import { calculateTravelTime1D } from './travel-time.js';

export interface GqPipelineParams {
  analysis: Partial<GqAnalysisParams>;
  cluster: Partial<ClusterParams>;
  finder: Partial<FinderSettings>;
  associator: Partial<AssociatorParams>;
  /** Evidencia mínima de una asociación (ver `gq-associator.ts`) para declarar un sismo y para sostenerlo */
  minAssociationScore: number;
  /** Evidencia con la que se acepta un sismo real aunque los tiempos no acoten bien el epicentro (p. ej. costa afuera) */
  strongAssociationScore: number;
  keepAssociationScore: number;
  /** Llegadas correctas mínimas para declarar un sismo localizado */
  minStations: number;
  /** Porcentaje mínimo de llegadas correctas entre las usadas */
  correctnessThresholdPct: number;
  /** Incertidumbre máxima (km) de la región de confianza del epicentro */
  locationUncertaintyLimitKm: number;
  /** Cociente mínimo del evento más fuerte del grupo para intentar localizar */
  minStrongestRatio: number;
  minQuadrantScore: number;
  /** Llegadas "obvias" (cociente esperado >= umbral en una estación activa) ausentes que invalidan el hipocentro */
  obviousRatioThreshold: number;
  obviousMinTotal: number;
  obviousCorrectMin: number;
  obviousDeleteMin: number;
  /** Separación mínima (s) entre búsquedas de un grupo cuando solo cambiaron los tiempos de llegada */
  researchIntervalMs: number;
  /** Evidencia mínima para dar un epicentro tentativo a un candidato (tres sitios con llegadas casi perfectas suman 3) */
  minEstimateScore: number;
}

export const DEFAULT_PIPELINE_PARAMS: GqPipelineParams = {
  analysis: {},
  cluster: {},
  finder: {},
  associator: {},
  minAssociationScore: 2.4,
  strongAssociationScore: 3.5,
  keepAssociationScore: 1.2,
  minStations: 4,
  correctnessThresholdPct: 50,
  locationUncertaintyLimitKm: 150,
  minStrongestRatio: 16,
  minQuadrantScore: 2.0,
  obviousRatioThreshold: 256,
  obviousMinTotal: 3,
  obviousCorrectMin: 0.3,
  obviousDeleteMin: 0.2,
  researchIntervalMs: 4000,
  minEstimateScore: 2.4,
};

export type PipelineChange =
  | { type: 'created'; quake: GqQuake }
  | { type: 'updated'; quake: GqQuake; magnitudeOnly: boolean }
  | { type: 'removed'; quake: GqQuake; reason: QuakeRemovalReason | 'rejected' };

export interface GqCandidateCluster {
  cluster: GqCluster;
  stations: GqStation[];
  firstPickMs: number;
  /** Hipocentro tentativo, si las llegadas forman uno coherente y pocas estaciones lo contradicen */
  estimate: Association | null;
}

/** Lectura de la red lista para asociar, con su estación y evento */
interface NetworkPick extends AssociationPick {
  station: GqStation;
  event: GqStationEvent;
}

// Una lectura participa en la asociación durante este tiempo (los flujos pueden llegar con minutos de retraso)
const PICK_POOL_MS = 180_000;
// Mientras la señal de un evento es reciente su claridad aún crece: se vuelve a considerar con cambios de este tamaño
const FRESH_WEIGHT_CHANGE = 0.02;
const MAX_NEW_QUAKES_PER_RUN = 3;
// Un candidato solo se estima mientras es reciente y no es el eco de un sismo en curso
const ESTIMATE_MAX_AGE_MS = 60_000;
const ESTIMATE_QUAKE_WINDOW_MS = 90_000;
const ESTIMATE_QUAKE_DISTANCE_KM = 400;
// Un sismo recién declarado con pocas llegadas se contrasta con ubicaciones alternativas de toda la red
const REASSOCIATE_AGE_MS = 60_000;
const REASSOCIATE_MAX_PICKS = 14;
const REASSOCIATE_SEEDS = 3;
const REASSOCIATE_MARGIN = 0.8;
const STATION_BUSY_TOLERANCE_MS = 6000;
// Las llegadas de un sismo lejano ya reconocido no forman sismos durante este tiempo
const FRONT_MEMORY_MS = 180_000;
const FRONT_TOLERANCE_SEC = 2.5;
// Un sismo cuyas llegadas pertenecen casi todas a ese frente era el propio sismo lejano
const FRONT_SHARE = 0.8;
// La red no puede ubicar un sismo cuya estación más cercana queda a esta distancia
const MAX_NEAREST_STATION_KM = 350;
const MAX_REPORTED_DEPTH_KM = 230;
// Dos sismos tan próximos en tiempo y lugar son el mismo mal resuelto, salvo que el nuevo reúna más llegadas
const DUPLICATE_WINDOW_MS = 20_000;
const DUPLICATE_DISTANCE_KM = 120;
// Un acelerómetro no registra los sismos pequeños: su silencio pesa poco
const ACCELEROMETER_SILENCE_WEIGHT = 0.3;

/** Peso (0.3 - 1) de una lectura según el cociente corto/largo de su arribo: de 6 (apenas sobre el umbral) a 40 (muy clara) */
function pickWeight(onsetRatio: number): number {
  return Math.max(0.3, Math.min(1, Math.log(Math.max(1, onsetRatio) / 4) / Math.log(10)));
}

export class GqPipeline {
  public readonly params: GqPipelineParams;
  private readonly stationMap = new Map<string, GqStation>();
  private stationList: GqStation[] = [];
  private nearbyDirty = false;
  private nextStationId = 1;
  private readonly clusterAnalysis: GqClusterAnalysis;
  private pending: PipelineChange[] = [];
  private readonly lastSearchMs = new Map<number, number>();
  private readonly associator: PickAssociator;
  private readonly candidateAssociator: PickAssociator;
  // Lecturas ya consideradas por el asociador (por evento): solo se busca de nuevo cuando algo cambió
  private seenPicks = new Map<number, { pWaveMs: number; weight: number }>();
  private fronts: Array<{ wave: PlaneWave; expiresMs: number }> = [];

  constructor(params: Partial<GqPipelineParams> = {}) {
    this.params = {
      ...DEFAULT_PIPELINE_PARAMS,
      ...params,
      finder: { ...DEFAULT_FINDER_SETTINGS, ...params.finder },
    };
    this.associator = new PickAssociator({ minSites: this.params.minStations, ...this.params.associator });
    this.candidateAssociator = new PickAssociator({ ...this.params.associator, minSites: 3 });
    const clusterParams: ClusterParams = { ...DEFAULT_CLUSTER_PARAMS, ...this.params.cluster };
    this.clusterAnalysis = new GqClusterAnalysis(
      () => this.stationList,
      clusterParams,
      (quake, reason) => this.pending.push({ type: 'removed', quake, reason })
    );
  }

  public get stations(): GqStation[] {
    return this.stationList;
  }

  public get clusters(): GqCluster[] {
    return this.clusterAnalysis.clusters;
  }

  public get quakes(): GqQuake[] {
    const result: GqQuake[] = [];
    for (const cluster of this.clusterAnalysis.clusters) if (cluster.quake) result.push(cluster.quake);
    return result;
  }

  public getStation(key: string): GqStation | undefined {
    return this.stationMap.get(key);
  }

  public upsertStation(info: GqStationInfo): GqStation {
    const key = `${info.network}.${info.code}`;
    let station = this.stationMap.get(key);
    if (!station) {
      station = new GqStation(this.nextStationId++, info, this.params.analysis);
      this.stationMap.set(key, station);
      this.stationList.push(station);
      this.nearbyDirty = true;
    } else if (station.lat !== info.lat || station.lon !== info.lon) {
      station.info.lat = info.lat;
      station.info.lon = info.lon;
      station.info.elevationM = info.elevationM;
      this.nearbyDirty = true;
    }
    return station;
  }

  /** Alimenta el análisis de un canal vertical de la estación con un paquete contiguo de muestras */
  public ingest(info: GqStationInfo, channel: string, samples: ArrayLike<number>, startMs: number, sampleRate: number): void {
    this.upsertStation(info).feed(channel, samples, startMs, sampleRate);
  }

  /** Ejecuta un ciclo completo (agrupamiento y localización). Devuelve los cambios de sismos ocurridos */
  public run(nowMs: number): PipelineChange[] {
    if (this.nearbyDirty) {
      buildNearbyLists(this.stationList);
      assignSites(this.stationList);
      this.nearbyDirty = false;
    }
    for (const station of this.stationList) {
      for (const analysis of station.allAnalyses()) analysis.prune(nowMs);
    }
    this.clusterAnalysis.run(nowMs);
    this.associate(nowMs);
    const changes = this.pending;
    this.pending = [];
    for (const change of changes) {
      if (change.type === 'removed') this.lastSearchMs.delete(change.quake.cluster.id);
    }
    return changes;
  }

  /** Descarta un sismo por decisión externa (cancelación manual): sus eventos no vuelven a formar grupo */
  public rejectQuake(quake: GqQuake): void {
    for (const event of quake.cluster.events.values()) event.valid = false;
    this.clusterAnalysis.removeCluster(quake.cluster);
    this.pending.push({ type: 'removed', quake, reason: 'rejected' });
  }

  /** Cancela todo lo que está en curso: los eventos abiertos y los grupos se descartan sin reportar cambios */
  public reset(): void {
    for (const cluster of [...this.clusterAnalysis.clusters]) {
      for (const event of cluster.events.values()) event.valid = false;
      this.clusterAnalysis.removeCluster(cluster);
    }
    for (const station of this.stationList) {
      for (const analysis of station.allAnalyses()) {
        for (const event of analysis.events) if (!event.hasEnded()) event.endBadly();
      }
    }
    this.pending = [];
    this.lastSearchMs.clear();
    this.fronts = [];
  }

  /** Grupos coherentes de al menos `minSites` estaciones que aún no son un sismo localizado */
  public candidates(minSites: number, nowMs: number, maxAgeMs = 3 * 60_000): GqCandidateCluster[] {
    const result: GqCandidateCluster[] = [];
    for (const cluster of this.clusterAnalysis.clusters) {
      if (cluster.quake || nowMs - cluster.createdMs > maxAgeMs) continue;
      const members = cluster.validEvents();
      if (members.length < minSites) continue;
      if (Math.max(...members.map(([, e]) => e.maxRatio)) < this.params.minStrongestRatio) continue;
      const stations = this.mutuallyCompatible(members);
      if (stations.length < minSites) continue;
      result.push({
        cluster,
        stations: stations.map(([s]) => s),
        firstPickMs: Math.min(...stations.map(([, e]) => e.pWaveMs)),
        estimate: this.estimateCandidate(stations, nowMs),
      });
    }
    return result;
  }

  /** Epicentro tentativo de un candidato, o null si sus llegadas no forman uno creíble */
  private estimateCandidate(members: Array<[GqStation, GqStationEvent]>, nowMs: number): Association | null {
    const events = new Set(members.map(([, e]) => e));
    const picks = this.networkPicks(nowMs).filter((p) => events.has(p.event) && !this.isTeleseismic(p));
    if (picks.length < 3 || nowMs - Math.min(...picks.map((p) => p.pWaveMs)) > ESTIMATE_MAX_AGE_MS) return null;
    const found = this.candidateAssociator.search(picks, this.associationStations(), { minScore: this.params.minEstimateScore });
    if (!found || found.score < this.params.minEstimateScore) return null;
    const isEcho = this.quakes.some(
      ({ hypocenter: h }) =>
        Math.abs(h.originMs - found.originMs) < ESTIMATE_QUAKE_WINDOW_MS &&
        greatCircleKm(h.lat, h.lon, found.lat, found.lon) < ESTIMATE_QUAKE_DISTANCE_KM
    );
    return isEcho ? null : found;
  }

  /** Mayor subconjunto cuyas llegadas son compatibles por pares: |dt| <= d / 5.5 km/s + 1.8 s */
  private mutuallyCompatible(members: Array<[GqStation, GqStationEvent]>): Array<[GqStation, GqStationEvent]> {
    const n = members.length;
    const compatible = members.map(() => new Uint8Array(n));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dist = greatCircleKm(members[i][0].lat, members[i][0].lon, members[j][0].lat, members[j][0].lon);
        if (Math.abs(members[i][1].pWaveMs - members[j][1].pWaveMs) / 1000 <= dist / 5.5 + 1.8) {
          compatible[i][j] = compatible[j][i] = 1;
        }
      }
    }
    let best: number[] = [];
    for (let seed = 0; seed < n; seed++) {
      const group = [seed];
      for (let k = 0; k < n; k++) {
        if (k !== seed && compatible[seed][k] && group.every((g) => compatible[k][g])) group.push(k);
      }
      if (group.length > best.length) best = group;
    }
    return best.map((i) => members[i]);
  }

  // ---- asociación y localización ----------------------------------------------------------------------------------

  private associate(nowMs: number): void {
    const picks = this.networkPicks(nowMs);
    const fresh = new Set(picks.filter((p) => this.isFresh(p)));
    this.seenPicks = new Map(picks.map((p) => [p.event.id, { pWaveMs: p.pWaveMs, weight: p.weight }]));
    const stations = this.associationStations();
    this.fronts = this.fronts.filter((f) => f.expiresMs > nowMs);

    for (const cluster of [...this.clusterAnalysis.clusters]) {
      if (cluster.quake && this.clusterAnalysis.clusters.includes(cluster)) this.updateQuake(cluster, picks, fresh, stations, nowMs);
    }
    if (fresh.size === 0) return;

    for (let i = 0; i < MAX_NEW_QUAKES_PER_RUN; i++) {
      const free = picks.filter((p) => p.event.quakeId === null && p.event.valid && !this.isTailOfKnownQuake(p) && !this.isTeleseismic(p));
      const found = this.associator.search(free, stations, { news: fresh, minScore: this.params.minAssociationScore });
      if (!found || found.score < this.params.minAssociationScore) return;
      if (!this.declareQuake(found, picks, nowMs)) return;
    }
  }

  /** Todas las llegadas P recientes de la red, libres o ya asociadas a un sismo */
  private networkPicks(nowMs: number): NetworkPick[] {
    const picks: NetworkPick[] = [];
    for (const station of this.stationList) {
      for (const event of station.events) {
        if (!event.valid || event.isSWave || event.pWaveMs <= 0 || nowMs - event.pWaveMs > PICK_POOL_MS) continue;
        picks.push({
          key: station.key, siteId: station.siteId, lat: station.lat, lon: station.lon, elevationM: station.elevationM,
          pWaveMs: event.pWaveMs, weight: pickWeight(event.onsetRatio), station, event,
        });
      }
    }
    return picks;
  }

  /** ¿Es nueva o cambió (llegada o claridad) desde el ciclo anterior? */
  private isFresh(pick: NetworkPick): boolean {
    const seen = this.seenPicks.get(pick.event.id);
    return !seen || seen.pWaveMs !== pick.pWaveMs || pick.weight > seen.weight + FRESH_WEIGHT_CHANGE;
  }

  private associationStations(): AssociationStation[] {
    const result: AssociationStation[] = [];
    for (const station of this.stationList) {
      const analysis = station.analysis;
      if (!analysis || station.activeSinceMs === 0) continue;
      result.push({
        key: station.key, siteId: station.siteId, lat: station.lat, lon: station.lon, elevationM: station.elevationM,
        activeSinceMs: station.activeSinceMs, dataUntilMs: analysis.latestLogTimeMs,
        silenceWeight: (station.detectionChannel ?? '')[1] === 'N' ? ACCELEROMETER_SILENCE_WEIGHT : 1,
        isBusyAt: (timeMs) => station.hasEventNear(timeMs, STATION_BUSY_TOLERANCE_MS),
      });
    }
    return result;
  }

  /** ¿Es una fase tardía (P secundaria, S o coda) de un sismo ya localizado? No debe iniciar un sismo nuevo */
  private isTailOfKnownQuake(pick: NetworkPick): boolean {
    for (const quake of this.quakes) {
      const h = quake.hypocenter;
      const distKm = greatCircleKm(h.lat, h.lon, pick.lat, pick.lon);
      const travelP = calculateTravelTime1D(distKm, h.depthKm, 'P');
      const travelS = calculateTravelTime1D(distKm, h.depthKm, 'S');
      const elapsed = (pick.pWaveMs - h.originMs) / 1000;
      if (elapsed < travelP * 0.96 - 4 || elapsed > travelS + 0.3 * (travelS - travelP) + 10) continue;
      // Una llegada mucho más fuerte que lo que ese sismo produciría a esa distancia es de otro
      const expected = expectedRatio(quake.gqMagnitude + 0.5, hypocentralKm(h.lat, h.lon, h.depthKm, pick));
      if (expected >= 3 && pick.event.onsetRatio < expected * 8) return true;
    }
    return false;
  }

  /** ¿Pertenece al frente de un sismo lejano ya reconocido? */
  private isTeleseismic(pick: NetworkPick): boolean {
    return this.fronts.some((f) => Math.abs(planeResidualSec(f.wave, pick)) < FRONT_TOLERANCE_SEC);
  }

  /** Reconoce (y recuerda) el frente de un sismo lejano entre las llegadas de una solución */
  private detectTeleseism(picks: AssociationPick[], solution: HypocenterSolution, network: NetworkPick[], nowMs: number): boolean {
    const residuals = Object.values(solution.residualsSec);
    const localRmsSec = Math.sqrt(residuals.reduce((sum, r) => sum + r * r, 0) / Math.max(1, residuals.length));
    const wave = teleseismicFront<AssociationPick>(picks, localRmsSec, network);
    if (!wave) return false;
    this.fronts.push({ wave, expiresMs: nowMs + FRONT_MEMORY_MS });
    return true;
  }

  /** ¿Es otra versión de un sismo en curso? */
  private isDuplicate(solution: HypocenterSolution): boolean {
    return this.quakes.some(
      ({ hypocenter: h }) =>
        Math.abs(h.originMs - solution.originMs) < DUPLICATE_WINDOW_MS &&
        greatCircleKm(h.lat, h.lon, solution.lat, solution.lon) < DUPLICATE_DISTANCE_KM &&
        solution.correctEvents <= h.correctEvents
    );
  }

  private declareQuake(found: Association, network: NetworkPick[], nowMs: number): boolean {
    const members = (found.picks as NetworkPick[]).map((p): [GqStation, GqStationEvent] => [p.station, p.event]);
    if (Math.max(...members.map(([, e]) => e.maxRatio)) < this.params.minStrongestRatio) return false;
    const solution = this.locate(members, found);
    if (!solution || !this.isValid(members, solution, this.ratioMagnitude(members, solution), found.score)) return false;
    if (this.isDuplicate(solution) || this.detectTeleseism(found.picks, solution, network, nowMs)) return false;
    const cluster = this.clusterAnalysis.createQuakeCluster(members, nowMs);
    this.lastSearchMs.set(cluster.id, nowMs);
    this.evaluateSolution(cluster, members, solution, found.score, nowMs);
    const quake = cluster.quake as GqQuake | null;
    if (!quake) return false;
    quake.support = this.supportOf(found);
    for (const [, event] of members) event.quakeId = quake.id;
    return true;
  }

  private supportOf(found: Association): number {
    const silentSites = new Set(found.silent.map((st) => st.siteId)).size;
    return found.sites / Math.max(1, found.sites + silentSites);
  }

  /** Contrasta un sismo con las lecturas actuales de la red: suma llegadas, retira las que no explica, se reubica o se disuelve */
  private updateQuake(cluster: GqCluster, picks: NetworkPick[], fresh: Set<NetworkPick>, stations: AssociationStation[], nowMs: number): void {
    const quake = cluster.quake!;
    const available = picks.filter((p) => p.event.quakeId === null || p.event.quakeId === quake.id);
    const own = available.filter((p) => p.event.quakeId === quake.id);
    // Los flujos dejan de aportar lecturas nuevas y las propias envejecen: el sismo ya está resuelto
    if (own.length === 0 || own.length < cluster.validEvents().length) return;

    let best = this.associator.evaluate(quake.hypocenter, available, stations);
    let relocated = false;
    const hasNews = available.some((p) => fresh.has(p));
    if (hasNews && best.picks.length < (this.params.finder as FinderSettings).freeDepthMinEvents) {
      const improved = this.associator.improve(best, available, stations);
      if (improved.score > best.score) best = improved;
    }
    if (hasNews && nowMs - quake.createdMs < REASSOCIATE_AGE_MS && best.picks.length <= REASSOCIATE_MAX_PICKS) {
      const seeds = [...own].sort((a, b) => a.pWaveMs - b.pWaveMs).slice(0, REASSOCIATE_SEEDS);
      const other = this.associator.search(available, stations, { seeds, news: fresh });
      const shared = other ? other.picks.filter((p) => (p as NetworkPick).event.quakeId === quake.id).length : 0;
      if (other && shared >= 2 && other.score > best.score + REASSOCIATE_MARGIN) {
        best = other;
        relocated = true;
      }
    }

    const onFront = own.filter((p) => this.isTeleseismic(p)).length;
    if (onFront >= own.length * FRONT_SHARE) {
      this.dissolve(cluster, quake);
      return;
    }
    if (best.sites < 3 || this.associator.evidence(best, stations) < this.params.keepAssociationScore) {
      this.dissolve(cluster, quake);
      return;
    }
    quake.support = this.supportOf(best);
    const members = (best.picks as NetworkPick[]).map((p): [GqStation, GqStationEvent] => [p.station, p.event]);
    const before = cluster.updateCount;
    this.clusterAnalysis.setMembers(cluster, members);
    for (const [, event] of members) event.quakeId = quake.id;
    cluster.tick(nowMs);
    if (!relocated && cluster.updateCount === before && cluster.lastEpicenterUpdate === cluster.updateCount) return;
    const lastSearch = this.lastSearchMs.get(cluster.id) ?? 0;
    if (!relocated && members.length > 12 && nowMs - lastSearch < this.params.researchIntervalMs) return;
    cluster.lastEpicenterUpdate = cluster.updateCount;
    if (members.length < this.params.minStations) return;

    this.lastSearchMs.set(cluster.id, nowMs);
    if (relocated) cluster.previous = null;
    const solution = this.locate(members, best);
    if (!solution) return;
    if (this.detectTeleseism(best.picks, solution, picks, nowMs)) {
      this.dissolve(cluster, quake);
      return;
    }
    this.evaluateSolution(cluster, members, solution, best.score, nowMs);
  }

  private dissolve(cluster: GqCluster, quake: GqQuake): void {
    for (const event of cluster.events.values()) event.quakeId = null;
    cluster.quake = null;
    cluster.previous = null;
    cluster.resetAnchor();
    this.pending.push({ type: 'removed', quake, reason: 'dissolved' });
  }

  private locate(members: Array<[GqStation, GqStationEvent]>, near: Association): HypocenterSolution | null {
    const picks: PickedEvent[] = members.map(([station, event]) => ({
      key: station.key,
      pWaveMs: event.pWaveMs,
      lat: station.lat,
      lon: station.lon,
      elevationM: station.elevationM,
      maxRatio: event.maxRatio,
    }));
    const settings = this.params.finder as FinderSettings;
    return locateHypocenter(picks, {
      settings: { ...settings, resolution: picks.length > 20 ? 0.6 : settings.resolution },
      previous: { lat: near.lat, lon: near.lon },
      anchor: near,
    });
  }

  /** Comprobaciones de GlobalQuake que debe superar el hipocentro de un sismo */
  private isValid(members: Array<[GqStation, GqStationEvent]>, solution: HypocenterSolution, gqMagnitude: number, score: number): boolean {
    const p = this.params;
    // Una solución muy profunda o muy alejada de la red es casi siempre un sismo lejano o un ajuste degenerado
    if (solution.depthKm >= MAX_REPORTED_DEPTH_KM) return false;
    const nearestKm = Math.min(...members.map(([s]) => greatCircleKm(solution.lat, solution.lon, s.lat, s.lon)));
    if (nearestKm > MAX_NEAREST_STATION_KM) return false;
    return (100 * solution.correctEvents) / solution.usedEvents >= p.correctnessThresholdPct &&
      solution.correctEvents >= p.minStations &&
      this.obviousCorrectFraction(solution, gqMagnitude) >= p.obviousCorrectMin &&
      (solution.locationUncertaintyKm <= p.locationUncertaintyLimitKm ||
        (score >= p.strongAssociationScore && solution.correctEvents >= p.minStations + 2)) &&
      solution.quadrantScore >= p.minQuadrantScore;
  }

  private evaluateSolution(
    cluster: GqCluster,
    members: Array<[GqStation, GqStationEvent]>,
    solution: HypocenterSolution,
    score: number,
    nowMs: number
  ): void {
    const p = this.params;
    const quake = cluster.quake;
    const gqMagnitude = this.ratioMagnitude(members, solution);
    if (!this.isValid(members, solution, gqMagnitude, score)) {
      if (
        quake &&
        ((100 * solution.correctEvents) / solution.usedEvents < p.correctnessThresholdPct * 0.75 ||
          solution.correctEvents < p.minStations * 0.75 ||
          this.obviousCorrectFraction(solution, gqMagnitude) < p.obviousDeleteMin)
      ) {
        this.dissolve(cluster, quake);
      }
      return;
    }

    const previous = cluster.previous;
    const qualityRank = (q: HypocenterSolution) => 'SABCD'.indexOf(q.quality);
    if (previous && qualityRank(solution) > qualityRank(previous) && solution.correctEvents <= previous.correctEvents) {
      // La solución previa era mejor: solo se actualiza lo que no depende de la geometría
      if (quake) {
        quake.gqMagnitude = this.ratioMagnitude(members, previous);
        quake.lastUpdateMs = nowMs;
        this.pending.push({ type: 'updated', quake, magnitudeOnly: true });
      }
      return;
    }

    cluster.updateAnchor(solution);
    cluster.previous = solution;
    if (!quake) {
      const created = new GqQuake(cluster, solution, nowMs, gqMagnitude);
      cluster.quake = created;
      this.pending.push({ type: 'created', quake: created });
    } else {
      quake.hypocenter = solution;
      quake.gqMagnitude = gqMagnitude;
      quake.lastUpdateMs = nowMs;
      quake.revision++;
      this.pending.push({ type: 'updated', quake, magnitudeOnly: false });
    }
  }

  /** Magnitud interna a partir de los cocientes, solo para las verificaciones de coherencia entre estaciones */
  private ratioMagnitude(members: Array<[GqStation, GqStationEvent]>, h: HypocenterSolution): number {
    const readings: number[] = [];
    for (const [station, event] of members) {
      if (!h.correctKeys.includes(station.key)) continue;
      const distGc = greatCircleKm(h.lat, h.lon, station.lat, station.lon);
      const distGe = hypocentralKm(h.lat, h.lon, h.depthKm, station);
      const sArrivalMs = h.originMs + calculateTravelTime1D(distGc, h.depthKm, 'S') * 1000;
      const latestMs = station.analysis?.latestLogTimeMs ?? 0;
      const mul = latestMs > sArrivalMs + 8000 ? 0.95 : Math.max(1, 3 - distGc / 400);
      readings.push(magnitudeFromRatio(event.maxRatio * mul, distGe) - depthCorrection(h.depthKm));
    }
    if (readings.length === 0) return 0;
    readings.sort((a, b) => a - b);
    return readings[Math.floor((readings.length - 1) / 2)];
  }

  /**
   * Fracción de estaciones activas donde la llegada era evidente (cociente esperado alto) y sí hubo un evento.
   * Un hipocentro que exige llegadas fuertes en estaciones que no registraron nada es falso.
   */
  private obviousCorrectFraction(h: HypocenterSolution, gqMagnitude: number): number {
    const p = this.params;
    let total = 0;
    let wrong = 0;
    for (const station of this.stationList) {
      const distGc = greatCircleKm(h.lat, h.lon, station.lat, station.lon);
      if (distGc > 1000) continue;
      if (expectedRatio(gqMagnitude, hypocentralKm(h.lat, h.lon, h.depthKm, station)) < p.obviousRatioThreshold) continue;
      const expectedMs = expectedPArrivalMs(h, station);
      if (!station.wasActiveAt(expectedMs)) continue;
      total++;
      if (!station.hasEventNear(expectedMs, 20_000)) wrong++;
    }
    if (total < p.obviousMinTotal) return 1;
    return (total - wrong) / total;
  }
}
