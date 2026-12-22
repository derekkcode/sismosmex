/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Panel de tsunamis: alertas oficiales vigentes (CAT-SEMAR y PTWC) y estado de ambos centros.
 */
import { t, formatEventDate, getLanguage } from './i18n.js';
import { depthColor, escapeHtml, magnitudeColor, metricHtml } from './quake-panel.js';
// La hora del monitor: en una simulación de una fecha pasada, la de esa fecha
import { monitorNow } from './sim-clock.js';

/** Niveles de peligro, de mayor a menor */
export const TSUNAMI_LEVELS = [
  { id: 'major', color: '#d946ef', text: '#ffffff', badge: '>3m' },
  { id: 'warning', color: '#e8131b', text: '#ffffff', badge: '1–3m' },
  { id: 'unknown', color: '#ff8a1f', text: '#1a1006', badge: '?' },
  { id: 'advisory', color: '#ffe000', text: '#1a1606', badge: '0.3–1m' },
  { id: 'minor', color: '#5ac8fa', text: '#06202c', badge: '<0.3m' },
];

export const tsunamiLevel = (id) => TSUNAMI_LEVELS.find((level) => level.id === id) ?? TSUNAMI_LEVELS[2];
/** Mayor cuanto más peligroso es el nivel */
export const tsunamiRank = (id) => TSUNAMI_LEVELS.length - TSUNAMI_LEVELS.indexOf(tsunamiLevel(id));

export function areaName(area) {
  if (area.country === 'MX' || !area.country) return area.name;
  try {
    return new Intl.DisplayNames([getLanguage()], { type: 'region' }).of(area.country);
  } catch (_) {
    return area.name;
  }
}

const metres = (height) => String(Number(height.toFixed(2)));

function formatArrival(time, now) {
  const date = new Date(time);
  if (date.toDateString() !== new Date(now).toDateString()) return formatEventDate(date);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function areaHtml(area, now) {
  const hasArrived = area.arrival && Date.parse(area.arrival) <= now;
  const chips = [
    area.arrival && (hasArrived
      ? `<span class="tsunami-chip is-now">${t('tsunami.arriving')}</span>`
      : `<span class="tsunami-chip">${t('tsunami.arrival', { time: formatArrival(area.arrival, now) })}</span>`),
    area.observedM !== null && `<span class="tsunami-chip is-observed">${t('tsunami.observed', { height: metres(area.observedM), place: escapeHtml(area.observedPlace) })}</span>`,
  ].filter(Boolean);
  return `
    <div class="tsunami-area">
      <div class="tsunami-area-name"><span>${escapeHtml(areaName(area))}</span>${area.heightM !== null ? `<small>${t('tsunami.upTo', { height: metres(area.heightM) })}</small>` : ''}</div>
      ${chips.join('')}
    </div>`;
}

function levelHtml(level, areas, now) {
  // Las zonas sin hora ni altura se muestran juntas en un renglón
  const isPlain = (area) => !area.arrival && area.heightM === null && area.observedM === null;
  const plain = areas.filter(isPlain).map(areaName);
  return `
    <div class="tsunami-level" style="--level: ${level.color}; --level-text: ${level.text};">
      <div class="tsunami-level-head"><span class="tsunami-badge">${escapeHtml(level.badge)}</span><b>${t(`tsunami.level.${level.id}`)}</b></div>
      ${areas.filter((area) => !isPlain(area)).map((area) => areaHtml(area, now)).join('')}
      ${plain.length > 0 ? `<div class="tsunami-area"><div class="tsunami-area-name"><span>${escapeHtml(plain.join(', '))}</span></div></div>` : ''}
    </div>`;
}

const bulletinTitle = (bulletin) => `${t(`tsunami.kind.${bulletin.kind}`)} ${bulletin.number} · ${formatEventDate(new Date(bulletin.issuedAt))}`;
const bulletinLink = (bulletin) =>
  `<a href="${escapeHtml(bulletin.url)}" target="_blank" rel="noopener">${bulletin.source} · ${bulletinTitle(bulletin)}</a>`;

export function tsunamiCardHtml(alert, now = monitorNow()) {
  const top = tsunamiLevel(alert.level);
  const { quake } = alert;
  const depth = Math.round(quake.depthKm);
  const sections = TSUNAMI_LEVELS.map((level) => {
    const areas = alert.areas.filter((area) => area.level === level.id);
    return areas.length > 0 ? levelHtml(level, areas, now) : '';
  });
  const official = [alert.evaluation, alert.instruction].filter(Boolean).map((text) => `<p>${escapeHtml(text)}</p>`).join('');

  return `
    <section class="quake-card tsunami-card">
      <header class="tsunami-head" style="background: ${top.color}; color: ${top.text};">${t(alert.drill ? 'tsunami.drill' : 'tsunami.title')}</header>
      <div class="quake-card-body">
        <div class="tsunami-summary">
          <div class="tsunami-time">${formatEventDate(new Date(quake.time))}</div>
          <div class="tsunami-place">${escapeHtml(quake.place)}</div>
          <div class="tsunami-quake">
            ${metricHtml(t('sidebar.magnitude'), Number(quake.magnitude).toFixed(1), '', magnitudeColor(quake.magnitude))}
            ${metricHtml(t('sidebar.depth'), depth, 'km', depthColor(depth))}
          </div>
        </div>
        <div class="tsunami-areas">${sections.join('')}</div>
        ${official ? `<div class="tsunami-official">${official}</div>` : ''}
        <div class="tsunami-bulletins">${alert.bulletins.map(bulletinLink).join('')}</div>
      </div>
    </section>`;
}

/** Indica si los centros oficiales están dando información */
function statusText(sources) {
  const down = sources.filter(({ ok }) => !ok);
  if (down.length === sources.length) return t('tsunami.status.none');
  if (down.length === 0) return t('tsunami.status.ok');
  return t('tsunami.status.partial', { center: t(`tsunami.center.${down[0].id}`) });
}

const tsunamiStatusHtml = (sources) => `
  <section class="quake-card">
    <header class="panel-card-head">${t('tsunami.watch')}</header>
    <p class="tsunami-status">${statusText(sources)}</p>
  </section>`;

export const tsunamiPanelHtml = (state, now = monitorNow()) =>
  state.alerts.map((alert) => tsunamiCardHtml(alert, now)).join('') + tsunamiStatusHtml(state.sources);

/** Leyenda del mapa con los niveles presentes en las alertas */
export function coastLegendHtml(alerts) {
  const present = new Set(alerts.flatMap((alert) => alert.areas.map((area) => area.level)));
  const rows = TSUNAMI_LEVELS.filter((level) => present.has(level.id))
    .map((level) => `<div class="coast-legend-row"><i style="background: ${level.color};"></i><span>${t(`tsunami.height.${level.id}`)}</span></div>`);
  return rows.length > 0 ? `<div class="coast-legend-title">${t('tsunami.coastColor')}</div>${rows.join('')}` : '';
}
