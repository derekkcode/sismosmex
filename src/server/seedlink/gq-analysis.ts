/**
 * ANÁLISIS DE EVENTOS POR ESTACIÓN (ARQUITECTURA GLOBALQUAKE: BetterAnalysis + Event)
 *
 * Cada flujo vertical se filtra con un Butterworth pasa-banda (2 - 5 Hz, orden 3) y se promedia el valor
 * absoluto en cuatro escalas de tiempo (corta 0.5 s, media 6 s, tercera 30 s y larga adaptativa 200 s,
 * que se congela mientras el cociente corto/largo supera 4). Un evento nace cuando el cociente corto/largo
 * se mantiene sobre el umbral y termina cuando la señal decae. Si dentro de un evento abierto la señal crece de golpe
 * (un sismo que llega mientras duraba un evento de ruido o la coda de otro sismo) se abre un evento nuevo.
 *
 * El tiempo de llegada P no es el cruce del umbral: se lee con el criterio de información de Akaike (`p-picker.ts`) sobre
 * una banda más ancha (1 - 10 Hz), en los segundos que rodean al cruce. Los eventos son la entrada de la asociación
 * (`gq-associator.ts`), del agrupamiento (`gq-cluster.ts`) y de la búsqueda de hipocentro (`gq-hypocenter.ts`).
 */

import { SosFilter, designButterworthBandpass } from './iir.js';
import { aicOnsetIndex } from './p-picker.js';

export type GqAnalysisStatus = 'INIT' | 'IDLE' | 'EVENT';

export interface GqAnalysisParams {
  /** Cociente corto/largo base. Un evento exige 1.3x durante 200 ms o 2.05x durante 100 ms */
  eventThreshold: number;
  minFreqHz: number;
  maxFreqHz: number;
  filterOrder: number;
  /** Hueco entre paquetes a partir del cual se reinicia el filtro (ms) */
  gapToleranceMs: number;
  /** Hueco máximo (ms) que conserva los promedios de fondo; uno mayor reinicia todo el análisis */
  softGapLimitMs: number;
  initOffsetMs: number;
  initAverageMs: number;
  /** Datos previos mínimos (s) para fijar la llegada P de un evento nuevo */
  minPreEventSec: number;
  eventEndSec: number;
  eventExtensionSec: number;
  eventTooLongSec: number;
  eventStoreSec: number;
  /** Banda (Hz) y orden del filtro sobre el que se lee la llegada P */
  pickMinFreqHz: number;
  pickMaxFreqHz: number;
  pickFilterOrder: number;
  /** Ventana (s) alrededor del cruce del umbral en la que se busca la llegada P */
  pickPreSec: number;
  pickPostSec: number;
  /** Un salto de la señal de este factor sobre el máximo de los últimos segundos abre un evento nuevo dentro de otro */
  retriggerFactor: number;
}

export const GQ_DEFAULT_PARAMS: GqAnalysisParams = {
  eventThreshold: 4.75,
  minFreqHz: 2.0,
  maxFreqHz: 5.0,
  filterOrder: 3,
  gapToleranceMs: 1500,
  softGapLimitMs: 60_000,
  initOffsetMs: 4000,
  initAverageMs: 10_000,
  minPreEventSec: 30,
  eventEndSec: 7.0,
  eventExtensionSec: 90,
  eventTooLongSec: 5 * 60,
  eventStoreSec: 20 * 60,
  pickMinFreqHz: 1.0,
  pickMaxFreqHz: 10.0,
  pickFilterOrder: 2,
  pickPreSec: 6,
  pickPostSec: 1,
  retriggerFactor: 8,
};

// Dos eventos de una misma estación con llegada P a menos de 3 s son el mismo: se conserva el primero, salvo que el
// segundo sea claramente más fuerte (el primero era entonces un evento de ruido)
const MIN_EVENT_DIFF_MS = 3000;
const REPLACE_RATIO_FACTOR = 2;
// Parte inicial de un evento con la que se mide la fuerza de su llegada (el cociente máximo puede ser de otra fase posterior)
const ONSET_MS = 4000;
// Referencia del redisparo: máximo del promedio corto entre 1 y 11 s antes
const LEVEL_BIN_MS = 500;
const LEVEL_BINS = 22;
const LEVEL_SKIP_BINS = 2;
const RETRIGGER_MIN_AGE_MS = 3000;
// Piso del promedio largo (cuentas): evita cocientes infinitos en canales planos
const MIN_LONG_AVERAGE = 0.05;

