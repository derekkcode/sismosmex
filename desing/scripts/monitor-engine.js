/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * MOTOR DE ANIMACIÓN Y RENDERIZADO VISUAL DEL MONITOR SÍSMICO
 * Réplica estética JQuake / Kyoshin EEW (Enfocado en la República Mexicana)
 * Escala de Intensidad Mercalli Modificada (MMI) y Amplitud Sísmica en Tiempo Real
 */

import { SeismicAudioManager } from '/desing/scripts/audio-manager.js';
import { regionFromPlace } from '/desing/scripts/narrator-client.js';
import { getLocale, t } from '/desing/scripts/i18n.js';
import { DISPLAY_SETTINGS_EVENT, formatIntensity, getAutoZoomEnabled, getClassicMapEnabled, getIgnoreLoneShakingEnabled, isZeroIntensity, PHONE_QUERY, UI_FONT } from '/desing/scripts/display-settings.js';
import { estimatedIntensity, STRONG_INTENSITY } from '/desing/scripts/quake-panel.js';
import { eventMaxIntensity, INTENSITY_COLORS, intensityLevel, isIntensityUnknown, isSsnReport, magnitudeColor, ZERO_INTENSITY_COLOR } from '/desing/scripts/quake-colors.js';
import { intensitySoundId } from '/desing/scripts/audio-manager.js';
import { ClassicMap } from '/desing/scripts/map-classic.js';
import { MapLayers } from '/desing/scripts/map-layers.js';
import { tsunamiLevel, tsunamiRank } from '/desing/scripts/tsunami-panel.js';
import {
  expectedPgaGal, frontRadiusKm, greatCircleKm, MAX_SCENARIO_DISTANCE_KM, MEXICO_VALLEY, P_AMPLITUDE_RATIO, shakingFraction, sWaveAscent,
  stationArrival, valleyAmplification,
} from '/desing/scripts/quake-scenario.js';
import { monitorNow } from '/desing/scripts/sim-clock.js';
import { describePlace, REFERENCE_PLACES } from '/desing/scripts/place-names.js';

export const MERCALLI_ROMAN = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];

/**
 * Relación continua de Intensidad Mercalli Modificada (MMI) Wald et al. (1999) (Item 25)
 * Unificada en todo el sistema sin escaleras discontinuas.
 */
export function pgaToContinuousMmi(pgaGal) {
  if (!pgaGal || pgaGal < 0.08) return 0.0;
  const logPga = Math.log10(Math.max(0.01, pgaGal));
  let mmi;
  if (pgaGal >= 66.37) {
    mmi = 3.66 * logPga - 1.66;
  } else {
    mmi = 2.20 * logPga + 1.00;
  }
  return Math.max(0.0, Math.min(10.0, mmi));
}

export function pgaToMercalli(pgaGal) {
  const cMmi = pgaToContinuousMmi(pgaGal);
  if (cMmi < 0.5) return 0;
  return Math.min(10, Math.max(1, Math.round(cMmi)));
}

/**
 * Intensidad que un sismo puede causar a cierta distancia del epicentro (el servidor usa el mismo tope): una lectura
 * mayor en una estación es su ruido o una falla, no el sismo
 */
export function maxIntensityAtDistance(mag, distKm) {
  return Math.max(1, Math.round((mag || 3.8) * 1.35 - Math.log10(Math.max(5, distKm)) * 2.2 - 0.2));
}

