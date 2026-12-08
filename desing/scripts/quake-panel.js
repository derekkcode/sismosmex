/**
 * Tarjetas del panel lateral al estilo de los monitores japoneses:
 * sismo en curso, sacudida detectada e historial.
 */
import { t, formatEventDate } from './i18n.js';
import { formatIntensity } from './display-settings.js';

// Desde esta intensidad Mercalli el encabezado del sismo pasa de amarillo a rojo con franjas
const STRONG_INTENSITY = 6;
const MAX_REGIONS = 8;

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

/** Colores de cada intensidad Mercalli en el panel */
export function panelTheme(intensity) {
  if (intensity >= 10) return { bg: '#a855f7', text: '#ffffff' };
  if (intensity >= 9) return { bg: '#880e4f', text: '#ffffff' };
  if (intensity >= 8) return { bg: '#be0f0f', text: '#ffffff' };
  if (intensity >= 7) return { bg: '#ff2626', text: '#ffffff' };
  if (intensity >= 6) return { bg: '#ea580c', text: '#ffffff' };
  if (intensity >= 5) return { bg: '#ffd200', text: '#1a1606' };
  if (intensity >= 4) return { bg: '#f97316', text: '#1a1006' };
  if (intensity >= 3) return { bg: '#059669', text: '#ffffff' };
  if (intensity >= 2) return { bg: '#00d4ba', text: '#06201c' };
  return { bg: '#1f759c', text: '#ffffff' };
}

/** Intensidad máxima estimada de un sismo en curso: la calculada, sin rebasar la que permite su magnitud */
export function estimatedIntensity(ev) {
  const limits = [[7.8, 9], [7.2, 8], [6.5, 7], [5.8, 6], [5, 5], [4.2, 4], [3.4, 3], [2.6, 2]];
  const limit = limits.find(([mag]) => ev.mag >= mag)?.[1] ?? 1;
  return Math.min(limit, Math.max(1, Math.round(Number(ev.maxIntensity || limit))));
}

export const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const pad = (n) => String(n).padStart(2, '0');

export const metricHtml = (label, value, unit, color) => `
  <div class="quake-metric">
    <span class="quake-metric-label">${label}</span>
    <span class="quake-metric-value">${value}${unit ? `<small>${unit}</small>` : ''}</span>
    <i class="quake-bar" style="background: ${color};"></i>
  </div>`;

/** Tarjeta de un sismo en curso. `number` distingue a los sismos simultáneos. */
export function quakeCardHtml(ev, number = null) {
  const intensity = estimatedIntensity(ev);
  const theme = panelTheme(intensity);
  const isStrong = intensity >= STRONG_INTENSITY;
  const confirmed = ev.status === 'CONFIRMED' || ev.confirmed;
  const d = new Date(ev.startTimeEpoch || ev.timeEpoch || Date.now());
  const time = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const mag = Number(ev.mag || 0);
  const depth = Math.round(ev.depth ?? 10);

  return `
    <section class="quake-card${isStrong ? ' is-strong' : ''}">
      <header class="quake-card-head">
        <span class="quake-head-title">${t(isStrong ? 'activity.quakeStrong' : 'activity.quakeDetected')}${number ? ` ${number}` : ''}</span>
        <span class="quake-head-report">${t('activity.report')} #${pad(ev.reportNumber || 1)}</span>
      </header>
      <div class="quake-card-body">
        <div class="quake-place">${escapeHtml(ev.location || t('activity.defaultLocation'))}</div>
        <div class="quake-time">${time} <small>${t('activity.localTime')}</small></div>
        <div class="quake-intensity" style="background: ${theme.bg}; color: ${theme.text};">
          <div class="quake-intensity-label"><b>${t('activity.intensity')}</b><span>${t('activity.maxEstimated')}</span></div>
          <div class="quake-intensity-num">${formatIntensity(intensity)}</div>
        </div>
        ${metricHtml(t('sidebar.magnitude'), mag.toFixed(1), '', magnitudeColor(mag))}
        ${metricHtml(t('sidebar.depth'), depth, 'km', depthColor(depth))}
        <p class="quake-note">
          ${confirmed ? t('activity.confirmed', { level: ev.clusterLevel || 3 }) : t('activity.refining', { level: ev.clusterLevel || 1 })}<br>
          ${t(isStrong ? 'activity.adviceStrong' : 'activity.advice')}
        </p>
      </div>
    </section>`;
}

