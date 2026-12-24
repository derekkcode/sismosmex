/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
// Preferencias de visualización: tamaños, escala de intensidad, zoom automático, mapa clásico, sacudidas sin sismo y latencia.
// Se guardan en localStorage y emiten 'sismosmex:displaysettingschange' al cambiar.
// No importa i18n.js: el servidor también carga este archivo (por quake-colors.js) y ahí no hay document.

const INTENSITY_SCALE_KEY = 'sismosmex_intensity_scale';
const ROMAN_NUMERALS_KEY = 'sismosmex_roman_numerals';
const AUTO_ZOOM_KEY = 'sismosmex_auto_zoom';
const CLASSIC_MAP_KEY = 'sismosmex_classic_map';
const IGNORE_LONE_SHAKING_KEY = 'sismosmex_ignore_lone_shaking';
const LATENCY_KEY = 'sismosmex_show_latency';
const HISTORY_SOURCE_KEY = 'sismosmex_history_source';
export const DISPLAY_SETTINGS_EVENT = 'sismosmex:displaysettingschange';

/**
 * Cuándo se usa la vista de teléfono, la misma condición de mobile.css y guide.css. Un teléfono acostado o una tableta
 * tienen lugar para la vista de computadora
 */
export const PHONE_QUERY = '(max-width: 600px)';

/** Fuente de los textos que se dibujan en un canvas */
export const UI_FONT = 'Ubuntu, "Segoe UI", sans-serif';

/** Tamaños ajustables, en porcentaje */
const SIZES = {
  ui: { key: 'sismosmex_ui_size', property: '--ui-scale', min: 70, max: 150 },
  text: { key: 'sismosmex_text_size', property: '--text-scale', min: 80, max: 140 },
};

export const INTENSITY_SCALES = ['mercalli', 'shindo'];
export const HISTORY_SOURCES = ['monitor', 'ssn'];

// Equivalencia aproximada MMI -> Shindo (JMA). Es orientativa, no una conversión oficial.
const MMI_TO_SHINDO = {
  1: '0', 2: '0', 3: '1', 4: '2', 5: '3', 6: '4', 7: '5-', 8: '5+', 9: '6-', 10: '6+',
};

const MMI_ROMAN = ['—', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

export function getIntensityScale() {
  try {
    const saved = localStorage.getItem(INTENSITY_SCALE_KEY);
    return INTENSITY_SCALES.includes(saved) ? saved : 'mercalli';
  } catch (_) {
    return 'mercalli';
  }
}

export function setIntensityScale(scale) {
  const value = INTENSITY_SCALES.includes(scale) ? scale : 'mercalli';
  try {
    localStorage.setItem(INTENSITY_SCALE_KEY, value);
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { intensityScale: value } }));
  return value;
}

/** Solo aplica a Mercalli: true = I, II, III…; false = 1, 2, 3… (por defecto romanos). */
export function getRomanNumeralsEnabled() {
  try {
    return localStorage.getItem(ROMAN_NUMERALS_KEY) !== 'false';
  } catch (_) {
    return true;
  }
}

export function setRomanNumeralsEnabled(enabled) {
  const value = Boolean(enabled);
  try {
    localStorage.setItem(ROMAN_NUMERALS_KEY, String(value));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { romanNumerals: value } }));
  return value;
}

/** Convierte una intensidad (valor continuo o entero) a la etiqueta de la escala activa o de la indicada. */
/** true si la intensidad se escribe 0 en la escala: por debajo de I en Mercalli; I y II en Shindo (va en gris) */
export function isZeroIntensity(mmi, scale = getIntensityScale()) {
  const value = Math.round(Number(mmi) || 0);
  return value < 1 || (scale === 'shindo' && MMI_TO_SHINDO[Math.min(10, value)] === '0');
}

/** Nivel Shindo de una intensidad Mercalli, sin traducir: '0' … '4', '5-', '5+', '6-', '6+' */
export function shindoLevel(mmi) {
  if (Math.round(Number(mmi) || 0) < 1) return '0';
  return MMI_TO_SHINDO[Math.max(1, Math.min(10, Math.round(Number(mmi) || 0)))] || '0';
}

// En japonés el Shindo se escribe como en Japón: 5弱, 5強, 6弱, 6強
const JA_SHINDO_SUFFIX = { '-': '弱', '+': '強' };

