/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Páginas de la guía "Cómo usar el monitor". Cada una lleva una copia de una parte del monitor, hecha con las mismas
 * funciones y estilos que la real, y la explicación de sus partes: `at` es el elemento de la copia al que apunta.
 */
import { t, formatEventDate, localizedPlace } from './i18n.js';
import { formatIntensity } from './display-settings.js';
import { EPICENTER_ICON } from './map-legend.js';
import { depthColor, escapeHtml, historyItemHtml, magnitudeColor, metricHtml, panelTheme, quakeCardHtml, shakingCardHtml } from './quake-panel.js';
import { tsunamiPanelHtml } from './tsunami-panel.js';

// Sismos inventados, con fecha fija y la etiqueta "Ejemplo", para que nadie los tome por reales
const SAMPLE_TIME = new Date(2026, 8, 12, 9, 41, 27);
const minutesFrom = (minutes) => new Date(SAMPLE_TIME.getTime() + minutes * 60000);
const SAMPLE_QUAKE = { id: 'guia-1', location: '24 km al SUR de SAN MARCOS, GRO', time: SAMPLE_TIME, magnitude: 5.4, depth: 16, maxIntensity: 5 };
const SAMPLE_HISTORY = [
  SAMPLE_QUAKE,
  { id: 'guia-2', location: '70 km al OESTE de CD HIDALGO, CHIS', time: minutesFrom(-190), magnitude: 4.3, depth: 84, maxIntensity: 2 },
  { id: 'guia-3', location: '18 km al SURESTE de PUERTO ESCONDIDO, OAX', time: minutesFrom(-455), magnitude: 4.1, depth: 9, maxIntensity: 3 },
  { id: 'guia-4', location: '42 km al SUROESTE de PIJIJIAPAN, CHIS', time: minutesFrom(-720), magnitude: 3.9, depth: 35, maxIntensity: 1 },
  { id: 'guia-5', location: '15 km al NORTE de COYUCA DE BENITEZ, GRO', time: minutesFrom(-1130), magnitude: 3.6, depth: 28, maxIntensity: 1 },
];

function infoCopy() {
  const { location, time, magnitude, depth, maxIntensity } = SAMPLE_QUAKE;
  const theme = panelTheme(maxIntensity);
  return `
    <div class="panel-columns">
      <div class="event-hero-card">
        <div class="panel-card-head">
          <span>ⓘ</span>
          <span class="desktop-only">${t('sidebar.intensityInfo')}</span>
          <span class="phone-only">${t('mobile.intensityCard')}</span>
        </div>
        <div class="jma-card-body">
          <div class="jma-intensity-banner" style="background: ${theme.bg}; color: ${theme.text};">
            <span class="jma-intensity-label">${t('sidebar.maxIntensity')}</span>
            <span class="jma-intensity-num">${formatIntensity(maxIntensity)}</span>
          </div>
          <div class="jma-time-text">${formatEventDate(time)}</div>
          <div class="jma-location-text">${escapeHtml(localizedPlace(location))}</div>
          <div class="jma-event-subtitle">${t('sidebar.occurred')}</div>
          ${metricHtml(t('sidebar.magnitude'), magnitude.toFixed(1), '', magnitudeColor(magnitude))}
          ${metricHtml(t('sidebar.depth'), depth, 'km', depthColor(depth))}
        </div>
      </div>
      <div class="sidebar-history-section">
        <header class="panel-card-head">${t('sidebar.history')}</header>
        <div class="history-scroll-list">${SAMPLE_HISTORY.map((quake) => historyItemHtml(quake, false)).join('')}</div>
      </div>
    </div>`;
}

function activityCopy() {
  const { location, time, magnitude, depth, maxIntensity } = SAMPLE_QUAKE;
  const quake = { location, depth, maxIntensity, mag: magnitude, startTimeEpoch: time.getTime(), status: 'CONFIRMED', clusterLevel: 3, reportNumber: 4 };
  const regions = [{ name: 'Guerrero', int: 5, pga: 54.3 }, { name: 'Oaxaca', int: 3, pga: 6.8 }, { name: 'Morelos', int: 2, pga: 2.4 }];
  return `<div class="panel-columns">${quakeCardHtml(quake)}${shakingCardHtml(regions, maxIntensity)}</div>`;
}