/** Agrupa las estaciones con sacudida por estado o departamento, con la mayor intensidad de cada uno */
export function shakingRegions(stations) {
  const regions = new Map();
  for (const st of stations) {
    const isPlace = st.state && !/^red /i.test(st.state);
    const name = (isPlace && st.state) || st.site || st.name || st.code;
    const intensity = Math.max(1, Math.round(Number(st.int) || 1));
    const pga = Number(st.pga) || 0;
    const known = regions.get(name);
    regions.set(name, { name, int: Math.max(intensity, known?.int ?? 0), pga: Math.max(pga, known?.pga ?? 0) });
  }
  return [...regions.values()].sort((a, b) => b.int - a.int || b.pga - a.pga);
}

/** Tarjeta de sacudida detectada en tiempo real */
export function shakingCardHtml(regions, maxIntensity) {
  const theme = panelTheme(maxIntensity);
  const rows = regions.slice(0, MAX_REGIONS).map((region) => {
    const rowTheme = panelTheme(region.int);
    return `
      <div class="shaking-row">
        <span class="shaking-chip" style="background: ${rowTheme.bg}; color: ${rowTheme.text};">${formatIntensity(region.int)}</span>
        <span class="shaking-name" title="${escapeHtml(region.name)}">${escapeHtml(region.name)}</span>
        <span class="shaking-pga">${Math.max(0.1, region.pga).toFixed(1)} gal</span>
      </div>`;
  });

  return `
    <section class="quake-card">
      <header class="panel-card-head">${t('activity.shakingDetected')}</header>
      <div class="quake-card-body">
        <div class="shaking-top">
          <div class="shaking-label"><span>${t('activity.realTime')}</span><span>${t('sidebar.maxIntensity')}</span></div>
          <div class="shaking-square" style="background: ${theme.bg}; color: ${theme.text};">${formatIntensity(maxIntensity)}</div>
        </div>
        ${rows.length > 0 ? rows.join('') : `<div class="shaking-pga">${t('activity.monitoring')}</div>`}
      </div>
    </section>`;
}

/** Renglón del historial de sismos */
export function historyItemHtml(ev, isInternational) {
  const isKnown = ev.intensityKnown !== false;
  const intensity = Math.max(1, Math.min(10, Math.round(ev.maxIntensity || 1)));
  const theme = panelTheme(isKnown ? intensity : 1);
  const mag = Number(ev.magnitude || ev.mag || 0);
  const depth = Math.round(Number(ev.depth) || 0);
  const stations = ev.stationCount || ev.stations?.length;
  const chips = [
    isInternational ? `<span class="history-chip">${t('history.international')}</span>` : '',
    ev.status === 'PRELIMINARY' ? `<span class="history-chip is-preliminary">${t('history.preliminary')}</span>` : '',
  ].join('');

  return `
    <div class="history-card-item" data-eq-id="${escapeHtml(ev.id)}"${stations && !isInternational ? ` title="${t('history.stations', { n: stations })}"` : ''}>
      <div class="history-badge" style="background: ${theme.bg}; color: ${theme.text};">
        <span class="history-badge-label">${t('history.maxIntensity')}</span>
        <span class="history-badge-num">${isKnown ? formatIntensity(intensity) : '—'}</span>
      </div>
      <div class="history-details">
        <div class="history-place">${escapeHtml(ev.location)}</div>
        <div class="history-time">${formatEventDate(ev.time ? new Date(ev.time) : new Date())}${chips}</div>
        <div class="history-metrics">
          <span class="history-depth-label">${t('history.depth')}</span>
          <span class="history-depth">${depth}km</span>
          <i class="quake-bar" style="background: ${depthColor(depth)};"></i>
          <span class="history-mag"><small>M</small>${mag.toFixed(1)}</span>
          <i class="quake-bar" style="background: ${magnitudeColor(mag)};"></i>
        </div>
      </div>
    </div>`;
}
