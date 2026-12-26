/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Tarjetas del panel lateral al estilo de los monitores japoneses:
 * sismo en curso, sacudida detectada e historial.
 */
import { t, formatEventDate, localizedPlace } from './i18n.js';
import { formatIntensity } from './display-settings.js';
import { depthColor, estimatedIntensity, eventMaxIntensity, isIntensityUnknown, magnitudeColor, panelTheme, STRONG_INTENSITY } from './quake-colors.js';

// Desde STRONG_INTENSITY el encabezado del sismo pasa de amarillo a rojo con franjas, dice "Sismo fuerte" y suena meow2.mp3
export { depthColor, estimatedIntensity, eventMaxIntensity, magnitudeColor, panelTheme, STRONG_INTENSITY };

const MAX_REGIONS = 8;

export const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const pad = (n) => String(n).padStart(2, '0');

export const metricHtml = (label, value, unit, color) => `
  <div class="quake-metric">
    <span class="quake-metric-label">${label}</span>
    <span class="quake-metric-value">${value}${unit ? `<small>${unit}</small>` : ''}</span>
    <i class="quake-bar" style="background: ${color};"></i>
  </div>`;

/**
 * Tarjeta de un sismo en curso. `number` distingue a los sismos simultáneos. Con `cancelled` la tarjeta se apaga en
 * gris y encima dice "Cancelado / Este sismo ha sido cancelado.", como los avisos japoneses que se retiran
 */
export function quakeCardHtml(ev, number = null, { cancelled = false } = {}) {
  // La estimada, o la que ya registraron las estaciones si es mayor (como el aviso japonés con la intensidad en tiempo real)
  const intensity = eventMaxIntensity(ev);
  const theme = panelTheme(intensity);
  const isStrong = intensity >= STRONG_INTENSITY;
  const confirmed = ev.status === 'CONFIRMED' || ev.confirmed;
  const d = new Date(ev.startTimeEpoch || ev.timeEpoch || Date.now());
  const time = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const mag = Number(ev.mag || 0);
  const depth = Math.round(ev.depth ?? 10);
  // El reporte que ya no cambia (el final del monitor o el del SSN) se marca como final, sin número
  // "Reporte #02" en español e inglés; "第2報" en japonés
  const reportNumber = ev.reportNumber || 1;
  const report = ev.isLocked || ev.finalized ? t('activity.finalReport') : t('activity.report', { n: pad(reportNumber), num: reportNumber });

  // Sismo profundo: su intensidad se da como desconocida y se avisa que puede sentirse fuerte lejos del epicentro
  const unknown = isIntensityUnknown(ev);
  const intensityBox = unknown
    ? `<div class="quake-intensity is-unknown"><span>${t('activity.deepReason')}</span><b>${t('activity.intensityUnknown')}</b></div>`
    : `<div class="quake-intensity" style="background: ${theme.bg}; color: ${theme.text};">
          <div class="quake-intensity-label"><b>${t('activity.intensity')}</b><span>${t('activity.maxEstimated')}</span></div>
          <div class="quake-intensity-num">${formatIntensity(intensity)}</div>
        </div>`;
  const advice = [isStrong && t('activity.adviceStrong'), unknown && t('activity.adviceDeep')].filter(Boolean).join(' ') || t('activity.advice');

  const overlay = cancelled
    ? `<div class="quake-cancel-overlay" role="status"><b>${t('activity.cancelledTitle')}</b><span>${t('activity.cancelledText')}</span></div>`
    : '';

  return `
    <section class="quake-card${isStrong ? ' is-strong' : ''}${cancelled ? ' is-cancelled' : ''}">
      ${overlay}
      <header class="quake-card-head">
        <span class="quake-head-title">${t(isStrong ? 'activity.quakeStrong' : 'activity.quakeDetected')}${number ? ` ${number}` : ''}</span>
        <span class="quake-head-report">${report}</span>
      </header>
      <div class="quake-card-body">
        <div class="quake-place">${escapeHtml(ev.location ? localizedPlace(ev.location) : t('activity.defaultLocation'))}</div>
        <div class="quake-time">${time} <small>${t('activity.localTime')}</small></div>
        ${intensityBox}
        ${metricHtml(t('sidebar.magnitude'), mag.toFixed(1), '', magnitudeColor(mag))}
        ${metricHtml(t('sidebar.depth'), depth, 'km', depthColor(depth))}
        <p class="quake-note">
          ${confirmed ? t('activity.confirmed', { level: ev.clusterLevel || 3 }) : t('activity.refining', { level: ev.clusterLevel || 1 })}<br>
          ${advice}
        </p>
      </div>
    </section>`;
}

/**
 * Sacudida que muestra una estación. En una simulación es la simulada (simPga / simInt): su señal en vivo sigue
 * llegando, pero es solo el ruido de fondo
 */
export function displayedMotion(st, simulated = false) {
  if (!simulated) return st;
  return { ...st, pga: Number(st.simPga) || 0, int: Number(st.simInt) || 0 };
}

/** Aceleración en gal con las cifras que se alcanzan a leer: 0.75, 3.46, 12.3, 246 */
export function formatGal(pga) {
  const value = Math.max(0.01, Number(pga) || 0);
  // Los límites van antes del redondeo: 99.96 se escribe 100 y no 100.0
  if (value >= 99.95) return String(Math.round(value));
  return value.toFixed(value >= 9.995 ? 1 : 2);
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
        <span class="shaking-name" title="${escapeHtml(localizedPlace(region.name))}">${escapeHtml(localizedPlace(region.name))}</span>
        <span class="shaking-pga">${formatGal(region.pga)} gal</span>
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

/**
 * Renglón del historial de sismos. Al pasar el cursor sale su botón: "Ver en el mapa", o "Volver" si es el sismo que la
 * persona ya eligió (`picked`, la clase selected)
 */
export function historyItemHtml(ev, isInternational, picked = false) {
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
    <div class="history-card-item${picked ? ' selected' : ''}" data-eq-id="${escapeHtml(ev.id)}"${stations && !isInternational ? ` title="${t('history.stations', { n: stations })}"` : ''}>
      <div class="history-badge" style="background: ${theme.bg}; color: ${theme.text};">
        <span class="history-badge-label">${t('history.maxIntensity')}</span>
        <span class="history-badge-num">${isKnown ? formatIntensity(intensity) : '—'}</span>
      </div>
      <div class="history-details">
        <div class="history-place">${escapeHtml(localizedPlace(ev.location))}</div>
        <div class="history-time">${formatEventDate(ev.time ? new Date(ev.time) : new Date())}${chips}</div>
        <div class="history-metrics">
          <span class="history-depth-label">${t('history.depth')}</span>
          <span class="history-depth">${depth}km</span>
          <i class="quake-bar" style="background: ${depthColor(depth)};"></i>
          <span class="history-mag"><small>M</small>${mag.toFixed(1)}</span>
          <i class="quake-bar" style="background: ${magnitudeColor(mag)};"></i>
        </div>
      </div>
      <button type="button" class="history-map-btn">
        <span class="history-map-show">${t('history.showOnMap')}</span>
        <span class="history-map-back">${t('history.back')}</span>
      </button>
    </div>`;
}