/** true si la página está en japonés (i18n.js pone el idioma en <html lang>) */
function isJapanesePage() {
  try {
    return document.documentElement.lang === 'ja';
  } catch (_) {
    return false;
  }
}

export function formatIntensity(mmi, scale = getIntensityScale()) {
  // Sin intensidad (por debajo de I) es 0 en las dos escalas
  if (Math.round(Number(mmi) || 0) < 1) return '0';
  const value = Math.max(1, Math.min(10, Math.round(Number(mmi) || 0)));
  if (scale === 'shindo') {
    const level = shindoLevel(value);
    return isJapanesePage() ? level.replace(/[+-]$/, (sign) => JA_SHINDO_SUFFIX[sign]) : level;
  }
  if (!getRomanNumeralsEnabled()) {
    return String(value);
  }
  return MMI_ROMAN[value] || '—';
}

export function getAutoZoomEnabled() {
  try {
    return localStorage.getItem(AUTO_ZOOM_KEY) !== 'false';
  } catch (_) {
    return true;
  }
}

export function setAutoZoomEnabled(enabled) {
  const value = Boolean(enabled);
  try {
    localStorage.setItem(AUTO_ZOOM_KEY, String(value));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { autoZoom: value } }));
  return value;
}

/** true = el mapa de antes (map-classic.js); por defecto, el mapa con relieve (map-layers.js) */
export function getClassicMapEnabled() {
  try {
    return localStorage.getItem(CLASSIC_MAP_KEY) === 'true';
  } catch (_) {
    return false;
  }
}

export function setClassicMapEnabled(enabled) {
  const value = Boolean(enabled);
  try {
    localStorage.setItem(CLASSIC_MAP_KEY, String(value));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { classicMap: value } }));
  return value;
}

/** true (por defecto) = las estaciones que se sacuden sin un sismo detectado no abren el panel ni mueven el mapa */
export function getIgnoreLoneShakingEnabled() {
  try {
    return localStorage.getItem(IGNORE_LONE_SHAKING_KEY) !== 'false';
  } catch (_) {
    return true;
  }
}

export function setIgnoreLoneShakingEnabled(enabled) {
  const value = Boolean(enabled);
  try {
    localStorage.setItem(IGNORE_LONE_SHAKING_KEY, String(value));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { ignoreLoneShaking: value } }));
  return value;
}

/** true = la señal lleva escritos los milisegundos que tarda el servidor en contestar; por defecto solo van las rayitas */
export function getLatencyVisible() {
  try {
    return localStorage.getItem(LATENCY_KEY) === 'true';
  } catch (_) {
    return false;
  }
}

export function setLatencyVisible(visible) {
  const value = Boolean(visible);
  try {
    localStorage.setItem(LATENCY_KEY, String(value));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { latency: value } }));
  return value;
}

/** 'monitor' = historial de MongoDB (con respaldo SSN); 'ssn' = solo catálogo del SSN. */
export function getHistorySource() {
  try {
    const saved = localStorage.getItem(HISTORY_SOURCE_KEY);
    return HISTORY_SOURCES.includes(saved) ? saved : 'monitor';
  } catch (_) {
    return 'monitor';
  }
}

export function setHistorySource(source) {
  const value = HISTORY_SOURCES.includes(source) ? source : 'monitor';
  try {
    localStorage.setItem(HISTORY_SOURCE_KEY, value);
  } catch (_) {}
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { historySource: value } }));
  return value;
}

/** Tamaño de la interfaz ('ui') o del texto ('text'), en porcentaje */
export function getSize(name) {
  const { key, min, max } = SIZES[name];
  try {
    const saved = Number(localStorage.getItem(key));
    return saved >= min && saved <= max ? saved : 100;
  } catch (_) {
    return 100;
  }
}

export function setSize(name, percent) {
  try {
    localStorage.setItem(SIZES[name].key, String(percent));
  } catch (_) {}
  applySizes();
  window.dispatchEvent(new CustomEvent(DISPLAY_SETTINGS_EVENT, { detail: { size: name } }));
}

export function applySizes() {
  for (const name of Object.keys(SIZES)) {
    document.documentElement.style.setProperty(SIZES[name].property, String(getSize(name) / 100));
  }
  window.dispatchEvent(new Event('resize')); // el mapa ocupa el espacio que deja la barra lateral
}
