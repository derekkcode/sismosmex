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

/**
 * Tamaño efectivo de la fuente (km): el de un sismo chico (Yenier y Atkinson, 2015) o, en uno grande, media ruptura
 * (Wells y Coppersmith, 1994). Cerca del epicentro la sacudida llega de toda la falla, no de un punto
 */
export function sourceSizeKm(magnitude) {
  return Math.max(10 ** (-0.405 + 0.235 * magnitude), 0.5 * 10 ** (-2.44 + 0.59 * magnitude));
}

/**
 * Aceleración máxima esperada (gal) a una distancia hipocentral: la mediana en roca o suelo firme.
 *
 * Ajustada a 1161 aceleraciones que midieron las estaciones en 146 sismos de M 5.6 a 8.2 de México y Centroamérica
 * (ShakeMap del USGS, 2008-2026). La sacudida se apaga con la distancia por la dispersión geométrica y porque la roca
 * absorbe energía en el camino; un sismo grande sacude más lento y esa absorción le quita menos. Los sismos
 * profundos sacuden un poco más a la misma distancia. Ejemplo, el M 8.2 de 2017: unos 300 gal en la costa de
 * Chiapas, 45 en Oaxaca y 2 en Mérida (Mercalli II, como se sintió en la península de Yucatán).
 */
export function expectedPgaGal(magnitude, hypoKm, depthKm = 0) {
  const m = Number(magnitude);
  const r = Math.max(0, Number(hypoKm) || 0);
  const log10Pga = 3.274 + 0.37 * (m - 6) + 0.37 * Math.max(0, m - 6.5)
    - Math.log10(Math.hypot(r, sourceSizeKm(m)))
    - 0.00303 * 10 ** (-0.0756 * (m - 6)) * r
    + 0.00436 * Math.min(120, Math.max(0, Number(depthKm) || 0));
  return 10 ** log10Pga;
}

/**
 * Valle de México: su suelo amplifica las ondas, sobre todo las lentas de los sismos lejanos. En suelo firme (Ciudad
 * Universitaria, Tacubaya) la aceleración es de 1.3 veces la esperada en sismos cercanos a 2.5 veces en los lejanos;
 * en el promedio del valle, dominado por el suelo blando del antiguo lago, de 2.2 a 12 veces. Así lo midieron CU y la
 * zona del lago en 1985 (35 y 168 gal) y en 2017 (57 gal en CU con el M 7.1; el M 8.2 de Chiapas se sintió moderado)
 */
export const MEXICO_VALLEY = { lat: 19.42, lon: -99.12, radiusKm: 30 };
export function valleyAmplification(lat, lon, hypoKm, ground = 'firm') {
  if (!(greatCircleKm(Number(lat), Number(lon), MEXICO_VALLEY.lat, MEXICO_VALLEY.lon) <= MEXICO_VALLEY.radiusKm)) return 1;
  const far = Math.min(1, Math.max(0, (Number(hypoKm) - 100) / 200));
  return ground === 'lake' ? 10 ** (0.35 + 0.73 * far) : 10 ** (0.1 + 0.3 * far);
}

/** Magnitud que explica una aceleración máxima a cierta distancia (inversa de `expectedPgaGal`, de 0 a 10) */
export function magnitudeFromPga(pgaGal, hypoKm, depthKm = 0) {
  const target = Math.max(0, Number(pgaGal) || 0);
  let lo = 0;
  let hi = 10;
  // La aceleración siempre crece con la magnitud: basta con partir el intervalo
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (expectedPgaGal(mid, hypoKm, depthKm) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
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
  // Respuesta del suelo de la estación: la suya propia y, en el Valle de México, la del valle
  const siteAmp = siteFactor(station.code) * valleyAmplification(station.lat, station.lon, hypoKm);
  return {
    distKm,
    hypoKm,
    pSec: calculateTravelTime1D(distKm, scenario.depth, 'P') + elevationSec,
    sSec: calculateTravelTime1D(distKm, scenario.depth, 'S') + elevationSec * VP_VS_RATIO,
    siteAmp,
    peakGal: expectedPgaGal(scenario.magnitude, hypoKm, scenario.depth) * siteAmp,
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

/**
 * Cuánto lleva la onda S del camino a la superficie (0 - 1), contado desde que salió la P; nulo si la P todavía no sale
 * o si la S ya salió. En un sismo profundo pasan varios segundos entre las dos
 */
export function sWaveAscent(elapsedSec, depthKm) {
  const pSec = calculateTravelTime1D(0.1, depthKm, 'P');
  const sSec = calculateTravelTime1D(0.1, depthKm, 'S');
  if (!(elapsedSec > pSec) || elapsedSec >= sSec) return null;
  return (elapsedSec - pSec) / (sSec - pSec);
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
