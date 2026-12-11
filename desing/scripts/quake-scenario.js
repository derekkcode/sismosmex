/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * FÍSICA DE UN SISMO SIMULADO
 *
 * La comparten el servidor (llegadas a cada estación, magnitud de los reportes) y el monitor (sacudida de las
 * estaciones, frentes de onda y señal del visor Swarm), para que lo que se ve en el mapa coincida con los reportes.
 * Los tiempos de viaje son los del modelo regional con el que el monitor localiza los sismos reales.
 */

import { calculateTravelTime1D, elevationCorrectionSec, VP_VS_RATIO } from '../../src/server/seedlink/travel-time.ts';
import { greatCircleKm } from '../../src/server/seedlink/gq-geo.ts';

export { greatCircleKm };

/** Amplitud de la onda P respecto al máximo de la onda S */
export const P_AMPLITUDE_RATIO = 0.2;
/** Más lejos el modelo regional de tiempos de viaje deja de valer */
export const MAX_SCENARIO_DISTANCE_KM = 1500;

/** Número estable entre 0 y 1 a partir de un texto (FNV-1a) */
export function hashUnit(text) {
  let hash = 0x811c9dc5;
  for (const char of String(text)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0xffffffff;
}

/** Respuesta del suelo de cada estación: unas amplifican y otras atenúan (factor estable, de 0.56 a 1.78) */
export function siteFactor(code) {
  return 10 ** ((hashUnit(`site:${code}`) * 2 - 1) * 0.25);
}

/** Aceleración máxima esperada (gal) a una distancia hipocentral; es la misma relación que usa el monitor */
export function expectedPgaGal(magnitude, hypoKm) {
  const attenuation = 1 / (1 + (Math.max(1, hypoKm) / 45) ** 1.4);
  return 10 ** (0.62 * magnitude - 1.75) * attenuation;
}

/** Magnitud que explica una aceleración máxima a cierta distancia (inversa de `expectedPgaGal`) */
export function magnitudeFromPga(pgaGal, hypoKm) {
  const attenuation = 1 / (1 + (Math.max(1, hypoKm) / 45) ** 1.4);
  return (Math.log10(Math.max(1e-6, pgaGal) / attenuation) + 1.75) / 0.62;
}

/** Duración de la ruptura (s): unos 5 s en un M 6, 16 s en un M 7 y 50 s en un M 8 */
export function ruptureSec(magnitude) {
  return 10 ** (0.5 * magnitude - 2.3);
}

/** Magnitud más grande que cabe en `sec` segundos de ruptura: lo que una estación alcanza a medir en ese tiempo */
export function magnitudeSeenAfter(sec) {
  return sec > 0 ? (Math.log10(sec) + 2.3) / 0.5 : 0;
}

/** Tiempo (s) en que la sacudida fuerte llega a su máximo tras la onda S */
export function riseSec(magnitude) {
  return Math.min(10, Math.max(0.8, ruptureSec(magnitude) * 0.3));
}

/**
 * Llegadas de las ondas y máximo esperado en una estación.
 * @param scenario { latitude, longitude, depth, magnitude }
 * @param station { code, lat, lon, elevationM? }
 */
export function stationArrival(scenario, station) {
  const distKm = greatCircleKm(scenario.latitude, scenario.longitude, Number(station.lat), Number(station.lon));
  const hypoKm = Math.hypot(distKm, scenario.depth);
  const elevationSec = elevationCorrectionSec(Number(station.elevationM ?? station.alt ?? 0));
  return {
    distKm,
    hypoKm,
    pSec: calculateTravelTime1D(distKm, scenario.depth, 'P') + elevationSec,
    sSec: calculateTravelTime1D(distKm, scenario.depth, 'S') + elevationSec * VP_VS_RATIO,
    peakGal: expectedPgaGal(scenario.magnitude, hypoKm) * siteFactor(station.code),
  };
}

/** Fracción (0 - 1) del máximo de la sacudida a los `tSec` segundos del origen */
export function shakingFraction(arrival, magnitude, tSec) {
  if (!(tSec >= arrival.pSec)) return 0;
  if (tSec < arrival.sSec) return P_AMPLITUDE_RATIO * Math.min(1, (tSec - arrival.pSec) / 0.6);
  const sinceS = tSec - arrival.sSec;
  const rise = riseSec(magnitude);
  if (sinceS < rise) return P_AMPLITUDE_RATIO + (1 - P_AMPLITUDE_RATIO) * (sinceS / rise);
  const plateau = Math.max(2, ruptureSec(magnitude) * 0.7 + arrival.distKm * 0.03);
  if (sinceS < rise + plateau) return 1;
  const tau = Math.max(5, 4 * 10 ** ((magnitude - 4) * 0.22) * (1 + arrival.distKm / 250));
  return Math.exp(-(sinceS - rise - plateau) / tau);
}

/** Distancia (km) que alcanzó en superficie el frente de una fase a los `elapsedSec` s del origen */
export function frontRadiusKm(elapsedSec, depthKm, phase = 'P') {
  if (!(elapsedSec > calculateTravelTime1D(0.1, depthKm, phase))) return 0;
  let lo = 0;
  let hi = MAX_SCENARIO_DISTANCE_KM;
  if (calculateTravelTime1D(hi, depthKm, phase) <= elapsedSec) {
    // Más allá de la tabla regional el frente sigue a la velocidad aparente de su borde
    const edge = calculateTravelTime1D(hi, depthKm, phase) - calculateTravelTime1D(hi - 50, depthKm, phase);
    return hi + ((elapsedSec - calculateTravelTime1D(hi, depthKm, phase)) * 50) / edge;
  }
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (calculateTravelTime1D(mid, depthKm, phase) < elapsedSec) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Generador pseudoaleatorio con semilla (mulberry32): la misma simulación sale igual cada vez */
export function seededRandom(seed) {
  let state = Math.floor(seed * 0xffffffff) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Muestra de una distribución normal (Box-Muller) */
export function gaussian(random) {
  const u = Math.max(1e-12, random());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/**
 * Señal sintética (gal) de una estación para el visor Swarm: ruido de fondo, la P de alta frecuencia y la S más lenta
 * y fuerte. `noiseGal` es el ruido de fondo del sensor.
 */
export function synthTrace(arrival, magnitude, code, startSec, sampleRate, count, noiseGal = 0.004) {
  const random = seededRandom(hashUnit(`${code}:${Math.round(startSec * sampleRate)}`));
  const phase = hashUnit(`phase:${code}`) * Math.PI * 2;
  const values = new Array(count);
  for (let i = 0; i < count; i++) {
    const t = startSec + i / sampleRate;
    const fraction = shakingFraction(arrival, magnitude, t);
    let signal = 0;
    if (fraction > 0) {
      const inS = t >= arrival.sSec;
      const f1 = inS ? 1.6 : 5.5;
      const f2 = inS ? 3.1 : 8.2;
      const wave = 0.6 * Math.sin(2 * Math.PI * f1 * t + phase) + 0.4 * Math.sin(2 * Math.PI * f2 * t + phase * 1.7);
      signal = arrival.peakGal * fraction * (0.75 * wave + 0.35 * gaussian(random));
    }
    values[i] = signal + noiseGal * gaussian(random);
  }
  return values;
}