export function hexToRgba(hex, alpha = 1.0) {
  // Los colores de la magnitud y la profundidad vienen como rgb(r, g, b)
  const rgb = /^rgb\((.+)\)$/.exec(hex || '');
  if (rgb) return `rgba(${rgb[1]}, ${alpha})`;
  if (!hex || !hex.startsWith('#')) return `rgba(255, 38, 38, ${alpha})`;
  const clean = hex.slice(1);
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Desde aquí un sismo es moderado y suena meow.mp3
const MODERATE = { intensity: 4, magnitude: 5 };

// Parpadeo de la X del epicentro de un sismo en curso: 600 ms visible y 400 ms oculta
const isBlinkVisible = (now = performance.now()) => now % 1000 < 600;
// Colores de la X del epicentro, como en los monitores japoneses: roja con orilla oscura y contorno blanco en un
// sismo en curso o crema en uno ya concluido
const EPICENTER_X = { red: '#e6201b', redEdge: '#b3161a', detection: '#ffffff', saved: '#fff1ad', edge: 'rgba(52, 44, 18, 0.6)' };
// Las costas con alerta de tsunami se quedan encendidas el doble (1.2 s) y se apagan lo mismo que la X (0.4 s)
export const TSUNAMI_BLINK = { visibleMs: 1200, hiddenMs: 400 };
export const isTsunamiBlinkVisible = (now = performance.now()) =>
  now % (TSUNAMI_BLINK.visibleMs + TSUNAMI_BLINK.hiddenMs) < TSUNAMI_BLINK.visibleMs;

// Regiones que se nombran en el aviso de intensidad del reporte final
const NARRATION = { intensityRegions: 3 };

/** true si el punto cae dentro de un polígono GeoJSON (se ignoran los huecos) */
function geoContains(geometry, lon, lat) {
  if (!geometry || !Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  return polygons.some((rings) => {
    const ring = rings?.[0] || [];
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  });
}

// Nombres de los estados como se dicen ("Michoacán", no "Michoacán de Ocampo")
const SPOKEN_STATE_NAMES = {
  'Distrito Federal': 'Ciudad de México', México: 'Estado de México', 'Michoacán de Ocampo': 'Michoacán',
  'Veracruz de Ignacio de la Llave': 'Veracruz', 'Coahuila de Zaragoza': 'Coahuila',
};
const shortStateName = (name) => SPOKEN_STATE_NAMES[name] || name || '';

/** Nombre de un país en el idioma del monitor */
function countryName(code, fallback) {
  try {
    return (code && new Intl.DisplayNames([getLocale()], { type: 'region' }).of(code)) || fallback;
  } catch (_) {
    return fallback;
  }
}

// Relleno de la onda S: opacidad en el centro, a media distancia y en el borde. Es completo mientras el círculo mide
// menos de `fullUntil` del alto del mapa, y del centro ya no queda nada en `gone`
const S_WAVE_FILL = { center: 0.36, middle: 0.2, edge: 0.14, fullUntil: 0.25, gone: 0.6 };

// Un epicentro se considera recalculado si se mueve al menos esta distancia (cerca de 1 km)
const EPICENTER_STEP_DEG = 0.01;

// Animación de estimación (antes de confirmarse el sismo), como en el monitor japonés: un destello por segundo
const ESTIMATION = {
  periodMs: 1000,
  onFraction: 0.5, // fracción del ciclo con los círculos encendidos
  dimAlpha: 0.15, // opacidad de los círculos el resto del ciclo
  pSpeedKm: 6.0,
  sSpeedKm: 3.5,
  color: '#ffee00',
  timeoutMs: 60000, // un posible sismo que deja de actualizarse
  eventTimeoutMs: 90000, // un sismo que sigue sin confirmarse pasa al dibujo normal
};

// Sismos que el monitor sigue a la vez (detecciones dobles o triples); cada uno tiene sus ondas y su tarjeta
const MAX_ACTIVE_EVENTS = 3;

// Un movimiento agrupa a las estaciones que se sacuden a la vez en una misma zona
// La onda P del mapa avanza a 6 km/s, pero a distancias regionales viaja a ~8 km/s (Pn): `pnFactor` la alcanza
const MOTION = { windowMs: 60000, linkKm: 300, waveMarginKm: 50, pnFactor: 1.35, candidateSpeedKm: 8 };

// El narrador lee la actualización del SSN de un sismo de las últimas dos horas (las que el servidor compara con el SSN)
const SSN_NARRATION_MAX_AGE_MS = 2 * 3600_000;

const motionDistanceKm = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111;
/**
 * Hasta dónde se acepta que llegó cada onda al registrar las estaciones: lo que se dibuja o, en un sismo real, la
 * distancia sin contar la profundidad, que es mayor. Así una profundidad mal estimada no deja fuera a ninguna estación
 */
const pReachKm = (ev) => Math.max(ev.pRadiusKm || 0, ev.pReachKm || 0);
const sReachKm = (ev) => Math.max(ev.sRadiusKm || 0, ev.sReachKm || 0);
/** true si la onda P de `ev` (un sismo o el posible sismo) ya alcanzó a la estación */
const inMotionWave = (ev, station) => motionDistanceKm(ev, station) <= pReachKm(ev) * MOTION.pnFactor + MOTION.waveMarginKm;

// Pulso de la estación que registra un movimiento, o una intensidad mayor que las anteriores de ese movimiento
const STATION_PULSE = { durationMs: 1200, alpha: 0.6, radiusKm: 65, minHeight: 0.06, maxHeight: 0.2, deferredMaxMs: 120000 }; // límites según el alto del mapa

// Mapa de intensidades de un sismo confirmado: se colorea solo la zona donde se siente, no estados completos
const SHAKE_MAP = {
  minIntensity: 2,
  epicentralKm: 100, // alrededor del epicentro la intensidad sube hasta la máxima estimada del sismo
  stationFalloffKm: 25, // lo que registró una estación se extiende a su alrededor, un grado menos cada 25 km
  cellDeg: 0.025, // tamaño de cada celda del cálculo (~2.8 km)
  maxCells: 520, // celdas por lado como máximo; en sismos muy grandes las celdas crecen
  hexKm: 15, // radio de los hexágonos con los que se colorea
  maxHexes: 12000, // en sismos muy grandes los hexágonos crecen para no pasar de esta cantidad
  opacity: 1, // colores exactos de la leyenda
  refreshMs: 500,
};
const KM_PER_DEG = 111.32;
// Encuadre de un sismo en curso, como los monitores japoneses: al declararse, la cámara se aleja hasta ver toda la
// zona donde se siente (intensidad II), centrada en ella, y solo se vuelve a mover si esa zona cambia
const EVENT_FRAME = {
  minReachKm: 120, // un sismo pequeño no acerca la cámara más de esto
  stationMarginKm: 30, // margen alrededor de las estaciones que ya lo registraron
  maxZoom: 2.6, // siempre más lejos que la vista de la detección: al declararse el sismo la cámara se aleja
  fill: 0.8, // parte del mapa que ocupa la zona
  durationMs: 700,
  refit: 0.12, // se reencuadra si el zoom o el centro cambian más que esto (fracción)
};
// Antes de declararse el sismo la cámara se acerca a la actividad y no brinca de estación en estación: solo se mueve
// si la actividad sale de la parte central del mapa
const AUTO_ZOOM_DETECTION = 3.4;
const AUTO_ZOOM_STEADY = 0.25;
// Un sismo cancelado deja su tarjeta en gris con el aviso "Cancelado" este tiempo, como en los avisos japoneses
const CANCELLED_CARD_MS = 12000;
// El mapa base se guarda en una imagen más grande que la vista: al moverlo se desliza y al cambiar el zoom se estira, sin
// dibujar otra vez miles de líneas en cada cuadro
const MAP_CACHE = {
  margin: 0.25, // lo que sobra de cada lado, como fracción del ancho y del alto
  maxStretch: 1.5, // cuánto se estira o se encoge antes de dibujarse otra vez
  settleMs: 120, // al llevar quieto este tiempo se dibuja nítido
  maxPixelRatio: 2, // en pantallas con más resolución no se nota y la imagen pesaría mucho
};
// Mapa del mundo centrado en América: lo que está al este de 80° E (Asia y Oceanía) se dibuja al oeste, del otro lado
// del Pacífico. El mapa de los demás países (Natural Earth 110m, dominio público) se carga solo al alejarse de América
const WORLD = {
  seamLon: 80,
  bounds: { minLon: -280, maxLon: 80, minLat: -62, maxLat: 82 },
  americas: { minLon: -170, maxLon: -30, minLat: -56, maxLat: 72 }, // lo que ya cubre geography.json
  minZoom: 0.12, // todo el mundo a la vista
  quakeZoom: 1.4, // sismo internacional: el epicentro con la región alrededor
  path: '/desing/map/world.json',
};

/** Mezcla de dos colores hexadecimales, como [r, g, b] */
function mixRgb(hex, base, weight) {
  const channel = (color, i) => parseInt(color.slice(1 + i * 2, 3 + i * 2), 16);
  return [0, 1, 2].map((i) => Math.round(channel(hex, i) * weight + channel(base, i) * (1 - weight)));
}

/** Contorno de una insignia de intensidad: su mismo color, más oscuro, como en los monitores japoneses */
const badgeBorder = (hex) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.76)).join(', ')})`;

/** Color de una intensidad en el mapa: el de la leyenda (sin intensidad, el de I) y el contorno de su insignia */
export function getIntensityTheme(intVal) {
  const level = Number(intVal) > 0 ? Math.max(1, intensityLevel(intVal)) : 1;
  const darkText = level === 2 || level === 5;
  return { bg: INTENSITY_COLORS[level], text: darkText ? '#0f172a' : '#ffffff', border: badgeBorder(INTENSITY_COLORS[level]) };
}

const ZERO_BADGE_THEME = { bg: ZERO_INTENSITY_COLOR, text: '#ffffff', border: badgeBorder(ZERO_INTENSITY_COLOR) };

/**
 * Colores de la insignia de una intensidad en la escala elegida: gris si se escribe 0 (Mercalli por debajo de I;
 * Shindo 0, que es Mercalli I y II), si no, los de la leyenda
 */
export function getBadgeTheme(intVal) {
  return isZeroIntensity(intVal) ? ZERO_BADGE_THEME : getIntensityTheme(intVal);
}

// Escala y gradiente de color de estaciones tipo Kyoshin EEW / JQuake (Item 26)
// Exactamente alineada con la escala MMI (1.0 = I, ..., 10.0 = X+) y con intensityColors
/** Color de cada nivel de intensidad (0 = reposo), como [r, g, b]: los de la leyenda */
export const STATION_COLOR_STOPS = INTENSITY_COLORS.map((hex, val) => ({
  val,
  r: parseInt(hex.slice(1, 3), 16),
  g: parseInt(hex.slice(3, 5), 16),
  b: parseInt(hex.slice(5, 7), 16),
  hex,
}));

export class SeismicMonitorEngine {
  constructor(canvasElement, options = {}) {
    this.canvas = canvasElement;
    this.ctx = canvasElement.getContext("2d", { alpha: false });
    this.options = options;

    // Gestor de Audio JQuake
    this.audioManager = new SeismicAudioManager(() => Boolean(this.state.activeEvent));

    // El historial del servidor es la fuente de verdad; retirar la caché de versiones anteriores.
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('sismosmex_last_saved_event');
      }
    } catch (err) {
      console.warn('[MonitorEngine] No se pudo limpiar la caché del último sismo:', err);
    }

    // Estado del monitor (Máquina de Estados de 5 Fases)
    this.state = {
      mode: "NORMAL", // NORMAL | PRELIMINARY | DECLARED | EVALUATION | CONFIRMED | FINAL_REPORT
      simulationMode: false,
      simTime: 0,
      activeEvent: null,
      activeEvents: [], // Sismos simultáneos en curso (hasta MAX_ACTIVE_EVENTS), del más antiguo al más reciente
      lastSavedEvent: null,
      activeAlert: null,
      alertBoxes: [], // Cajas delimitadoras de alerta (Bounding Boxes) afectadas
      maxPga: 0.000,
      highestIntensity: 0,
      realtimeMaxInt: 0,
      realtimeMaxPga: 0,
      topRegions: [],
    };

    // Región de encuadre cartográfico activo ('mexico' | 'japan')
    this.activeMapRegion = 'mexico';
    // Umbral de intensidad y aceleración para sectorización de alertas
    this.sectorAlertThreshold = { minInt: 3, minPga: 1.5 };

    // Cámara interactiva (Pan & Zoom con FlyTo suave)
    this.panX = 0;
    this.panY = 0;
    this.zoom = this.getDefaultZoom();
    this.isDragging = false;
    this.lastMouseX = 0;
    this.lastMouseY = 0;
    this.pinchDist = null;

    // Animación de cámara suave (FlyTo)
    this.cameraAnim = null;

    // Ignorar las estaciones que se sacuden sin un sismo detectado (se elige en Ajustes)
    this.ignoreLoneShaking = getIgnoreLoneShakingEnabled();

    // Zoom automático que sigue la actividad sísmica (se activa/desactiva en Ajustes)
    this.autoZoom = {
      lastCheck: 0,
      lastRetarget: 0,
      lastCandidateAt: 0,
      targetCode: null,
      engaged: false,
      userPausedUntil: 0,
    };

    // Epicentro tentativo de un posible sismo aún no declarado (lo estima el servidor)
    this.candidateEstimate = null;

    // Alertas oficiales de tsunami: las costas afectadas se colorean según la altura esperada
    this.tsunamiAlerts = [];
    this.tsunamiCoasts = [];

    // Mapa de intensidades de los sismos confirmados (malla geográfica) y su imagen para dibujarlo
    this.shakeMap = null;
    this.shakeHexes = null;
    this.shakeMapKey = '';
    this.lastShakeMapUpdate = -Infinity;

    // Red de estaciones sísmicas y acelerográficas
    this.stations = [];
    this.selectedStation = null;
    this.onStationSelect = options.onStationSelect || (() => {});

    // Control de reproducción única de audio meow.mp3 para sismos que superen la intensidad MODERADA
    this.playedModerateMeowEvents = new Set();

    // Pulsos de las estaciones que registran un movimiento (uno por cada intensidad nueva del movimiento)
    this.stationPulses = [];
    this.resetStationMotions();
    this.latchedAbnormalStations = new Map(); // Item 17: estación -> timestampHasta (histeresis)
    this.stationActivityTimes = new Map(); // stKey -> timestamp cuando comenzó la aceleración continua (>= 0.70 gal)
    this.stationActivityCooldownUntil = new Map(); // stKey -> cooldown de salida: mantiene la estación visible mínimo 3-5 segundos tras caer de 0.70 gal
    this.stationUIMutedUntil = new Map(); // stKey -> timestamp hasta el cual se ignora en la UI (1 minuto)

    // Paleta de colores oficial de Intensidad Mercalli Modificada (MMI)
    this.intensityColors = [
      "#001ee0", // 0: Normal / Reposo (Azul profundo vibrante)
      "#007aff", // I: Azul eléctrico (Muy leve)
      "#00d4ba", // II: Cian / Turquesa (Débil)
      "#059669", // III: Verde esmeralda (Leve)
      "#f97316", // IV: Naranja brillante (Moderado)
      "#ffd200", // V: Amarillo cálido (Poco fuerte)
      "#ea580c", // VI: Naranja rojizo fuerte (Fuerte)
      "#ff2626", // VII: Rojo brillante (Muy fuerte)
      "#be0f0f", // VIII: Rojo oscuro (Destructivo)
      "#880e4f", // IX: Carmesí violento
      "#a855f7", // X+: Púrpura / Violeta (Extremo)
    ];

    this.onStateChange = options.onStateChange || (() => {});
    this.animationFrameId = null;
    this.lastFrameTime = performance.now();

    // Mapa base (mar, tierra y límites) y mapas aparte en formato GeoJSON
    this.baseMaps = new Map();
    this.maps = { japan: null, world: null, boxes: null };

    // Imagen del mapa base (MAP_CACHE), la vista con la que se dibujó y la del cuadro anterior
    this.mapCacheCanvas = document.createElement("canvas");
    this.mapCacheView = null;
    this.lastMapView = null;
    this.mapMovedAt = 0;
    this.mapCacheDirty = true;

    // Cargar mapas y estaciones
    this.chooseBaseMap();
    this.loadMap('boxes', '/desing/map/box.json');
    this.loadStations();
    window.addEventListener(DISPLAY_SETTINGS_EVENT, ({ detail }) => {
      if (detail?.classicMap !== undefined) this.chooseBaseMap();
      if (detail?.ignoreLoneShaking !== undefined) this.ignoreLoneShaking = detail.ignoreLoneShaking;
    });

    this.initResizeObserver();
    this.initInteractions();
    this.startLoop();

    // Sincronizar inmediatamente la UI con el último evento guardado (desde localStorage o predeterminado)
    setTimeout(() => {
      this.onStateChange(this.getStateSnapshot());
    }, 0);
  }

  async loadStations() {
    if (this.stationsLoaded) return;

    const stationPaths = [
      '/stations.json',
      './stations.json',
      '/desing/stations.json',
      './desing/stations.json',
      '/public/stations.json',
    ];

    for (const p of stationPaths) {
      try {
        const res = await fetch(p);
        if (res.ok) {
          const rawStations = await res.json();
          if (Array.isArray(rawStations) && rawStations.length > 0) {
            this.stationsLoaded = true;
            const existingMap = new Map(this.stations.map((s) => [(s.code || '').trim().toUpperCase(), s]));
            rawStations.forEach((st) => {
              const codeUpper = (st.code || '').trim().toUpperCase();
              const fullUpper = (st.fullCode || '').trim().toUpperCase();
              // Descartar estaciones expresamente excluidas (Isla Socorro H06E, SV.TECD, Quepos y Upala) o inactivas
              if (['H06E', 'TECD', 'QUEP', 'UPAL'].includes(codeUpper) || ['IG.H06E', 'SV.TECD', 'TC.QUEP', 'TC.UPAL'].includes(fullUpper) || st.work === false) {
                return;
              }
              if (existingMap.has(codeUpper)) {
                const curr = existingMap.get(codeUpper);
                curr.network = st.network || curr.network;
                curr.site = st.site || curr.site;
                curr.lat = Number(st.lat) || curr.lat;
                curr.lon = Number(st.lon) || curr.lon;
              } else {
                this.stations.push({
                  network: st.network || 'IG',
                  networkName: st.networkName || (st.network === 'GI' ? 'INSIVUMEH (Guatemala)' : st.network === 'HN' ? t('net.honduras') : `${t('net.nationalSsn')} (SSN - UNAM)`),
                  code: st.code,
                  fullCode: st.fullCode || `${st.network || 'IG'}.${st.code}`,
                  site: st.site || st.name || st.code,
                  name: st.site ? `${st.site}${st.state ? `, ${st.state}` : ''}` : (st.name || st.code),
                  state: st.state || '',
                  lat: Number(st.lat),
                  lon: Number(st.lon),
                  alt: Number(st.alt || 0),
                  channelCount: st.channelCount || (st.channels ? st.channels.length : 0),
                  channels: st.channels || [],
                  primaryChannel: st.primaryChannel || 'BHZ',
                  work: st.work !== false,
                  pga: 0.0,
                  amp: 0.0,
                  int: 0,
                  staltaTriggered: false,
                  swaveHitTime: 0,
                  currR: 0,
                  currG: 30,
                  currB: 224,
                  currVal: 0.0,
                  displayColor: 'rgb(0, 30, 224)',
                });
              }
            });
            this.onStateChange(this.getStateSnapshot());
            break;
          }
        }
      } catch (err) {
        console.warn('Intento de carga de estaciones falló para:', p, err);
      }
    }
  }

  /** Usa el mapa que se eligió en Ajustes: el normal o el clásico. Cada uno se descarga la primera vez que se ve */
  chooseBaseMap() {
    const Layers = getClassicMapEnabled() ? ClassicMap : MapLayers;
    if (!this.baseMaps.has(Layers)) {
      const layers = new Layers(() => this.updateTsunamiCoasts());
      this.baseMaps.set(Layers, layers);
      layers.load();
    }
    this.mapLayers = this.baseMaps.get(Layers);
    this.updateTsunamiCoasts();
  }

  /** Descarga una sola vez un mapa aparte */
  loadMap(key, path, prepare = (map) => map) {
    this.mapDownloads ??= new Map();
    if (this.maps[key] || this.mapDownloads.has(key)) return;
    this.mapDownloads.set(key, fetch(path)
      .then((res) => (res.ok ? res.json() : null))
      .then((map) => {
        if (!map?.features && !map?.geometries) return; // el de Japón es una GeometryCollection
        this.maps[key] = prepare(map);
        this.mapCacheDirty = true;
      })
      .catch(() => {})
      .finally(() => this.mapDownloads.delete(key)));
  }

  /**
   * Conversión de Coordenadas Geográficas (Lon, Lat) a Coordenadas de Canvas
   * Soporta proyección calibrada para México / Centroamérica y Japón (Tohoku/Kanto)
   */
  geoToCanvas(lon, lat, w, h, rawLon = false) {
    const isJapan = this.activeMapRegion === 'japan';
    // En el mapa de América y el mundo, Asia y Oceanía quedan al oeste, del otro lado del Pacífico
    if (!isJapan && !rawLon && lon > WORLD.seamLon) lon -= 360;
    const minLon = isJapan ? 128.0 : -118.5;
    const maxLon = isJapan ? 146.5 : -82.0;
    const minLat = isJapan ? 30.0 : 12.5;
    const maxLat = isJapan ? 45.8 : 33.0;

    const refLon = (minLon + maxLon) / 2;
    const refLat = (minLat + maxLat) / 2;

    const cosFactor = Math.cos((refLat * Math.PI) / 180);

    const spanLon = (maxLon - minLon);
    const spanLat = (maxLat - minLat);

    const scaleX = (w * 0.92) / (spanLon * cosFactor);
    const scaleY = (h * 0.92) / spanLat;
    const baseScale = Math.min(scaleX, scaleY);

    const cx = w / 2;
    const cy = h / 2;

    const dx = (lon - refLon) * cosFactor * baseScale;
    const dy = -(lat - refLat) * baseScale;

    const screenX = cx + (dx * this.zoom) + this.panX;
    const screenY = cy + (dy * this.zoom) + this.panY;

    return { x: screenX, y: screenY };
  }

  clampPan() {
    const isJapan = this.activeMapRegion === 'japan';
    const minLon = isJapan ? 128.0 : -118.5;
    const maxLon = isJapan ? 146.5 : -82.0;
    const minLat = isJapan ? 30.0 : 12.5;
    const maxLat = isJapan ? 45.8 : 33.0;

    const refLon = (minLon + maxLon) / 2;
    const refLat = (minLat + maxLat) / 2;

    const cosFactor = Math.cos((refLat * Math.PI) / 180);
    const spanLon = (maxLon - minLon);
    const spanLat = (maxLat - minLat);

    const scaleX = (this.width * 0.92) / (spanLon * cosFactor);
    const scaleY = (this.height * 0.92) / spanLat;
    const baseScale = Math.min(scaleX, scaleY);

    const cx = this.width / 2;
    const cy = this.height / 2;

    // El mapa se queda en México (y el de Japón en Japón); solo con un sismo de otro país se navega por todo el mundo.
    // Mientras la cámara vuela no se limita, para que regrese del otro lado del mundo sin brincos
    const world = !isJapan && (this.isInternationalView() || Boolean(this.cameraAnim));
    const boundMinLon = isJapan ? 124.0 : (world ? WORLD.bounds.minLon : -118.5);
    const boundMaxLon = isJapan ? 150.0 : (world ? WORLD.bounds.maxLon : -84.0);
    const boundMinLat = isJapan ? 24.0 : (world ? WORLD.bounds.minLat : 12.5);
    const boundMaxLat = isJapan ? 48.0 : (world ? WORLD.bounds.maxLat : 33.0);

    const maxPanX = -(boundMinLon - refLon) * cosFactor * baseScale * this.zoom + (cx * 0.85);
    const minPanX = -(boundMaxLon - refLon) * cosFactor * baseScale * this.zoom - (cx * 0.85);

    const maxPanY = (boundMaxLat - refLat) * baseScale * this.zoom + (cy * 0.85);
    const minPanY = (boundMinLat - refLat) * baseScale * this.zoom - (cy * 0.85);

    if (minPanX > maxPanX) {
      this.panX = 0;
    } else {
      this.panX = Math.max(minPanX, Math.min(maxPanX, this.panX));
    }

    if (minPanY > maxPanY) {
      this.panY = 0;
    } else {
      this.panY = Math.max(minPanY, Math.min(maxPanY, this.panY));
    }
  }

  zoomAt(factor, anchorX, anchorY) {
    const isInterEvent = Boolean(
      this.state.lastSavedEvent &&
      (this.state.lastSavedEvent.isInter ||
       this.state.lastSavedEvent.category === 'inter' ||
       (this.state.lastSavedEvent.source && (this.state.lastSavedEvent.source.toLowerCase().includes('inter') || this.state.lastSavedEvent.source.toLowerCase().includes('usgs'))))
    );
    // Zoom máximo 4x para eventos nacionales/regionales y 10x para sismos internacionales
    const maxZoomLimit = isInterEvent ? 10.0 : 4.0;
    const oldZoom = this.zoom;
    // Con un sismo de otro país se puede alejar hasta ver todo el mundo; si no, la vista llega hasta México
    const minZoom = this.activeMapRegion !== 'japan' && this.isInternationalView() ? WORLD.minZoom : 0.95;
    const newZoom = Math.max(minZoom, Math.min(maxZoomLimit, oldZoom * factor));
    if (newZoom === oldZoom) return;

    const cx = this.width / 2;
    const cy = this.height / 2;

    const ax = anchorX !== undefined ? anchorX : cx;
    const ay = anchorY !== undefined ? anchorY : cy;

    const dx = ax - cx - this.panX;
    const dy = ay - cy - this.panY;

    this.panX -= dx * (newZoom / oldZoom - 1);
    this.panY -= dy * (newZoom / oldZoom - 1);
    this.zoom = newZoom;
    this.clampPan();
  }

  zoomIn() {
    this.zoomAt(1.25, this.width / 2, this.height / 2);
  }

  zoomOut() {
    this.zoomAt(0.8, this.width / 2, this.height / 2);
  }

  getDefaultZoom() {
    return window.matchMedia(PHONE_QUERY).matches ? 1.3 : 1.0;
  }

  recenter() {
    this.zoom = this.getDefaultZoom();
    this.panX = 0;
    this.panY = 0;
    this.clampPan();
  }

  focusOnCoordinates(lat, lon, targetZoom = 1.4) {
    this.smoothFlyTo(lat, lon, targetZoom, 1100);
  }

  /**
   * true si el mapa muestra un sismo de otro país (fuera de los países con estaciones) y ningún sismo en curso aquí:
   * solo entonces se ve el mapa del mundo y se puede navegar por él
   */
  isInternationalView() {
    const ev = this.state?.lastSavedEvent;
    if (!ev || (this.state.activeEvents || []).length > 0) return false;
    return Boolean(ev.isInter || ev.category === 'inter' || /inter|usgs/i.test(ev.source || ''));
  }

  /** Un sismo de otro país en el mapa del mundo: la cámara va a su epicentro sin cambiar al mapa de Japón */
  focusInternational(lat, lon, targetZoom = WORLD.quakeZoom) {
    this.loadWorldMap();
    this.smoothFlyTo(lat, lon, targetZoom, 1400, { world: true });
  }

  /**
   * Animación de cámara tipo flyTo para encuadrar el epicentro suavemente (60 FPS). Con `world` se queda en el mapa
   * de América y el mundo aunque el punto esté en Asia
   */
  smoothFlyTo(targetLat, targetLon, targetZoom = 1.4, durationMs = 1100, { world = false } = {}) {
    if (world) {
      if (this.activeMapRegion === 'japan') {
        this.activeMapRegion = 'mexico';
        this.mapCacheDirty = true;
      }
      if (targetLon > WORLD.seamLon) targetLon -= 360;
    } else if (targetLon > 50 && this.activeMapRegion !== 'japan') {
      this.activeMapRegion = 'japan';
      this.mapCacheDirty = true;
    } else if (targetLon <= 50 && this.activeMapRegion === 'japan') {
      this.activeMapRegion = 'mexico';
      this.mapCacheDirty = true;
    }

    const isJapan = this.activeMapRegion === 'japan';
    const minLon = isJapan ? 128.0 : -118.5;
    const maxLon = isJapan ? 146.5 : -82.0;
    const minLat = isJapan ? 30.0 : 12.5;
    const maxLat = isJapan ? 45.8 : 33.0;
    const refLon = (minLon + maxLon) / 2;
    const refLat = (minLat + maxLat) / 2;
    const cosFactor = Math.cos((refLat * Math.PI) / 180);
    const spanLon = (maxLon - minLon);
    const spanLat = (maxLat - minLat);
    const scaleX = (this.width * 0.92) / (spanLon * cosFactor);
    const scaleY = (this.height * 0.92) / spanLat;
    const baseScale = Math.min(scaleX, scaleY);

    const dx = (targetLon - refLon) * cosFactor * baseScale;
    const dy = -(targetLat - refLat) * baseScale;

    const targetPanX = -dx * targetZoom;
    const targetPanY = -dy * targetZoom;

    const startPanX = this.panX;
    const startPanY = this.panY;
    const startZoom = this.zoom;
    const startTime = performance.now();

    this.cameraAnim = {
      startPanX,
      startPanY,
      startZoom,
      targetPanX,
      targetPanY,
      targetZoom,
      startTime,
      durationMs,
    };
  }

  /** Centro y escala base de la proyección (zoom 1) del mapa de México o del de Japón */
  mapProjection(isJapan) {
    const minLon = isJapan ? 128.0 : -118.5;
    const maxLon = isJapan ? 146.5 : -82.0;
    const minLat = isJapan ? 30.0 : 12.5;
    const maxLat = isJapan ? 45.8 : 33.0;
    const refLat = (minLat + maxLat) / 2;
    const cosFactor = Math.cos((refLat * Math.PI) / 180);
    const baseScale = Math.min((this.width * 0.92) / ((maxLon - minLon) * cosFactor), (this.height * 0.92) / (maxLat - minLat));
    return { refLon: (minLon + maxLon) / 2, refLat, cosFactor, baseScale };
  }

  /** Carga una sola vez el mapa de los países fuera de América */
  loadWorldMap() {
    this.loadMap('world', WORLD.path, SeismicMonitorEngine.continuousRings);
  }

  /**
   * Los países que cruzan la línea de cambio de fecha (Fiyi, el extremo de Rusia) traen anillos que saltan de 180° a
   * -180°: dibujados así, cruzan todo el mapa con una franja. Cada anillo se vuelve continuo (puede pasar de 180°)
   */
  static continuousRings(world) {
    const unwrap = (ring) => {
      let shift = 0;
      return ring.map(([lon, lat], i) => {
        if (i > 0) {
          const step = lon - ring[i - 1][0];
          if (step > 180) shift -= 360;
          else if (step < -180) shift += 360;
        }
        return [lon + shift, lat];
      });
    };
    for (const feature of world.features || []) {
      const geom = feature.geometry;
      const polygons = geom?.type === 'Polygon' ? [geom.coordinates] : geom?.type === 'MultiPolygon' ? geom.coordinates : [];
      for (const rings of polygons) {
        for (let i = 0; i < rings.length; i++) rings[i] = unwrap(rings[i]);
      }
    }
    return world;
  }

  /**
   * Vista del mapa para dibujarlo (map-layers.js): posición de 0° N 0° E en el lienzo, píxeles por grado y límites, en
   * píxeles y en grados. `marginX` y `marginY` la agrandan por cada lado
   */
  mapView(w, h, marginX = 0, marginY = 0) {
    const { refLon, refLat, cosFactor: cos, baseScale } = this.mapProjection(this.activeMapRegion === 'japan');
    const scale = baseScale * this.zoom;
    const x = w / 2 + this.panX - refLon * cos * scale;
    const y = h / 2 + this.panY + refLat * scale;
    const [left, top, right, bottom] = [-marginX, -marginY, w + marginX, h + marginY];
    return {
      x, y, scale, cos, left, top, right, bottom,
      west: (left - x) / (scale * cos), east: (right - x) / (scale * cos), north: (y - top) / scale, south: (y - bottom) / scale,
    };
  }

  /** true si la vista sale de lo que cubre el mapa de América: hace falta el mapa del mundo */
  showsBeyondAmericas({ west, east, north, south }) {
    const { americas } = WORLD;
    return west < americas.minLon || east > americas.maxLon || north > americas.maxLat || south < americas.minLat;
  }

  /**
   * Países fuera de América, debajo de los mapas de América. Cada uno se dibuja también una vuelta al oeste: así Asia
   * y Oceanía se ven del otro lado del Pacífico sin cortes en la línea donde se unen
   */
  renderWorldLayer(ctx, w, h) {
    for (const offset of [0, -360]) {
      for (const feature of this.maps.world.features) {
        const geom = feature.geometry;
        const polygons = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
        for (const rings of polygons) {
          for (const ring of rings) {
            ctx.beginPath();
            ring.forEach(([lon, lat], i) => {
              const { x, y } = this.geoToCanvas(lon + offset, lat, w, h, true);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            });
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
        }
      }
    }
  }

  /** Hasta dónde se siente un sismo (intensidad II), en km. `boost` sube la intensidad cerca del epicentro */
  static feltReachKm(mag, depthKm, boost = 0) {
    const visible = SHAKE_MAP.minIntensity - 0.5; // desde aquí se redondea a la mínima que se colorea
    let reachKm = 0;
    while (reachKm < 2500 && SeismicMonitorEngine.expectedIntensityValue(mag, depthKm, reachKm) + boost * Math.exp(-((reachKm / SHAKE_MAP.epicentralKm) ** 2)) >= visible) reachKm += 10;
    return reachKm;
  }

  /**
   * Centro y zoom que encuadran los sismos en curso: la zona donde se siente cada uno y las estaciones que ya lo
   * registraron. Nulo si no hay sismo en curso
   */
  eventFrame() {
    const events = (this.state.activeEvents || []).filter((ev) => Number.isFinite(ev.lat) && Number.isFinite(ev.lon) && Number.isFinite(ev.mag));
    if (events.length === 0 || !(this.width > 0 && this.height > 0)) return null;
    let west = Infinity; let east = -Infinity; let south = Infinity; let north = -Infinity;
    const include = (lat, lon, km) => {
      const dLat = km / KM_PER_DEG;
      const dLon = km / (KM_PER_DEG * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      west = Math.min(west, lon - dLon); east = Math.max(east, lon + dLon);
      south = Math.min(south, lat - dLat); north = Math.max(north, lat + dLat);
    };
    for (const ev of events) {
      const depth = ev.depth ?? 10;
      const boost = Math.max(0, eventMaxIntensity(ev) - SeismicMonitorEngine.expectedIntensityValue(ev.mag, depth, 0));
      include(ev.lat, ev.lon, Math.max(EVENT_FRAME.minReachKm, SeismicMonitorEngine.feltReachKm(ev.mag, depth, boost)));
      for (const rec of Object.values(ev.recordedStations || {})) {
        if (Number.isFinite(rec.lat) && Number.isFinite(rec.lon) && Number(rec.int) >= SHAKE_MAP.minIntensity) include(rec.lat, rec.lon, EVENT_FRAME.stationMarginKm);
      }
    }
    // Los hexágonos ya coloreados, que también cubren el Valle de México y lo que registraron las estaciones
    for (const hex of this.shakeHexes?.hexes || []) include(hex.lat, hex.lon, SHAKE_MAP.hexKm);
    const lat = (south + north) / 2;
    const lon = (west + east) / 2;
    const { cosFactor, baseScale } = this.mapProjection(lon > 50);
    const fitZoom = Math.min(
      (this.width * EVENT_FRAME.fill) / ((east - west) * cosFactor * baseScale),
      (this.height * EVENT_FRAME.fill) / ((north - south) * baseScale),
    );
    return { lat, lon, zoom: Math.max(this.getDefaultZoom(), Math.min(EVENT_FRAME.maxZoom, fitZoom)) };
  }

  /** true si el encuadre nuevo se ve distinto del anterior: otro zoom o el centro movido */
  eventFrameChanged(previous, next) {
    if (!previous) return true;
    if (Math.abs(Math.log(next.zoom / previous.zoom)) > EVENT_FRAME.refit) return true;
    const { cosFactor, baseScale } = this.mapProjection(next.lon > 50);
    const movedPx = Math.hypot((next.lon - previous.lon) * cosFactor, next.lat - previous.lat) * baseScale * next.zoom;
    return movedPx > EVENT_FRAME.refit * Math.min(this.width, this.height);
  }

  /**
   * Aleja o acerca la cámara, con una animación corta, hasta ver toda la zona donde se sienten los sismos en curso.
   * Con `onlyIfChanged` no se mueve si el encuadre se ve igual. Devuelve false si no hay sismo que encuadrar
   */
  frameActiveEvents({ onlyIfChanged = false } = {}) {
    const frame = this.eventFrame();
    if (!frame) return false;
    const az = this.autoZoom;
    if (onlyIfChanged && az && !this.eventFrameChanged(az.eventFrame, frame)) return true;
    this.smoothFlyTo(frame.lat, frame.lon, frame.zoom, EVENT_FRAME.durationMs);
    if (this.cameraAnim) this.cameraAnim.source = 'event';
    if (az) {
      az.eventFrame = frame;
      // Con el zoom automático, al terminar el sismo la cámara regresa a la vista general
      if (getAutoZoomEnabled()) az.engaged = true;
    }
    return true;
  }

  /** true si el punto ya se ve en la parte central del mapa con el zoom indicado: la cámara no necesita moverse */
  isSteadyOn(lat, lon, zoom) {
    if (this.cameraAnim || Math.abs(this.zoom - zoom) > 0.2) return false;
    const { x, y } = this.geoToCanvas(lon, lat, this.width, this.height);
    return Math.abs(x - this.width / 2) < this.width * AUTO_ZOOM_STEADY && Math.abs(y - this.height / 2) < this.height * AUTO_ZOOM_STEADY;
  }

  findStationAt(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const hitRadius = Math.max(14, 10 * Math.pow(this.zoom, 0.25));

    for (let i = this.stations.length - 1; i >= 0; i--) {
      const st = this.stations[i];
      if (!st.packetCount || st.packetCount <= 0 || st.status === 'Sin datos') continue;

      const pt = this.geoToCanvas(st.lon, st.lat, this.width, this.height);
      const dist = Math.hypot(pt.x - mx, pt.y - my);
      if (dist <= hitRadius) {
        return st;
      }
    }
    return null;
  }

  initInteractions() {
    this.canvas.style.cursor = "grab";
    this.canvas.style.touchAction = "none";
    let clickStartX = 0;
    let clickStartY = 0;
    let hasDragged = false;

    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      hasDragged = false;
      clickStartX = e.clientX;
      clickStartY = e.clientY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.canvas.style.cursor = "grabbing";
      this.cameraAnim = null; // Interrumpir flyTo si el usuario arrastra
      this.markUserCameraInteraction();
    });

    window.addEventListener("mousemove", (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      if (Math.hypot(e.clientX - clickStartX, e.clientY - clickStartY) > 5) {
        hasDragged = true;
      }
      this.panX += dx;
      this.panY += dy;
      this.clampPan();
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });

    window.addEventListener("mouseup", (e) => {
      if (this.isDragging) {
        this.isDragging = false;
        this.canvas.style.cursor = "grab";

        if (!hasDragged && e.target === this.canvas) {
          const clickedStation = this.findStationAt(e.clientX, e.clientY);
          if (clickedStation) {
            this.selectedStation = clickedStation;
            this.onStationSelect(clickedStation);
          }
        }
      }
    });

    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.cameraAnim = null;
      this.markUserCameraInteraction();
      const rect = this.canvas.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      this.zoomAt(factor, cursorX, cursorY);
    }, { passive: false });

    this.canvas.addEventListener("touchstart", (e) => {
      this.cameraAnim = null;
      this.markUserCameraInteraction();
      if (e.touches.length === 1) {
        this.isDragging = true;
        this.lastMouseX = e.touches[0].clientX;
        this.lastMouseY = e.touches[0].clientY;
      } else if (e.touches.length === 2) {
        this.isDragging = false;
        this.pinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
      }
    }, { passive: true });

    this.canvas.addEventListener("touchmove", (e) => {
      if (e.touches.length === 1 && this.isDragging) {
        e.preventDefault();
        const dx = e.touches[0].clientX - this.lastMouseX;
        const dy = e.touches[0].clientY - this.lastMouseY;
        this.panX += dx;
        this.panY += dy;
        this.clampPan();
        this.lastMouseX = e.touches[0].clientX;
        this.lastMouseY = e.touches[0].clientY;
      } else if (e.touches.length === 2 && this.pinchDist) {
        e.preventDefault();
        const newDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const factor = newDist / this.pinchDist;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const rect = this.canvas.getBoundingClientRect();
        this.zoomAt(factor, midX - rect.left, midY - rect.top);
        this.pinchDist = newDist;
      }
    }, { passive: false });

    this.canvas.addEventListener("touchend", () => {
      this.isDragging = false;
      this.pinchDist = null;
    }, { passive: true });
  }

  initResizeObserver() {
    this.resize = () => {
      const rect = this.canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.canvas.width = rect.width * dpr;
      this.canvas.height = rect.height * dpr;
      this.ctx.scale(dpr, dpr);
      this.width = rect.width;
      this.height = rect.height;
      this.clampPan();
      this.mapCacheDirty = true;
    };
    this.resize();
    window.addEventListener("resize", this.resize);
  }

  // =========================================================================
  // MÁQUINA DE ESTADOS Y CONTROL SÍSMICO (ESTILO JQUAKE)
  // =========================================================================

  // Localidades de referencia para nombrar lugares (las mismas del servidor: place-names.js)
  static REFERENCE_CITIES = REFERENCE_PLACES;

  /**
   * Helper canónico unificado para identificar estaciones de la red Raspberry Shake (Item 32)
   */
  static isRaspberryShake(s) {
    if (!s) return false;
    const net = (s.network || '').trim().toUpperCase();
    if (net === 'AM') return true;
    const fullCode = (s.fullCode || '').trim().toUpperCase();
    if (fullCode.startsWith('AM.')) return true;
    const code = (s.code || s.station || '').trim().toUpperCase();
    if (code.startsWith('AM.') || (code.startsWith('R') && code.length === 5)) return true;
    const netName = (s.networkName || '').toLowerCase();
    if (netName.includes('raspberry') || netName.includes('shake')) return true;
    const server = (s.serverSource || '').toLowerCase();
    if (server.includes('am') || server.includes('raspberry')) return true;
    return false;
  }

  /**
   * Helper para identificar estaciones de la red mexicana (SSN / Instituto de Geofísica IG / MX)
   */
  static isMexicanIG(s) {
    if (!s) return false;
    const net = (s.network || '').trim().toUpperCase();
    if (net === 'IG' || net === 'MX') return true;
    const fullCode = (s.fullCode || '').trim().toUpperCase();
    if (fullCode.startsWith('IG.') || fullCode.startsWith('MX.')) return true;
    return false;
  }

  /**
   * Helper para identificar estaciones de El Salvador (Red MARN / SNET / red SV)
   */
  static isElSalvador(s) {
    if (!s) return false;
    const net = (s.network || '').trim().toUpperCase();
    if (net === 'SV') return true;
    const fullCode = (s.fullCode || '').trim().toUpperCase();
    if (fullCode.startsWith('SV.')) return true;
    const code = (s.code || s.station || '').trim().toUpperCase();
    const SV_CODES = new Set([
      'AERO', 'ALJI', 'APOP', 'ARCE', 'CALU', 'CEDA', 'CEVE', 'CNCH', 'CNRM',
      'COEB', 'COEG', 'COMAC', 'COTO', 'CPR', 'ELCAR', 'FAGO', 'FAME', 'IGN',
      'INTP', 'JAYA', 'JICA', 'JUCU', 'LCNA', 'LCND', 'LLGN', 'LOLO', 'LOMA',
      'MAGT', 'MTO3', 'NUBE', 'NUGRA', 'P5NO', 'PACA', 'PAIS', 'PANC', 'PASA1',
      'PAVA', 'PIC2', 'PMON', 'PQSS', 'QUEZ', 'RANC', 'SANTO', 'SAROG', 'SBLS',
      'SCLA', 'SEM', 'SENPD', 'SENSU', 'SJTE', 'SLOR', 'SNET', 'SNJE', 'TECO',
      'TEJUT', 'TESAK', 'UDBS', 'UEES', 'UESS', 'UESV', 'UNIC', 'UNICI', 'UTEC',
      'VSM2', 'ACABA'
    ]);
    if (SV_CODES.has(code)) return true;
    const state = (s.state || s.stateName || '').toLowerCase();
    if (state.includes('salvador') || state.includes('sv')) return true;
    const site = (s.site || '').toLowerCase();
    if (site.includes('salvador') || site.includes('snet') || site.includes('marn')) return true;
    return false;
  }

  static isCostaRica(s) {
    if (!s) return false;
    const net = (s.network || '').trim().toUpperCase();
    if (net === 'TC' || net === 'OV') return true;
    const fullCode = (s.fullCode || '').trim().toUpperCase();
    if (fullCode.startsWith('TC.') || fullCode.startsWith('OV.')) return true;
    return (s.networkName || '').toLowerCase().includes('costa rica');
  }

  // Solo la confirmación explícita del servidor cuenta; la confirmación automática del front-end no
  static isServerConfirmedPayload(d) {
    return Boolean(d) && (d.status === 'CONFIRMED' || d.confirmed === true);
  }

  /**
   * Filtro del zoom automático: con sismo activo solo sigue estaciones donde ya llegó la onda.
   * Costa Rica solo se sigue si la onda pertenece a un sismo confirmado por el servidor.
   */
  static isAutoZoomAllowed(st, activeEvents) {
    const events = activeEvents || [];
    const keys = [st.code, st.fullCode]
      .map((k) => (k || '').trim().toUpperCase())
      .filter(Boolean);
    const hasWave = (ev) => keys.some((k) => Boolean(ev.recordedStations?.[k]));
    if (SeismicMonitorEngine.isCostaRica(st)) {
      return events.some((ev) => ev.serverConfirmed === true && hasWave(ev));
    }
    if (events.length === 0) return true;
    return events.some(hasWave);
  }

  /**
   * Algoritmo de detección sísmica con comparación combinada de PGA y STA/LTA.
   * - Red IG de México: Calibrada con mayor sensibilidad para detectar frentes de onda reales (>= 0.06 gal, ratio >= 3.0).
   * - Red SV de El Salvador: Filtro contra ruidos y artefactos de SeedLink en actividad normal (>= 0.12 gal con ratio STA/LTA congruente).
   * - Redes institucionales estándar: Filtro basal >= 0.09 gal.
   * - Red AM (Raspberry Shake): Filtro de ruido basal >= 0.30 gal y ratio >= 6.0.
   */
  static isSeismicMotion(pga, staLtaRatio, triggered = false, isAm = false, isIG = false, isSV = false) {
    const numPga = Number(pga || 0);
    const numRatio = Number(staLtaRatio || 1.0);
    const isTrig = Boolean(triggered);

    // 1. Red de México (IG / SSN / MX): Mayor sensibilidad calibrada para sismómetros profesionales
    if (isIG) {
      const noiseFloorIG = 0.028; // gal (alta sensibilidad profesional para captar fases P emergentes)
      if (numPga < noiseFloorIG) return false;
      if (numPga >= 0.25) return true; // Movimiento evidente
      if (numPga >= 0.08 && numRatio >= 2.0) return true; // Fuerte/moderado
      if (numPga >= 0.030 && (numRatio >= 2.1 || (isTrig && numRatio >= 1.7))) return true; // Detección sensible onda P
      if (isTrig && numRatio >= 1.9) return true;
      return false;
    }

    // 1.8 Red de El Salvador (SV / MARN / SNET):
    // Filtro estricto contra ruidos y artefactos de SeedLink cuando la actividad es normal
    if (isSV) {
      const noiseFloorSV = 0.12; // gal
      if (numPga < noiseFloorSV) return false;
      // NUNCA admitir una sacudida sin congruencia STA/LTA (evita disparos de mm_9_10 por picos de telemetría aislados)
      if (numPga >= 1.50 && numRatio >= 2.5) return true;
      if (numPga >= 0.50 && numRatio >= 2.8) return true;
      if (numPga >= 0.20 && (numRatio >= 3.6 || (isTrig && numRatio >= 3.0))) return true;
      if (numPga >= 0.12 && isTrig && numRatio >= 4.2) return true;
      return false;
    }

    // 2. Filtro estricto de ruido basal
    // El ruido ambiental urbano/costero típico oscila entre 0.02 y 0.08 gal
    const noiseFloor = isAm ? 0.30 : 0.09;
    if (numPga < noiseFloor) {
      return false; // Descartado como ruido basal
    }

    // 3. Red ciudadana AM (Raspberry Shake): sensores uniaxiales o superficiales con alto ruido antropogénico
    if (isAm) {
      // Sensibilidad STA/LTA reducida: exigir ratio >= 6.0 con PGA >= 0.35, o ratio >= 5.0 con PGA >= 0.60
      if (isTrig && numRatio >= 6.0 && numPga >= 0.35) return true;
      if (numRatio >= 5.0 && numPga >= 0.60) return true;
      if (numPga >= 1.80) return true; // Sacudida muy fuerte inequívoca
      return false;
    }

    // 4. Red institucional / profesional estándar (CIRES, Insivumeh, etc.):
    if (numPga >= 1.20) return true;
    if (numPga >= 0.60 && numRatio >= 2.8) return true;
    if (numPga >= 0.20 && (numRatio >= 3.6 || (isTrig && numRatio >= 3.2))) return true;
    if (numPga >= 0.09 && isTrig && numRatio >= 4.2) return true;

    return false;
  }

  resolveMexicanLocation(lat, lon) {
    // =========================================================================
    // RESOLUCIÓN DE REGIONES DE JAPÓN (Tohoku, Kanto, Morioka, Sendai, etc.)
    // =========================================================================
    if (lon > 120 && lon < 150 && lat > 28 && lat < 48) {
      if (lat >= 39.2 && lat <= 40.4 && lon >= 140.7 && lon <= 142.2) return t('geo.tsunami.morioka');
      if (lat >= 37.8 && lat < 39.2 && lon >= 140.6 && lon <= 142.1) return t('geo.tsunami.sendai');
      if (lat >= 36.6 && lat < 37.8 && lon >= 139.8 && lon <= 141.5) return t('geo.tsunami.fukushima');
      if (lat >= 35.0 && lat < 36.6 && lon >= 138.8 && lon <= 140.8) return t('geo.tsunami.kanto');
      if (lat >= 39.0 && lat <= 40.5 && lon >= 139.8 && lon < 140.7) return t('geo.tsunami.akita');
      if (lat >= 40.4 && lon >= 140.0 && lon <= 141.8) return t('geo.tsunami.aomori');
      return t('geo.tsunami.tohokuEast');
    }

    // En el resto, la distancia y el rumbo desde la localidad real más cercana, también fuera de México (el mismo
    // nombre que da el servidor)
    return describePlace(lat, lon);
  }

  /**
   * meow.mp3 suena una sola vez por sismo cuando es moderado (intensidad IV o magnitud 5.0 en adelante). Cuando es
   * fuerte (la tarjeta dice "Sismo fuerte": intensidad estimada VI o más) suena meow2.mp3, también una sola vez: si
   * el sismo pasa de moderado a fuerte mientras meow.mp3 aún suena, meow.mp3 se acorta y entra meow2.mp3
   */
  checkAndPlayModerateMeow(targetEvent = null, observedIntensity = 0) {
    if (!this.audioManager) return;
    const ev = targetEvent || this.state.activeEvent;
    if (!ev) return;
    // Solo suena con el sismo detectado y confirmado; mientras se calcula, no
    if (ev.confirmed !== true && ev.status !== 'CONFIRMED') return;

    if (!this.playedModerateMeowEvents) {
      this.playedModerateMeowEvents = new Set();
    }
    if (!this.playedStrongMeowEvents) this.playedStrongMeowEvents = new Set();

    const evId = ev.id || `${ev.lat}_${ev.lon}`;
    if (this.playedStrongMeowEvents.has(evId)) return;
    // Lo mismo que dice la tarjeta: la estimada o la que ya registraron las estaciones
    if (eventMaxIntensity({ ...ev, mag: Number(ev.mag ?? ev.magnitude ?? 0) }) >= STRONG_INTENSITY) {
      this.playedStrongMeowEvents.add(evId);
      this.playedModerateMeowEvents.add(evId);
      this.audioManager.playStrongMeow?.();
      return;
    }
    if (this.playedModerateMeowEvents.has(evId)) return;

    const observed = Math.max(
      Number(observedIntensity || 0),
      Number(ev.maxIntensity || 0),
      Number(this.state.realtimeMaxInt || 0),
      Number(this.state.highestIntensity || 0)
    );
    const mag = Number(ev.mag || ev.magnitude || 0);
    // Con el mismo tope por magnitud de la tarjeta: el ruido de una estación no vuelve moderado a un sismo pequeño
    const capped = observed >= 1 || isSsnReport(ev) ? estimatedIntensity({ ...ev, mag, maxIntensity: observed }) : 0;
    const intensity = Math.max(capped, eventMaxIntensity({ ...ev, mag }));
    if (intensity < MODERATE.intensity && mag < MODERATE.magnitude) return;

    this.playedModerateMeowEvents.add(evId);
    this.audioManager.playMeowOnce();
  }

  triggerEvent(eventData, initialElapsedMs = 0) {
    if (!eventData) {
      this.clearActiveEvent();
      return;
    }

    // Permitir llamada con argumentos posicionales: triggerEvent(lat, lon, mag, depth, location, elapsedMs)
    if (typeof eventData === 'number') {
      const latArg = eventData;
      const lonArg = typeof arguments[1] === 'number' ? arguments[1] : 0;
      const magArg = typeof arguments[2] === 'number' ? arguments[2] : 5.0;
      const depthArg = typeof arguments[3] === 'number' ? arguments[3] : 15;
      const locArg = typeof arguments[4] === 'string' ? arguments[4] : '';
      const elapsedArg = typeof arguments[5] === 'number' ? arguments[5] : 0;
      eventData = {
        lat: latArg,
        lon: lonArg,
        mag: magArg,
        depth: depthArg,
        location: locArg,
        time: new Date().toISOString(),
        id: `sim-${Date.now()}`,
        status: 'CONFIRMED',
        synthetic: true,
      };
      initialElapsedMs = elapsedArg;
    }

    // Validación estricta de parámetros sísmicos (Item 30):
    // Rechaza y sal. En un monitor público un default plausible (Acapulco M5.2) es peor que un error visible.
    const mag = Number(eventData.magnitude ?? eventData.mag);
    const lat = Number(eventData.latitude ?? eventData.lat);
    const lon = Number(eventData.longitude ?? eventData.lon);
    const depth = Number(eventData.depth ?? 15);
    if (!Number.isFinite(mag) || !Number.isFinite(lat) || !Number.isFinite(lon) ||
        !Number.isFinite(depth) || depth < 0 || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      console.warn("[MonitorEngine] Evento rechazado: payload sísmico malformado o sin coordenadas válidas:", eventData);
      return;
    }
    const location = eventData.location || this.resolveMexicanLocation(lat, lon);
    const timeStr = eventData.timeStr || (eventData.time ? new Date(eventData.time).toLocaleTimeString(getLocale()) : "Reciente");
    const intVal = eventData.maxIntensity || (mag >= 7.5 ? 9 : mag >= 6.8 ? 8 : mag >= 6.0 ? 7 : mag >= 5.2 ? 5 : mag >= 4.2 ? 4 : mag >= 3.0 ? 2 : 1);

    const initialOffset = Math.max(0, initialElapsedMs);
    const elapsedSec = initialOffset / 1000;

    // Si el evento ocurrió hace más de 300 segundos, su fase de propagación activa concluyó: guardarlo directamente
    if (elapsedSec >= 300.0) {
      console.log(`[MonitorEngine] Evento ${eventData.id} recibido con antigüedad (${elapsedSec.toFixed(0)}s > 300s). Guardado en Vista de Intensidades.`);
      this.setLastSavedEvent({
        ...eventData,
        lat,
        lon,
        mag,
        depth,
        location,
        maxIntensity: intVal,
      });
      return;
    }

    const now = performance.now();
    const startTime = now - initialOffset;

    const isSim = Boolean(eventData.isSimulation || (eventData.source && eventData.source.toLowerCase().includes('simula')));
    this.state.simulationMode = isSim;
    // Simulación realista del servidor (comando sim): los reportes y la confirmación llegan del servidor como en un
    // sismo real, y la sacudida de las estaciones la lleva el escenario desde el origen
    const scenarioDriven = Boolean(eventData.simulationId);

    // Estado 3: Evento Declarado o en Evaluación
    this.state.mode = elapsedSec > 4.0 ? "EVALUATION" : "DECLARED";
    this.state.simTime = elapsedSec;
    this.state.highestIntensity = intVal;
    this.state.realtimeMaxInt = 0;
    this.state.realtimeMaxPga = 0.000;
    this.state.topRegions = [];

    const initialStatus = eventData.status || 'PRELIMINARY';
    const isConfirmed = initialStatus === 'CONFIRMED' || Boolean(eventData.confirmed);

    if (!this.state.activeEvents) this.state.activeEvents = [];

    const targetId = eventData.id || `eq-${Date.now()}`;
    // La confirmación del servidor de una simulación llega sin marca de simulación: se recuerda por id
    if (!this.simulatedEventIds) this.simulatedEventIds = new Set();
    if (isSim) this.simulatedEventIds.add(targetId);
    const simulated = isSim || this.simulatedEventIds.has(targetId);
    const trustedServerPayload = !simulated && !eventData.synthetic && SeismicMonitorEngine.isServerConfirmedPayload(eventData);
    let activeEv = this.state.activeEvents.find((e) => e.id === targetId);
    const wasActive = Boolean(activeEv);
    if (this.state.cancelledEvents?.length) this.state.cancelledEvents = this.state.cancelledEvents.filter((e) => e.id !== targetId);

    const targetLat = Number(lat.toFixed(3));
    const targetLon = Number(lon.toFixed(3));
    const targetMag = Number(mag.toFixed(1));
    const targetDepth = Math.max(simulated ? 5 : 0, Math.round(depth));

    // Determinar si es una nueva detección que debe iniciar con estimación preliminar
    // (apenas se detecta el sismo se inicia la detección con el hipocentro / primera estación,
    // y el monitor busca el epicentro exacto, ajusta la profundidad y la magnitud progresivamente)
    const isNewDetection = simulated && !scenarioDriven && elapsedSec < 4.0 && !eventData.isLocked && (!eventData.reportNumber || eventData.reportNumber <= 1);

    let initialLat = targetLat;
    let initialLon = targetLon;
    let initialMag = targetMag;
    let initialDepth = targetDepth;

    if (isNewDetection) {
      // Desviación realista del hipocentro / primera estación que disparó (~20 a 30 km del epicentro final)
      const angle = (targetLat * 14.3 + targetLon * 8.1) % (Math.PI * 2);
      const offsetKm = 22.0 + (Math.abs(Math.sin(targetLat * 6)) * 10.0);
      initialLat = Number((targetLat + (Math.sin(angle) * offsetKm / 111.0)).toFixed(3));
      initialLon = Number((targetLon + (Math.cos(angle) * offsetKm / (111.0 * Math.cos(targetLat * Math.PI / 180)))).toFixed(3));
      initialMag = Math.max(2.8, Number((targetMag - 0.7).toFixed(1)));
      initialDepth = Math.max(6, Math.round(targetDepth * 0.65 + 5));
    }

    if (!activeEv) {
      // Hasta MAX_ACTIVE_EVENTS sismos simultáneos: si llega otro, el más antiguo pasa al historial
      if (this.state.activeEvents.length >= MAX_ACTIVE_EVENTS) {
        const oldest = this.state.activeEvents.shift();
        if (oldest) {
          this.archiveEventToSaved(oldest);
        }
      }

      activeEv = {
        id: targetId,
        targetLat,
        targetLon,
        targetMag,
        targetDepth,
        lat: initialLat,
        lon: initialLon,
        mag: initialMag,
        depth: initialDepth,
        location: this.resolveMexicanLocation(initialLat, initialLon),
        timeStr,
        startTime: startTime,
        startTimeEpoch: eventData.timeEpoch || (eventData.detectedAt ? new Date(eventData.detectedAt).getTime() : Date.now()),
        lastReportTime: now,
        lastRefineTime: now,
        reportNumber: isNewDetection ? 1 : scenarioDriven ? (eventData.reportNumber || 1) : Math.max(1, Math.min(6, Math.floor(elapsedSec / 8) + 1)),
        pSpeedKm: 6.0,  // Velocidad de Onda P: ~6.0 km/s
        sSpeedKm: 3.5,  // Velocidad de Onda S: ~3.5 km/s
        status: isNewDetection ? 'PRELIMINARY' : (isConfirmed ? 'CONFIRMED' : 'PRELIMINARY'),
        confirmed: isNewDetection ? false : isConfirmed,
        finalized: elapsedSec >= 240.0,
        refinementStep: isNewDetection ? 0 : Math.min(4, Math.floor(elapsedSec / 3.0)),
        recordedStations: eventData.recordedStations ? { ...eventData.recordedStations } : {},
        simulated,
        scenarioDriven,
        serverConfirmed: trustedServerPayload,
      };

      this.advanceWaveFronts(activeEv, elapsedSec);
      this.state.activeEvents.push(activeEv);
    } else {
      activeEv.targetLat = targetLat;
      activeEv.targetLon = targetLon;
      activeEv.targetMag = targetMag;
      activeEv.targetDepth = targetDepth;
      if (isConfirmed) {
        activeEv.lat = targetLat;
        activeEv.lon = targetLon;
        activeEv.mag = targetMag;
        activeEv.depth = targetDepth;
        activeEv.location = location;
        activeEv.status = 'CONFIRMED';
        activeEv.confirmed = true;
      }
      if (trustedServerPayload) activeEv.serverConfirmed = true;
    }
    this.adoptReportSource(activeEv, eventData);

    this.state.activeEvent = this.state.activeEvents[this.state.activeEvents.length - 1];

    // Solo las simulaciones pueden confirmarse automáticamente; los eventos reales requieren confirmación del servidor.
    if (simulated && !isConfirmed && !scenarioDriven) {
      setTimeout(() => {
        if (this.state.activeEvents?.some(e => e.id === targetId && !e.confirmed && (e.status === 'PRELIMINARY' || e.status === 'IN_PROGRESS'))) {
          this.confirmCurrentEvent({ id: targetId });
        }
      }, Math.max(1000, 8000 - initialOffset));
    }

    // Pre-cargar estaciones disparadas iniciales si vienen en el evento
    if (Array.isArray(eventData.stations)) {
      eventData.stations.forEach((trig) => {
        const sCode = (trig.station || trig.code || '').trim().toUpperCase();
        if (sCode) {
          const pga = Number(trig.maxPga || 0.1);
          const iVal = pgaToMercalli(pga) || 1;
          activeEv.recordedStations[sCode] = {
            code: sCode,
            lat: trig.lat,
            lon: trig.lon,
            site: trig.site || trig.stateName || sCode,
            state: trig.stateName,
            int: iVal,
            pga,
          };
        }
      });
    }

    // Nombre del lugar: el que calculó el servidor (con el nombre completo del estado) o, si no lo trae, el local
    activeEv.location = eventData.location && !isNewDetection
      ? eventData.location
      : this.resolveMexicanLocation(activeEv.lat, activeEv.lon);

    // Calcular sectorización de alertas (cajas delimitadoras)
    if (isConfirmed) {
      this.state.alertBoxes = [];
    } else {
      this.updateAlertSectorization();
    }

    if (eventData.isLocked) activeEv.isLocked = true; // reporte final: ya no cambia
    if (eventData.isAlert !== undefined) activeEv.isAlert = eventData.isAlert;
    if (eventData.isMicro !== undefined) activeEv.isMicro = eventData.isMicro;
    this.announceDetection(activeEv);
    this.releaseDeferredPulse();

    this.checkAndPlayModerateMeow(activeEv, intVal);

    // Encuadrar toda la zona donde se siente; en un reporte nuevo solo si esa zona cambió
    if (!this.frameActiveEvents({ onlyIfChanged: wasActive })) this.smoothFlyTo(lat, lon, 1.45, 1200);

    // Reiniciar marcas de estaciones. Un sismo real continúa el movimiento que lo reveló: sus pulsos no se repiten.
    // La simulación realista tampoco: sus estaciones ya se están moviendo desde antes de declarar el sismo
    if (isSim && !scenarioDriven) {
      this.stationPulses = [];
      this.resetStationMotions();
    }
    if (this.latchedAbnormalStations) this.latchedAbnormalStations.clear();
    if (isSim && !scenarioDriven) {
      this.stations.forEach((st) => {
        st.swaveHitTime = 0;
        st.simStaltaTriggered = false;
        st.simPga = 0.0;
        st.simInt = 0;
        st.simAmp = 0.0;
        st.maxEventInt = 0;
      });
    }

    this.onStateChange(this.getStateSnapshot());
  }

  /**
   * El sonido de detección (deteccion.mp3) suena una sola vez, cuando ya se ubicó el epicentro (sismo
   * confirmado) y no mientras se calcula. Le sigue la locución del boletín, solo en los que alertan.
   */
  announceDetection(ev) {
    if (!ev || (ev.confirmed !== true && ev.status !== 'CONFIRMED')) return;
    if (!this.playedEventAudio) this.playedEventAudio = new Set();
    if (this.playedEventAudio.has(ev.id)) return;
    this.playedEventAudio.add(ev.id);
    this.audioManager.playEarthquakeDeclared();
    // Si el SSN ya lo confirmó, el narrador ya está leyendo su información
    if (ev.isAlert !== false && !ev.isMicro && !this.narratedSsn?.has(ev.id)) {
      // Como la alerta de la televisión japonesa: dónde fue y la intensidad máxima estimada (o, si ya llegó con su
      // reporte final, la información sísmica completa)
      const final = Boolean(ev.isLocked);
      // La de un sismo profundo no se dice: queda en 0 para leerla si después se llega a conocer
      ev.narratedBulletin = { intensity: isIntensityUnknown(ev) ? 0 : eventMaxIntensity(ev), at: Date.now(), final };
      setTimeout(() => this.narrateQuake(ev, final ? 'final' : 'eew'), 1100);
    }
  }

  /**
   * Locución de un reporte nuevo, ya con la detección anunciada: la intensidad máxima estimada cada vez que sube
   * (no cuando baja) y, con el reporte final, la información sísmica completa. Después del final ya no se habla.
   */
  narrateReportUpdate(ev, estimate) {
    const last = ev.narratedBulletin;
    if (!last || last.final) return;
    if (estimate.isLocked) {
      ev.narratedBulletin = { ...last, at: Date.now(), final: true };
      setTimeout(() => this.narrateQuake(ev, 'final'), 800);
      return;
    }
    if (isIntensityUnknown(ev)) return;
    const intensity = eventMaxIntensity(ev);
    if (intensity <= last.intensity) return;
    ev.narratedBulletin = { ...last, intensity, at: Date.now() };
    setTimeout(() => this.narrateQuake(ev, 'eew-update'), 800);
  }

  /**
   * El SSN actualizó el reporte de un sismo (suena info_origen_terremoto.mp3): el narrador lee su información, aunque
   * el sismo ya no esté en el mapa. Si sigue en curso, esa es su información final y ya no se lee otra vez
   */
  narrateSsnUpdate(event) {
    if (!event?.id) return;
    const originMs = Number(event.timeEpoch) || Date.parse(event.time) || 0;
    if (!originMs || monitorNow() - originMs > SSN_NARRATION_MAX_AGE_MS) return;
    this.narratedSsn ??= new Set();
    if (this.narratedSsn.has(event.id)) return;
    this.narratedSsn.add(event.id);
    const active = this.state.activeEvents?.find((ev) => ev.id === event.id);
    if (active) active.narratedBulletin = { intensity: eventMaxIntensity(active), ...active.narratedBulletin, at: Date.now(), final: true };
    const quake = { ...event, lat: Number(event.latitude), lon: Number(event.longitude), mag: Number(event.magnitude) };
    this.audioManager?.narrateSsnBulletin?.({
      ...quake,
      region: this.epicenterRegion(quake),
      intensity: estimatedIntensity(quake),
      tsunamiActive: (this.tsunamiAlerts || []).length > 0,
    });
  }

  /** Lo que necesita el narrador de un sismo: dónde fue, su intensidad máxima y si hay avisos de tsunami */
  narrateQuake(ev, kind) {
    this.audioManager.narrateBulletin({
      ...ev,
      region: this.epicenterRegion(ev),
      intensity: eventMaxIntensity(ev),
      intensityUnknown: isIntensityUnknown(ev),
      tsunamiActive: (this.tsunamiAlerts || []).length > 0,
    }, kind);
  }

  /**
   * Dónde fue el sismo, para el narrador: el estado de México o el país en el que cayó el epicentro. Si cayó en el
   * mar, el estado o país de referencia de su ubicación ("frente a la costa de Guerrero")
   */
  epicenterRegion(ev) {
    const lat = Number(ev.lat ?? ev.latitude);
    const lon = Number(ev.lon ?? ev.longitude);
    const inside = (feature) => geoContains(feature.geometry, lon, lat);
    const state = (this.maps?.mexico?.features || []).find(inside);
    if (state) return { name: shortStateName(state.properties?.state_name), offshore: false };
    const country = (this.maps?.america?.features || []).find(inside);
    const code = country?.properties?.['ISO3166-1-Alpha-2'];
    if (country && code !== 'MX') return { name: countryName(code, country.properties?.name), offshore: false };
    return { name: regionFromPlace(ev.location), offshore: Boolean(this.maps?.america) && !country };
  }

  /** Cambia el epicentro de un sismo en curso. Un cambio real es lo único que hace sonar estimacion.mp3 */
  recalculateEpicenter(ev, lat, lon) {
    const moved = Math.abs(lat - ev.lat) >= EPICENTER_STEP_DEG || Math.abs(lon - ev.lon) >= EPICENTER_STEP_DEG;
    ev.lat = Number(lat.toFixed(3));
    ev.lon = Number(lon.toFixed(3));
    if (moved) this.audioManager.playEstimationUpdate();
    return moved;
  }

  updateEventEstimation(estimate) {
    if (!this.state.activeEvents || this.state.activeEvents.length === 0 || !estimate) return;
    const targetId = estimate.id;
    let ev = targetId
      ? this.state.activeEvents.find(e => e.id === targetId)
      : this.state.activeEvents[this.state.activeEvents.length - 1];
    if (!ev) {
      console.warn('[MonitorEngine] Actualización ignorada: el evento indicado no está activo.', targetId);
      return;
    }
    this.adoptReportSource(ev, estimate);

    let changed = false;

    // En la simulación realista el origen también se corrige con cada reporte: los frentes de onda lo siguen
    if (ev.scenarioDriven && Number.isFinite(estimate.timeEpoch) && Number.isFinite(ev.startTimeEpoch)) {
      ev.startTime += estimate.timeEpoch - ev.startTimeEpoch;
      ev.startTimeEpoch = estimate.timeEpoch;
    }

    if (estimate.latitude !== undefined && estimate.longitude !== undefined) {
      changed = this.recalculateEpicenter(ev, estimate.latitude, estimate.longitude);
      ev.targetLat = ev.lat;
      ev.targetLon = ev.lon;
    }
    if (estimate.magnitude !== undefined && Math.abs(ev.mag - estimate.magnitude) >= 0.05) {
      ev.mag = Number(estimate.magnitude.toFixed(1));
      ev.targetMag = ev.mag;
      changed = true;
    }
    if (estimate.depth !== undefined && Math.abs(ev.depth - estimate.depth) >= 1) {
      ev.depth = Math.round(estimate.depth);
      ev.targetDepth = ev.depth;
      changed = true;
    }
    if (estimate.location && estimate.location !== ev.location) {
      ev.location = estimate.location;
      changed = true;
    } else if (changed && !estimate.location) {
      ev.location = this.resolveMexicanLocation(ev.lat, ev.lon);
    }
    if (estimate.reportNumber && estimate.reportNumber !== ev.reportNumber) {
      ev.reportNumber = estimate.reportNumber;
      changed = true;
    }
    if (estimate.maxPga) {
      ev.maxPga = Math.max(ev.maxPga || 0, estimate.maxPga);
    }

    // Calcular intensidad máxima físicamente realista según la magnitud y PGA
    const maxTheoreticalInt = (ev.mag >= 7.8 ? 9
      : ev.mag >= 7.2 ? 8
      : ev.mag >= 6.5 ? 7
      : ev.mag >= 5.8 ? 6
      : ev.mag >= 5.0 ? 5
      : ev.mag >= 4.2 ? 4
      : ev.mag >= 3.4 ? 3
      : ev.mag >= 2.6 ? 2 : 1);

    const rawInt = estimate.maxIntensity || (ev.maxPga ? pgaToMercalli(ev.maxPga) : maxTheoreticalInt);
    // En un reporte del SSN, la intensidad de la tabla por magnitud y profundidad
    ev.maxIntensity = isSsnReport(ev) ? estimatedIntensity(ev) : Math.min(maxTheoreticalInt, Math.max(1, rawInt));
    this.state.highestIntensity = ev.maxIntensity;

    if (changed) {
      ev.lastReportTime = performance.now();
      this.checkAndPlayModerateMeow(ev, ev.maxIntensity);
      if (estimate.isLocked) ev.isLocked = true;
      if (estimate.reportNumber && estimate.reportNumber > 1) this.narrateReportUpdate(ev, estimate);
    }

    // SIEMPRE notificar el cambio de estado para actualizar de inmediato la tarjeta en la interfaz
    this.onStateChange(this.getStateSnapshot());
  }

  /**
   * Confirma el evento sísmico (las cajas delimitadoras parpadeantes desaparecen de inmediato)
   */
  confirmCurrentEvent(confirmedData = null) {
    if (!this.state.activeEvents || this.state.activeEvents.length === 0) {
      if (confirmedData) {
        this.triggerEvent(confirmedData);
      }
      return;
    }

    const targetId = confirmedData?.id;
    let ev = targetId 
      ? this.state.activeEvents.find(e => e.id === targetId)
      : this.state.activeEvents[this.state.activeEvents.length - 1];

    if (!ev) {
      console.warn('[MonitorEngine] Confirmación ignorada: el evento indicado no está activo.', targetId);
      return;
    }
    if (!ev.simulated && !SeismicMonitorEngine.isServerConfirmedPayload(confirmedData)) {
      console.warn('[MonitorEngine] Confirmación ignorada: falta confirmación explícita del servidor.', targetId);
      return;
    }
    this.adoptReportSource(ev, confirmedData);

    ev.status = 'CONFIRMED';
    ev.confirmed = true;
    if (!ev.simulated && SeismicMonitorEngine.isServerConfirmedPayload(confirmedData) && (!targetId || ev.id === targetId)) {
      ev.serverConfirmed = true;
    }
    this.state.mode = "CONFIRMED";

    if (confirmedData) {
      if (confirmedData.magnitude) {
        ev.mag = Number(confirmedData.magnitude.toFixed(1));
        ev.targetMag = ev.mag;
      }
      if (confirmedData.latitude && confirmedData.longitude) {
        this.recalculateEpicenter(ev, confirmedData.latitude, confirmedData.longitude);
        ev.targetLat = ev.lat;
        ev.targetLon = ev.lon;
      }
      if (confirmedData.depth) {
        ev.depth = Math.round(confirmedData.depth);
        ev.targetDepth = ev.depth;
      }
      if (confirmedData.location) ev.location = confirmedData.location;
      if (confirmedData.id) ev.id = confirmedData.id;
      if (confirmedData.timeEpoch) ev.startTimeEpoch = confirmedData.timeEpoch;
      if (confirmedData.reportNumber) ev.reportNumber = confirmedData.reportNumber;
    }

    // Recalcular intensidad máxima físicamente coherente con la magnitud
    const maxTheoreticalInt = (ev.mag >= 7.8 ? 9
      : ev.mag >= 7.2 ? 8
      : ev.mag >= 6.5 ? 7
      : ev.mag >= 5.8 ? 6
      : ev.mag >= 5.0 ? 5
      : ev.mag >= 4.2 ? 4
      : ev.mag >= 3.4 ? 3
      : ev.mag >= 2.6 ? 2 : 1);

    const rawInt = (confirmedData && confirmedData.maxIntensity) || ev.maxIntensity || maxTheoreticalInt;
    // En un reporte del SSN, la intensidad de la tabla por magnitud y profundidad
    ev.maxIntensity = isSsnReport(ev) ? estimatedIntensity(ev) : Math.min(maxTheoreticalInt, Math.max(1, rawInt));
    this.state.highestIntensity = ev.maxIntensity;

    this.announceDetection(ev);
    this.checkAndPlayModerateMeow(ev);
    this.releaseDeferredPulse();

    // Las cajas delimitadoras de alerta parpadeantes DESAPARECEN de inmediato
    this.state.alertBoxes = [];
    console.log(`[MonitorEngine] ✅ Evento ${ev.id} CONFIRMADO. Cajas delimitadoras retiradas del mapa.`);
    this.onStateChange(this.getStateSnapshot());
  }

  /** De qué fuente es el reporte que mandó el servidor: con el del SSN la intensidad sale de la tabla */
  adoptReportSource(ev, data) {
    if (data?.confirmationBasis) ev.confirmationBasis = data.confirmationBasis;
    if (data?.category) ev.category = data.category;
  }

  clearActiveEvent(eventId = null) {
    if (!this.state.activeEvents || this.state.activeEvents.length === 0) {
      this.state.activeEvent = null;
      this.state.mode = "NORMAL";
      this.onStateChange(this.getStateSnapshot());
      return;
    }

    if (eventId) {
      const idx = this.state.activeEvents.findIndex((e) => e.id === eventId);
      if (idx >= 0) {
        const ev = this.state.activeEvents[idx];
        this.archiveEventToSaved(ev);
        this.state.activeEvents.splice(idx, 1);
      }
    } else {
      while (this.state.activeEvents.length > 0) {
        const ev = this.state.activeEvents.shift();
        if (ev) this.archiveEventToSaved(ev);
      }
    }

    this.state.activeEvent = this.state.activeEvents.length > 0 ? this.state.activeEvents[this.state.activeEvents.length - 1] : null;

    if (this.state.activeEvents.length === 0) {
      this.state.mode = "NORMAL";
      this.state.simulationMode = false;
      this.state.alertBoxes = [];
      this.state.maxPga = 0.000;
      this.state.highestIntensity = 0;
      this.state.realtimeMaxInt = 0;
      this.state.realtimeMaxPga = 0.000;
      this.state.topRegions = [];

      this.stationPulses = [];
      if (this.latchedAbnormalStations) this.latchedAbnormalStations.clear();

      this.stations.forEach((st) => {
        st.simPga = 0.000;
        st.simAmp = 0.000;
        st.simInt = 0;
        st.simStaltaTriggered = false;
        st.wavePga = 0.000;
        st.waveInt = 0;
        st.swaveHitTime = 0;
        st.maxEventInt = 0;
      });
    }

    this.onStateChange(this.getStateSnapshot());
  }

  /**
   * Descarta o cancela un sismo activo sin guardarlo en el historial permanente
   * y reproduce el sonido de desconfirmación (desconfirmacion.mp3).
   */
  dismissActiveEvent(identifier = null) {
    console.log(`[MonitorEngine] 🛑 Descartando/Cancelando sismo activo: ${identifier || 'todos'}. Reproduciendo desconfirmacion.mp3`);

    // 1. Retirar el sismo de la lista activa
    const clean = identifier ? String(identifier).trim().toUpperCase() : '';
    const isTarget = (e) => {
      if (!clean) return true;
      const fullId = (e.id || '').toUpperCase();
      const dispId = (e.displayId || (e.id ? e.id.split('-').pop().toUpperCase() : '')).toUpperCase();
      return fullId === clean || dispId === clean || fullId.includes(clean);
    };
    const cancelled = (this.state.activeEvents || []).filter(isTarget);
    this.state.activeEvents = (this.state.activeEvents || []).filter((e) => !isTarget(e));

    // 2. Su tarjeta se queda unos segundos en gris con "Cancelado", y suena desconfirmacion.mp3; si estaba en
    // pantalla, el narrador se calla y al terminar el sonido dice "Este sismo ha sido cancelado."
    if (cancelled.length > 0) {
      this.showCancelledCards(cancelled);
      this.audioManager.narrateCancellation?.();
    } else {
      this.audioManager.playDisconfirmation();
    }

    this.state.activeEvent = this.state.activeEvents.length > 0 ? this.state.activeEvents[this.state.activeEvents.length - 1] : null;

    if (this.state.activeEvents.length === 0) {
      this.state.mode = "NORMAL";
      this.state.simulationMode = false;
      this.state.alertBoxes = [];
      this.state.maxPga = 0.000;
      this.state.highestIntensity = 0;
      this.state.realtimeMaxInt = 0;
      this.state.realtimeMaxPga = 0.000;
      this.state.topRegions = [];

      this.stationPulses = [];
      if (this.latchedAbnormalStations) this.latchedAbnormalStations.clear();

      this.stations.forEach((st) => {
        st.simPga = 0.000;
        st.simAmp = 0.000;
        st.simInt = 0;
        st.simStaltaTriggered = false;
        st.wavePga = 0.000;
        st.waveInt = 0;
        st.swaveHitTime = 0;
        st.maxEventInt = 0;
      });
    }

    this.onStateChange(this.getStateSnapshot());
    return cancelled.length;
  }

  /** Tarjetas en gris de los sismos cancelados; se quitan solas a los CANCELLED_CARD_MS */
  showCancelledCards(events) {
    const now = Date.now();
    const kept = (this.state.cancelledEvents || []).filter((ev) => now - ev.cancelledAt < CANCELLED_CARD_MS);
    this.state.cancelledEvents = [...kept, ...events.map((ev) => ({ ...ev, cancelledAt: now }))];
    clearTimeout(this.cancelledCardsTimer);
    this.cancelledCardsTimer = setTimeout(() => {
      this.state.cancelledEvents = [];
      this.onStateChange(this.getStateSnapshot());
    }, CANCELLED_CARD_MS);
  }

  archiveEventToSaved(ev) {
    if (!ev) return;
    if (!ev.simulated && !ev.serverConfirmed) {
      console.warn('[MonitorEngine] Evento no archivado: falta confirmación del servidor.', ev.id);
      return;
    }
    const rec = { ...(ev.recordedStations || {}) };
    let finalRecorded = rec;
    if (Object.keys(finalRecorded).length === 0) {
      finalRecorded = this.computeEventStationIntensities({
        lat: ev.lat,
        lon: ev.lon,
        depth: ev.depth,
        mag: ev.mag,
        stations: ev.stations || [],
      });
    }

    const regionalIntensities = this.computeRegionalRecordedIntensities(finalRecorded);

    const newSavedEvent = {
      id: ev.id || `eq-${Date.now()}`,
      lat: ev.lat,
      lon: ev.lon,
      depth: ev.depth || 15,
      mag: ev.mag,
      magnitude: ev.mag,
      location: ev.location || this.resolveMexicanLocation(ev.lat, ev.lon),
      // Fecha y hora del origen (timeStr solo trae la hora y rompía la fecha en el historial)
      time: ev.time || new Date(Number.isFinite(ev.startTimeEpoch) ? ev.startTimeEpoch : Date.now()).toISOString(),
      timeEpoch: Number.isFinite(ev.startTimeEpoch) ? ev.startTimeEpoch : undefined,
      isLocked: ev.isLocked,
      maxIntensity: ev.maxIntensity || this.state.highestIntensity || this.state.realtimeMaxInt || 1,
      maxPga: ev.maxPga || this.state.maxPga || 0.1,
      status: 'CONFIRMED',
      saved: true,
      recordedStations: finalRecorded,
      regionalIntensities,
    };

    this.state.lastSavedEvent = newSavedEvent;

    if (typeof window !== 'undefined' && window.SeedLinkUIInstance) {
      if (typeof window.SeedLinkUIInstance.saveEventToHistory === 'function') {
        window.SeedLinkUIInstance.saveEventToHistory(newSavedEvent);
      } else if (Array.isArray(window.SeedLinkUIInstance.earthquakes)) {
        const idx = window.SeedLinkUIInstance.earthquakes.findIndex((e) => e.id === newSavedEvent.id);
        if (idx >= 0) {
          window.SeedLinkUIInstance.earthquakes[idx] = { ...window.SeedLinkUIInstance.earthquakes[idx], ...newSavedEvent };
        } else {
          window.SeedLinkUIInstance.earthquakes.unshift(newSavedEvent);
        }
        if (typeof window.SeedLinkUIInstance.renderEarthquakeHistory === 'function') {
          window.SeedLinkUIInstance.renderEarthquakeHistory();
        }
      }
    }
  }

  startLoop() {
    const loop = (currentTime) => {
      const dt = Math.min((currentTime - this.lastFrameTime) / 1000, 0.1);
      this.lastFrameTime = currentTime;

      this.updateAutoZoom(currentTime);
      this.updateCameraAnimation(currentTime);
      this.updateSimulation(dt);
      this.render();

      this.animationFrameId = requestAnimationFrame(loop);
    };
    this.animationFrameId = requestAnimationFrame(loop);
  }

  stopLoop() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    window.removeEventListener("resize", this.resize);
  }

  /** Pausa el zoom automático unos segundos tras una interacción manual del usuario */
  markUserCameraInteraction() {
    this.autoZoom.userPausedUntil = performance.now() + 15000;
  }

  /**
   * Zoom automático, como los monitores japoneses: antes del sismo va a la actividad más fuerte (zoom parcial) y se
   * queda quieto mientras siga en la parte central del mapa; Costa Rica solo con detección real. Con sismo en curso
   * encuadra toda la zona donde se siente. Si no hay actividad durante 20 s y no hay sismo, regresa a la vista general.
   */
  updateAutoZoom(now) {
    const az = this.autoZoom;
    if (!getAutoZoomEnabled()) {
      if (az.engaged) this.returnToDefaultView();
      return;
    }
    if (now - az.lastCheck < 500) return;
    az.lastCheck = now;
    if (now < az.userPausedUntil) return;
    // No interrumpir un encuadre de evento en curso
    if (this.cameraAnim && this.cameraAnim.source !== 'auto') return;

    // Con un sismo en curso la cámara ve toda la zona donde se siente y solo se mueve si esa zona cambia
    // (no sigue a las estaciones una por una)
    if ((this.state.activeEvents || []).length > 0) {
      az.lastCandidateAt = now;
      this.frameActiveEvents({ onlyIfChanged: true });
      return;
    }
    az.eventFrame = null;

    const estimate = this.getCandidateEstimate(now);
    if (estimate) {
      az.lastCandidateAt = now;
      const code = `estimate:${estimate.lat.toFixed(1)},${estimate.lon.toFixed(1)}`;
      if (code !== az.targetCode && now - az.lastRetarget >= 3000 && !this.isSteadyOn(estimate.lat, estimate.lon, AUTO_ZOOM_DETECTION)) {
        this.smoothFlyTo(estimate.lat, estimate.lon, AUTO_ZOOM_DETECTION, 900);
        if (this.cameraAnim) this.cameraAnim.source = 'auto';
        az.targetCode = code;
        az.lastRetarget = now;
        az.engaged = true;
      }
      return;
    }

    let best = null;
    for (const st of this.stations) {
      if (!st.autoZoomActiveAt || now - st.autoZoomActiveAt > 3000) continue;
      if (typeof st.lat !== 'number' || typeof st.lon !== 'number') continue;
      if (!SeismicMonitorEngine.isAutoZoomAllowed(st, this.state.activeEvents) || this.ignoresShaking(st, now)) continue;
      if (!best || st.pga > best.pga) best = st;
    }

    if (best) {
      az.lastCandidateAt = now;
      if (best.code !== az.targetCode && now - az.lastRetarget >= 3000 && !this.isSteadyOn(best.lat, best.lon, AUTO_ZOOM_DETECTION)) {
        this.smoothFlyTo(best.lat, best.lon, AUTO_ZOOM_DETECTION, 900);
        if (this.cameraAnim) this.cameraAnim.source = 'auto';
        az.targetCode = best.code;
        az.lastRetarget = now;
        az.engaged = true;
      }
      return;
    }

    if (az.engaged && now - az.lastCandidateAt > 20000 && !this.state.activeEvent) {
      this.returnToDefaultView();
    }
  }

  returnToDefaultView() {
    this.autoZoom.engaged = false;
    this.autoZoom.targetCode = null;
    this.cameraAnim = {
      startPanX: this.panX,
      startPanY: this.panY,
      startZoom: this.zoom,
      targetPanX: 0,
      targetPanY: 0,
      targetZoom: this.getDefaultZoom(),
      startTime: performance.now(),
      durationMs: 1400,
      source: 'auto',
    };
  }

  updateCameraAnimation(currentTime) {
    if (!this.cameraAnim) return;

    const { startPanX, startPanY, startZoom, targetPanX, targetPanY, targetZoom, startTime, durationMs } = this.cameraAnim;
    const progress = Math.min(1.0, (currentTime - startTime) / durationMs);

    // Easing suave cúbico (easeInOutCubic)
    const t = progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;

    this.panX = startPanX + (targetPanX - startPanX) * t;
    this.panY = startPanY + (targetPanY - startPanY) * t;
    this.zoom = startZoom + (targetZoom - startZoom) * t;
    this.clampPan();

    if (progress >= 1.0) {
      this.cameraAnim = null;
    }
  }

  // =========================================================================
  // SIMULACIÓN REALISTA (COMANDO sim DEL SERVIDOR)
  // =========================================================================

  /**
   * Sismo simulado que mueve las estaciones desde su origen, antes y después de que se declare.
   * @param scenario { id, latitude, longitude, depth, magnitude, originMs, stations? } con `originMs` en la hora del
   *   monitor y `stations` los códigos de las estaciones que lo registran (las de México aunque no transmitan)
   */
  setScenario(scenario) {
    const codes = Array.isArray(scenario.stations) ? scenario.stations.map((code) => String(code).trim().toUpperCase()) : null;
    if (!this.scenarios) this.scenarios = new Map();
    // Con varias simulaciones a la vez, la que se suma no reinicia lo que ya mueven las demás
    const first = this.scenarios.size === 0;
    this.scenarios.set(scenario.id, { ...scenario, stationCodes: codes ? new Set(codes) : null, arrivals: new Map(), levels: new Map(), narrated: false });
    this.state.simulationMode = true;
    if (first) {
      this.stationPulses = [];
      this.resetStationMotions();
      this.resetSimulatedStations();
    }
  }

  /** El sismo simulado más reciente, o null. Con varias simulaciones a la vez, todos están en `scenarios` */
  get scenario() {
    if (!this.scenarios?.size) return null;
    let latest = null;
    for (const scenario of this.scenarios.values()) latest = scenario;
    return latest;
  }

  /** El escenario de un sismo simulado en curso (el mismo id); con uno solo, ese */
  scenarioOf(ev) {
    if (!this.scenarios?.size || !ev) return null;
    return this.scenarios.get(ev.id) ?? (this.scenarios.size === 1 ? this.scenario : null);
  }

  /** Quita el sismo de una simulación; las demás siguen moviendo las estaciones */
  removeScenario(id) {
    if (!this.scenarios?.has(id)) return;
    if (this.scenarios.size === 1) {
      this.clearScenario();
      return;
    }
    this.scenarios.delete(id);
  }

  clearScenario() {
    if (!this.scenarios?.size) return;
    this.scenarios.clear();
    if (!this.state.activeEvent) {
      this.state.simulationMode = false;
      this.stationPulses = [];
      this.resetStationMotions();
      this.resetSimulatedStations();
    }
  }

  /**
   * Antes y después de reproducir un sismo grabado: sin escenario y con las estaciones en reposo. Durante la
   * reproducción el motor funciona igual que en vivo, con los datos grabados
   */
  resetForReplay() {
    this.scenarios?.clear();
    this.state.simulationMode = false;
    this.stationPulses = [];
    this.resetStationMotions();
    this.stations.forEach((st) => {
      Object.assign(st, { pga: 0, int: 0, amp: 0, triggered: false, staLtaRatio: 1, maxEventInt: 0, swaveHitTime: 0, autoZoomActiveAt: 0 });
    });
    this.resetSimulatedStations();
  }

  resetSimulatedStations() {
    this.stations.forEach((st) => {
      st.swaveHitTime = 0;
      st.simStaltaTriggered = false;
      st.simPga = 0.0;
      st.simInt = 0;
      st.simAmp = 0.0;
      st.maxEventInt = 0;
    });
  }

  /** Intensidad Mercalli de una aceleración (gal) */
  intensityOfPga(pgaGal) {
    return pgaToMercalli(pgaGal);
  }

  /** true cuando las estaciones muestran la sacudida simulada en lugar de sus datos en vivo */
  isSimulatedMotion() {
    return Boolean(this.scenario) || Boolean(this.state.activeEvent && this.state.simulationMode);
  }

  /**
   * true si la estación registra el sismo simulado: las que indicó el servidor (todas las de México y las
   * de otros países que transmiten); sin esa lista, todas
   */
  recordsScenario(st, scenario = null) {
    const code = (st.code || '').trim().toUpperCase();
    const list = scenario ? [scenario] : this.scenarios ? [...this.scenarios.values()] : [];
    return list.some((item) => !item.stationCodes || item.stationCodes.has(code));
  }

  /** Llegadas de un escenario a una estación (se calculan una sola vez) */
  scenarioArrival(st, scenario = this.scenario) {
    const key = (st.fullCode || st.code || '').trim().toUpperCase();
    let arrival = scenario.arrivals.get(key);
    if (!arrival) {
      arrival = stationArrival(scenario, st);
      scenario.arrivals.set(key, arrival);
    }
    return arrival;
  }

  /**
   * Sacudida de cada estación según las ondas P y S que ya le llegaron. Con varios sismos simulados a la vez, la
   * estación marca el que más la sacude, y cada sismo guarda lo que le tocó a cada estación
   */
  updateScenarioMotion() {
    if (!this.scenarios?.size) return;
    const scenarios = [...this.scenarios.values()];
    const now = performance.now();
    const nowMs = monitorNow();
    for (const st of this.stations) {
      const code = (st.code || '').trim().toUpperCase();
      const located = Number.isFinite(Number(st.lat)) && Number.isFinite(Number(st.lon));
      const isAm = SeismicMonitorEngine.isRaspberryShake(st);
      let strongest = null;
      let sWaveArrived = false;
      const announce = [];
      for (const scenario of scenarios) {
        if (!located || !this.recordsScenario(st, scenario)) {
          scenario.levels.delete(code);
          continue;
        }
        const arrival = this.scenarioArrival(st, scenario);
        const tSec = (nowMs - scenario.originMs) / 1000;
        const fraction = arrival.distKm <= MAX_SCENARIO_DISTANCE_KM ? shakingFraction(arrival, scenario.magnitude, tSec) : 0;
        // La aceleración sigue la envolvente de la sacudida, sin saltos de un instante a otro
        const pga = arrival.peakGal * fraction;
        const simPga = pga >= 0.001 ? Number(pga.toFixed(3)) : 0;
        scenario.levels.set(code, { pga: simPga, int: pgaToMercalli(pga) });
        if (fraction > 0 && tSec >= arrival.sSec) sWaveArrived = true;
        if (!strongest || pga > strongest.pga) strongest = { scenario, arrival, tSec, fraction, pga, simPga };
        // La primera estación que siente cada sismo se anuncia, como con los datos en vivo
        if (!scenario.narrated && !isAm && pga >= 0.7) {
          scenario.narrated = true;
          announce.push(st);
        }
      }
      if (!strongest) {
        st.simPga = 0;
        st.simAmp = 0;
        st.simInt = 0;
        st.simStaltaTriggered = false;
        continue;
      }
      const { scenario, arrival, tSec, fraction, pga, simPga } = strongest;
      st.simPga = simPga;
      st.simAmp = st.simPga * (tSec < arrival.sSec ? 40 : 100);
      st.simInt = pgaToMercalli(pga);
      st.simStaltaTriggered = fraction > 0 && pga >= (isAm ? 0.3 : 0.02);
      st.simScenarioId = scenario.id;
      if (sWaveArrived && !st.swaveHitTime) st.swaveHitTime = now;

      if (st.simInt > 0) this.checkAndTriggerStationIntensityPulse(st, st.simInt, st.simPga);
      for (const station of announce) this.audioManager?.narrateTrigger(station);
    }
  }

  /** Registra en un sismo simulado en curso la intensidad que alcanzó cada estación con su escenario */
  recordScenarioStations(ev, regionMap, scenario = this.scenarioOf(ev)) {
    let maxPga = 0;
    let maxInt = 1;
    if (!ev.recordedStations) ev.recordedStations = {};
    for (const st of this.stations) {
      // Lo que le tocó a la estación con este sismo (con otro sismo a la vez, la estación puede marcar el otro)
      const level = scenario?.levels ? scenario.levels.get((st.code || '').trim().toUpperCase()) : { pga: st.simPga, int: st.simInt };
      if (!level) continue;
      const pga = Number(level.pga || 0);
      const intensity = Number(level.int || 0);
      if (intensity < 1) continue;
      if (!SeismicMonitorEngine.isRaspberryShake(st)) {
        if (intensity > (st.maxEventInt || 0)) st.maxEventInt = intensity;
        const code = (st.code || '').trim().toUpperCase();
        const prev = ev.recordedStations[code];
        if (code && (!prev || intensity > prev.int || (intensity === prev.int && pga > prev.pga))) {
          ev.recordedStations[code] = { code, lat: st.lat, lon: st.lon, site: st.site || code, state: st.state, int: intensity, pga: Number(pga.toFixed(3)) };
        }
      }
      const region = st.state || st.site || t('geo.seismicRegion');
      if (!regionMap.has(region) || regionMap.get(region).int < intensity) regionMap.set(region, { name: region, int: intensity, pga });
      maxPga = Math.max(maxPga, pga);
      maxInt = Math.max(maxInt, intensity);
    }
    return { maxPga, maxInt };
  }

  /** Máximos por estado de un sismo en curso (se olvidan los de sismos que ya terminaron) */
  eventRegionPeaks(ev) {
    if (!this.regionPeaks) this.regionPeaks = new Map();
    for (const id of this.regionPeaks.keys()) {
      if (!(this.state.activeEvents || []).some((active) => active.id === id)) this.regionPeaks.delete(id);
    }
    if (!this.regionPeaks.has(ev.id)) this.regionPeaks.set(ev.id, { regions: new Map(), maxInt: 1, maxPga: 0 });
    return this.regionPeaks.get(ev.id);
  }

  updateSimulation(dt) {
    this.state.simTime += dt;

    // Actualización continua de sectorización de alertas (cajas delimitadoras)
    this.updateAlertSectorization();

    // Sacudida de las estaciones en una simulación realista: empieza en el origen, antes de que se declare el sismo
    this.updateScenarioMotion();

    // Los demás sismos en curso (detecciones simultáneas) también avanzan sus ondas y concluyen a su tiempo
    this.updateOtherActiveEvents(performance.now());

    if (this.state.activeEvent) {
      const ev = this.state.activeEvent;
      const now = performance.now();
      const elapsedS = (now - ev.startTime) / 1000;
      this.advanceWaveFronts(ev, elapsedS);

      // =====================================================================
      // Solo las simulaciones generan variaciones; los eventos reales usan las estimaciones del servidor.
      // =====================================================================
      if (ev.simulated && !ev.scenarioDriven && !ev.confirmed && !ev.finalized && elapsedS < 150.0) {
        if (!ev.lastRefineElapsedS) ev.lastRefineElapsedS = 0;
        const timeSinceLastRefine = elapsedS - ev.lastRefineElapsedS;
        // Intervalos dinámicos progresivos entre reportes sucesivos (~3 a 5 segundos)
        const currentReport = Number(ev.reportNumber || 1);
        const requiredInterval = currentReport === 1 ? 2.5 : (currentReport <= 3 ? 3.5 : 4.5);

        if (timeSinceLastRefine >= requiredInterval) {
          ev.lastRefineElapsedS = elapsedS;
          ev.reportNumber = currentReport + 1;

          // Variación y recalculo dinámico del epicentro conforme más estaciones son alcanzadas
          const progressFactor = Math.min(1.0, elapsedS / 45.0);
          const jitterLat = Number((Math.sin(elapsedS * 1.6 + (ev.targetLat * 8)) * (1.0 - progressFactor * 0.75) * 0.06).toFixed(3));
          const jitterLon = Number((Math.cos(elapsedS * 1.4 + (ev.targetLon * 8)) * (1.0 - progressFactor * 0.75) * 0.06).toFixed(3));

          this.recalculateEpicenter(ev, ev.targetLat + jitterLat, ev.targetLon + jitterLon);

          // Variación y ajuste de profundidad
          const jitterDepth = Math.round(Math.sin(elapsedS * 0.85) * (1.0 - progressFactor * 0.65) * 5);
          ev.depth = Math.max(3, Math.round(ev.targetDepth + jitterDepth));

          // Variación y cálculo de magnitud mediante se calcula el sismo (fluctuación real de ±0.1 a ±0.2)
          const jitterMag = Number((Math.sin(elapsedS * 1.1) * (1.0 - progressFactor * 0.7) * 0.2).toFixed(1));
          ev.mag = Math.max(1.8, Number((ev.targetMag + jitterMag).toFixed(1)));

          // Recalcular ubicación nominal precisa para las nuevas coordenadas
          ev.location = this.resolveMexicanLocation(ev.lat, ev.lon);
          ev.lastReportTime = now;
          ev.status = 'IN_PROGRESS';
          ev.confirmed = false;

          // Recalcular intensidad estimada máxima para la interfaz de forma físicamente realista
          const newInt = (ev.mag >= 7.8 ? 9
            : ev.mag >= 7.2 ? 8
            : ev.mag >= 6.5 ? 7
            : ev.mag >= 5.8 ? 6
            : ev.mag >= 5.0 ? 5
            : ev.mag >= 4.2 ? 4
            : ev.mag >= 3.4 ? 3
            : ev.mag >= 2.6 ? 2 : 1);
          ev.maxIntensity = newInt;
          this.state.highestIntensity = newInt;

          // Emitir de inmediato a la UI para actualizar la tarjeta y los campos en tiempo real
          this.onStateChange(this.getStateSnapshot());
        }
      }

      if (!ev.finalized) {
        this.state.mode = ev.confirmed || ev.status === 'CONFIRMED' ? "CONFIRMED" : "EVALUATION";
      }

      let maxPga = 0;
      let maxInt = 1;
      const regionMap = new Map();
      const isSim = Boolean(this.state.simulationMode);
      const nowMs = monitorNow(); // en una reproducción, los paquetes son de esa fecha

      // Radio perceptible físico máximo para la magnitud del sismo actual
      const maxPerceptibleRadiusKm = Math.min(500, Math.max(30, 25 * Math.pow(1.85, (ev.mag || 3.8) - 2.5)));

      // Calcular propagación física sobre las estaciones (tanto en sismos simulados como reales).
      // En la simulación realista la sacudida ya la calculó el escenario: aquí solo se registra para el sismo
      const evScenario = ev.scenarioDriven ? this.scenarioOf(ev) : null;
      if (evScenario) {
        ({ maxPga, maxInt } = this.recordScenarioStations(ev, regionMap, evScenario));
      } else this.stations.forEach((st) => {
        if (!isSim && !st.maxEventInt && (!st.packetCount || st.packetCount <= 0 || st.status === 'Sin datos')) return;

        // Comprobar decaimiento por inactividad de paquetes reales (> 20s)
        if (!isSim && st.lastPacketTime && nowMs - new Date(st.lastPacketTime).getTime() > 20000) {
          st.pga = Number((Math.max(0, (st.pga || 0) * 0.90)).toFixed(4));
          if (st.pga < 0.001) st.pga = 0.000;
          st.amp = st.pga * 100;
        }

        const dLat = (st.lat - ev.lat) * 111.0;
        const dLon = (st.lon - ev.lon) * 111.0 * Math.cos((ev.lat * Math.PI) / 180);
        const distKm = Math.hypot(dLat, dLon);
        const hypDistKm = Math.hypot(distKm, ev.depth || 15);

        // Estaciones fuera del radio físico perceptible o donde la onda aún no llega no registran sacudida
        const isWithinPerceptibleZone = distKm <= maxPerceptibleRadiusKm;

        if (distKm <= sReachKm(ev) && isWithinPerceptibleZone) {
          // 1. LA ONDA S HA ALCANZADO LA ESTACIÓN (Sacudida Principal)
          if (!st.swaveHitTime) st.swaveHitTime = now;

          const dtSec = (now - st.swaveHitTime) / 1000;
          // Duración de la meseta de máxima aceleración en función de la magnitud (Item 28)
          const plateauSec = Math.max(2.0, (ev.mag - 3.5) * 4.0);
          // Constante de tiempo tau para decaimiento exponencial de la coda sísmica (Item 28)
          const tauSec = Math.max(5.0, 4.0 * Math.pow(10, (ev.mag - 4.0) * 0.22) * (1 + distKm / 250));

          let envelope = 1.0;
          if (dtSec < 0.8) {
            envelope = Math.max(0.1, dtSec / 0.8); // Subida rápida al paso de S
          } else if (dtSec <= 0.8 + plateauSec) {
            envelope = 1.0; // Meseta de máxima energía sostenida
          } else {
            // Decaimiento exponencial de coda hacia ruido de fondo
            envelope = Math.exp(-(dtSec - 0.8 - plateauSec) / tauSec);
          }

          const basePga = expectedPgaGal(ev.mag, hypDistKm, ev.depth || 15);
          const osc = (0.85 + 0.3 * Math.sin(this.state.simTime * 8 + (st.lon * 5))) * envelope;
          const pga = Math.max(0.001, basePga * osc);
          const localInt = pgaToMercalli(pga);

          if (isSim) {
            st.simPga = Number(pga.toFixed(3));
            st.simAmp = st.simPga * 100;
            st.simInt = localInt;
            st.simStaltaTriggered = false;
          }

          // Límite físico de intensidad a esta distancia (elimina picos espurios de ruido)
          const maxIntAtDist = maxIntensityAtDistance(ev.mag, distKm);
          const rawEffInt = isSim ? Number(st.simInt || 0) : Number(st.int || 0);
          const effInt = Math.min(maxIntAtDist, rawEffInt);
          const effPga = isSim ? Number(st.simPga || 0) : Number(st.pga || 0);
          const isAm = SeismicMonitorEngine.isRaspberryShake(st);

          const hasRealSignal = isSim || SeismicMonitorEngine.isSeismicMotion(
            st.pga || 0,
            Number(st.staLtaRatio || (st.staLta && st.staLta.ratio) || 1.0),
            Boolean(st.triggered || st.staltaTriggered),
            isAm,
            SeismicMonitorEngine.isMexicanIG(st),
            SeismicMonitorEngine.isElSalvador(st)
          );

          if (hasRealSignal && effInt > 0) {
            this.checkAndTriggerStationIntensityPulse(st, effInt, effPga);
          }

          // Registrar estación para el visor de intensidades (descartando estaciones AM y lejanas)
          if (hasRealSignal && effInt >= 1 && !isAm) {
            if (effInt > (st.maxEventInt || 0)) {
              st.maxEventInt = effInt;
            }
            const stCode = (st.code || '').trim().toUpperCase();
            if (stCode) {
              if (!ev.recordedStations) ev.recordedStations = {};
              const prev = ev.recordedStations[stCode];
              if (!prev || effInt > prev.int || (effInt === prev.int && effPga > prev.pga)) {
                ev.recordedStations[stCode] = {
                  code: stCode,
                  lat: st.lat,
                  lon: st.lon,
                  site: st.site || stCode,
                  state: st.state,
                  int: effInt,
                  pga: Number(effPga.toFixed(3)),
                };
              }
            }
          }

          const regName = st.state || st.site || t('geo.seismicRegion');
          if (!regionMap.has(regName) || regionMap.get(regName).int < effInt) {
            regionMap.set(regName, { name: regName, int: effInt, pga: effPga });
          }

          if (effPga > maxPga) maxPga = effPga;
          if (effInt > maxInt) maxInt = effInt;
        } else if (distKm <= pReachKm(ev) && isWithinPerceptibleZone) {
          // 2. LA ONDA P HA ALCANZADO LA ESTACIÓN
          const pga = Math.max(0.04, expectedPgaGal(ev.mag, hypDistKm, ev.depth || 15) * P_AMPLITUDE_RATIO);
          const localInt = pgaToMercalli(pga);

          if (isSim) {
            st.simStaltaTriggered = true;
            st.simPga = Number(pga.toFixed(3));
            st.simAmp = st.simPga * 40;
            st.simInt = localInt;
          }

          const maxIntAtDist = maxIntensityAtDistance(ev.mag, distKm);
          const rawEffInt = isSim ? Number(st.simInt || 0) : Number(st.int || 0);
          const effInt = Math.min(maxIntAtDist, rawEffInt);
          const effPga = isSim ? Number(st.simPga || 0) : Number(st.pga || 0);
          const isAm = SeismicMonitorEngine.isRaspberryShake(st);

          const hasRealSignal = isSim || SeismicMonitorEngine.isSeismicMotion(
            st.pga || 0,
            Number(st.staLtaRatio || (st.staLta && st.staLta.ratio) || 1.0),
            Boolean(st.triggered || st.staltaTriggered),
            isAm,
            SeismicMonitorEngine.isMexicanIG(st),
            SeismicMonitorEngine.isElSalvador(st)
          );

          if (hasRealSignal && effInt > 0) {
            this.checkAndTriggerStationIntensityPulse(st, effInt, effPga);
          }

          // Registrar estación para el visor de intensidades post-evento solo con sacudida real
          if (hasRealSignal && effInt >= 1 && !isAm) {
            const stCode = (st.code || '').trim().toUpperCase();
            if (stCode) {
              if (!ev.recordedStations) ev.recordedStations = {};
              const prev = ev.recordedStations[stCode];
              if (!prev || effInt > prev.int || (effInt === prev.int && effPga > prev.pga)) {
                ev.recordedStations[stCode] = {
                  code: stCode,
                  lat: st.lat,
                  lon: st.lon,
                  site: st.site || stCode,
                  state: st.state,
                  int: effInt,
                  pga: Number(effPga.toFixed(3)),
                };
              }
            }
          }

          if (effPga > maxPga) maxPga = effPga;
          if (effInt > maxInt) maxInt = effInt;
        } else {
          // 3. Estación a la que la onda no ha llegado o fuera de la zona donde se siente: lo que marque es su ruido
          // (o algo ajeno al sismo) y no cuenta en la intensidad del sismo
          if (isSim) {
            st.simPga = 0.000;
            st.simAmp = 0.000;
            st.simInt = 0;
            st.simStaltaTriggered = false;
          } else {
            st.wavePga = 0.000;
            st.waveInt = 0;
          }
        }
      });

      // Lo máximo que registró cada estado durante el sismo: el panel no baja ni parpadea mientras dura
      const peaks = this.eventRegionPeaks(ev);
      for (const region of regionMap.values()) {
        const peak = peaks.regions.get(region.name);
        peaks.regions.set(region.name, {
          name: region.name,
          int: Math.max(region.int, peak?.int ?? 0),
          pga: Number(Math.max(region.pga, peak?.pga ?? 0).toFixed(1)),
        });
      }
      peaks.maxInt = Math.max(peaks.maxInt, maxInt);
      // Lo máximo que registraron sus estaciones: si rebasa la estimada, la tarjeta y el narrador la toman
      ev.observedMaxInt = peaks.maxInt;
      peaks.maxPga = Math.max(peaks.maxPga, maxPga);

      this.state.realtimeMaxPga = peaks.maxPga;
      this.state.realtimeMaxInt = peaks.maxInt;
      this.state.maxPga = Math.max(this.state.maxPga, maxPga);

      this.checkAndPlayModerateMeow(ev, maxInt);

      // Ordenar regiones por mayor sacudida para la UI
      this.state.topRegions = Array.from(peaks.regions.values())
        .sort((a, b) => b.int - a.int || b.pga - a.pga)
        .slice(0, 8);

      // Estado 5: Reporte Final tras completar la propagación (~240s o > 900km)
      if (elapsedS >= 240 && !ev.finalized) {
        ev.finalized = true;
        this.state.mode = "FINAL_REPORT";
        this.audioManager.playReportIssued(true);

        // Locución de Reporte de Intensidad (Plantilla 4)
        if (this.audioManager && this.state.topRegions && this.state.topRegions.length > 0) {
          const topReg = this.state.topRegions[0];
          const intKeys = ['', 'intensity.1', 'intensity.2', 'intensity.3', 'intensity.4', 'intensity.5', 'intensity.6', 'intensity.7', 'intensity.8', 'intensity.9', 'intensity.10'];
          const intName = t(intKeys[topReg.int] || 'intensity.4');
          // Solo los estados que alcanzaron esa intensidad, para que el aviso sea corto
          const regNames = this.state.topRegions.filter((r) => r.int === topReg.int).slice(0, NARRATION.intensityRegions).map((r) => r.name);
          setTimeout(() => {
            this.audioManager.narrateIntensity(intName, regNames, topReg.int);
          }, 1200);
        }

        this.onStateChange(this.getStateSnapshot());
      }

      // Estado 6: Conclusión completa del evento (~300s). El evento queda archivado en el historial; si había otro
      // sismo en curso, ese sigue
      if (elapsedS >= 300) {
        console.log(`[MonitorEngine] Propagación del evento ${ev.id} concluida (${elapsedS.toFixed(1)}s). Conclusión y retorno a monitoreo normal.`);
        this.clearActiveEvent(ev.id);
        return;
      }
    }

    // Actualización y animación continua suave del color de las estaciones ("leve no tan directo")
    this.updateStationColors(dt);
  }

  /**
   * Frentes de onda P y S de un sismo en curso a `elapsedS` segundos de su origen, con el modelo de tiempos de viaje
   * desde su profundidad: en uno profundo primero sale la P y, varios segundos después, la S (`sAscent` es lo que lleva
   * del camino a la superficie)
   */
  advanceWaveFronts(ev, elapsedS) {
    const given = Number(ev.depth ?? 10);
    const depth = Number.isFinite(given) ? given : 10;
    ev.pRadiusKm = frontRadiusKm(elapsedS, depth, 'P');
    ev.sRadiusKm = frontRadiusKm(elapsedS, depth, 'S');
    ev.sAscent = sWaveAscent(elapsedS, depth);
    // Se confirma con la S ya en las estaciones: si todavía va subiendo, sus ondas se ven desde antes de confirmarse
    if (ev.sAscent > 0) ev.wavesShown = true;
    // En un sismo real las estaciones se registran con las distancias sin profundidad (6.0 y 3.5 km/s)
    if (!ev.simulated) {
      ev.pReachKm = elapsedS * ev.pSpeedKm;
      ev.sReachKm = elapsedS * ev.sSpeedKm;
    }
  }

  /**
   * Sismos simultáneos: `updateSimulation` sigue con las estaciones al más reciente, pero cada uno de los otros también
   * avanza sus ondas, pasa a reporte final a los 240 s y concluye a los 300 s sin llevarse a los demás
   */
  updateOtherActiveEvents(now) {
    for (const ev of [...(this.state.activeEvents || [])]) {
      if (ev === this.state.activeEvent) continue;
      const elapsedS = (now - ev.startTime) / 1000;
      this.advanceWaveFronts(ev, elapsedS);
      // Con varias simulaciones a la vez, cada sismo simulado registra lo que sintieron las estaciones con él
      const scenario = ev.scenarioDriven ? this.scenarios?.get(ev.id) : null;
      if (scenario) this.recordScenarioStations(ev, new Map(), scenario);
      if (elapsedS >= 240) ev.finalized = true;
      if (elapsedS >= 300) {
        console.log(`[MonitorEngine] Propagación del evento ${ev.id} concluida (${elapsedS.toFixed(1)}s).`);
        this.clearActiveEvent(ev.id);
      }
    }
  }

  // =========================================================================
  // RENDERIZADO VISUAL A 60 FPS (CANVAS 2D ACELERADO)
  // =========================================================================

  render() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    this.updateShakeMap(performance.now());

    // 1. Mapa base y costas con alerta de tsunami
    this.renderMap(ctx, w, h, performance.now());

    // 1.5. Cajas Delimitadoras de Alerta Sísmica (Bounding Boxes / Polígonos de Sectorización)
    // Parpadean intensamente en fase preliminar/alerta y desaparecen al confirmarse
    this.renderAlertBoundingBoxes(ctx, w, h);

    // 1.6. Pulsos de las estaciones que registran movimiento (debajo de las ondas y de las propias estaciones)
    this.renderStationPulses(ctx, w, h);

    const activeList = (this.state.activeEvents && this.state.activeEvents.length > 0)
      ? this.state.activeEvents
      : (this.state.activeEvent ? [this.state.activeEvent] : []);
    const now = performance.now();
    const waveList = activeList.filter((ev) => !SeismicMonitorEngine.isEstimating(ev, now));

    // 2. Sombreado de las ondas (debajo de las estaciones para no alterar sus colores)
    for (const ev of waveList) this.renderWaveShading(ctx, w, h, ev);

    // 3. Marcadores de Estaciones Sísmicas
    this.renderStations(ctx, w, h);

    // 4. Intensidades Máximas por Centro de Estado / Región en Historial y Modo Resumen
    this.renderRegionalIntensityBadges(ctx, w, h);

    // 5. Por encima de todo: frentes de onda, epicentro en estimación y 'X' del epicentro
    for (const estimation of this.getEstimations(activeList, now)) this.renderEstimation(ctx, w, h, estimation, now);
    for (const ev of waveList) this.renderSeismicWaves(ctx, w, h, ev);
    if (activeList.length === 0 && this.tsunamiAlerts.length > 0) {
      this.renderTsunamiEpicenters(ctx, w, h);
    } else if (activeList.length === 0 && this.state.lastSavedEvent && !this.hasActiveShakingDetection()) {
      // 5.1 Epicentro del último evento concluido: Cruz 'X' roja con contorno crema/amarillo parpadeante
      this.renderLastSavedEpicenter(ctx, w, h);
    }
  }

  /** Coloca la imagen del mapa donde va en la vista y, encima, las costas con alerta de tsunami */
  renderMap(ctx, w, h, now) {
    const view = this.mapView(w, h);
    if (this.needsMapRedraw(view, now)) this.updateMapCache(w, h);
    const { x, y, scale, left, top, pixelRatio } = this.mapCacheView;
    const stretch = view.scale / scale;
    // En píxeles enteros de la pantalla, para que las líneas no pierdan nitidez al mover el mapa
    const dpr = window.devicePixelRatio || 1;
    const snap = (value) => Math.round(value * dpr) / dpr;
    const place = (layer) => ctx.drawImage(layer, snap(view.x + (left - x) * stretch), snap(view.y + (top - y) * stretch),
      (layer.width / pixelRatio) * stretch, (layer.height / pixelRatio) * stretch);
    place(this.mapCacheCanvas);
    // Aparecen y desaparecen, encendidas el doble que la X del epicentro
    if (this.tsunamiCoasts.length > 0 && this.tsunamiLayer?.width > 0 && isTsunamiBlinkVisible()) place(this.tsunamiLayer);
  }

  /**
   * true si ya no sirve la imagen del mapa: cambió lo que muestra, la vista se salió de ella, el zoom cambió mucho o el
   * mapa se quedó quieto en otro lugar
   */
  needsMapRedraw(view, now) {
    const differs = (other) => !other || other.x !== view.x || other.y !== view.y || other.scale !== view.scale;
    if (differs(this.lastMapView)) this.mapMovedAt = now;
    this.lastMapView = view;

    const drawn = this.mapCacheView;
    if (this.mapCacheDirty || !drawn) return true;
    const stretch = view.scale / drawn.scale;
    if (Math.max(stretch, 1 / stretch) > MAP_CACHE.maxStretch) return true;
    if (view.west < drawn.west || view.east > drawn.east || view.north > drawn.north || view.south < drawn.south) return true;
    return differs(drawn) && now - this.mapMovedAt >= MAP_CACHE.settleMs;
  }

  updateMapCache(w, h) {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAP_CACHE.maxPixelRatio);
    const margin = (size) => Math.ceil(size * MAP_CACHE.margin * pixelRatio) / pixelRatio;
    const view = this.mapView(w, h, margin(w), margin(h));
    const prepare = (canvas) => {
      const width = Math.max(1, Math.ceil((view.right - view.left) * pixelRatio));
      const height = Math.max(1, Math.ceil((view.bottom - view.top) * pixelRatio));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, -view.left * pixelRatio, -view.top * pixelRatio);
      return ctx;
    };
    this.renderMapBase(prepare(this.mapCacheCanvas), w, h, view);
    // Las costas con alerta de tsunami van en su propia capa para poder parpadear
    if (this.tsunamiCoasts.length > 0) {
      this.tsunamiLayer ??= document.createElement('canvas');
      const ctx = prepare(this.tsunamiLayer);
      ctx.clearRect(view.left, view.top, view.right - view.left, view.bottom - view.top);
      this.renderTsunamiCoasts(ctx, w, h);
    } else if (this.tsunamiLayer) {
      this.tsunamiLayer.width = 0; // sin alertas se libera su memoria
    }
    this.mapCacheView = { ...view, pixelRatio };
    this.mapCacheDirty = false;
  }

  /** Dibuja el mapa base en toda la vista `view`, que abarca más que el lienzo de `w` por `h` */
  renderMapBase(ctx, w, h, view) {
    const { colors } = this.mapLayers;
    ctx.save();
    this.mapLayers.drawSea(ctx, view, this.mapView(w, h));

    if (this.activeMapRegion === 'japan') {
      // Cobertura cartográfica de Japón (Tohoku, Kanto, etc.); se descarga la primera vez que se ve
      if (this.maps.japan) {
        ctx.fillStyle = colors.land;
        ctx.strokeStyle = colors.line;
        ctx.lineWidth = this.mapLayers.lineWidth(view);
        ctx.lineJoin = 'round';
        this.renderFeatureCollection(ctx, this.maps.japan, w, h);
      } else {
        this.loadMap('japan', '/desing/map/jp.json');
      }
    } else {
      // Resto del mundo: solo con un sismo de otro país; se descarga la primera vez que la vista sale de América
      if (this.isInternationalView()) {
        if (this.maps.world) {
          ctx.fillStyle = colors.nearLand;
          ctx.strokeStyle = colors.nearLine;
          ctx.lineWidth = 0.75;
          this.renderWorldLayer(ctx, w, h);
        } else if (this.showsBeyondAmericas(view)) {
          this.loadWorldMap();
        }
      }
      this.mapLayers.drawLand(ctx, view);
      // Intensidades del sismo en curso, solo en tierra y debajo de los estados y las fronteras
      const shaking = this.shakeHexes?.hexes.length > 0;
      if (shaking) this.renderShakeMap(ctx, w, h, view);
      this.mapLayers.drawLines(ctx, view, shaking);
    }

    ctx.restore();
  }

  renderFeatureCollection(ctx, fc, w, h) {
    if (!fc) return;
    const items = fc.features || fc.geometries || [];
    for (const feature of items) {
      const geom = feature.geometry || feature;
      if (!geom) continue;
      ctx.save();
      if (geom.type === "Polygon") {
        this.drawPolygon(ctx, geom.coordinates, w, h);
      } else if (geom.type === "MultiPolygon") {
        for (const poly of geom.coordinates) {
          this.drawPolygon(ctx, poly, w, h);
        }
      }
      ctx.restore();
    }
  }

  // =========================================================================
  // COSTAS CON ALERTA DE TSUNAMI
  // =========================================================================

  setTsunamiAlerts(alerts) {
    this.tsunamiAlerts = alerts;
    this.updateTsunamiCoasts();
  }

  updateTsunamiCoasts() {
    // Los niveles más peligrosos se dibujan al final, encima de los demás
    this.tsunamiCoasts = this.tsunamiAlerts
      .flatMap((alert) => alert.areas.map((area) => ({ level: area.level, lines: this.mapLayers.coastOf(area, alert.coast) })))
      .sort((a, b) => tsunamiRank(a.level) - tsunamiRank(b.level));
    this.mapCacheDirty = true;
  }

  /** Aleja el mapa para ver todas las costas, salvo que haya un sismo en curso */
  showTsunamiCoasts() {
    if (this.state.activeEvent) return;
    this.activeMapRegion = 'mexico';
    this.returnToDefaultView();
  }

  renderTsunamiCoasts(ctx, w, h) {
    if (this.activeMapRegion === 'japan') return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(4, Math.min(8, h * 0.007));
    for (const { level, lines } of this.tsunamiCoasts) {
      ctx.strokeStyle = tsunamiLevel(level).color;
      ctx.beginPath();
      for (const line of lines) {
        line.forEach(([lon, lat], i) => {
          const { x, y } = this.geoToCanvas(lon, lat, w, h);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  renderTsunamiEpicenters(ctx, w, h) {
    for (const { quake } of this.tsunamiAlerts) {
      // Los mapas de América y de Japón usan proyecciones distintas
      if (quake.lon > 50 !== (this.activeMapRegion === 'japan')) continue;
      const { x, y } = this.geoToCanvas(quake.lon, quake.lat, w, h);
      this.drawEpicenterX(ctx, x, y);
    }
  }

  // =========================================================================
  // MAPA DE INTENSIDADES DEL SISMO (SOLO DONDE SE SIENTE)
  // =========================================================================

  /**
   * Intensidad Mercalli esperada a cierta distancia del epicentro, sin redondear: la de la aceleración que registra
   * ahí una estación (la misma relación de la simulación, sin el efecto del suelo de cada estación)
   */
  static expectedIntensityValue(mag, depthKm, distKm) {
    return pgaToContinuousMmi(expectedPgaGal(mag, Math.hypot(distKm, depthKm), depthKm));
  }

  /** Intensidad Mercalli esperada a cierta distancia del epicentro */
  static expectedIntensity(mag, depthKm, distKm) {
    return Math.round(SeismicMonitorEngine.expectedIntensityValue(mag, depthKm, distKm));
  }

  /**
   * Intensidad máxima de los sismos confirmados en una malla geográfica. En cada punto manda lo mayor entre:
   * la esperada por la distancia al epicentro (que cerca de él sube hasta la máxima estimada del sismo) y lo que
   * registró cada estación, que se extiende a su alrededor y baja un grado cada `stationFalloffKm`.
   * @returns {{ west: number, north: number, cellDeg: number, cols: number, rows: number, values: Float32Array } | null}
   */
  computeShakeMap() {
    const events = (this.state.activeEvents || []).filter((ev) => ev.confirmed === true || ev.status === 'CONFIRMED');
    if (events.length === 0 || this.activeMapRegion === 'japan') return null;

    const visible = SHAKE_MAP.minIntensity - 0.5; // desde aquí se redondea a la mínima que se colorea
    const epicentralBoost = (src, distKm) => src.boost * Math.exp(-((distKm / SHAKE_MAP.epicentralKm) ** 2));
    // En el Valle de México la sacudida se amplifica por su suelo; en el promedio del valle domina el antiguo lago
    const valleySpot = { lat: MEXICO_VALLEY.lat, lon: MEXICO_VALLEY.lon, reachKm: MEXICO_VALLEY.radiusKm };
    const valleyIntensity = (src, distKm) => {
      const hypoKm = Math.hypot(distKm, src.depth);
      const pga = expectedPgaGal(src.mag, hypoKm, src.depth) * valleyAmplification(valleySpot.lat, valleySpot.lon, hypoKm, 'lake');
      return Math.min(src.maximum, pgaToContinuousMmi(pga) + epicentralBoost(src, distKm));
    };
    const sources = [];
    const valleySources = [];
    const stations = [];
    for (const ev of events) {
      if (!Number.isFinite(ev.lat) || !Number.isFinite(ev.lon) || !Number.isFinite(ev.mag)) continue;
      const depth = ev.depth ?? 10;
      const maximum = eventMaxIntensity(ev);
      const boost = Math.max(0, maximum - SeismicMonitorEngine.expectedIntensityValue(ev.mag, depth, 0));
      const reachKm = SeismicMonitorEngine.feltReachKm(ev.mag, depth, boost);
      const src = { lat: ev.lat, lon: ev.lon, mag: ev.mag, depth, maximum, boost, reachKm };
      // En un sismo profundo de intensidad desconocida solo se colorea lo que midieron las estaciones
      const estimated = !isIntensityUnknown(ev);
      if (estimated && reachKm > 0) sources.push(src);
      // El valle se colorea aunque quede fuera del alcance general del sismo
      if (estimated && valleyIntensity(src, greatCircleKm(ev.lat, ev.lon, valleySpot.lat, valleySpot.lon)) >= visible) valleySources.push(src);
      for (const rec of Object.values(ev.recordedStations || {})) {
        const intensity = Number(rec.int);
        if (!Number.isFinite(rec.lat) || !Number.isFinite(rec.lon) || !(intensity >= visible)) continue;
        stations.push({ lat: rec.lat, lon: rec.lon, intensity, reachKm: (intensity - visible) * SHAKE_MAP.stationFalloffKm });
      }
    }
    const spots = [...sources, ...stations, ...(valleySources.length > 0 ? [valleySpot] : [])];
    if (spots.length === 0) return null;

    // Extensión de la malla: todo lo que alcanzan los sismos y las estaciones
    let west = Infinity; let east = -Infinity; let south = Infinity; let north = -Infinity;
    for (const spot of spots) {
      const dLat = spot.reachKm / KM_PER_DEG;
      const dLon = spot.reachKm / (KM_PER_DEG * Math.max(0.2, Math.cos((spot.lat * Math.PI) / 180)));
      west = Math.min(west, spot.lon - dLon); east = Math.max(east, spot.lon + dLon);
      south = Math.min(south, spot.lat - dLat); north = Math.max(north, spot.lat + dLat);
    }
    west = Math.max(west, -125); east = Math.min(east, -75); south = Math.max(south, 5); north = Math.min(north, 36);
    if (!(east > west && north > south)) return null;
    const cellDeg = Math.max(SHAKE_MAP.cellDeg, Math.max(east - west, north - south) / SHAKE_MAP.maxCells);
    const cols = Math.ceil((east - west) / cellDeg);
    const rows = Math.ceil((north - south) / cellDeg);
    const values = new Float32Array(cols * rows);

    // Recorre las celdas que alcanza un punto y deja en cada una la intensidad mayor
    const spread = (spot, intensityAt) => {
      const cos = Math.max(0.2, Math.cos((spot.lat * Math.PI) / 180));
      const dLat = spot.reachKm / KM_PER_DEG;
      const dLon = spot.reachKm / (KM_PER_DEG * cos);
      const r0 = Math.max(0, Math.floor((north - spot.lat - dLat) / cellDeg));
      const r1 = Math.min(rows - 1, Math.ceil((north - spot.lat + dLat) / cellDeg));
      const c0 = Math.max(0, Math.floor((spot.lon - dLon - west) / cellDeg));
      const c1 = Math.min(cols - 1, Math.ceil((spot.lon + dLon - west) / cellDeg));
      for (let r = r0; r <= r1; r++) {
        const lat = north - (r + 0.5) * cellDeg;
        const dyKm = (lat - spot.lat) * KM_PER_DEG;
        const rowCos = Math.cos((((lat + spot.lat) / 2) * Math.PI) / 180) * KM_PER_DEG;
        for (let c = c0; c <= c1; c++) {
          const lon = west + (c + 0.5) * cellDeg;
          const distKm = Math.hypot((lon - spot.lon) * rowCos, dyKm);
          if (distKm > spot.reachKm) continue;
          const intensity = intensityAt(distKm, lat, lon);
          const i = r * cols + c;
          if (intensity > values[i]) values[i] = intensity;
        }
      }
    };
    for (const src of sources) {
      // La intensidad solo depende de la distancia: se tabula por kilómetro para no calcularla en cada celda
      const table = new Float32Array(Math.ceil(src.reachKm) + 2);
      for (let km = 0; km < table.length; km++) {
        table[km] = Math.min(src.maximum, SeismicMonitorEngine.expectedIntensityValue(src.mag, src.depth, km) + epicentralBoost(src, km));
      }
      spread(src, (distKm) => table[Math.round(distKm)]);
    }
    for (const src of valleySources) spread(valleySpot, (_distKm, lat, lon) => valleyIntensity(src, greatCircleKm(src.lat, src.lon, lat, lon)));
    for (const st of stations) spread(st, (distKm) => st.intensity - distKm / SHAKE_MAP.stationFalloffKm);
    return { west, north, cellDeg, cols, rows, values };
  }

  /** Intensidad (redondeada) del mapa en un punto; 0 fuera de la zona donde se siente */
  static shakeIntensityAt(map, lat, lon) {
    if (!map) return 0;
    const r = Math.floor((map.north - lat) / map.cellDeg);
    const c = Math.floor((lon - map.west) / map.cellDeg);
    if (r < 0 || c < 0 || r >= map.rows || c >= map.cols) return 0;
    const intensity = Math.min(10, Math.round(map.values[r * map.cols + c]));
    return intensity >= SHAKE_MAP.minIntensity ? intensity : 0;
  }

  /**
   * Hexágonos con los que se colorea el mapa: una malla fija (no se mueve al actualizarse el sismo) en la misma
   * proyección del mapa, para que se vean regulares. Cada hexágono toma la intensidad de su centro y solo se
   * conservan los que se colorean.
   * @returns {{ radiusDeg: number, cos: number, hexes: { lon: number, lat: number, level: number }[] } | null}
   */
  buildShakeHexes(map) {
    if (!map) return null;
    // Relación entre los grados de longitud y de latitud en pantalla (la proyección del mapa)
    const a = this.geoToCanvas(-100, 20, 1000, 1000);
    const b = this.geoToCanvas(-99, 20, 1000, 1000);
    const c = this.geoToCanvas(-100, 21, 1000, 1000);
    const cos = (b.x - a.x) / (a.y - c.y) || Math.cos((22.75 * Math.PI) / 180);

    const east = map.west + map.cols * map.cellDeg;
    const south = map.north - map.rows * map.cellDeg;
    const areaDeg = (east - map.west) * cos * (map.north - south);
    let radiusDeg = SHAKE_MAP.hexKm / KM_PER_DEG;
    const hexArea = (r) => 2.598 * r * r;
    if (areaDeg / hexArea(radiusDeg) > SHAKE_MAP.maxHexes) radiusDeg = Math.sqrt(areaDeg / SHAKE_MAP.maxHexes / 2.598);

    // Hexágonos con punta arriba: columnas cada √3·r (en x proyectada = lon·cos) y filas cada 1.5·r
    const dx = Math.sqrt(3) * radiusDeg;
    const dy = 1.5 * radiusDeg;
    const hexes = [];
    for (let row = Math.floor(south / dy); row <= Math.ceil(map.north / dy); row++) {
      const lat = row * dy;
      const shift = (row & 1) ? dx / 2 : 0;
      for (let col = Math.floor((map.west * cos - shift) / dx); col <= Math.ceil((east * cos - shift) / dx); col++) {
        const lon = (col * dx + shift) / cos;
        const level = SeismicMonitorEngine.shakeIntensityAt(map, lat, lon);
        if (level >= SHAKE_MAP.minIntensity) hexes.push({ lon, lat, level });
      }
    }
    return { radiusDeg, cos, hexes };
  }

  /** Lo que define el mapa: si no cambia, no se vuelve a calcular */
  shakeMapSignature() {
    if (this.activeMapRegion === 'japan') return '';
    return (this.state.activeEvents || [])
      .filter((ev) => ev.confirmed === true || ev.status === 'CONFIRMED')
      .map((ev) => [ev.id, ev.lat, ev.lon, ev.mag, ev.depth, eventMaxIntensity(ev), isIntensityUnknown(ev),
        ...Object.values(ev.recordedStations || {}).map((rec) => `${rec.code}:${rec.int}`)].join('|'))
      .join('#');
  }

  updateShakeMap(now) {
    if (now - this.lastShakeMapUpdate < SHAKE_MAP.refreshMs) return;
    this.lastShakeMapUpdate = now;
    const key = this.shakeMapSignature();
    if (key === this.shakeMapKey) return;
    this.shakeMapKey = key;
    this.shakeMap = key ? this.computeShakeMap() : null;
    this.shakeHexes = this.buildShakeHexes(this.shakeMap);
    this.mapCacheDirty = true;
  }

  /** Dibuja los hexágonos recortados a la tierra de México y Centroamérica */
  renderShakeMap(ctx, w, h, view) {
    const { radiusDeg, hexes } = this.shakeHexes;
    // Radio en pantalla: la proyección es uniforme, así que basta medirlo en vertical
    const origin = this.geoToCanvas(-100, 20, w, h);
    // Medio píxel de más para que no se vea ninguna línea entre hexágonos vecinos
    const radiusPx = Math.abs(this.geoToCanvas(-100, 20 + radiusDeg, w, h).y - origin.y) + 0.5;
    const corners = [0, 1, 2, 3, 4, 5].map((k) => {
      const angle = ((60 * k - 90) * Math.PI) / 180;
      return [Math.cos(angle) * radiusPx, Math.sin(angle) * radiusPx];
    });
    const byLevel = new Map();
    for (const hex of hexes) {
      if (!byLevel.has(hex.level)) byLevel.set(hex.level, []);
      byLevel.get(hex.level).push(hex);
    }

    ctx.save();
    if (!this.mapLayers.clipToLand(ctx, view)) {
      ctx.restore();
      return;
    }
    // De menor a mayor intensidad: donde se tocan, queda encima la mayor
    for (const [level, group] of [...byLevel].sort((x, y) => x[0] - y[0])) {
      const [r, g, b] = mixRgb(getIntensityTheme(level).bg, this.mapLayers.colors.land, SHAKE_MAP.opacity);
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.beginPath();
      for (const hex of group) {
        const { x, y } = this.geoToCanvas(hex.lon, hex.lat, w, h);
        if (x < view.left - radiusPx || y < view.top - radiusPx || x > view.right + radiusPx || y > view.bottom + radiusPx) continue;
        ctx.moveTo(x + corners[0][0], y + corners[0][1]);
        for (let k = 1; k < 6; k++) ctx.lineTo(x + corners[k][0], y + corners[k][1]);
        ctx.closePath();
      }
      ctx.fill();
    }
    ctx.restore();
  }

  drawPolygon(ctx, rings, w, h) {
    for (const ring of rings) {
      if (!ring || ring.length < 3) continue;
      ctx.beginPath();
      const first = this.geoToCanvas(ring[0][0], ring[0][1], w, h);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < ring.length; i++) {
        const pt = this.geoToCanvas(ring[i][0], ring[i][1], w, h);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  // =========================================================================
  // ANIMACIÓN DE ESTIMACIÓN: ANTES DE CONFIRMARSE EL SISMO
  // =========================================================================

  /** Un sismo sin confirmar aún está estimando su epicentro: se anima en amarillo en lugar de mostrar la 'X' */
  static isEstimating(ev, now) {
    return Boolean(ev) && ev.confirmed !== true && ev.status !== 'CONFIRMED' && !ev.wavesShown && now - ev.startTime < ESTIMATION.eventTimeoutMs;
  }

  /** Opacidad (0 - 1) de los círculos según el tiempo desde que comenzó la estimación */
  static estimationAlpha(elapsedMs) {
    const phase = (Math.max(0, elapsedMs) % ESTIMATION.periodMs) / ESTIMATION.periodMs;
    return phase < ESTIMATION.onFraction ? 1 : Math.max(ESTIMATION.dimAlpha, 1 - (phase - ESTIMATION.onFraction) * 12);
  }

  /**
   * Epicentro tentativo de un posible sismo aún no declarado, o null para quitarlo.
   * @param {{ lat: number, lon: number, elapsedMs: number } | null} estimate
   */
  setCandidateEstimate(estimate) {
    if (!estimate || !Number.isFinite(estimate.lat) || !Number.isFinite(estimate.lon)) {
      this.candidateEstimate = null;
      return;
    }
    const now = performance.now();
    this.candidateEstimate = {
      lat: estimate.lat,
      lon: estimate.lon,
      originAt: now - Math.max(0, estimate.elapsedMs || 0),
      since: this.candidateEstimate?.since ?? now,
      updatedAt: now,
    };
  }

  /** La estimación vigente: caduca sola y cede el lugar al sismo en cuanto se declara */
  getCandidateEstimate(now) {
    const estimate = this.candidateEstimate;
    if (!estimate || this.state.activeEvent) return null;
    return now - estimate.updatedAt <= ESTIMATION.timeoutMs ? estimate : null;
  }

  /** Todo lo que se está estimando: sismos sin confirmar y el posible sismo aún no declarado */
  getEstimations(activeList, now) {
    const estimations = [];
    for (const ev of activeList) {
      if (!SeismicMonitorEngine.isEstimating(ev, now) || !Number.isFinite(ev.lat) || !Number.isFinite(ev.lon)) continue;
      ev.estimatingSince ??= now;
      estimations.push({ lat: ev.lat, lon: ev.lon, pRadiusKm: ev.pRadiusKm || 0, sRadiusKm: ev.sRadiusKm || 0, since: ev.estimatingSince });
    }
    const candidate = this.getCandidateEstimate(now);
    if (candidate) {
      const elapsedSec = (now - candidate.originAt) / 1000;
      estimations.push({
        lat: candidate.lat,
        lon: candidate.lon,
        pRadiusKm: elapsedSec * ESTIMATION.pSpeedKm,
        sRadiusKm: elapsedSec * ESTIMATION.sSpeedKm,
        since: candidate.since,
      });
    }
    return estimations;
  }

  /** Longitud en pixeles de una distancia en el mapa */
  kmToPix(km, lat, lon, w, h) {
    return Math.abs(this.geoToCanvas(lon + km / 111.0, lat, w, h).x - this.geoToCanvas(lon, lat, w, h).x);
  }

  /** Frentes P (fino) y S (grueso) desde el epicentro estimado */
  renderEstimation(ctx, w, h, estimation, now) {
    const { x, y } = this.geoToCanvas(estimation.lon, estimation.lat, w, h);
    ctx.save();
    ctx.globalAlpha = SeismicMonitorEngine.estimationAlpha(now - estimation.since);
    ctx.strokeStyle = ESTIMATION.color;
    for (const [km, lineWidth] of [[estimation.pRadiusKm, 0.8], [estimation.sRadiusKm, 1.4]]) {
      ctx.beginPath();
      ctx.arc(x, y, this.kmToPix(km, estimation.lat, estimation.lon, w, h), 0, Math.PI * 2);
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fillStyle = ESTIMATION.color;
    ctx.fill();
    ctx.restore();
  }

  /**
   * Color de la onda S según la intensidad máxima del evento en tiempo real (como en la foto de referencia); el de su
   * magnitud si es un sismo profundo de intensidad desconocida
   */
  getSWaveColor(ev) {
    if (isIntensityUnknown(ev)) return magnitudeColor(ev.mag);
    const evInt = Math.max(1, Math.min(10, Math.round(
      ev.maxIntensity || this.state.highestIntensity || this.state.realtimeMaxInt || (ev.mag >= 7.5 ? 9 : ev.mag >= 6.8 ? 8 : ev.mag >= 6.0 ? 7 : ev.mag >= 5.2 ? 5 : ev.mag >= 4.2 ? 4 : ev.mag >= 3.0 ? 3 : 2)
    )));
    return getIntensityTheme(evInt).bg;
  }

  /**
   * Relleno de la onda S, debajo de las estaciones: más fuerte en el centro cuando acaba de salir y, conforme crece, se
   * apaga hasta quedar solo cerca del borde, para no ensuciar el color de los estados
   */
  renderWaveShading(ctx, w, h, ev) {
    if (!ev || ev.lat === undefined || ev.lon === undefined) return;
    const { x: cx, y: cy } = this.geoToCanvas(ev.lon, ev.lat, w, h);
    const sRadPix = this.kmToPix(ev.sRadiusKm || 0, ev.lat, ev.lon, w, h);
    if (sRadPix <= 0) return;

    ctx.save();
    const sColor = this.getSWaveColor(ev);
    const { fullUntil, gone, center, middle, edge } = S_WAVE_FILL;
    const strength = Math.max(0, Math.min(1, (gone - sRadPix / h) / (gone - fullUntil)));
    const sGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, sRadPix);
    sGrad.addColorStop(0, hexToRgba(sColor, center * strength));
    sGrad.addColorStop(0.65, hexToRgba(sColor, 0.02 + (middle - 0.02) * strength));
    sGrad.addColorStop(1, hexToRgba(sColor, edge));
    ctx.beginPath();
    ctx.arc(cx, cy, sRadPix, 0, Math.PI * 2);
    ctx.fillStyle = sGrad;
    ctx.fill();
    ctx.restore();
  }

  /**
   * Renderizado de Ondas Sísmicas y Epicentro
   */
  renderSeismicWaves(ctx, w, h, targetEvent = null) {
    const ev = targetEvent || this.state.activeEvent;
    if (!ev || ev.lat === undefined || ev.lon === undefined) return;

    const pt = this.geoToCanvas(ev.lon, ev.lat, w, h);
    const cx = pt.x;
    const cy = pt.y;

    const ptEdgeP = this.geoToCanvas(ev.lon + ((ev.pRadiusKm || 0) / 111.0), ev.lat, w, h);
    const pRadPix = Math.abs(ptEdgeP.x - cx);

    const ptEdgeS = this.geoToCanvas(ev.lon + ((ev.sRadiusKm || 0) / 111.0), ev.lat, w, h);
    const sRadPix = Math.abs(ptEdgeS.x - cx);

    ctx.save();

    // 1. ONDA P (Frente Primario: Círculo fino cian / azul claro como en la foto)
    if (pRadPix > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, pRadPix, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(128, 216, 255, 0.85)";
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Indicador de Onda P en el borde superior
      if (pRadPix > 25) {
        ctx.fillStyle = "#80d8ff";
        ctx.font = `bold 9px ${UI_FONT}`;
        ctx.textAlign = "center";
        ctx.fillText("P", cx, cy - pRadPix - 3);
      }
    }

    // 2. ONDA S (Frente Secundario: Círculo de color según la intensidad del sismo)
    if (sRadPix > 0) {
      const sColor = this.getSWaveColor(ev);
      ctx.beginPath();
      ctx.arc(cx, cy, sRadPix, 0, Math.PI * 2);
      ctx.strokeStyle = sColor;
      ctx.lineWidth = 3.0;
      ctx.stroke();

      // Indicador de Onda S en el borde superior
      if (sRadPix > 20) {
        ctx.fillStyle = sColor;
        ctx.font = `bold 10px ${UI_FONT}`;
        ctx.textAlign = "center";
        ctx.fillText("S", cx, cy - sRadPix - 5);
      }
    }

    ctx.restore();

    // 3. La onda S todavía va subiendo: un anillo alrededor del epicentro se va llenando y, al completarse, sale su círculo
    if (ev.sAscent > 0) this.drawSWaveAscent(ctx, cx, cy, ev.sAscent, this.getSWaveColor(ev));

    // 4. MARCADOR DE EPICENTRO: 'X' roja con blanco mientras el sismo está en curso (sin texto debajo)
    this.drawEpicenterX(ctx, cx, cy, true, EPICENTER_X.detection);
  }

  /** Largo de los brazos de la 'X' del epicentro, en pixeles */
  epicenterArm() {
    return Math.max(12, Math.round(15 * Math.pow(this.zoom, 0.14)));
  }

  /**
   * Avance de la onda S hacia la superficie en un sismo profundo, como en los monitores japoneses: un arco con contorno
   * blanco que se llena en el sentido del reloj desde arriba. No parpadea con la 'X'
   * @param {number} progress 0 - 1
   */
  drawSWaveAscent(ctx, cx, cy, progress, color) {
    const armLen = this.epicenterArm();
    const start = -Math.PI / 2;
    ctx.save();
    ctx.lineCap = "round";
    for (const [style, width] of [[EPICENTER_X.edge, armLen * 0.5 + 2], [EPICENTER_X.detection, armLen * 0.5], [color, armLen * 0.28]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, armLen * 1.33, start, start + Math.PI * 2 * Math.min(1, progress));
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Dibuja el marcador de epicentro 'X' como en los monitores japoneses: brazos rojos dentro de un contorno grueso,
   * todo con puntas redondeadas y una orilla oscura fina que lo separa del mapa. El contorno es blanco en un sismo en
   * curso y crema en uno ya concluido
   */
  drawEpicenterX(ctx, cx, cy, isBlinking = false, outline = EPICENTER_X.saved) {
    // Parpadeo: 600 ms visible y 400 ms oculta
    if (isBlinking && !isBlinkVisible()) return;

    ctx.save();
    ctx.translate(cx, cy);

    const armLen = this.epicenterArm();
    const outlineWidth = armLen * 0.8;
    const redWidth = outlineWidth * 0.42;
    const arms = () => {
      ctx.beginPath();
      ctx.moveTo(-armLen, -armLen);
      ctx.lineTo(armLen, armLen);
      ctx.moveTo(armLen, -armLen);
      ctx.lineTo(-armLen, armLen);
      ctx.stroke();
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 1. Orilla oscura fina y contorno (blanco o crema)
    ctx.strokeStyle = EPICENTER_X.edge;
    ctx.lineWidth = outlineWidth + 2;
    arms();
    ctx.strokeStyle = outline;
    ctx.lineWidth = outlineWidth;
    arms();

    // 2. Brazos rojos, con una orilla roja oscura apenas visible
    ctx.strokeStyle = EPICENTER_X.redEdge;
    ctx.lineWidth = redWidth + 1;
    arms();
    ctx.strokeStyle = EPICENTER_X.red;
    ctx.lineWidth = redWidth;
    arms();

    ctx.restore();
  }

  /**
   * Renderiza el epicentro del último evento concluido con una cruz 'X' roja
   * con contorno grueso color crema/amarillo claro. Sin ondas circulares y SIN parpadeo (estático).
   */
  renderLastSavedEpicenter(ctx, w, h) {
    const ev = this.state.lastSavedEvent;
    if (!ev || ev.lat === undefined || ev.lon === undefined) return;

    const pt = this.geoToCanvas(ev.lon, ev.lat, w, h);
    const cx = pt.x;
    const cy = pt.y;

    if (cx < -40 || cx > w + 40 || cy < -40 || cy > h + 40) return;

    // isBlinking = false: Los eventos pasados NUNCA parpadean
    this.drawEpicenterX(ctx, cx, cy, false);
  }

  /**
   * Comprueba si existe sacudida o confirmación sísmica activa en curso.
   * Cuando hay un evento activo o alerta en curso, retorna true y oculta la 'X' y las intensidades
   * guardadas del sismo previo para dar paso al monitoreo en tiempo real.
   * Al concluir el evento, retorna false y muestra de manera completamente estable (sin parpadeo)
   * el último evento guardado.
   */
  hasActiveShakingDetection() {
    return this.state.activeEvent !== null || this.state.activeAlert !== null || this.getCandidateEstimate(performance.now()) !== null;
  }

  /**
   * Colores y contrastes de insignias cuadradas redondeadas (squircles) estilo monitor japonés,
   * unificadas exactamente según la Escala de Intensidad Mercalli Modificada (MMI)
   */
  getRecordedBadgeColor(intVal) {
    return getBadgeTheme(intVal);
  }

  /**
   * Renderiza la intensidad máxima registrada en el centro del estado / departamento / provincia / municipio o ciudad representativa,
   * en lugar de amontonar las intensidades sobre cada estación individual.
   */
  renderRegionalIntensityBadges(ctx, w, h) {
    if (this.hasActiveShakingDetection()) return;
    const lastEvent = this.state.lastSavedEvent;
    if (!lastEvent) return;

    // Si es un sismo internacional ('inter'), mostrar únicamente la etiqueta en el epicentro (sin badges regionales)
    const isInter = Boolean(
      lastEvent.isInter ||
      lastEvent.category === 'inter' ||
      (lastEvent.source && (lastEvent.source.toLowerCase().includes('inter') || lastEvent.source.toLowerCase().includes('usgs')))
    );
    if (isInter) return;

    let regionalList = lastEvent.regionalIntensities;
    if (!regionalList || regionalList.length === 0) {
      regionalList = this.computeRegionalRecordedIntensities(lastEvent.recordedStations || {});
      lastEvent.regionalIntensities = regionalList;
    }
    if (!regionalList || regionalList.length === 0) return;

    ctx.save();

    for (const region of regionalList) {
      if (!region || !region.maxInt || region.maxInt < 1) continue;
      const pt = this.geoToCanvas(region.lon, region.lat, w, h);
      const rx = pt.x;
      const ry = pt.y;

      if (rx < -50 || rx > w + 50 || ry < -50 || ry > h + 50) continue;

      const recInt = region.maxInt;
      const boxSize = Math.max(22, Math.min(30, 24 * Math.pow(this.zoom, 0.16)));
      const half = boxSize / 2;
      const cornerRadius = 5.0;
      const badgeStyle = this.getRecordedBadgeColor(recInt);

      // 1. Cuadrado redondeado plano con contorno de su mismo color, más oscuro (como la escala shindo)
      const outline = Math.max(1.5, boxSize * 0.075);
      const inset = outline / 2;
      this.drawRoundedRect(ctx, rx - half + inset, ry - half + inset, boxSize - outline, boxSize - outline, cornerRadius);
      ctx.fillStyle = badgeStyle.bg;
      ctx.fill();
      ctx.strokeStyle = badgeStyle.border;
      ctx.lineWidth = outline;
      ctx.stroke();

      // 2. Número de intensidad centrado de alta legibilidad (SOLO el número, sin nombres de estados o ciudades)
      ctx.fillStyle = badgeStyle.text;
      const recLabel = formatIntensity(recInt);
      // 5弱 / 5強 (japonés) llevan un carácter ancho: un poco más chico para que quepa
      ctx.font = `900 ${Math.round(boxSize * (/[弱強]/.test(recLabel) ? 0.42 : String(recInt).length > 1 ? 0.5 : 0.6))}px ${UI_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(recLabel, rx, ry + 0.5);
    }

    ctx.restore();
  }

  /**
   * Dibuja un rectángulo redondeado con soporte universal canvas
   */
  drawRoundedRect(ctx, x, y, width, height, radius) {
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, radius);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  /**
   * Actualiza y guarda el último evento sísmico para Vista de Intensidades
   */
  setLastSavedEvent(ev) {
    // Con un sismo de otro país el mapa del mundo aparece o se quita
    this.mapCacheDirty = true;
    if (!ev) {
      this.state.lastSavedEvent = null;
      this.onStateChange(this.getStateSnapshot());
      return;
    }
    if (ev.status === 'PRELIMINARY' && ev.confirmed !== true) {
      console.warn('[MonitorEngine] Evento preliminar no mostrado como registro confirmado.', ev.id);
      return;
    }
    const lat = Number(ev.latitude !== undefined ? ev.latitude : ev.lat);
    const lon = Number(ev.longitude !== undefined ? ev.longitude : ev.lon);
    // Los reportes del SSN llevan la intensidad máxima de la tabla, pero los de su catálogo no traen intensidad por
    // estación: ahí no se estima ni se dibuja intensidad por estación
    const ssnReport = isSsnReport(ev);
    const intensityKnown = ev.intensityKnown !== false || ssnReport;
    const stationIntensities = intensityKnown && ev.category !== 'ssn';
    let recordedStations = stationIntensities && ev.recordedStations ? { ...ev.recordedStations } : null;

    if (!stationIntensities) {
      recordedStations = {};
    } else if (!recordedStations || Object.keys(recordedStations).length === 0) {
      recordedStations = this.computeEventStationIntensities({
        lat,
        lon,
        depth: Number(ev.depth || 15),
        mag: Number(ev.magnitude || ev.mag || 4.5),
        stations: ev.stations || [],
      });
    }

    const regionalIntensities = (stationIntensities && ev.regionalIntensities) || this.computeRegionalRecordedIntensities(recordedStations);

    const isInter = Boolean(
      ev.isInter ||
      ev.category === 'inter' ||
      (ev.source && (ev.source.toLowerCase().includes('inter') || ev.source.toLowerCase().includes('usgs')))
    );

    const saved = {
      id: ev.id || `eq-${Date.now()}`,
      lat,
      lon,
      depth: Number(ev.depth || 15),
      mag: Number(ev.magnitude || ev.mag || 4.5),
      magnitude: Number(ev.magnitude || ev.mag || 4.5),
      location: ev.location || (isInter ? 'Sismo Internacional' : this.resolveMexicanLocation(lat, lon)),
      time: ev.time || new Date().toISOString(),
      maxIntensity: ssnReport ? estimatedIntensity(ev) : intensityKnown ? Number(ev.maxIntensity || 1) : 0,
      intensityKnown,
      maxPga: Number(ev.maxPga || 0.1),
      isInter,
      confirmationBasis: ev.confirmationBasis,
      category: ev.category || (isInter ? 'inter' : 'local'),
      source: ev.source || (isInter ? 'Sismo Internacional (USGS)' : 'Red Sísmica Nacional'),
      status: 'CONFIRMED',
      saved: true,
      recordedStations,
      regionalIntensities,
    };

    this.state.lastSavedEvent = saved;
    this.onStateChange(this.getStateSnapshot());
  }

  /**
   * Estima y computa las estaciones que registraron el evento con intensidad >= 1
   */
  computeEventStationIntensities(ev) {
    const rec = {};
    if (!this.stations || this.stations.length === 0) return rec;

    // 1. Estaciones que verdaderamente registraron el sismo (triggers reales guardados)
    if (Array.isArray(ev.stations) && ev.stations.length > 0) {
      ev.stations.forEach((trig) => {
        const sCode = (trig.station || trig.code || '').trim().toUpperCase();
        if (!sCode) return;
        const pga = Number(trig.maxPga || trig.pga || 0.1);
        const iVal = Number(trig.int || trig.intensity || pgaToMercalli(pga)) || 1;
        rec[sCode] = {
          code: sCode,
          lat: trig.lat,
          lon: trig.lon,
          site: trig.site || trig.stateName || sCode,
          state: trig.stateName,
          int: iVal,
          pga,
        };
      });
      // Regla estricta: mostrar ÚNICAMENTE las estaciones que verdaderamente registraron el sismo
      return rec;
    }

    // 2. Respaldo exclusivo para eventos sin telemetría previa (ej. simulacro o catálogo sin estaciones):
    // Únicamente estaciones muy cercanas al epicentro que hayan experimentado sacudida perceptible (Intensidad >= 2)
    const evLat = Number(ev.lat);
    const evLon = Number(ev.lon);
    const evMag = Number(ev.mag || 4.5);
    const evDepth = Number(ev.depth || 15);
    const maxTrueFeltKm = Math.max(40, Math.min(200, (evMag - 2.8) * 70));

    this.stations.forEach((st) => {
      const code = (st.code || '').trim().toUpperCase();
      if (!code || rec[code]) return;
      const dLat = (st.lat - evLat) * 111.0;
      const dLon = (st.lon - evLon) * 111.0 * Math.cos((evLat * Math.PI) / 180);
      const distKm = Math.hypot(dLat, dLon);
      if (distKm > maxTrueFeltKm) return;

      const hypoKm = Math.hypot(distKm, evDepth);
      const pga = expectedPgaGal(evMag, hypoKm, evDepth) * valleyAmplification(st.lat, st.lon, hypoKm);
      const localInt = pgaToMercalli(pga);
      if (localInt >= 2) {
        rec[code] = {
          code,
          lat: st.lat,
          lon: st.lon,
          site: st.site || code,
          state: st.state,
          int: localInt,
          pga: Number(pga.toFixed(3)),
        };
      }
    });

    return rec;
  }

  /**
   * Agrupa las intensidades registradas por estado / provincia / municipio o ciudad de referencia,
   * y ubica el cuadro de intensidad máxima en el centro geográfico de la entidad o ciudad más representativa,
   * en lugar de saturar de números sobre cada estación individual.
   */
  computeRegionalRecordedIntensities(recordedMap) {
    if (!recordedMap || typeof recordedMap !== 'object') return [];
    const entries = Object.values(recordedMap).filter(r => r && r.int >= 1);
    if (entries.length === 0) return [];

    const stateMap = new Map();

    for (const item of entries) {
      // Determinar nombre del estado/departamento/provincia
      let regionName = (item.state || '').trim();
      if (!regionName && item.site) {
        const parts = item.site.split(',');
        if (parts.length > 1) {
          regionName = parts[parts.length - 1].trim();
        }
      }

      // Si no tiene estado explícito, buscar la ciudad de referencia más cercana
      let fallbackCity = null;
      if (!regionName || regionName.length < 2) {
        let minDist = Infinity;
        for (const city of SeismicMonitorEngine.REFERENCE_CITIES) {
          const d = Math.hypot(
            (Number(item.lat) - city.lat) * 111.0,
            (Number(item.lon) - city.lon) * 111.0 * Math.cos((Number(item.lat) * Math.PI) / 180)
          );
          if (d < minDist) {
            minDist = d;
            fallbackCity = city;
          }
        }
        if (fallbackCity && minDist <= 160) {
          regionName = fallbackCity.state || fallbackCity.name;
        } else {
          regionName = item.site || item.code || t('geo.region');
        }
      }

      // Clave normalizada
      const key = regionName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

      if (!stateMap.has(key)) {
        stateMap.set(key, {
          regionName,
          maxInt: item.int,
          maxPga: item.pga || 0,
          latSum: Number(item.lat),
          lonSum: Number(item.lon),
          count: 1,
          leadStation: item
        });
      } else {
        const group = stateMap.get(key);
        if (item.int > group.maxInt || (item.int === group.maxInt && (item.pga || 0) > group.maxPga)) {
          group.maxInt = item.int;
          group.maxPga = item.pga || 0;
          group.leadStation = item;
        }
        group.latSum += Number(item.lat);
        group.lonSum += Number(item.lon);
        group.count++;
      }
    }

    // Coordenadas oficiales de centros estatales en México
    const stateGeoCenters = {
      'guerrero': { lat: 17.65, lon: -99.90, name: 'Guerrero' },
      'oaxaca': { lat: 17.10, lon: -96.75, name: 'Oaxaca' },
      'chiapas': { lat: 16.50, lon: -92.60, name: 'Chiapas' },
      'michoacan': { lat: 19.20, lon: -101.90, name: 'Michoacán' },
      'puebla': { lat: 18.90, lon: -98.00, name: 'Puebla' },
      'morelos': { lat: 18.75, lon: -99.05, name: 'Morelos' },
      'ciudad de mexico': { lat: 19.38, lon: -99.13, name: 'CDMX' },
      'distrito federal': { lat: 19.38, lon: -99.13, name: 'CDMX' },
      'cdmx': { lat: 19.38, lon: -99.13, name: 'CDMX' },
      'mexico': { lat: 19.35, lon: -99.65, name: 'Edoméx' },
      'estado de mexico': { lat: 19.35, lon: -99.65, name: 'Edoméx' },
      'edomex': { lat: 19.35, lon: -99.65, name: 'Edoméx' },
      'veracruz': { lat: 19.40, lon: -96.70, name: 'Veracruz' },
      'colima': { lat: 19.15, lon: -103.80, name: 'Colima' },
      'jalisco': { lat: 20.60, lon: -103.50, name: 'Jalisco' },
      'tlaxcala': { lat: 19.35, lon: -98.20, name: 'Tlaxcala' },
      'hidalgo': { lat: 20.50, lon: -98.80, name: 'Hidalgo' },
      'tabasco': { lat: 17.85, lon: -92.60, name: 'Tabasco' },
      'nayarit': { lat: 21.75, lon: -104.90, name: 'Nayarit' },
      'guanajuato': { lat: 20.85, lon: -101.00, name: 'Guanajuato' },
      'queretaro': { lat: 20.85, lon: -99.85, name: 'Querétaro' },
      'san luis potosi': { lat: 22.40, lon: -100.20, name: 'San Luis Potosí' },
      'aguascalientes': { lat: 22.00, lon: -102.30, name: 'Aguascalientes' },
      'zacatecas': { lat: 22.80, lon: -102.80, name: 'Zacatecas' },
      'sinaloa': { lat: 24.80, lon: -107.40, name: 'Sinaloa' },
      'sonora': { lat: 29.50, lon: -110.80, name: 'Sonora' },
      'baja california': { lat: 30.50, lon: -115.00, name: 'Baja California' },
      'baja california sur': { lat: 25.50, lon: -111.50, name: 'Baja California Sur' },
      'nuevo leon': { lat: 25.50, lon: -100.00, name: 'Nuevo León' },
      'coahuila': { lat: 27.30, lon: -102.00, name: 'Coahuila' },
      'tamaulipas': { lat: 24.50, lon: -98.80, name: 'Tamaulipas' },
      'yucatan': { lat: 20.70, lon: -89.00, name: 'Yucatán' },
      'campeche': { lat: 19.00, lon: -90.50, name: 'Campeche' },
      'quintana roo': { lat: 19.50, lon: -88.00, name: 'Quintana Roo' },
      'durango': { lat: 24.80, lon: -104.80, name: 'Durango' },
    };

    const regionalBadges = [];

    stateMap.forEach((group, key) => {
      let lat = group.latSum / group.count;
      let lon = group.lonSum / group.count;
      let displayName = group.regionName;

      // Si coincide con un centro geográfico conocido del estado, aproximar hacia el centro o ciudad representativa
      for (const [sKey, center] of Object.entries(stateGeoCenters)) {
        if (key.includes(sKey) || sKey.includes(key)) {
          // Ponderar 70% al centro geométrico del estado y 30% al promedio de estaciones afectadas
          lat = center.lat * 0.70 + lat * 0.30;
          lon = center.lon * 0.70 + lon * 0.30;
          displayName = center.name;
          break;
        }
      }

      regionalBadges.push({
        name: displayName,
        lat,
        lon,
        maxInt: group.maxInt,
        maxPga: group.maxPga,
        leadStation: group.leadStation
      });
    });

    return regionalBadges;
  }

  /**
   * Configura e inicia la visualización de Alerta Sísmica con coloreado de contornos estatales
   */
  setAlertState(alertConfig) {
    if (!alertConfig) {
      this.clearAlertState();
      return;
    }

    const duracion = Number(alertConfig.duracion || alertConfig.duration || 30);
    const tipoRaw = String(alertConfig.tipo || alertConfig.type || 'ALERTA SISMICA').trim().toUpperCase();
    const isSimulacro = tipoRaw.includes('SIMULACR') || Boolean(alertConfig.isSimulacro);
    const tipoTexto = isSimulacro ? t('activity.alertDrill') : t('activity.alertBanner');
    const nivelRaw = String(alertConfig.nivel || alertConfig.level || 'SEVERA').trim().toUpperCase();
    const color = alertConfig.color || this.resolveAlertColor(nivelRaw);

    // Normalizar lista de estados afectados
    let estados = alertConfig.estados || alertConfig.states || 'all';
    if (typeof estados === 'string') {
      if (estados.toLowerCase() === 'all' || estados.toLowerCase() === 'todos' || estados.toLowerCase() === 'mexico') {
        estados = 'all';
      } else {
        estados = estados.split(',').map((s) => s.trim().toLowerCase());
      }
    } else if (Array.isArray(estados)) {
      estados = estados.map((s) => String(s).trim().toLowerCase());
    }

    this.state.activeAlert = {
      tipo: tipoRaw,
      tipoTexto,
      isSimulacro,
      nivel: nivelRaw,
      color,
      estados,
      duracion,
      startTime: performance.now(),
      endTime: performance.now() + duracion * 1000,
    };

    this.onStateChange(this.getStateSnapshot());
  }

  clearAlertState() {
    this.state.activeAlert = null;
    this.onStateChange(this.getStateSnapshot());
  }

  resolveAlertColor(nivel) {
    if (!nivel) return '#ff2626';
    const n = String(nivel).trim().toLowerCase();
    if (n.startsWith('#') || n.startsWith('rgb')) return nivel;

    if (
      n.includes('extrema') ||
      n.includes('severa') ||
      n.includes('critica') ||
      n.includes('fuerte') ||
      n.includes('publica') ||
      n.includes('pública') ||
      n.includes('rojo') ||
      n.includes('roja') ||
      n === '4' ||
      n === '5' ||
      n === 'alto' ||
      n === 'alta'
    ) {
      return '#ff2626'; // Rojo de Alerta Sísmica Oficial
    }
    if (
      n.includes('moderada') ||
      n.includes('preventiva') ||
      n.includes('naranja') ||
      n.includes('media') ||
      n === '3'
    ) {
      return '#ff7800'; // Naranja Intenso
    }
    if (
      n.includes('leve') ||
      n.includes('baja') ||
      n.includes('amarill') ||
      n === '2'
    ) {
      return '#ffd200'; // Amarillo Advertencia
    }
    if (
      n.includes('informativa') ||
      n.includes('verde') ||
      n === '1'
    ) {
      return '#10e464'; // Verde
    }
    if (
      n.includes('purpura') ||
      n.includes('violeta') ||
      n.includes('morad')
    ) {
      return '#a855f7'; // Violeta Extremo
    }
    return '#ff2626';
  }

  matchesAlertState(stateFeature, estadosFilter) {
    if (!estadosFilter || estadosFilter === 'all') return true;

    const props = stateFeature.properties || {};
    const rawName = (props.state_name || props.name || props.prefecture || props.id || '').toLowerCase();
    const code = props.state_code || props.code;

    // Normalizar nombre del estado quitando acentos y sufijos administrativos
    const clean = rawName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ de campo| de ocampo| de ignacio de la llave| de zaragoza/g, '')
      .trim();

    return estadosFilter.some((filterItem) => {
      const q = filterItem
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();

      if (q === 'cdmx' || q === 'df' || q === 'distrito federal' || q === 'ciudad de mexico') {
        return clean.includes('distrito federal') || clean.includes('ciudad de mexico') || code === 9;
      }
      if (q === 'edomex' || q === 'estado de mexico' || q === 'mexico') {
        return clean === 'mexico' || clean.includes('estado de mexico') || code === 15;
      }
      if (q === 'morioka' || q === 'iwate') {
        return clean.includes('morioka') || clean.includes('iwate');
      }
      if (q === 'sendai' || q === 'miyagi') {
        return clean.includes('sendai') || clean.includes('miyagi');
      }
      if (q === 'tohoku') {
        return (
          clean.includes('morioka') ||
          clean.includes('sendai') ||
          clean.includes('iwate') ||
          clean.includes('miyagi') ||
          clean.includes('fukushima') ||
          clean.includes('aomori') ||
          clean.includes('akita')
        );
      }
      if (q === 'sasmex') {
        const sasmexCodes = [9, 12, 20, 16, 21, 17, 14, 6, 7, 30, 15];
        return (
          sasmexCodes.includes(code) ||
          [
            'distrito federal',
            'guerrero',
            'oaxaca',
            'michoacan',
            'puebla',
            'morelos',
            'jalisco',
            'colima',
            'chiapas',
            'veracruz',
            'mexico',
          ].some((s) => clean.includes(s))
        );
      }
      return clean.includes(q) || rawName.includes(q) || String(code) === q;
    });
  }

  /**
   * Sectorización de alertas sísmicas mediante cajas delimitadoras (Bounding Boxes / Polígonos).
   * Cuando el algoritmo calcula que la intensidad esperada superará el umbral,
   * resalta únicamente los cuadros afectados en lugar de dibujar radios circulares perfectos.
   * Esto permite emitir advertencias precisas por prefectura o subregión (como Morioka y la costa).
   * Desaparecen de inmediato cuando el evento es confirmado.
   */
  updateAlertSectorization() {
    // Si no hay evento ni alerta activa, o si el evento ya fue confirmado, limpiar y salir
    if (!this.state.activeEvent && !this.state.activeAlert) {
      if (this.state.alertBoxes && this.state.alertBoxes.length > 0) this.state.alertBoxes = [];
      return;
    }

    // Regla crucial: "desaparecer cuando se confirme el evento"
    if (this.state.activeEvent && (this.state.activeEvent.confirmed || this.state.activeEvent.status === 'CONFIRMED')) {
      if (this.state.alertBoxes && this.state.alertBoxes.length > 0) this.state.alertBoxes = [];
      return;
    }

    if (!this.maps.boxes || !this.maps.boxes.features) {
      return;
    }

    const ev = this.state.activeEvent;
    const alert = this.state.activeAlert;
    const thresholdInt = this.sectorAlertThreshold ? this.sectorAlertThreshold.minInt : 3;

    const affectedBoxes = [];

    for (const feature of this.maps.boxes.features) {
      const props = feature.properties || {};
      const bbox = props.bbox; // [minLon, minLat, maxLon, maxLat]
      if (!bbox || bbox.length < 4) continue;

      const [minLon, minLat, maxLon, maxLat] = bbox;
      const centerLon = (minLon + maxLon) / 2;
      const centerLat = (minLat + maxLat) / 2;

      let expectedInt = 0;
      let expectedPga = 0;
      let isAffected = false;
      let reason = '';

      // 1. Evaluación si hay un evento sísmico en curso (Cálculo de intensidad esperada)
      if (ev) {
        const dLat = (centerLat - ev.lat) * 111.0;
        const dLon = (centerLon - ev.lon) * 111.0 * Math.cos(((centerLat + ev.lat) / 2 * Math.PI) / 180);
        const distKm = Math.hypot(dLat, dLon);
        const depth = ev.depth || 15;
        const hypDistKm = Math.hypot(distKm, depth);

        // Fórmulas de atenuación sísmica para PGA e Intensidad MMI / Shindo esperada
        const atten = 1 / (1 + (hypDistKm / 45));
        const calcPga = Math.max(0.01, Math.pow(10, ev.mag * 0.44 - 2.1) * atten);
        const calcInt = pgaToMercalli(calcPga);

        // También verificar si el epicentro está contenido directamente dentro del bounding box
        const containsEpicenter = (ev.lon >= minLon && ev.lon <= maxLon && ev.lat >= minLat && ev.lat <= maxLat);

        // O si alguna estación dentro de la caja tiene sacudida por encima del umbral
        const hasTriggeredStation = this.stations.some(st => {
          const sLon = st.lon ?? st.longitude;
          const sLat = st.lat ?? st.latitude;
          if (sLon >= minLon && sLon <= maxLon && sLat >= minLat && sLat <= maxLat) {
            const stInt = st.simInt || st.int || 0;
            const stPga = st.simPga || st.pga || 0;
            return stInt >= thresholdInt || stPga >= 1.5;
          }
          return false;
        });

        if (calcInt >= thresholdInt || containsEpicenter || hasTriggeredStation) {
          isAffected = true;
          expectedInt = Math.max(calcInt, containsEpicenter ? Math.max(calcInt, 4) : 0);
          expectedPga = calcPga;
          reason = containsEpicenter ? 'Epicentro en sector' : `Intensidad calculada >= ${thresholdInt}`;
        }
      }

      // 2. Evaluación si hay una alerta sísmica declarada con estados/regiones asociadas
      if (alert && !isAffected) {
        if (this.matchesAlertState(feature, alert.estados)) {
          isAffected = true;
          expectedInt = Math.max(expectedInt, 5);
          reason = 'Sector en alerta oficial declarada';
        }
      }

      if (isAffected) {
        affectedBoxes.push({
          id: props.id || props.name,
          name: props.name || props.prefecture || props.id,
          region: props.region,
          country: props.country,
          feature,
          expectedInt,
          expectedPga,
          reason,
        });
      }
    }

    this.state.alertBoxes = affectedBoxes;
  }

  /**
   * Renderiza las cajas delimitadoras (Bounding Boxes / Polígonos) de sectorización de alertas
   * Parpadean intensamente mientras la alerta está activa en fase preliminar/advertencia
   * y desaparecen de inmediato cuando el evento se confirma.
   */
  renderAlertBoundingBoxes(ctx, w, h) {
    if (!this.state.alertBoxes || this.state.alertBoxes.length === 0) return;
    if (this.state.activeEvent && (this.state.activeEvent.confirmed || this.state.activeEvent.status === 'CONFIRMED')) return;

    const now = performance.now();
    // Parpadeo tipo alerta (2.5 Hz con ciclo On del 65% para máxima visibilidad)
    const blinkCycle = (now % 400) / 400; // 0 a 1 cada 400ms
    const isBlinkOn = blinkCycle < 0.65; // On durante el 65% del ciclo

    ctx.save();

    for (const box of this.state.alertBoxes) {
      const feat = box.feature;
      if (!feat || !feat.geometry) continue;

      const geom = feat.geometry;
      const polygons =
        geom.type === 'Polygon'
          ? [geom.coordinates]
          : geom.type === 'MultiPolygon'
          ? geom.coordinates
          : [];

      const intLevel = box.expectedInt || (this.state.activeAlert ? 5 : 4);
      const color = this.intensityColors[Math.min(intLevel, this.intensityColors.length - 1)] || '#ff2626';

      for (const poly of polygons) {
        for (const ring of poly) {
          if (!ring || ring.length < 3) continue;

          ctx.beginPath();
          const first = this.geoToCanvas(ring[0][0], ring[0][1], w, h);
          ctx.moveTo(first.x, first.y);
          for (let i = 1; i < ring.length; i++) {
            const pt = this.geoToCanvas(ring[i][0], ring[i][1], w, h);
            ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();

          // 1. Relleno parpadeante translúcido
          ctx.fillStyle = color;
          ctx.globalAlpha = isBlinkOn ? 0.38 : 0.08;
          ctx.fill();

          // 2. Borde exterior grueso parpadeante (Alerta de Sector)
          ctx.strokeStyle = color;
          ctx.lineWidth = isBlinkOn ? 4.5 : 2.0;
          ctx.globalAlpha = isBlinkOn ? 1.0 : 0.40;
          ctx.stroke();

          // 3. Borde interior contrastado en blanco
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = isBlinkOn ? 2.0 : 1.0;
          ctx.globalAlpha = isBlinkOn ? 0.95 : 0.30;
          ctx.stroke();
        }
      }

      // 4. Etiqueta del sector / subregión afectada con fondo tipo pill
      if (feat.properties && feat.properties.bbox) {
        const [minLon, minLat, maxLon, maxLat] = feat.properties.bbox;
        const centerPt = this.geoToCanvas((minLon + maxLon) / 2, (minLat + maxLat) / 2, w, h);

        ctx.save();
        ctx.font = `bold 11px ${UI_FONT}`;
        const labelText = (box.name || 'SECTOR EN ALERTA').toUpperCase();
        const textWidth = ctx.measureText(labelText).width;
        const boxW = textWidth + 16;
        const boxH = 22;

        ctx.globalAlpha = isBlinkOn ? 0.95 : 0.50;
        ctx.fillStyle = 'rgba(10, 15, 25, 0.88)';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;

        const bx = centerPt.x - boxW / 2;
        const by = centerPt.y - boxH / 2;
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(bx, by, boxW, boxH, 4);
        } else {
          ctx.rect(bx, by, boxW, boxH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isBlinkOn ? '#ffffff' : color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, centerPt.x, centerPt.y);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  resetStationMotions() {
    this.motions = []; // movimientos en curso: { stations, maxInt, lastNewsAt, lastPulseAt, pending }
    this.stationShaking = new Map(); // estación -> { lastSeen, peak } de su sacudida en curso
    this.deferredStrongPulse = null; // pulso de IX o X que espera la confirmación del sismo
  }

  /** El pulso fuerte (IX o X) que esperaba la confirmación: suena en cuanto el sismo se confirma */
  releaseDeferredPulse() {
    const deferred = this.deferredStrongPulse;
    const ev = this.state.activeEvent;
    if (!deferred || !ev || !(ev.confirmed || ev.status === 'CONFIRMED' || this.state.simulationMode)) return;
    this.deferredStrongPulse = null;
    if (performance.now() - deferred.at > STATION_PULSE.deferredMaxMs) return;
    this.checkAndTriggerStationIntensityPulse(deferred.station, this.eventCappedIntensity(deferred.station, deferred.intensity), deferred.pga);
  }

  /**
   * La onda que ya alcanzó a la estación. Las estaciones que alcanzó la onda de un mismo sismo son un solo movimiento,
   * por lejos que estén entre sí: cada intensidad pulsa una sola vez en todo el sismo. Antes de declararse, el posible
   * sismo que se está calculando ya reúne a las estaciones que alcanzó. En la simulación, todas son de su sismo
   */
  waveAt(station, now) {
    // Con varios sismos simulados, la estación es del que más la sacude
    if (this.scenarios?.size) return { id: (station?.simScenarioId && this.scenarios.has(station.simScenarioId)) ? station.simScenarioId : this.scenario.id };
    const candidate = this.getCandidateEstimate(now);
    const candidateWave = candidate && {
      id: 'posible-sismo', lat: candidate.lat, lon: candidate.lon,
      pRadiusKm: (Math.max(0, now - candidate.originAt) / 1000) * MOTION.candidateSpeedKm / MOTION.pnFactor,
    };
    return this.state.activeEvents?.find((ev) => inMotionWave(ev, station)) ?? (candidateWave && inMotionWave(candidateWave, station) ? candidateWave : null);
  }

  /**
   * El movimiento de una estación cuenta si algo más lo respalda: un sismo en curso, o un posible sismo que el servidor
   * ya ubicó, cuya onda ya la alcanzó. Una estación sola, sin eso, registra su ruido. Un grupo de estaciones que el
   * servidor aún no puede ubicar tampoco basta: en una ciudad, varias estaciones ruidosas coinciden a veces
   */
  isCorroboratedMotion(station, now) {
    return this.isSimulatedMotion() || Boolean(this.waveAt(station, now));
  }

  /**
   * true si la sacudida de la estación no abre el panel ni mueve el mapa: así está elegido en Ajustes y no hay un sismo
   * detectado, ni uno que el servidor ya esté ubicando y la haya alcanzado
   */
  ignoresShaking(station, now = performance.now()) {
    return Boolean(this.ignoreLoneShaking) && !this.state.activeEvent && !this.isCorroboratedMotion(station, now);
  }

  /**
   * Anota la sacudida de una estación. Devuelve su movimiento si merece un pulso: la primera estación, o la que
   * supera la intensidad que ya había alcanzado cualquier otra de ese mismo movimiento. Si no, null.
   */
  registerStationMotion(station, intensity, now) {
    const key = (station.fullCode || station.code || '').trim().toUpperCase();
    const shaking = this.stationShaking.get(key);
    if (shaking && now - shaking.lastSeen < MOTION.windowMs) {
      shaking.lastSeen = now;
      if (intensity <= shaking.peak) return null;
      shaking.peak = intensity;
    } else {
      this.stationShaking.set(key, { lastSeen: now, peak: intensity });
    }

    // Un movimiento termina si en un minuto ninguna estación se suma ni aumenta (una estación ruidosa no lo prolonga)
    if (!this.state.activeEvent) this.motions = this.motions.filter((m) => now - m.lastNewsAt < MOTION.windowMs);
    const distKm = motionDistanceKm;
    const inWave = inMotionWave;
    // Las estaciones que ya alcanzó la onda de un mismo sismo (o del posible sismo) son un solo movimiento
    const wave = this.waveAt(station, now);
    let motion;
    if (wave) {
      motion = this.motions.find((m) => m.quakeId === wave.id);
      // Se suman los movimientos que ya había en la zona de la onda (y el de esta estación): lo que ya pulsó no se repite
      const absorbed = this.motions.filter((m) => m !== motion &&
        (this.scenarios?.size ? !this.scenarios.has(m.quakeId) : (m.stations.includes(station) || m.stations.some((other) => inWave(wave, other)))));
      if (!motion || absorbed.length > 0) {
        const parts = motion ? [motion, ...absorbed] : absorbed;
        motion = {
          stations: parts.flatMap((m) => m.stations),
          maxInt: Math.max(0, ...parts.map((m) => m.maxInt)),
          lastNewsAt: now,
          lastPulseAt: Math.max(-Infinity, ...parts.map((m) => m.lastPulseAt)),
          pending: parts.find((m) => m.pending)?.pending ?? null,
          quakeId: wave.id,
        };
        this.motions = [...this.motions.filter((m) => !parts.includes(m)), motion];
      }
    } else {
      motion = this.motions.find((m) => m.stations.some((other) => distKm(station, other) <= MOTION.linkKm));
      if (!motion) {
        motion = { stations: [], maxInt: 0, lastNewsAt: now, lastPulseAt: -Infinity, pending: null };
        this.motions.push(motion);
      }
    }
    motion.lastNewsAt = now;
    if (!motion.stations.includes(station)) motion.stations.push(station);
    if (intensity <= motion.maxInt) return null;
    motion.maxInt = intensity;
    return motion;
  }

  /**
   * Pulso visual y sonoro de la estación que registra un movimiento anormal, con el color de su intensidad.
   * Sale una sola vez por movimiento y se repite, también una vez, cuando alguna estación registra una
   * intensidad mayor. Las estaciones de la Red AM (Raspberry Shake) no lo activan.
   */
  checkAndTriggerStationIntensityPulse(station, intensity, pga = 0) {
    if (!station || !intensity || intensity < 1) return;

    // 1. Filtrar estaciones de la red AM (Raspberry Shake) con helper canónico (Item 32)
    if (SeismicMonitorEngine.isRaspberryShake(station)) {
      return;
    }

    // 1.5 Comparación combinada de PGA y STA/LTA con filtro de ruido basal estricto
    const isSim = this.isSimulatedMotion();
    const stRatio = Number(station.staLtaRatio || (station.staLta && station.staLta.ratio) || 1.0);
    const stTrig = Boolean(station.triggered || station.staltaTriggered);
    const isIG = SeismicMonitorEngine.isMexicanIG(station);
    const isSV = SeismicMonitorEngine.isElSalvador(station);
    if (!isSim && !this.state.activeEvent) {
      if (!SeismicMonitorEngine.isSeismicMotion(pga, stRatio, stTrig, false, isIG, isSV)) {
        return; // Descartar pulso y sonido: ruido basal o sin congruencia PGA + STA/LTA
      }
    }

    // 2. Clasificación por Tiers de Intensidad Mercalli
    let tier = 0;
    if (intensity >= 9) tier = 5;       // Mercalli IX - X+
    else if (intensity >= 7) tier = 4;  // Mercalli VII - VIII
    else if (intensity >= 5) tier = 3;  // Mercalli V - VI
    else if (intensity >= 3) tier = 2;  // Mercalli III - IV
    else if (intensity >= 1) tier = 1;  // Mercalli I - II

    if (tier <= 0) return;

    // Regla estricta contra falsas alarmas: sin sismo confirmado, ninguna estación aislada activa el sonido de catástrofe
    // (mm_9_10, intensidad VIII o más), ni una de El Salvador el de VII o más, por señales fuertes anómalas.
    const isConfirmedSeismicEvent = Boolean(this.state.activeEvent && (this.state.activeEvent.confirmed || this.state.activeEvent.status === 'CONFIRMED' || this.state.simulationMode));
    const catastrophic = intensitySoundId(intensity) === 'mm_9_10'; // VIII o más
    if (!isConfirmedSeismicEvent && (catastrophic || (isSV && tier >= 4))) {
      // El sonido de catástrofe (VIII o más) solo con el sismo confirmado. Tampoco se descarta: las estaciones cercanas
      // llegan a su máximo antes de que el sismo se confirme. Se guarda la intensidad mayor y pulsa al confirmarse
      if (!this.deferredStrongPulse || intensity > this.deferredStrongPulse.intensity) {
        this.deferredStrongPulse = { station, intensity, pga, at: performance.now() };
      }
      return;
    }

    // 3. Sin un sismo ni un posible sismo que lo respalde, una estación sola solo registra su propio ruido: no pulsa ni
    // suena (un sismo real dispara varias estaciones a la vez y el servidor las reúne)
    const now = performance.now();
    if (!this.isCorroboratedMotion(station, now)) return;

    // 4. Un solo pulso por movimiento y por cada intensidad nueva
    const motion = this.registerStationMotion(station, intensity, now);
    if (!motion) return;
    motion.pending = { station, intensity, tier };
    this.firePendingPulses(now);
  }

  /**
   * Con un sismo real en curso, la intensidad de una estación no pasa de la que ese sismo puede causar a su
   * distancia: el mismo tope de su insignia, para que pulso, sonido e insignia digan lo mismo. Con varios sismos a la
   * vez vale el del que más la puede sacudir
   */
  eventCappedIntensity(st, intensity) {
    const events = this.state.activeEvents?.length ? this.state.activeEvents : [this.state.activeEvent].filter(Boolean);
    if (events.length === 0 || (events.some((ev) => ev.scenarioDriven) && this.scenario) || !Number.isFinite(Number(st.lat))) return intensity;
    const limit = Math.max(...events.map((ev) => maxIntensityAtDistance(ev.mag, motionDistanceKm(ev, st))));
    return Math.min(limit, intensity);
  }

  /** De los sismos en curso, el que la estación tiene más cerca (con uno solo, ese); null si no hay ninguno */
  nearestActiveEvent(st) {
    const events = this.state.activeEvents?.length ? this.state.activeEvents : [this.state.activeEvent].filter(Boolean);
    if (events.length <= 1 || !Number.isFinite(Number(st.lat))) return events[0] ?? null;
    return events.reduce((best, ev) => (motionDistanceKm(ev, st) < motionDistanceKm(best, st) ? ev : best));
  }

  /** Lanza los pulsos en espera. Si la intensidad sube muy rápido, cada pulso espera a que termine el anterior */
  firePendingPulses(now) {
    for (const motion of this.motions) {
      if (!motion.pending || now - motion.lastPulseAt < STATION_PULSE.durationMs) continue;
      const { station, intensity, tier } = motion.pending;
      motion.pending = null;
      motion.lastPulseAt = now;

      // Cada intensidad nueva suena con su archivo (intensitySoundId)
      this.audioManager?.playStationIntensityPulseSound(tier, intensity);
      this.checkAndPlayModerateMeow(this.state.activeEvent, intensity);

      this.stationPulses.push({
        lat: Number(station.lat),
        lon: Number(station.lon),
        color: getBadgeTheme(intensity).bg,
        startTime: now,
      });
    }
  }

  /** Dibuja los pulsos: un disco con el color de la intensidad que aparece en la estación y se desvanece */
  renderStationPulses(ctx, w, h) {
    const now = performance.now();
    this.firePendingPulses(now);
    this.stationPulses = this.stationPulses.filter((p) => now - p.startTime < STATION_PULSE.durationMs);
    for (const pulse of this.stationPulses) {
      const { x, y } = this.geoToCanvas(pulse.lon, pulse.lat, w, h);
      const radius = this.kmToPix(STATION_PULSE.radiusKm, pulse.lat, pulse.lon, w, h);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(24, h * STATION_PULSE.minHeight, Math.min(h * STATION_PULSE.maxHeight, radius)), 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(pulse.color, STATION_PULSE.alpha * Math.min(1, 1 - (now - pulse.startTime) / STATION_PULSE.durationMs));
      ctx.fill();
    }
  }

  /**
   * Mapea un estado sísmico a un valor continuo (0.0 a 10.0) usando Wald et al. (1999) (Item 25 & 26)
   * para generar una interpolación cromática suave, fluida y sin desfasajes de color.
   */
  getContinuousIntensityValue(st) {
    if (!st) return 0.0;
    const isSim = this.isSimulatedMotion();
    const pga = Number(isSim && st.simPga !== undefined ? st.simPga : (st.pga !== undefined ? st.pga : (st.acceleration || 0)));
    const intVal = Number(isSim && st.simInt !== undefined ? st.simInt : (st.int !== undefined ? st.int : (st.intensity || 0)));
    const isTriggered = Boolean(isSim ? st.simStaltaTriggered : (st.staltaTriggered || st.triggered));
    const ratio = Number(st.staLtaRatio || (st.staLta && st.staLta.ratio) || 1.0);
    const isSV = SeismicMonitorEngine.isElSalvador(st);

    // Sin sismo en curso, la estación que el servidor no ve sacudirse (vibra con su ruido de siempre) se ve en reposo
    if (!isSim && !this.state.activeEvent && st.shaking === false) return 0.0;

    // Color de aceleración en tiempo real (mantenido para red AM y todas las estaciones):
    // La estación refleja su color de aceleración según el PGA / Intensidad Mercalli
    if (pga >= 0.05) {
      const cMmi = pgaToContinuousMmi(pga);
      if (isSV && !this.state.activeEvent && cMmi >= 6.5) {
        return 3;
      }
      return cMmi;
    }
    if (intVal >= 1) {
      if (isSV && !this.state.activeEvent && intVal >= 7) {
        return 3.0;
      }
      return Math.min(10.0, intVal);
    }
    if (isTriggered && ratio >= 3.0) {
      return 1.0;
    }
    return 0.0;
  }

  /**
   * Evalúa la posición exacta en el gradiente de paradas de color MMI / Kyoshin
   */
  evaluateColorAtValue(v) {
    const stops = STATION_COLOR_STOPS;
    if (v <= stops[0].val) return { r: stops[0].r, g: stops[0].g, b: stops[0].b };
    if (v >= stops[stops.length - 1].val) {
      const last = stops[stops.length - 1];
      return { r: last.r, g: last.g, b: last.b };
    }

    for (let i = 0; i < stops.length - 1; i++) {
      const s1 = stops[i];
      const s2 = stops[i + 1];
      if (v >= s1.val && v <= s2.val) {
        const span = s2.val - s1.val;
        const frac = span > 0 ? (v - s1.val) / span : 0;
        return {
          r: Math.round(s1.r + (s2.r - s1.r) * frac),
          g: Math.round(s1.g + (s2.g - s1.g) * frac),
          b: Math.round(s1.b + (s2.b - s1.b) * frac),
        };
      }
    }
    return { r: stops[0].r, g: stops[0].g, b: stops[0].b };
  }

  /**
   * Actualiza e interpola suavemente los colores RGB de cada estación en cada frame.
   * Evita saltos bruscos y produce una transición natural, sutil y orgánica ("leve no tan directo").
   */
  updateStationColors(dt) {
    const frameDt = Math.max(0.001, Math.min(dt || 0.016, 0.1));

    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      // El color de su nivel de intensidad (como en la leyenda); solo el cambio de un color a otro es gradual
      const targetVal = intensityLevel(this.getContinuousIntensityValue(st));
      const targetRgb = this.evaluateColorAtValue(targetVal);

      if (st.currR === undefined || st.currG === undefined || st.currB === undefined) {
        st.currR = targetRgb.r;
        st.currG = targetRgb.g;
        st.currB = targetRgb.b;
        st.currVal = targetVal;
      } else {
        // Tasa de transición suave y asimétrica:
        // Reacciona adecuadamente ante el arribo de la onda y se disipa suavemente sin cortes directos
        const isRising = targetVal > (st.currVal || 0);
        const speed = isRising ? 4.8 : 2.0;
        const lerpFactor = 1 - Math.exp(-frameDt * speed);

        st.currR += (targetRgb.r - st.currR) * lerpFactor;
        st.currG += (targetRgb.g - st.currG) * lerpFactor;
        st.currB += (targetRgb.b - st.currB) * lerpFactor;
        st.currVal = (st.currVal || 0) + (targetVal - (st.currVal || 0)) * lerpFactor;
      }

      const r = Math.min(255, Math.max(0, Math.round(st.currR)));
      const g = Math.min(255, Math.max(0, Math.round(st.currG)));
      const b = Math.min(255, Math.max(0, Math.round(st.currB)));
      st.displayColor = `rgb(${r}, ${g}, ${b})`;
    }
  }

  /**
   * Obtiene el color correspondiente a la estación sísmica:
   * Retorna el color suavizado/interpolado en tiempo real.
   */
  getStationColor(st) {
    if (!st) return "#001ee0";
    if (st.displayColor) return st.displayColor;
    const rgb = this.evaluateColorAtValue(intensityLevel(this.getContinuousIntensityValue(st)));
    return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
  }

  /**
   * Dibuja el Anillo de Estado alrededor de una estación sísmica reactiva:
   * - Movimiento de sismo real: Anillo amarillo brillante (#ffd600) / naranja / rojo según intensidad.
   * - Movimiento algo anormal: Anillo verde lima brillante (#00e676 / #39ff14).
   * - Parpadeo (aparecer y desaparecer): Pulsación rítmica mientras dure la aceleración.
   * - Una vez que la aceleración termine y retorne a niveles basales, desaparece por completo.
   */
  /**
   * Dibuja el Anillo de Estado alrededor de una estación sísmica reactiva:
   * - Ignora estaciones de la red AM.
   * - Solo deben tener un anillo exterior concéntrico.
   * - Color verde brillante (#00e676 / #00ff66) tanto para aceleración mayor como para aceleración leve.
   * - Mantiene el color de intensidad propio de la estación en su marcador central.
   * - Parpadeo cada un segundo (periodo de 1s: 500ms visible, 500ms invisible).
   * - Una vez que la aceleración termine y decaiga a reposo, desaparece por completo.
   */
  drawStationStatusRing(ctx, sx, sy, st, stationRadius, now, isShowingIntensityNumber = false) {
    if (!st || !ctx) return;

    // 1. IGNORAR ESTACIONES DE LA RED AM
    if (SeismicMonitorEngine.isRaspberryShake(st) || (st.network && st.network.toUpperCase() === 'AM')) {
      return;
    }

    const stKey = (st.code || st.id || '').toUpperCase();
    const isSim = this.isSimulatedMotion();
    const isRealQuake = Boolean(
      this.state.activeEvent && 
      (this.state.activeEvent.confirmed || this.state.activeEvent.status === 'CONFIRMED' || this.state.simulationMode)
    );

    // Si la estación fue ignorada temporalmente en la UI por 1 minuto debido a ruido continuo sin sismo confirmado:
    if (!isRealQuake && this.stationUIMutedUntil && this.stationUIMutedUntil.has(stKey)) {
      if (now < this.stationUIMutedUntil.get(stKey)) {
        return; // Ignorada en la UI
      }
    }
    // Sin sismo en curso, una estación que solo vibra con su ruido de siempre no lleva anillo
    if (!isSim && !isRealQuake && (st.shaking === false || this.ignoresShaking(st, now))) return;
    const currentPga = Number(isSim && st.simPga !== undefined ? st.simPga : (st.pga !== undefined ? st.pga : (st.acceleration || 0)));
    const currentInt = Number(isSim && st.simInt !== undefined ? st.simInt : (st.int !== undefined ? st.int : (st.intensity || 0)));
    const isStTriggered = Boolean(isSim ? st.simStaltaTriggered : (st.triggered || st.staltaTriggered));
    const currentRatio = Number(st.staLtaRatio || (st.staLta && st.staLta.ratio) || 1.0);

    const isIG = SeismicMonitorEngine.isMexicanIG(st);
    const isSV = SeismicMonitorEngine.isElSalvador(st);

    // 2. Condición funcional estricta:
    // Una vez que la aceleración termine y retorne al nivel basal de reposo (< 0.06 gal y sin disparo),
    // el anillo desaparece por completo.
    const isAccelerationActive = currentPga >= 0.06 || (isStTriggered && currentPga >= 0.035);
    if (!isAccelerationActive) {
      return;
    }

    // Comprobar si hay movimiento sísmico real o aceleración perceptible
    const isQuakeMotion = isRealQuake && (
      isShowingIntensityNumber ||
      (st.swaveHitTime && (now - st.swaveHitTime < 60000) && currentPga >= 0.05) ||
      (currentInt >= 1 && SeismicMonitorEngine.isSeismicMotion(currentPga, currentRatio, isStTriggered, false, isIG, isSV))
    );

    const hasAbnormalMotion = isStTriggered || 
      SeismicMonitorEngine.isSeismicMotion(currentPga, currentRatio, isStTriggered, false, isIG, isSV) ||
      (currentPga >= 0.08);

    if (!isQuakeMotion && !hasAbnormalMotion) {
      return;
    }

    // 3. COLOR DEL ANILLO:
    // Solicitado por el usuario: "que se muestre ahora solo los circulos naranjas"
    // Todos los anillos de estado alrededor de los círculos de las estaciones son ahora exclusivamente naranjas
    const ringColor = "#ff9100"; // Naranja vibrante exclusivo (#ff9100)

    // 4. PARPADEO CADA UN SEGUNDO:
    // Periodo exacto de 1 segundo (1000 ms): 500 ms visible, 500 ms invisible
    const isBlinkOn = (Math.floor(now / 500) % 2) === 0;
    if (!isBlinkOn) return;

    // 5. ANILLO ALREDEDOR DEL CÍRCULO DE LA ESTACIÓN (SOLO CÍRCULOS NARANJAS):
    // Dibujar exactamente un solo anillo exterior concéntrico directamente alrededor del círculo de la estación
    ctx.save();
    const ringRadius = stationRadius + 2.4;
    ctx.beginPath();
    ctx.arc(sx, sy, ringRadius, 0, Math.PI * 2);
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Renderizado de Estaciones Sísmicas Reactivas:
   * 1. Los pulsos, ondas y halos se dibujan POR DEBAJO de las estaciones.
   * 2. Las estaciones mantienen su tamaño, forma circular y estilo idéntico.
   * 3. En estado normal son de color azul sismológico profundo (#001ee0).
   * 4. Cambian de color suavemente según su amplitud o PGA en tiempo real con transición gradual.
   * 5. EL NÚMERO DE INTENSIDAD SOLO SALE CUANDO SE CONFIRME UN SISMO.
   */
  renderStations(ctx, w, h) {
    const isConfirmedEarthquake = Boolean(this.state.activeEvent && this.state.mode !== "NORMAL");
    const isSim = this.isSimulatedMotion();
    const isLiveActive = this.hasActiveShakingDetection();
    const lastEvent = (!isLiveActive && this.state.lastSavedEvent) ? this.state.lastSavedEvent : null;
    const recordedMap = lastEvent ? (lastEvent.recordedStations || {}) : null;
    const now = performance.now();

    // 1. Filtrar estaciones visibles y activas
    const visibleList = [];
    const activeEv = this.state.activeEvent;
    const isEventActive = Boolean(activeEv);
    const activeRecordedMap = (isEventActive && activeEv.recordedStations) ? activeEv.recordedStations : null;

    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      const stCode = (st.code || '').trim().toUpperCase();
      const fullCode = (st.fullCode || '').trim().toUpperCase();
      const isRecordedInSaved = Boolean(recordedMap && (recordedMap[stCode] || recordedMap[fullCode] || recordedMap[st.code]));
      const isRecordedInActive = Boolean(activeRecordedMap && (activeRecordedMap[stCode] || activeRecordedMap[fullCode] || activeRecordedMap[st.code]));
      const hasEventInt = Boolean(st.maxEventInt && st.maxEventInt >= 1);

      // Si no es simulación y no tiene registro en evento activo ni en el guardado, y no tiene paquetes, omitir.
      // La simulación realista muestra las estaciones que registran su sismo, aunque no estén transmitiendo
      const showsStation = isSim && (!this.scenario || this.recordsScenario(st));
      if (!showsStation && !isRecordedInActive && !hasEventInt && !isRecordedInSaved && (!st.packetCount || st.packetCount <= 0 || st.status === 'Sin datos')) {
        continue;
      }
      const pt = this.geoToCanvas(st.lon, st.lat, w, h);
      const sx = pt.x;
      const sy = pt.y;

      if (sx < -30 || sx > w + 30 || sy < -30 || sy > h + 30) continue;
      visibleList.push({ st, sx, sy, isRecordedInSaved });
    }

    // =========================================================================
    // CAPA 1 (INFERIOR): HALOS, ONDAS DE CHOQUE Y PULSOS SUBYACENTES
    // Activos exclusivamente durante detección en vivo / sismo en curso
    // =========================================================================
    if (isLiveActive) {
      visibleList.forEach(({ st, sx, sy }) => {
        ctx.save();

        // Anillo de estación seleccionada en el oscilograma Swarm
        if (this.selectedStation && this.selectedStation.code === st.code) {
          const pulse = 1 + Math.sin(now / 180) * 0.15;
          ctx.beginPath();
          ctx.arc(sx, sy, 14 * pulse, 0, Math.PI * 2);
          ctx.strokeStyle = "#00d4ba";
          ctx.lineWidth = 2.0;
          ctx.stroke();
        }

        ctx.restore();
      });
    }

    // =========================================================================
    // CAPA 2 (SUPERIOR): CUERPOS Y MARCADORES DE ESTACIÓN
    // Modo 1 (Vivo): Círculos de telemetría y números durante sismo confirmado
    // Modo 2 (Vista de Intensidades / Reposo): Como en el monitor japonés,
    // las estaciones que registraron el último evento se muestran con un cuadrado
    // redondeado (squircle) con el número de intensidad y color Mercalli.
    // Las demás estaciones se muestran como puntos azules normales.
    // =========================================================================
    visibleList.forEach(({ st, sx, sy }) => {
      ctx.save();
      const stationColor = this.getStationColor(st);

      if (isLiveActive) {
        // =====================================================================
        // MODO VIVO / ACTIVO: Evento en progreso o detección de sacudida
        // REGLA SOLICITADA POR EL USUARIO:
        // "cuando alla un sismo confirmado las estaciones deben de mostrar la intensidad maxima que registraron, y cambiar para mayor que se actualize"
        // =====================================================================
        const isAm = SeismicMonitorEngine.isRaspberryShake(st);
        const effectiveInt = isSim 
          ? Number(st.simInt || 0) 
          : Math.max(Number(st.int || 0), pgaToMercalli(Number(st.pga || 0)));

        let isShowingIntensityNumber = false;
        let displayInt = 0;

        // Con varios sismos a la vez, cada estación se mide con el que tiene más cerca
        const ev = this.nearestActiveEvent(st);
        if (ev) {
          const stCode = (st.code || '').trim().toUpperCase();
          const fullCode = (st.fullCode || '').trim().toUpperCase();

          // Distancia de la estación al epicentro del sismo actual
          const dLat = (st.lat - ev.lat) * 111.0;
          const dLon = (st.lon - ev.lon) * 111.0 * Math.cos((ev.lat * Math.PI) / 180);
          const distKm = Math.hypot(dLat, dLon);

          // Radio perceptible físico máximo según la magnitud. En la simulación realista la sacudida de cada
          // estación ya es la física del escenario: todas las que la sienten marcan su intensidad
          const scenarioDriven = Boolean(ev.scenarioDriven && this.scenario);
          // Zona donde se estima que el sismo se sentirá, según su magnitud
          const feltRadiusKm = Math.min(1500, Math.max(30, 25 * Math.pow(1.85, (ev.mag || 3.8) - 2.5)));
          const pWaveReached = distKm <= pReachKm(ev) + 15.0;
          const maxPerceptibleRadiusKm = scenarioDriven ? Infinity : feltRadiusKm;
          const waveArrived = scenarioDriven || pWaveReached;

          // Si la estación está dentro de la zona de afectación y la onda ya arribó:
          if (distKm <= maxPerceptibleRadiusKm && waveArrived) {
            // Límite físico de intensidad a esta distancia (rechaza picos de ruido aislados)
            const maxIntAtDist = scenarioDriven ? 12 : maxIntensityAtDistance(ev.mag, distKm);

            // 1. Obtener intensidad previamente registrada en este sismo
            let recInt = Number(st.maxEventInt || 0);
            if (ev.recordedStations) {
              const rec = ev.recordedStations[stCode] || ev.recordedStations[fullCode] || ev.recordedStations[st.code];
              if (rec && rec.int) recInt = Math.max(recInt, Number(rec.int));
            }

            // 2. Si la aceleración o intensidad actual es mayor, actualizar para mayor
            const validEffInt = Math.min(maxIntAtDist, effectiveInt);
            if (validEffInt > recInt && isAm) {
              // Las de la Red AM marcan su intensidad, pero no cuentan en el registro del sismo
              recInt = validEffInt;
              st.maxEventInt = recInt;
            } else if (validEffInt > recInt) {
              recInt = validEffInt;
              st.maxEventInt = recInt;
              if (!ev.recordedStations) ev.recordedStations = {};
              ev.recordedStations[stCode] = {
                code: stCode,
                lat: st.lat,
                lon: st.lon,
                site: st.site || stCode,
                state: st.state,
                int: recInt,
                pga: Math.max(Number(st.pga || 0), (ev.recordedStations[stCode]?.pga || 0)),
              };
            }

            // 3. Mostrar insignia con la intensidad máxima registrada (>= 1) acotada
            if (recInt >= 1) {
              isShowingIntensityNumber = true;
              displayInt = Math.min(maxIntAtDist, recInt);
            }
          }

          // 4. Sin intensidad registrada, un 0 gris: solo en las estaciones de la zona donde se estima que se sentirá
          // el sismo, en cuanto les llega la onda P
          if (!isShowingIntensityNumber && distKm <= feltRadiusKm && pWaveReached) {
            isShowingIntensityNumber = true;
            displayInt = 0;
          }
        }

        if (isShowingIntensityNumber) {
          // Círculo con número de Intensidad durante el sismo confirmado (como en la foto de referencia)
          const badgeRadius = Math.max(9.0, Math.min(15.0, 11.0 * Math.pow(this.zoom, 0.2)));
          const theme = getBadgeTheme(displayInt);

          // Círculo plano con contorno de su mismo color, más oscuro (como las insignias de la escala shindo)
          const outline = Math.max(1.5, badgeRadius * 0.15);
          ctx.beginPath();
          ctx.arc(sx, sy, badgeRadius - outline / 2, 0, Math.PI * 2);
          ctx.fillStyle = theme.bg;
          ctx.fill();
          ctx.strokeStyle = theme.border;
          ctx.lineWidth = outline;
          ctx.stroke();

          const badgeLabel = formatIntensity(displayInt);
          ctx.fillStyle = theme.text;
          ctx.font = `900 ${Math.round(badgeRadius * (/[弱強]/.test(badgeLabel) ? 0.8 : badgeLabel.length > 2 ? 0.85 : badgeLabel.length > 1 ? 0.95 : 1.15))}px ${UI_FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(badgeLabel, sx, sy + 0.5);

          // Anillo de estado exterior reactivo a la aceleración
          this.drawStationStatusRing(ctx, sx, sy, st, badgeRadius, now, true);
        } else {
          // Icono normal estándar de estación (como las de la red AM y en reposo)
          const baseRadius = Math.max(3.2, 3.8 * Math.pow(this.zoom, 0.25));

          ctx.beginPath();
          ctx.arc(sx, sy, baseRadius, 0, Math.PI * 2);
          ctx.fillStyle = stationColor;
          ctx.fill();

          ctx.strokeStyle = "rgba(10, 18, 30, 0.65)";
          ctx.lineWidth = 0.85;
          ctx.stroke();

          // Anillo de estado exterior reactivo a la aceleración
          this.drawStationStatusRing(ctx, sx, sy, st, baseRadius, now, false);
        }
      } else {
        // =====================================================================
        // MODO RESUMEN POST-EVENTO (VISTA DE INTENSIDADES / HISTORIAL DE SISMOS):
        // Las estaciones se mantienen limpias con su punto circular sismológico estándar.
        // La intensidad máxima registrada ya NO se dibuja saturada en cada estación individual,
        // sino en el centro del estado / provincia / municipio o ciudad representativa.
        // =====================================================================
        const baseRadius = Math.max(3.2, 3.8 * Math.pow(this.zoom, 0.25));

        ctx.beginPath();
        ctx.arc(sx, sy, baseRadius, 0, Math.PI * 2);
        ctx.fillStyle = stationColor;
        ctx.fill();

        ctx.strokeStyle = "rgba(10, 18, 30, 0.65)";
        ctx.lineWidth = 0.85;
        ctx.stroke();

        // Anillo de estado exterior reactivo a la aceleración si hubiera
        this.drawStationStatusRing(ctx, sx, sy, st, baseRadius, now, false);
      }

      // Etiqueta del código de la estación seleccionada
      if (this.selectedStation && this.selectedStation.code === st.code) {
        ctx.fillStyle = "#ffffff";
        ctx.font = `bold 10px ${UI_FONT}`;
        ctx.textAlign = "center";
        ctx.fillText(st.code, sx, sy - 16);
      }

      ctx.restore();
    });
  }

  updateStationFromSeedLink(data) {
    if (!data || !data.station) return;
    const st = this.stations.find((s) => s.code === data.station);
    if (st) {
      st.pga = data.pga;
      st.int = data.intensity;
      if (data.shaking !== undefined) st.shaking = Boolean(data.shaking);
      st.amp = data.pga * 100;
      st.lastPacketTime = data.endTime;
      st.staLtaRatio = data.staLta ? data.staLta.ratio : 1.0;
      st.triggered = data.staLta ? data.staLta.triggered : false;

      const isAm = SeismicMonitorEngine.isRaspberryShake(st);
      const isIG = SeismicMonitorEngine.isMexicanIG(st);
      const isSV = SeismicMonitorEngine.isElSalvador(st);
      const isMotion = SeismicMonitorEngine.isSeismicMotion(st.pga, st.staLtaRatio, st.triggered, isAm, isIG, isSV);
      // Las estaciones AM (Raspberry Shake) no activan el auto-zoom
      if (!isAm && isMotion && st.pga >= this.sectorAlertThreshold.minPga) {
        st.autoZoomActiveAt = performance.now();
      }

      // Si es la estación IG.PAVE y presenta saturación excesiva o picos locales de digitalizador sin sismo confirmado
      const isPAVE = (st.code || '').trim().toUpperCase() === 'PAVE';
      if (isPAVE && !this.state.activeEvent && st.pga > 1.2) {
        st.pga = Math.min(st.pga * 0.08, 0.35);
        st.int = pgaToMercalli(st.pga);
      }

      // Si es una estación de El Salvador en actividad normal y recibe una señal con intensidad excesiva (>= 7)
      // sin que haya sismo confirmado ni disparo congruente, atenuarla a nivel basal para evitar falsos pulsos
      if (isSV && !this.state.activeEvent && st.int >= 7) {
        st.int = Math.min(st.int, 3);
      }

      const pulseInt = this.eventCappedIntensity(st, st.int);
      if (pulseInt >= 1 && isMotion && !this.isSimulatedMotion()) {
        this.checkAndTriggerStationIntensityPulse(st, pulseInt, st.pga);
      }

      // Si hay un evento activo confirmado, registrar solo estaciones verdaderamente cercanas y afectadas
      if (this.state.activeEvent && (this.state.activeEvent.confirmed || this.state.activeEvent.status === 'CONFIRMED')) {
        const ev = this.state.activeEvent;
        const dLat = (st.lat - ev.lat) * 111.0;
        const dLon = (st.lon - ev.lon) * 111.0 * Math.cos((st.lat * Math.PI) / 180);
        const distKm = Math.hypot(dLat, dLon);
        const maxNearRadiusKm = Math.max(120, Math.min(600, (ev.mag - 2.5) * 110));
        const isNear = distKm <= maxNearRadiusKm;
        const isWaveHit = Boolean(st.swaveHitTime > 0) || distKm <= sReachKm(ev) + 30;
        const stRatio = Number(st.staLtaRatio || (st.staLta && st.staLta.ratio) || 1.0);
        const hasRealSignal = SeismicMonitorEngine.isSeismicMotion(st.pga || 0, stRatio, Boolean(st.triggered), isAm, isIG, isSV);

        if (isNear && isWaveHit && hasRealSignal && st.int >= 1) {
          if (!ev.recordedStations) ev.recordedStations = {};
          const stCode = (st.code || '').trim().toUpperCase();
          const prev = ev.recordedStations[stCode];
          if (!prev || st.int > prev.int || (st.int === prev.int && (st.pga || 0) > prev.pga)) {
            ev.recordedStations[stCode] = {
              code: stCode,
              lat: st.lat,
              lon: st.lon,
              site: st.site || stCode,
              state: st.state,
              int: st.int,
              pga: Number((st.pga || 0).toFixed(3)),
            };
          }
        }
      }

      this.onStateChange(this.getStateSnapshot());
    }
  }

  syncLiveStations(stationArray) {
    if (!Array.isArray(stationArray)) return;
    const validLive = stationArray.filter((s) => s && typeof s.code === 'string' && s.code.trim().length > 0);
    const map = new Map(validLive.map((s) => [s.code.trim().toUpperCase(), s]));
    let changed = false;

    this.stations.forEach((st) => {
      const codeUpper = (st.code || '').trim().toUpperCase();
      if (!codeUpper) return;
      const live = map.get(codeUpper);
      if (live) {
        st.pga = live.pga || 0;
        st.int = live.intensity || 0;
        if (live.shaking !== undefined) st.shaking = Boolean(live.shaking);
        st.amp = live.amp || 0;
        st.lastPacketTime = live.lastPacketTime;
        st.staLtaRatio = live.staLtaRatio || 1.0;
        st.triggered = live.triggered || false;
        st.status = live.status;
        st.packetCount = live.packetCount || 0;
        changed = true;

        const isAm = SeismicMonitorEngine.isRaspberryShake(st);
        const isIG = SeismicMonitorEngine.isMexicanIG(st);
        const isSV = SeismicMonitorEngine.isElSalvador(st);
        const isMotion = SeismicMonitorEngine.isSeismicMotion(st.pga, st.staLtaRatio, st.triggered, isAm, isIG, isSV);

        // Si es la estación IG.PAVE y presenta saturación excesiva sin sismo confirmado
        const isPAVE = codeUpper === 'PAVE';
        if (isPAVE && !this.state.activeEvent && st.pga > 1.2) {
          st.pga = Math.min(st.pga * 0.08, 0.35);
          st.int = pgaToMercalli(st.pga);
        }

        if (isSV && !this.state.activeEvent && st.int >= 7) {
          st.int = Math.min(st.int, 3);
        }

        const pulseInt = this.eventCappedIntensity(st, st.int);
        if (pulseInt >= 1 && isMotion && !this.isSimulatedMotion()) {
          this.checkAndTriggerStationIntensityPulse(st, pulseInt, st.pga);
        }
      }
    });

    validLive.forEach((live) => {
      const codeUpper = (live.code || '').trim().toUpperCase();
      if (!codeUpper) return;
      const lat = Number(live.lat);
      const lon = Number(live.lon);
      // Límites geográficos unificados: México, Guatemala y Honduras
      const inCoverage = !isNaN(lat) && !isNaN(lon) && lat >= 12.5 && lat <= 33.0 && lon >= -118.5 && lon <= -82.0;
      if (inCoverage && !this.stations.some((s) => (s.code || '').trim().toUpperCase() === codeUpper)) {
        this.stations.push({
          network: live.network || 'AM',
          networkName: live.network === 'AM' ? t('net.raspberry') : t('net.nationalSsn'),
          code: live.code,
          fullCode: live.fullCode || `${live.network}.${live.code}`,
          site: live.site || live.code,
          name: live.site || live.code,
          state: live.state || '',
          lat: lat,
          lon: lon,
          alt: 0,
          channelCount: 1,
          channels: [],
          primaryChannel: live.primaryChannel || 'EHZ',
          work: true,
          pga: live.pga || 0,
          amp: live.amp || 0,
          int: live.intensity || 0,
          lastPacketTime: live.lastPacketTime,
          staLtaRatio: live.staLtaRatio || 1.0,
          triggered: live.triggered || false,
          status: live.status,
          packetCount: live.packetCount || 0,
          staltaTriggered: false,
          swaveHitTime: 0,
          currR: 0,
          currG: 30,
          currB: 224,
          currVal: 0.0,
          displayColor: 'rgb(0, 30, 224)',
        });
        changed = true;
      }
    });

    if (changed) {
      this.onStateChange(this.getStateSnapshot());
    }
  }

  getSnapshot() {
    return this.getStateSnapshot();
  }

  getStateSnapshot() {
    const isSim = this.isSimulatedMotion();
    const activeStations = this.stations.filter(
      (s) => (s.packetCount > 0 && s.status !== 'Sin datos') || (s.pga || 0) > 0 || s.triggered || (isSim && (s.simPga || 0) > 0)
    );

    // Estaciones con aceleración anormal EXCLUYENDO a las de la red AM
    // Item 17 & 19: Filtro con histeresis (latching de 15s) e incorporación de staLtaRatio (>= 4-5)
    // Item 32: Helper unificado canónico isRaspberryShake
    const nowTime = performance.now();

    // Rastreador de duración continua de aceleración por estación
    if (!this.stationActivityTimes) {
      this.stationActivityTimes = new Map();
    }
    if (!this.stationActivityCooldownUntil) {
      this.stationActivityCooldownUntil = new Map();
    }
    if (!this.stationUIMutedUntil) {
      this.stationUIMutedUntil = new Map();
    }

    // Comprobar si se ha iniciado una detección sísmica o sismo confirmado
    const isSeismicDetectionActive = Boolean(
      this.state.activeEvent && 
      (this.state.activeEvent.confirmed || 
       this.state.activeEvent.status === 'CONFIRMED' || 
       this.state.simulationMode || 
       (this.state.activeEvent.triggerCount && this.state.activeEvent.triggerCount >= 2))
    );

    // REGLA CRÍTICA: "AMENOS DE QUE SE INICIE UNA DETECCION SISMICA"
    // Si se inicia una detección sísmica, reactivar de inmediato cualquier estación previamente silenciada
    if (isSeismicDetectionActive && this.stationUIMutedUntil.size > 0) {
      this.stationUIMutedUntil.clear();
    }

    const shakingStations = this.stations.filter((s) => {
      if (SeismicMonitorEngine.isRaspberryShake(s)) return false;
      const stKey = (s.code || s.id || '').toUpperCase();

      // Si la estación está ignorada en la UI por 1 minuto y no hay detección sísmica:
      if (!isSeismicDetectionActive && this.stationUIMutedUntil.has(stKey)) {
        const mutedUntil = this.stationUIMutedUntil.get(stKey);
        if (nowTime < mutedUntil) {
          return false; // Mantener ignorada la aceleración en la UI
        } else {
          // El minuto ya expiró: retirar del silencio
          this.stationUIMutedUntil.delete(stKey);
          this.stationActivityTimes.delete(stKey);
          this.stationActivityCooldownUntil.delete(stKey);
        }
      }

      const pga = Number(isSim && s.simPga !== undefined ? s.simPga : (s.pga || 0));
      const intVal = Number(isSim && s.simInt !== undefined ? s.simInt : (s.int || 0));
      const triggered = Boolean(isSim ? s.simStaltaTriggered : (s.triggered || s.staltaTriggered));
      const isWaveHit = Boolean(s.swaveHitTime > 0);
      const ratio = Number(s.staLtaRatio || s.ratio || (s.staLta && s.staLta.ratio) || 1.0);

      let isAbnormalNow = false;

      // Si hay un sismo activo propagándose:
      if (this.state.activeEvent) {
        const ev = this.state.activeEvent;
        const dLat = (s.lat - ev.lat) * 111.0;
        const dLon = (s.lon - ev.lon) * 111.0 * Math.cos((ev.lat * Math.PI) / 180);
        const distKm = Math.hypot(dLat, dLon);
        const maxNearRadiusKm = Math.max(120, Math.min(600, (ev.mag - 2.5) * 110));

        const isIG = SeismicMonitorEngine.isMexicanIG(s);
        const isSV = SeismicMonitorEngine.isElSalvador(s);
        // Solo estaciones cercanas al evento con arribo de onda o detección sísmica combinada real
        if (distKm <= maxNearRadiusKm) {
          isAbnormalNow = (isWaveHit && pga >= 0.15 && intVal >= 1) || 
                          SeismicMonitorEngine.isSeismicMotion(pga, ratio, triggered, false, isIG, isSV);
        }
      } else {
        const isIG = SeismicMonitorEngine.isMexicanIG(s);
        const isSV = SeismicMonitorEngine.isElSalvador(s);
        // En reposo (sin sismo activo):
        // Algoritmo de detección combinada PGA + STA/LTA con filtro estricto de ruido basal
        isAbnormalNow = SeismicMonitorEngine.isSeismicMotion(pga, ratio, triggered, false, isIG, isSV);
      }

      // Evaluar si la estación está registrando aceleración activa real (>= 0.70 gal)
      const hasAcceleration = (pga >= 0.70) && (isAbnormalNow || triggered || pga >= 0.70);

      if (hasAcceleration) {
        // La estación está dando aceleración >= 0.7 gal:
        let firstDetected = this.stationActivityTimes.get(stKey);
        if (!firstDetected) {
          firstDetected = nowTime;
          this.stationActivityTimes.set(stKey, nowTime);
        }

        const continuousDurationSec = (nowTime - firstDetected) / 1000;

        // Si se sobrepasan los 10 segundos continuos sin confirmación sísmica, silenciar por 1 minuto
        if (!isSeismicDetectionActive && continuousDurationSec >= 10.0) {
          this.stationUIMutedUntil.set(stKey, nowTime + 60000);
          this.stationActivityTimes.delete(stKey);
          this.stationActivityCooldownUntil.delete(stKey);
          return false;
        }

        // COOLDOWN / ESTABILIDAD REQUERIDA POR EL USUARIO:
        // Debe marcar aceleración por al menos 3 segundos de manera sostenida (o durante sismo activo)
        // para entrar a mostrarse en actividad, evitando que un pico de 1 instante parpadee.
        const qualifiedForActivity = isSeismicDetectionActive || continuousDurationSec >= 3.0;

        if (qualifiedForActivity) {
          // Mantener o extender el cooldown de salida por 3.5 segundos hacia adelante
          this.stationActivityCooldownUntil.set(stKey, nowTime + 3500);
          return true;
        }

        // Si aún no alcanza los 3 segundos pero ya estaba en cooldown activo previo, mantenerla
        if (this.stationActivityCooldownUntil.has(stKey)) {
          const cooldownEnd = this.stationActivityCooldownUntil.get(stKey);
          if (nowTime < cooldownEnd) {
            return true;
          }
        }

        return false;
      } else {
        // La estación ya cayó por debajo de 0.70 gal:
        this.stationActivityTimes.delete(stKey);

        // COOLDOWN DE SALIDA: Si la estación ya estaba calificada y visible, no quitarla bruscamente.
        // Se mantiene visible durante el cooldown (3.5 segundos) para que la UI no parpadee apareciendo y desapareciendo.
        if (this.stationActivityCooldownUntil.has(stKey)) {
          const cooldownEnd = this.stationActivityCooldownUntil.get(stKey);
          if (nowTime < cooldownEnd) {
            return true; // Sigue mostrándose durante el cooldown de salida
          } else {
            this.stationActivityCooldownUntil.delete(stKey);
          }
        }

        return false;
      }
    });
    const abnormalStations = shakingStations.filter((s) => !this.ignoresShaking(s, nowTime));

    return {
      mode: this.state.mode,
      activeEvent: this.state.activeEvent ? { ...this.state.activeEvent } : null,
      // Todos los sismos en curso, del más antiguo al más reciente: cada uno lleva su tarjeta en Actividad
      activeEvents: (this.state.activeEvents || []).map((ev) => ({ ...ev })),
      // Sismos recién cancelados: su tarjeta sigue unos segundos en gris con el aviso
      cancelledEvents: (this.state.cancelledEvents || []).map((ev) => ({ ...ev })),
      lastSavedEvent: this.state.lastSavedEvent ? { ...this.state.lastSavedEvent } : null,
      activeAlert: this.state.activeAlert ? { ...this.state.activeAlert } : null,
      alertBoxes: [...(this.state.alertBoxes || [])],
      maxPga: this.state.maxPga,
      highestIntensity: this.state.highestIntensity,
      realtimeMaxInt: this.state.realtimeMaxInt,
      realtimeMaxPga: this.state.realtimeMaxPga,
      topRegions: [...this.state.topRegions],
      stations: activeStations.map((s) => ({ ...s })),
      abnormalStations: abnormalStations.map((s) => ({ ...s })),
      hasAbnormalActivity: abnormalStations.length > 0,
      totalConfigured: this.stations.length,
    };
  }
}
