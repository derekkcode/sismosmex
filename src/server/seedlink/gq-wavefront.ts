/**
 * RECHAZO DE SISMOS LEJANOS (TELESISMOS)
 *
 * La onda P de un gran sismo a miles de kilómetros cruza la red casi vertical: dispara muchas estaciones con segundos de
 * diferencia y el localizador, que solo conoce fuentes regionales, la "explica" con un sismo profundo o muy alejado que no
 * existe. La firma que la delata es geométrica: el frente es plano y se mueve a más de ~12 km/s en superficie. Una fuente
 * regional produce un frente curvo que un plano ajusta mal.
 */

import { greatCircleKm, meanLatLon } from './gq-geo.js';

export interface WavefrontPick {
  lat: number;
  lon: number;
  pWaveMs: number;
}

export interface PlaneWave {
  lat0: number;
  lon0: number;
  /** Paso del frente por el punto de referencia */
  timeMs: number;
  /** Lentitud (s/km) hacia el este y hacia el norte */
  eastSecPerKm: number;
  northSecPerKm: number;
  /** Velocidad aparente en superficie */
  speedKmS: number;
  rmsSec: number;
}

// Pn viaja a ~8 km/s y una fuente local muy profunda barre la red a 9 - 12 km/s; más rápido solo llegan ondas del manto profundo
const MIN_TELESEISM_SPEED_KM_S = 12.2;
// Más llegadas de toda la red sobre el plano que las que explica el hipocentro también lo delatan
const FRONT_TOLERANCE_SEC = 1.5;
const FRONT_EXTRA_PICKS = 2;
const MIN_FRONT_SPEED_KM_S = 11;
// Con menos llegadas o en un área pequeña cualquier frente parece plano
const MIN_PICKS = 5;
const MIN_APERTURE_KM = 130;
// El plano (3 incógnitas) debe ajustar mejor que el hipocentro (4 incógnitas), por encima del error normal de lectura
const MAX_MISFIT_RATIO = 0.85;
const PICK_ERROR_SEC = 0.3;

const KM_PER_DEG = 111.19;
const FIT_PASSES = 8;

function toLocalKm(lat0: number, lon0: number, p: { lat: number; lon: number }): [number, number] {
  return [(p.lon - lon0) * KM_PER_DEG * Math.cos((lat0 * Math.PI) / 180), (p.lat - lat0) * KM_PER_DEG];
}

/** Segundos entre la llegada observada y el paso del frente plano */
export function planeResidualSec(wave: PlaneWave, p: WavefrontPick): number {
  const [x, y] = toLocalKm(wave.lat0, wave.lon0, p);
  return (p.pWaveMs - wave.timeMs) / 1000 - wave.eastSecPerKm * x - wave.northSecPerKm * y;
}

/** Frente plano que mejor ajusta las llegadas (mínimos cuadrados con peso decreciente para las discordantes) */
export function fitPlaneWave(picks: WavefrontPick[]): PlaneWave | null {
  const n = picks.length;
  if (n < 4) return null;
  const { lat: lat0, lon: lon0 } = meanLatLon(picks);
  const baseMs = picks[0].pWaveMs;
  const points = picks.map((p) => {
    const [x, y] = toLocalKm(lat0, lon0, p);
    return { x, y, t: (p.pWaveMs - baseMs) / 1000, w: 1 };
  });
  let wave: PlaneWave | null = null;
  for (let pass = 0; pass < FIT_PASSES; pass++) {
    let w = 0, mx = 0, my = 0, mt = 0;
    for (const p of points) {
      w += p.w;
      mx += p.w * p.x;
      my += p.w * p.y;
      mt += p.w * p.t;
    }
    mx /= w;
    my /= w;
    mt /= w;
    let xx = 0, yy = 0, xy = 0, xt = 0, yt = 0;
    for (const p of points) {
      const dx = p.x - mx, dy = p.y - my, dt = p.t - mt;
      xx += p.w * dx * dx;
      yy += p.w * dy * dy;
      xy += p.w * dx * dy;
      xt += p.w * dx * dt;
      yt += p.w * dy * dt;
    }
    const det = xx * yy - xy * xy;
    // Estaciones alineadas: la dirección del frente no está determinada
    if (det <= 1e-3 * xx * yy) return null;
    const east = (xt * yy - yt * xy) / det;
    const north = (yt * xx - xt * xy) / det;
    const at = mt - east * mx - north * my;
    let sq = 0;
    for (const p of points) {
      const r = p.t - at - east * p.x - north * p.y;
      sq += r * r;
      p.w = 1 / (1 + r * r);
    }
    wave = {
      lat0, lon0, timeMs: baseMs + at * 1000, eastSecPerKm: east, northSecPerKm: north,
      speedKmS: 1 / Math.max(1e-6, Math.hypot(east, north)), rmsSec: Math.sqrt(sq / n),
    };
  }
  return wave;
}

/**
 * Frente de un sismo lejano si explica las llegadas mejor que el hipocentro regional propuesto; si no, null.
 * @param picks Llegadas que el hipocentro explica
 * @param localRmsSec Residuo cuadrático medio de esas llegadas respecto al hipocentro
 * @param network Todas las llegadas de la red (una por estación cuenta)
 */
export function teleseismicFront<T extends WavefrontPick>(
  picks: T[],
  localRmsSec: number,
  network: Array<T & { key: string }> = []
): PlaneWave | null {
  if (picks.length < MIN_PICKS || apertureKm(picks) < MIN_APERTURE_KM) return null;
  const wave = fitPlaneWave(picks);
  if (!wave) return null;
  if (wave.speedKmS >= MIN_TELESEISM_SPEED_KM_S && wave.rmsSec < MAX_MISFIT_RATIO * Math.max(PICK_ERROR_SEC, localRmsSec)) return wave;

  let front = wave;
  let onFront: T[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const byStation = new Map<string, T>();
    for (const p of network) {
      if (Math.abs(planeResidualSec(front, p)) < FRONT_TOLERANCE_SEC) byStation.set(p.key, p);
    }
    onFront = [...byStation.values()];
    const refitted = fitPlaneWave(onFront);
    if (!refitted) return null;
    front = refitted;
  }
  return front.speedKmS >= MIN_FRONT_SPEED_KM_S && onFront.length >= picks.length + FRONT_EXTRA_PICKS ? front : null;
}

function apertureKm(picks: WavefrontPick[]): number {
  let max = 0;
  for (let i = 0; i < picks.length; i++) {
    for (let j = 0; j < i; j++) max = Math.max(max, greatCircleKm(picks[i].lat, picks[i].lon, picks[j].lat, picks[j].lon));
  }
  return max;
}