/** Dónde está cada cosa en la foto del mapa (images/guia-mapa.webp), en % de su ancho y de su alto */
const MAP_SPOTS = {
  rest: [76.2, 28.8],
  number: [61.4, 50.9],
  ring: [67.7, 62.3],
  zones: [76.2, 62.4],
  epicenter: [46.7, 67.3],
  p: [68.1, 76.6],
  s: [49.3, 79.8],
};
const mapCopy = () => Object.entries(MAP_SPOTS)
  .map(([name, [x, y]]) => `<i class="guide-spot" data-spot="${name}" style="left: ${x}%; top: ${y}%;"></i>`)
  .join('');

/** Muestras de color con su valor: M 2, 3, 4… o 0, 10, 30… km */
const colorKeyHtml = (name, values, colorOf) => `
  <div class="guide-key" data-guide="${name}">
    <b>${t(`sidebar.${name}`)}${name === 'depth' ? ' (km)' : ''}</b>
    <div>${values.map((value) => `<span><i style="background: ${colorOf(value)};"></i>${value}</span>`).join('')}</div>
  </div>`;

/** La leyenda como está ahora en el mapa, en la escala elegida */
function scaleCopy() {
  const legend = document.getElementById('mercalliLegend').cloneNode(true);
  legend.removeAttribute('id');
  legend.className = 'guide-legend';
  const keys = document.createElement('div');
  keys.className = 'guide-keys';
  keys.innerHTML = colorKeyHtml('magnitude', [2, 3, 4, 5, 6, 7, 8], magnitudeColor) + colorKeyHtml('depth', [0, 10, 30, 50, 100, 200, 400], depthColor);
  return [legend, keys];
}

/** Simulacro de ejemplo: el encabezado lo dice, para que una captura no se confunda con una alerta */
function tsunamiCopy() {
  const area = (name, level, heightM, minutes) => ({ name: localizedPlace(name), country: 'MX', level, heightM, arrival: minutesFrom(minutes).toISOString(), observedM: null, observedPlace: null });
  const alert = {
    level: 'warning',
    drill: true,
    quake: { time: SAMPLE_TIME.toISOString(), place: localizedPlace('Frente a la costa de Chiapas'), magnitude: 7.8, depthKm: 24 },
    areas: [area('Chiapas', 'warning', 2, 32), area('Oaxaca', 'advisory', 0.8, 47)],
    bulletins: [],
  };
  return tsunamiPanelHtml({ alerts: [alert], sources: [{ id: 'CAT', ok: true }, { id: 'PTWC', ok: true }] }, minutesFrom(6).getTime());
}

/** Los ajustes como los tiene la persona en este momento */
function settingsCopy() {
  const original = document.querySelector('.settings-body');
  const copy = original.cloneNode(true);
  const lists = original.querySelectorAll('select');
  copy.querySelectorAll('select').forEach((list, i) => { list.selectedIndex = lists[i].selectedIndex; }); // cloneNode no copia lo elegido
  copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  return [copy];
}

const PALETTE_ICON = `
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3" y="3" width="8" height="8" rx="2" fill="#ff2626"/><rect x="13" y="3" width="8" height="8" rx="2" fill="#ffd200"/>
    <rect x="3" y="13" width="8" height="8" rx="2" fill="#00d4ba"/><rect x="13" y="13" width="8" height="8" rx="2" fill="#007aff"/>
  </svg>`;

/**
 * - `button`: botón de la barra de iconos que abre esa parte del monitor; la copia la muestra con ese icono activo
 * - `icon`: para lo que no tiene botón
 * - `name` y `phoneName`: cómo se llama en la computadora y en el teléfono
 * - `only`: la explicación sale solo en la computadora ('desktop') o solo en el teléfono ('phone')
 * - `whole`: la copia se ve completa; en las demás se corta debajo de lo último que se explica, como en el panel real
 */