let nextEventId = 1;

/** Búfer circular con las últimas muestras de la banda de lectura de la llegada P */
class WaveRing {
  private readonly times: Float64Array;
  private readonly values: Float32Array;
  private head = 0;
  public size = 0;

  constructor(private readonly capacity: number) {
    this.times = new Float64Array(capacity);
    this.values = new Float32Array(capacity);
  }

  public push(timeMs: number, value: number): void {
    this.times[this.head] = timeMs;
    this.values[this.head] = value;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
  }

  public clear(): void {
    this.head = 0;
    this.size = 0;
  }

  /** Muestras (en orden cronológico) con tiempo en [fromMs, toMs] */
  public window(fromMs: number, toMs: number): { times: number[]; values: number[] } {
    const times: number[] = [];
    const values: number[] = [];
    for (let i = 0; i < this.size; i++) {
      const slot = (this.head - this.size + i + this.capacity * 2) % this.capacity;
      const t = this.times[slot];
      if (t < fromMs || t > toMs) continue;
      times.push(t);
      values.push(this.values[slot]);
    }
    return { times, values };
  }
}

export class GqStationEvent {
  public readonly id = nextEventId++;
  /** Instante en que se cruzó el umbral */
  public readonly startMs: number;
  public endMs = 0;
  /** Llegada P estimada (ms); 0 mientras no hay suficientes datos previos y -1 si no se encontró */
  public pWaveMs = 0;
  public maxRatio = 0;
  /** Cociente máximo en los primeros segundos: fuerza de la propia llegada, sin las fases posteriores */
  public onsetRatio = 0;
  /** Valor absoluto máximo del registro filtrado (cuentas) */
  public maxFilteredCounts = 0;
  public valid = true;
  public isSWave = false;
  public updatesCount = 1;
  /** Identificador del grupo (cluster) al que pertenece, o null */
  public clusterId: number | null = null;
  /** Sismo localizado que explica esta llegada, o null si está libre */
  public quakeId: number | null = null;
  private pickStage: 'PENDING' | 'FIRST' | 'FINAL' = 'PENDING';

  constructor(
    public readonly analysis: GqStationAnalysis,
    startMs: number,
    /** La llegada no puede leerse antes de este instante (hueco de datos o evento anterior de la misma estación) */
    private readonly earliestPickMs: number,
    /** Sin datos previos suficientes la llegada P no es fiable y no se fija */
    private readonly pickable: boolean
  ) {
    this.startMs = startMs;
  }

  public hasEnded(): boolean {
    return this.endMs !== 0;
  }

  public end(timeMs: number): void {
    this.endMs = timeMs;
    this.updatesCount++;
  }

  public endBadly(): void {
    this.valid = false;
  }

  public setPWave(pWaveMs: number): void {
    if (this.pWaveMs !== pWaveMs) this.updatesCount++;
    this.pWaveMs = pWaveMs;
    if (!this.valid || pWaveMs <= 0) return;
    for (const other of this.analysis.events) {
      // Solo compiten los eventos vigentes con llegada fijada: uno ya descartado no puede invalidar a un sismo real
      if (other === this || !other.valid || other.pWaveMs <= 0) continue;
      if (Math.abs(this.pWaveMs - other.pWaveMs) >= MIN_EVENT_DIFF_MS) continue;
      const [earlier, later] = this.startMs > other.startMs ? [other, this] : [this, other];
      if (later.onsetRatio > earlier.onsetRatio * REPLACE_RATIO_FACTOR) earlier.valid = false;
      else later.valid = false;
    }
  }

