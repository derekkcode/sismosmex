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

/** Colores de cada intensidad Mercalli en el panel (desde I) */
export function panelTheme(intensity) {
  const level = Math.max(1, intensityLevel(intensity));
  return { bg: INTENSITY_COLORS[level], text: INTENSITY_TEXT[level] };
}

/** Intensidad máxima estimada de un sismo en curso: la calculada, sin rebasar la que permite su magnitud */
export function estimatedIntensity(ev) {
  const limits = [[7.8, 9], [7.2, 8], [6.5, 7], [5.8, 6], [5, 5], [4.2, 4], [3.4, 3], [2.6, 2]];
  const limit = limits.find(([mag]) => ev.mag >= mag)?.[1] ?? 1;
  return Math.min(limit, Math.max(1, Math.round(Number(ev.maxIntensity || limit))));
}
