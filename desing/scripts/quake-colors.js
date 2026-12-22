/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Colores e intensidad de los sismos, compartidos por el monitor y por los reportes que envía el servidor.
 */
import { tableIntensity } from './intensity-table.js';
import { getIntensityScale, isZeroIntensity } from './display-settings.js';

const MAGNITUDE_COLORS = [
  [2, '#3b82f6'], [2.8, '#2fb4f0'], [3.4, '#40e0d0'], [4.2, '#7ddc5c'], [5.2, '#ffc928'],
  [6, '#ff7a1f'], [6.6, '#ff3b28'], [7.5, '#d1126b'], [8.5, '#a035d8'],
];
const DEPTH_COLORS = [
  [0, '#ff2d1a'], [10, '#ff4a1a'], [30, '#ffaa1f'], [50, '#f2e02e'], [60, '#cfe645'],
  [100, '#5fd16a'], [200, '#35b5e5'], [400, '#4a63e0'],
];

function colorFromStops(value, stops) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= stops[0][0]) return stops[0][1];
  const next = stops.findIndex(([limit]) => v <= limit);
  if (next === -1) return stops[stops.length - 1][1];
  const [from, fromColor] = stops[next - 1];
  const [to, toColor] = stops[next];
  const ratio = (v - from) / (to - from);
  const channel = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `rgb(${[0, 1, 2].map((i) => Math.round(channel(fromColor, i) + (channel(toColor, i) - channel(fromColor, i)) * ratio)).join(', ')})`;
}

export const magnitudeColor = (mag) => colorFromStops(mag, MAGNITUDE_COLORS);
export const depthColor = (km) => colorFromStops(km, DEPTH_COLORS);

/**
 * Color de cada intensidad Mercalli (0 = reposo, 10 = X o más): los mismos de la leyenda del mapa. Estaciones,
 * hexágonos, insignias, pulsos y panel usan esta paleta, para que todo coincida con la leyenda.
 */
export const INTENSITY_COLORS = ['#001ee0', '#007aff', '#00d4ba', '#059669', '#f97316', '#ffd200', '#ea580c', '#ff2626', '#be0f0f', '#880e4f', '#a855f7'];
// Texto oscuro sobre los colores claros
const INTENSITY_TEXT = ['#ffffff', '#ffffff', '#06201c', '#ffffff', '#1a1006', '#1a1606', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff'];

/** Nivel entero 0 - 10 de una intensidad */
export const intensityLevel = (intensity) => Math.max(0, Math.min(10, Math.round(Number(intensity) || 0)));

// La intensidad que se escribe 0 (Mercalli por debajo de I; Shindo 0, que es Mercalli I y II) va en gris, como en los
// monitores japoneses
export const ZERO_INTENSITY_COLOR = '#6c6a6d';

/** Colores de cada intensidad en el panel, en la escala elegida: desde I, o gris si se escribe 0 */
export function panelTheme(intensity, scale = getIntensityScale()) {
  if (isZeroIntensity(intensity, scale)) return { bg: ZERO_INTENSITY_COLOR, text: '#ffffff' };
  const level = Math.max(1, intensityLevel(intensity));
  return { bg: INTENSITY_COLORS[level], text: INTENSITY_TEXT[level] };
}

/** Reporte del SSN: un sismo de su catálogo o uno del monitor que el SSN confirmó */
export const isSsnReport = (ev) => ev?.confirmationBasis === 'SSN' || ev?.category === 'ssn';

/** Distancia del epicentro a la localidad de referencia del SSN: "33 km al SUROESTE de CD HIDALGO, CHIS" */
const referenceDistanceKm = (location) => Number(/^\s*(\d+(?:\.\d+)?)\s*km\b/i.exec(String(location ?? ''))?.[1]) || 0;

/**
 * Intensidad de un reporte del SSN (que no la publica), de I a X. La tabla da la intensidad a cierta distancia del
 * foco (justo encima de él, a la profundidad del sismo); se usa la distancia del foco a la localidad de referencia
 * del SSN, donde se siente el sismo, y no la del punto encima del foco, que muchas veces está en el mar
 */
export function ssnIntensity(ev) {
  const distanceKm = Math.hypot(Number(ev.depth) || 0, referenceDistanceKm(ev.location));
  return Math.max(1, Math.min(10, tableIntensity(ev.mag ?? ev.magnitude, distanceKm)));
}

/**
 * Intensidad máxima estimada de un sismo: en un reporte del SSN, la de la tabla; en los demás, la calculada sin
 * rebasar la que permite su magnitud
 */
export function estimatedIntensity(ev) {
  if (isSsnReport(ev)) return ssnIntensity(ev);
  return magnitudeLimitedIntensity(ev);
}

/**
 * Intensidad máxima de un sismo en curso: la estimada o, si sus estaciones ya registraron más (`observedMaxInt`, solo
 * lecturas creíbles para su distancia), esa. Como el aviso sísmico japonés, que se corrige con la intensidad en tiempo
 * real: la tarjeta, el narrador, los sonidos y el mapa dicen siempre lo mismo que las estaciones
 */
export function eventMaxIntensity(ev) {
  return Math.min(10, Math.max(estimatedIntensity(ev), Math.round(Number(ev?.observedMaxInt) || 0)));
}

/** Desde esta intensidad un sismo es fuerte */
export const STRONG_INTENSITY = 6;
/** Desde esta profundidad (km) la intensidad no se puede estimar bien, como en los avisos japoneses */
export const DEEP_QUAKE_KM = 150;

/**
 * Sismo profundo en curso: su intensidad máxima se da como desconocida. Deja de serlo si las estaciones ya midieron una
 * sacudida fuerte o con el reporte final
 */
export function isIntensityUnknown(ev) {
  return Number(ev?.depth) >= DEEP_QUAKE_KM && !ev.isLocked && !ev.finalized && Math.round(Number(ev.observedMaxInt) || 0) < STRONG_INTENSITY;
}

function magnitudeLimitedIntensity(ev) {
  const limits = [[7.8, 9], [7.2, 8], [6.5, 7], [5.8, 6], [5, 5], [4.2, 4], [3.4, 3], [2.6, 2]];
  const limit = limits.find(([mag]) => ev.mag >= mag)?.[1] ?? 1;
  return Math.min(limit, Math.max(1, Math.round(Number(ev.maxIntensity || limit))));
}