  /** Registra una muestra del evento: actualiza los máximos y lee la llegada P al abrirse y cuando hay 1 s más de señal */
  public log(ratio: number, absFiltered: number, timeMs: number): void {
    if (ratio > this.maxRatio) this.maxRatio = ratio;
    if (absFiltered > this.maxFilteredCounts) this.maxFilteredCounts = absFiltered;
    const ageMs = timeMs - this.startMs;
    if (ageMs <= ONSET_MS && ratio > this.onsetRatio) this.onsetRatio = ratio;

    if (!this.pickable || this.pickStage === 'FINAL') return;
    const postMs = this.analysis.params.pickPostSec * 1000;
    if (this.pickStage === 'FIRST' && ageMs < postMs) return;
    this.pickStage = ageMs >= postMs ? 'FINAL' : 'FIRST';
    const pWaveMs = this.analysis.readOnset(this.startMs, this.earliestPickMs);
    if (this.pWaveMs <= 0 || Math.abs(pWaveMs - this.pWaveMs) > 1) this.setPWave(pWaveMs);
  }
}

export class GqStationAnalysis {
  public readonly params: GqAnalysisParams;
  public readonly events: GqStationEvent[] = [];
  public status: GqAnalysisStatus = 'INIT';
  public sampleRate = 0;

  private filter: SosFilter | null = null;
  private pickFilter: SosFilter | null = null;
  private wave!: WaveRing;
  private initProgress = 0;
  private initialOffsetSum = 0;
  private initialOffsetCnt = 0;
  private initialRatioSum = 0;
  private initialRatioCnt = 0;
  private initialOffset = 0;
  private longAverage = 0;
  private mediumAverage = 0;
  private shortAverage = 0;
  private thirdAverage = 0;
  private eventTimer = 0;
  private latestLogMs = 0;
  private lastEndMs = 0;
  /** Instante en que terminó la inicialización y desde el que los datos son continuos (sin huecos) */
  private idleSinceMs = 0;
  private continuousSinceMs = 0;
  // Máximos del promedio corto por tramos de medio segundo: referencia para reconocer una llegada dentro de otro evento
  private readonly levels = new Float64Array(LEVEL_BINS);
  private levelBin = -1;
  // Tras un hueco corto el filtro se reinicia y se esperan unas muestras antes de volver a disparar
  private settleUntilMs = 0;
  private lastRatio = 0;

  constructor(params: Partial<GqAnalysisParams> = {}) {
    this.params = { ...GQ_DEFAULT_PARAMS, ...params };
  }

  /** Último cociente corto/largo calculado (0 mientras el análisis inicializa) */
  public get currentRatio(): number {
    return this.lastRatio;
  }

  public get latestLogTimeMs(): number {
    return this.latestLogMs;
  }

  private configure(sampleRate: number): void {
    this.sampleRate = sampleRate;
    this.filter = new SosFilter(
      designButterworthBandpass(this.params.filterOrder, sampleRate, this.params.minFreqHz, this.params.maxFreqHz)
    );
    this.pickFilter = new SosFilter(
      designButterworthBandpass(this.params.pickFilterOrder, sampleRate, this.params.pickMinFreqHz, Math.min(this.params.pickMaxFreqHz, sampleRate * 0.45))
    );
    this.wave = new WaveRing(Math.ceil((this.params.pickPreSec + this.params.pickPostSec + 2) * sampleRate));
  }

  /** Llegada P (ms) de un evento que cruzó el umbral en `startMs`, leída por AIC; sin ventana suficiente, el propio cruce */
  public readOnset(startMs: number, earliestMs: number): number {
    const fromMs = Math.max(startMs - this.params.pickPreSec * 1000, earliestMs);
    const { times, values } = this.wave.window(fromMs, startMs + this.params.pickPostSec * 1000);
    const margin = Math.max(3, Math.round(this.sampleRate * 0.15));
    if (startMs - fromMs < 1000 || values.length < margin * 4) return startMs;
    const index = aicOnsetIndex(values, margin);
    return index < 0 ? startMs : Math.min(times[index], startMs);
  }

  /** Reinicio completo: vuelve a inicializar los promedios y termina mal los eventos en curso */
  public reset(): void {
    this.status = 'INIT';
    this.initProgress = 0;
    this.initialOffsetSum = 0;
    this.initialOffsetCnt = 0;
    this.initialRatioSum = 0;
    this.initialRatioCnt = 0;
    this.latestLogMs = 0;
    this.lastRatio = 0;
    this.settleUntilMs = 0;
    this.idleSinceMs = 0;
    this.filter?.reset();
    this.pickFilter?.reset();
    this.wave?.clear();
    this.clearLevels();
    for (const event of this.events) {
      if (!event.hasEnded()) event.endBadly();
    }
  }

