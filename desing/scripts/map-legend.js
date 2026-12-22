/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Leyenda del mapa: el epicentro y los colores de intensidad de las estaciones en la escala elegida, Mercalli (MMI)
 * o Shindo (JMA). Los colores son los mismos del mapa, del panel y de los pulsos.
 */
import { t } from './i18n.js';
import { formatIntensity, getIntensityScale, shindoLevel } from './display-settings.js';
import { INTENSITY_COLORS, panelTheme, ZERO_INTENSITY_COLOR } from './quake-colors.js';

// La X del epicentro como se dibuja en el mapa durante un sismo: roja con contorno blanco, de puntas redondeadas
export const EPICENTER_ICON = `
  <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
    <path d="M5 5l10 10M15 5l-10 10" stroke="rgba(52, 44, 18, 0.6)" stroke-width="7" stroke-linecap="round"/>
    <path d="M5 5l10 10M15 5l-10 10" stroke="#ffffff" stroke-width="6" stroke-linecap="round"/>
    <path d="M5 5l10 10M15 5l-10 10" stroke="#e6201b" stroke-width="2.6" stroke-linecap="round"/>
  </svg>`;

const escapeHtml = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Renglones de la escala, de mayor a menor intensidad, hasta el 0 (gris: las estaciones de la zona del sismo sin
 * intensidad). En Shindo, los niveles Mercalli con la misma equivalencia comparten renglón y su muestra lleva los dos
 * colores; el 0 de Shindo (Mercalli 0, I y II) va en gris.
 */
export function legendRows(scale = getIntensityScale()) {
  const groups = [];
  for (let level = 10; level >= 0; level--) {
    const label = formatIntensity(level, scale);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.levels.push(level);
    else groups.push({ label, levels: [level] });
  }
  return groups.map(({ label, levels }) => {
    const zero = label === '0';
    return {
      levels,
      // El nivel 10 de Mercalli incluye XI y XII
      label: scale === 'mercalli' && levels[0] === 10 ? `${label}+` : label,
      colors: zero ? [ZERO_INTENSITY_COLOR] : levels.map((level) => INTENSITY_COLORS[level]),
      textColor: zero || levels.length > 1 ? '#ffffff' : panelTheme(levels[0]).text,
      descriptionKey: scale === 'shindo' ? `legend.shindo.${shindoLevel(levels[0])}` : `legend.mmi.${levels[0]}`,
    };
  });
}

function chipHtml(row) {
  const [first, second] = row.colors;
  const background = second ? `linear-gradient(90deg, ${first} 50%, ${second} 50%)` : first;
  return `<span class="legend-chip" style="background: ${background}; color: ${row.textColor};">${escapeHtml(row.label)}</span>`;
}

/** Dibuja la leyenda en la escala activa y marca el botón MMI o Shindo que corresponde */
export function renderMapLegend(root) {
  if (!root) return;
  const scale = getIntensityScale();
  root.classList.toggle('is-shindo', scale === 'shindo');
  root.querySelectorAll('[data-legend-scale]').forEach((button) => {
    const active = button.dataset.legendScale === scale;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const note = root.querySelector('.legend-note');
  if (note) note.hidden = scale !== 'shindo';

  const list = root.querySelector('.legend-rows');
  if (!list) return;
  list.innerHTML = [
    `<div class="legend-row legend-row-epicenter"><span class="legend-epicenter-icon">${EPICENTER_ICON}</span><span class="legend-desc">${escapeHtml(t('legend.epicenter'))}</span></div>`,
    ...legendRows(scale).map((row) => `<div class="legend-row">${chipHtml(row)}<span class="legend-desc">${escapeHtml(t(row.descriptionKey))}</span></div>`),
    `<div class="legend-row legend-row-rest"><span class="legend-chip" style="background: ${INTENSITY_COLORS[0]};"></span><span class="legend-desc">${escapeHtml(t('legend.rest'))}</span></div>`,
  ].join('');
}