export const GUIDE_PAGES = [
  {
    id: 'info',
    button: 'btnLive',
    name: 'sidebar.intensitiesView',
    phoneName: 'mobile.nav.info',
    copy: infoCopy,
    groups: [
      {
        title: 'guide.info.latest',
        items: [
          { text: 'guide.info.intensity', at: '.jma-intensity-banner' },
          { text: 'guide.info.place', at: '.jma-location-text' },
          { text: 'guide.info.size', at: '.quake-metric' },
        ],
      },
      { title: 'sidebar.history', items: [{ text: 'guide.info.history', at: '.history-card-item' }] },
      { title: 'guide.info.map' },
    ],
  },
  {
    id: 'activity',
    button: 'btnActivity',
    name: 'toolbar.activity',
    phoneName: 'mobile.nav.live',
    copy: activityCopy,
    groups: [
      {
        title: 'guide.activity.quake',
        items: [
          { text: 'guide.activity.report', at: '.quake-head-report' },
          { text: 'guide.activity.header', at: '.quake-head-title' },
          { text: 'guide.activity.intensity', at: '.quake-intensity' },
          { text: 'guide.activity.size', at: '.quake-metric' },
        ],
      },
      { title: 'activity.shakingDetected', items: [{ text: 'guide.activity.shaking', at: '.shaking-row' }] },
      { title: 'guide.activity.cancelled' },
    ],
  },
  {
    id: 'map',
    icon: EPICENTER_ICON,
    name: 'guide.map.tab',
    copy: mapCopy,
    whole: true,
    groups: [
      {
        title: 'guide.map.stations',
        items: [
          { text: 'guide.map.rest', at: '[data-spot="rest"]' },
          { text: 'guide.map.number', at: '[data-spot="number"]' },
          { text: 'guide.map.ring', at: '[data-spot="ring"]' },
        ],
      },
      { title: 'guide.map.zones', items: [{ text: 'guide.map.felt', at: '[data-spot="zones"]' }] },
      {
        title: 'guide.map.quake',
        items: [
          { text: 'guide.map.epicenter', at: '[data-spot="epicenter"]' },
          { text: 'guide.map.p', at: '[data-spot="p"]' },
          { text: 'guide.map.s', at: '[data-spot="s"]' },
        ],
      },
      { title: 'guide.map.estimating' },
    ],
  },
  {
    id: 'scale',
    icon: PALETTE_ICON,
    name: 'guide.scale.tab',
    copy: scaleCopy,
    whole: true,
    groups: [
      {
        title: 'guide.scale.intensity',
        items: [
          { text: 'guide.scale.switch', at: '.legend-scale-toggle' },
          { text: 'guide.scale.levels', at: '.legend-row:nth-child(5)' },
          { text: 'guide.scale.rest', at: '.legend-row-rest' },
          { text: 'guide.scale.open', only: 'phone' },
        ],
      },
      {
        title: 'guide.scale.size',
        items: [
          { text: 'guide.scale.magnitude', at: '[data-guide="magnitude"]' },
          { text: 'guide.scale.depth', at: '[data-guide="depth"]' },
        ],
      },
    ],
  },
  {
    id: 'tsunami',
    button: 'btnTsunami',
    name: 'toolbar.tsunami',
    phoneName: 'mobile.nav.tsunami',
    copy: tsunamiCopy,
    groups: [
      {
        title: 'guide.tsunami.alert',
        items: [
          { text: 'guide.tsunami.header', at: '.tsunami-head' },
          { text: 'guide.tsunami.height', at: '.tsunami-level-head' },
          { text: 'guide.tsunami.arrival', at: '.tsunami-chip' },
        ],
      },
      { title: 'tsunami.watch', items: [{ text: 'guide.tsunami.status', at: '.tsunami-status' }] },
      { title: 'guide.tsunami.map' },
      { title: 'guide.tsunami.authorities' },
    ],
  },
  {
    id: 'settings',
    button: 'btnSettings',
    name: 'guide.settings.tab',
    copy: settingsCopy,
    groups: [
      {
        title: 'settings.title',
        items: [
          { text: 'guide.settings.help', at: '[data-guide="help"] .panel-card-head' },
          { text: 'guide.settings.language', at: '[data-guide="language"] .panel-card-head' },
          { text: 'guide.settings.size', at: '[data-guide="size"] .panel-card-head' },
          { text: 'guide.settings.narrator', at: '[data-guide="narrator"] .panel-card-head' },
          { text: 'guide.settings.more' },
        ],
      },
      {
        title: 'guide.settings.map',
        items: [
          { text: 'guide.settings.buttons' },
          { text: 'guide.settings.station', only: 'desktop' },
          { text: 'guide.settings.clock' },
        ],
      },
    ],
  },
];