  private clearLevels(): void {
    this.levels.fill(0);
    this.levelBin = -1;
  }

  /** Reinicio corto tras un hueco breve: se conservan los promedios de fondo y el búfer previo */
  private softReset(timeMs: number): void {
    this.filter?.reset();
    this.pickFilter?.reset();
    this.wave?.clear();
    this.clearLevels();
    for (const event of this.events) {
      if (!event.hasEnded()) event.endBadly();
    }
    if (this.status === 'EVENT') this.status = 'IDLE';
    this.settleUntilMs = timeMs + 4000;
    this.continuousSinceMs = this.settleUntilMs;
  }

  /** Anota el promedio corto en el tramo actual y devuelve el máximo entre 1 y 11 s antes (0 sin historia suficiente) */
  private trackLevel(timeMs: number): number {
    const bin = Math.floor(timeMs / LEVEL_BIN_MS);
    if (bin !== this.levelBin) {
      const steps = this.levelBin < 0 ? LEVEL_BINS : Math.min(LEVEL_BINS, bin - this.levelBin);
      for (let i = 0; i < steps; i++) this.levels[(bin - i + LEVEL_BINS) % LEVEL_BINS] = 0;
      this.levelBin = bin;
    }
    const slot = bin % LEVEL_BINS;
    if (this.shortAverage > this.levels[slot]) this.levels[slot] = this.shortAverage;
    let reference = 0;
    for (let back = LEVEL_SKIP_BINS; back < LEVEL_BINS; back++) {
      reference = Math.max(reference, this.levels[(bin - back + LEVEL_BINS) % LEVEL_BINS]);
    }
    return reference;
  }

  private openEvent(timeMs: number, earliestPickMs: number): void {
    this.status = 'EVENT';
    const pickable = timeMs - this.idleSinceMs >= this.params.minPreEventSec * 1000;
    this.events.unshift(new GqStationEvent(this, timeMs, Math.max(earliestPickMs, this.continuousSinceMs), pickable));
  }

  /**
   * Procesa un paquete contiguo de muestras. `startMs` es el instante de la primera muestra.
   * Los paquetes no contiguos reinician el filtro; los huecos largos reinician todo el análisis.
   */
  public analyse(samples: ArrayLike<number>, startMs: number, sampleRate: number): void {
    if (!(sampleRate > 0) || samples.length === 0 || !Number.isFinite(startMs)) return;
    if (!this.filter || Math.abs(sampleRate - this.sampleRate) > 0.2) {
      this.configure(sampleRate);
      this.reset();
      this.lastEndMs = 0;
    }

    const dtMs = 1000 / sampleRate;
    if (this.lastEndMs > 0) {
      const gapMs = startMs - this.lastEndMs;
      if (gapMs > this.params.gapToleranceMs) {
        if (gapMs > this.params.softGapLimitMs || this.status === 'INIT') this.reset();
        else this.softReset(startMs);
      }
    }

    for (let i = 0; i < samples.length; i++) {
      this.nextSample(samples[i], startMs + i * dtMs);
    }
    this.lastEndMs = startMs + samples.length * dtMs;
  }

  private nextSample(v: number, timeMs: number): void {
    if (!Number.isFinite(v) || !this.filter) return;
    if (timeMs <= this.latestLogMs) return;
    this.latestLogMs = timeMs;
    const sr = this.sampleRate;

    if (this.status === 'INIT') {
      this.initSample(v, sr);
      return;
    }

    const filtered = this.filter.process(v - this.initialOffset);
    const wide = this.pickFilter!.process(v - this.initialOffset);
    // Transitorio posterior a un hueco: el filtro se asienta sin contaminar los promedios ni abrir eventos
    if (timeMs < this.settleUntilMs) {
      this.lastRatio = 1;
      return;
    }
    const abs = Math.abs(filtered);
    this.shortAverage -= (this.shortAverage - abs) / (sr * 0.5);
    this.mediumAverage -= (this.mediumAverage - abs) / (sr * 6.0);
    this.thirdAverage -= (this.thirdAverage - abs) / (sr * 30.0);
    this.wave.push(timeMs, wide);

    if (this.shortAverage / Math.max(this.longAverage, MIN_LONG_AVERAGE) < 4.0) {
      this.longAverage -= (this.longAverage - abs) / (sr * 200.0);
    }
    const longAvg = Math.max(this.longAverage, MIN_LONG_AVERAGE);
    const ratio = this.shortAverage / longAvg;
    this.lastRatio = ratio;
    const threshold = this.params.eventThreshold;
    const recentLevel = this.trackLevel(timeMs);

    if (this.status === 'IDLE') {
      const cond1 = ratio >= threshold * 1.3 && timeMs - this.eventTimer > 200;
      const cond2 = ratio >= threshold * 2.05 && timeMs - this.eventTimer > 100;
      const condMain = this.shortAverage / Math.max(this.thirdAverage, MIN_LONG_AVERAGE) > 3.0;
      if (condMain && (cond1 || cond2)) this.openEvent(timeMs, 0);
    } else if (this.status === 'EVENT') {
      // Una llegada mucho mayor que todo lo reciente no pertenece al evento abierto: es otra y merece su propia lectura
      const current = this.events[0];
      if (
        current && recentLevel > 0 && timeMs - current.startMs >= RETRIGGER_MIN_AGE_MS &&
        ratio >= threshold * 1.3 && this.shortAverage >= recentLevel * this.params.retriggerFactor
      ) {
        current.end(timeMs);
        this.openEvent(timeMs, Math.max(current.startMs, current.pWaveMs) + 1000);
      }
    }
    if (ratio < threshold) this.eventTimer = timeMs;

    const latest = this.events[0];
    if (this.status === 'EVENT' && latest) {
      const sinceStart = timeMs - latest.startMs;
      if (sinceStart >= this.params.eventEndSec * 1000 && this.mediumAverage < this.thirdAverage * 0.95) {
        this.status = 'IDLE';
        latest.end(timeMs);
      }
      if (sinceStart >= this.params.eventTooLongSec * 1000) {
        this.reset();
        return;
      }
      if (
        sinceStart >= 1000 &&
        ((sinceStart < 7500 && this.shortAverage < longAvg * 1.25) || this.shortAverage < this.mediumAverage * 0.12)
      ) {
        this.status = 'IDLE';
        latest.endBadly();
      }
    }

    for (const event of this.events) {
      if (event.valid && (!event.hasEnded() || timeMs - event.endMs < this.params.eventExtensionSec * 1000)) {
        event.log(ratio, abs, timeMs);
      }
    }
  }

  private initSample(v: number, sr: number): void {
    const filter = this.filter!;
    const offsetSamples = this.params.initOffsetMs * 0.001 * sr;
    const totalSamples = (this.params.initAverageMs + this.params.initOffsetMs) * 0.001 * sr;
    if (this.initProgress <= offsetSamples) {
      this.initialOffsetSum += v;
      this.initialOffsetCnt++;
      if (this.initProgress >= offsetSamples * 0.25) {
        const offset = this.initialOffsetSum / this.initialOffsetCnt;
        const filtered = filter.process(v - offset);
        this.initialRatioSum += Math.abs(filtered);
        this.initialRatioCnt++;
        this.longAverage = this.initialRatioSum / this.initialRatioCnt;
      }
    } else if (this.initProgress <= totalSamples) {
      const offset = this.initialOffsetSum / this.initialOffsetCnt;
      const filtered = filter.process(v - offset);
      this.longAverage -= (this.longAverage - Math.abs(filtered)) / (sr * 6.0);
    } else {
      this.initialOffset = this.initialOffsetSum / Math.max(1, this.initialOffsetCnt);
      this.longAverage = Math.max(this.longAverage, MIN_LONG_AVERAGE);
      this.shortAverage = this.longAverage;
      this.mediumAverage = this.longAverage;
      this.thirdAverage = this.longAverage;
      this.longAverage *= 0.75;
      this.status = 'IDLE';
      this.eventTimer = this.latestLogMs;
      this.idleSinceMs = this.latestLogMs;
      this.continuousSinceMs = this.latestLogMs;
    }
    this.initProgress++;
  }

  /** Mantenimiento periódico: descarta eventos inválidos y los terminados hace más de `eventStoreSec` */
  public prune(nowMs: number): void {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (!event.valid) {
        this.events.splice(i, 1);
      } else if (event.hasEnded() && nowMs - event.endMs >= this.params.eventStoreSec * 1000) {
        this.events.splice(i, 1);
      }
    }
  }
}
