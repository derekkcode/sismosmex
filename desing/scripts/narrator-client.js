/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * CLIENTE NARRADOR DE VOZ PARA MONITOR SÍSMICO (MÉXICO)
 * 
 * Gestiona la locución estructurada, robótica y metódica:
 * - 1. Detección Inicial (Triggers de Ondas P / Estaciones Locales)
 * - 2. Alerta Temprana (Avisos urgentes preventivos estilo SASMEX)
 * - 3. Boletines de Sismo (Actualizaciones y reportes automáticos estilo SSN)
 * - 4. Reportes de Intensidad y Alertas Secundarias (Tsunami / Sin novedades)
 * 
 * Estrategia de Audio:
 * - Prioridad 1: Fish Audio S2.1 Pro Free vía endpoint backend /api/narrator/speak (cacheado)
 * - Prioridad 2: Síntesis robótica nativa Web Speech API (Voz en español neutra/robótica)
 */

import { t, getLanguage, getLocale } from './i18n.js';

// Idiomas con voz Fish Audio en el servidor; el resto usa la voz del navegador
const FISH_AUDIO_LANGUAGES = ['es', 'en', 'ja'];
// Un aviso no urgente que lleva más de este tiempo en cola ya no es relevante
const NARRATOR_MAX_AGE_MS = 20000;
// Si la voz del servidor no empieza a sonar en este tiempo se usa la del navegador
const SERVER_VOICE_TIMEOUT_MS = 6000;
// Varias pestañas abiertas comparten el mismo narrador: solo una reproduce a la vez
const SHARED_LOCK_KEY = 'sismosmex_narrator_lock';
const SHARED_CLAIM_PREFIX = 'sismosmex_narrator_claim_';
const SHARED_LEASE_MS = 4000;

function readSharedLock() {
  try {
    return JSON.parse(localStorage.getItem(SHARED_LOCK_KEY) || 'null');
  } catch (_) {
    return null;
  }
}

function writeSharedLock(owner, until) {
  try {
    localStorage.setItem(SHARED_LOCK_KEY, JSON.stringify({ owner, until }));
  } catch (_) {}
}

// Un mismo evento solo se narra una vez entre todas las pestañas
function claimSharedKey(key, windowMs) {
  try {
    const storageKey = SHARED_CLAIM_PREFIX + key;
    const last = Number(localStorage.getItem(storageKey) || 0);
    const now = Date.now();
    if (now - last < windowMs) return false;
    localStorage.setItem(storageKey, String(now));
    return true;
  } catch (_) {
    return true;
  }
}

// Tiempo máximo de un aviso: si el navegador nunca avisa que terminó, la cola no se queda detenida
const maxSpeechMs = (text) => 20000 + text.length * 150;

const SPANISH_UNITS = [
  'cero', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince',
  'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiún', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco',
  'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve',
];
const SPANISH_TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];

// Abreviaturas de estados que usan los nombres de lugar, para que la voz diga el nombre completo
const STATE_NAMES = {
  Gro: 'Guerrero', Oax: 'Oaxaca', Chis: 'Chiapas', Mich: 'Michoacán', Col: 'Colima', Ver: 'Veracruz', Pue: 'Puebla',
  Jal: 'Jalisco', Mor: 'Morelos', Edomex: 'Estado de México', CDMX: 'Ciudad de México', BCS: 'Baja California Sur',
  BC: 'Baja California', GRO: 'Guerrero', OAX: 'Oaxaca', CHIS: 'Chiapas', MICH: 'Michoacán', COL: 'Colima',
  VER: 'Veracruz', PUE: 'Puebla', JAL: 'Jalisco', MOR: 'Morelos', MEX: 'Estado de México',
};

/** Un lugar como se dice en voz: estados completos y, en español, "kilómetros" en vez de "km" */
export function spokenPlace(place) {
  let text = String(place || '').replace(/,\s*([A-Za-z]+)\.?\s*$/, (match, abbr) => (STATE_NAMES[abbr] ? `, ${STATE_NAMES[abbr]}` : match));
  if (getLanguage() === 'es') text = text.replace(/(\d+)\s*km\b/gi, '$1 kilómetros');
  return text;
}

export class SeismicNarratorClient {
  constructor(options = {}) {
    this.enabled = true;
    this.volume = 1.0;
    this.rate = 0.95;
    this.voiceName = '';
    this.isSpeaking = false;
    this.queue = [];
    // Un solo bucle de reproducción: evita que dos avisos suenen a la vez
    this.draining = false;
    this.playToken = 0;
    this.cancelCurrent = null;
    this.tabId = `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    this.audioElement = new Audio();
    this.currentVoice = null;
    this.onStateChange = options.onStateChange || (() => {});
    this.onSpeakingChange = options.onSpeakingChange || (() => {});

    // Historial para no repetir la misma frase consecutiva en bucle
    this.lastSpokenKey = '';
    this.lastSpokenTimestamp = 0;

    // Cargar preferencia guardada en localStorage
    try {
      const saved = localStorage.getItem('sismosmex_narrator_enabled');
      if (saved !== null) {
        this.enabled = saved === 'true';
      }
    } catch (_) {}

    // Preferencias de voz guardadas (velocidad, volumen y voz elegida)
    try {
      const rate = parseFloat(localStorage.getItem('sismosmex_narrator_rate'));
      if (!Number.isNaN(rate)) this.rate = Math.min(1.5, Math.max(0.5, rate));
      const volume = parseFloat(localStorage.getItem('sismosmex_narrator_volume'));
      if (!Number.isNaN(volume)) this.volume = Math.min(1, Math.max(0, volume));
      this.voiceName = localStorage.getItem('sismosmex_narrator_voice') || '';
    } catch (_) {}

    this.initWebSpeech();
  }

  initWebSpeech() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    // Algunos navegadores cargan las voces de forma asíncrona
    window.speechSynthesis.getVoices();
  }

  /** Voces del navegador que coinciden con el idioma activo */
  getVoicesForLanguage() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
    const prefix = getLanguage();
    return window.speechSynthesis.getVoices().filter((v) => (v.lang || '').toLowerCase().startsWith(prefix));
  }

  /** Voz elegida por el usuario o, si no hay, la mejor del idioma activo */
  resolveVoice() {
    const voices = this.getVoicesForLanguage();
    if (this.voiceName) {
      const chosen = voices.find((v) => v.name === this.voiceName);
      if (chosen) return chosen;
    }
    const locale = getLocale().toLowerCase();
    return voices.find((v) => v.lang.toLowerCase() === locale) || voices[0] || null;
  }

  setVoiceName(name) {
    this.voiceName = name || '';
    try {
      localStorage.setItem('sismosmex_narrator_voice', this.voiceName);
    } catch (_) {}
  }

  setRate(value) {
    this.rate = Math.min(1.5, Math.max(0.5, Number(value)));
    try {
      localStorage.setItem('sismosmex_narrator_rate', String(this.rate));
    } catch (_) {}
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, Number(value)));
    if (this.audioElement) this.audioElement.volume = this.volume;
    try {
      localStorage.setItem('sismosmex_narrator_volume', String(this.volume));
    } catch (_) {}
  }

  testVoice() {
    this.speak(t('narr.test'), { category: 'test', urgent: true });
  }

  toggle() {
    this.enabled = !this.enabled;
    try {
      localStorage.setItem('sismosmex_narrator_enabled', String(this.enabled));
    } catch (_) {}
    if (!this.enabled) {
      this.stop();
    }
    this.onStateChange(this.enabled);
    return this.enabled;
  }

  setEnabled(val) {
    this.enabled = Boolean(val);
    try {
      localStorage.setItem('sismosmex_narrator_enabled', String(this.enabled));
    } catch (_) {}
    if (!this.enabled) {
      this.stop();
    }
    this.onStateChange(this.enabled);
  }

  stop() {
    this.queue = [];
    this.playToken++;
    const wasSpeaking = this.isSpeaking;
    this.isSpeaking = false;
    this.silenceAudio();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
    // Libera la promesa del aviso en curso para que el bucle siga con la cola
    if (this.cancelCurrent) {
      const cancel = this.cancelCurrent;
      this.cancelCurrent = null;
      cancel();
    }
    if (wasSpeaking) {
      try { this.onSpeakingChange(false); } catch (_) {}
    }
  }

  silenceAudio() {
    const audio = this.audioElement;
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
  }

  /**
   * Encola o reproduce una frase de narración
   */
  speak(text, options = {}) {
    if (!this.enabled || !text) return;
    const cleanText = text.trim();
    if (!cleanText) return;

    const dedupeKey = `${cleanText}_${options.category || 'general'}`;
    const now = Date.now();
    // Evitar disparar exactamente la misma frase dentro de los últimos 8 segundos
    if (this.lastSpokenKey === dedupeKey && (now - this.lastSpokenTimestamp) < 8000) {
      return;
    }

    this.lastSpokenKey = dedupeKey;
    this.lastSpokenTimestamp = now;

    if (options.shareKey && !claimSharedKey(options.shareKey, options.shareWindowMs || 8000)) {
      return;
    }

    // Si es urgente (ej. Alerta Sísmica), interrumpir y reproducir de inmediato
    if (options.urgent) {
      this.stop();
      this.queue = [{ text: cleanText, options, createdAt: now }];
      this.processQueue();
      return;
    }

    // Máximo 2 pendientes y se descartan avisos caducados para no hablar sobre hechos viejos
    while (this.queue.length >= 2) {
      this.queue.shift();
    }
    this.queue.push({ text: cleanText, options, createdAt: now });
    this.processQueue();
  }

  async processQueue() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.enabled && this.queue.length > 0) {
        if (!this.isSpeaking) {
          this.isSpeaking = true;
          try { this.onSpeakingChange(true); } catch (_) {}
        }
        const item = this.queue.shift();
        if (!item.options?.urgent && Date.now() - item.createdAt > NARRATOR_MAX_AGE_MS) {
          continue;
        }
        const token = this.playToken;
        const release = await this.acquireSharedLock(item, token);
        if (!release) continue;
        try {
          await this.speakSingleItem(item.text, item.options, token);
        } catch (err) {
          console.warn('[SeismicNarrator] Error en locución:', err);
        } finally {
          release();
        }
        // Pausa entre frases solo si nadie interrumpió el aviso
        if (token === this.playToken && this.queue.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
    } finally {
      this.draining = false;
      if (this.isSpeaking) {
        this.isSpeaking = false;
        try { this.onSpeakingChange(false); } catch (_) {}
      }
    }
  }

  /**
   * Espera turno entre pestañas. Devuelve la función para liberar el turno, o null si el aviso ya no aplica.
   */
  async acquireSharedLock(item, token) {
    const urgent = Boolean(item.options?.urgent);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    while (this.enabled && token === this.playToken) {
      if (!urgent && Date.now() - item.createdAt > NARRATOR_MAX_AGE_MS) return null;
      const now = Date.now();
      const current = readSharedLock();
      if (!current || current.until < now || current.owner === this.tabId) {
        writeSharedLock(this.tabId, now + SHARED_LEASE_MS);
        await wait(40);
        if (readSharedLock()?.owner === this.tabId) {
          const renew = setInterval(() => writeSharedLock(this.tabId, Date.now() + SHARED_LEASE_MS), 1000);
          return () => {
            clearInterval(renew);
            if (readSharedLock()?.owner === this.tabId) {
              try { localStorage.removeItem(SHARED_LOCK_KEY); } catch (_) {}
            }
          };
        }
      }
      await wait(150);
    }
    return null;
  }

  speakSingleItem(text, options = {}, token = this.playToken) {
    return new Promise((resolve) => {
      let settled = false;
      let startTimer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        clearTimeout(startTimer);
        if (this.cancelCurrent === done) this.cancelCurrent = null;
        resolve();
      };
      const watchdog = setTimeout(done, maxSpeechMs(text));
      // Un aviso interrumpido ya no debe sonar aunque su audio llegue después
      const isStale = () => settled || token !== this.playToken;
      if (isStale()) {
        done();
        return;
      }
      this.cancelCurrent = done;

      let usesBrowserVoice = false;
      const useBrowserVoice = () => {
        if (isStale()) {
          done();
        } else if (!usesBrowserVoice) {
          usesBrowserVoice = true;
          clearTimeout(startTimer);
          this.silenceAudio();
          this.fallbackWebSpeech(text, done);
        }
      };

      // Fish Audio tiene voz para español, inglés y japonés; el resto usa la voz del navegador
      const language = getLanguage();
      if (!FISH_AUDIO_LANGUAGES.includes(language)) {
        useBrowserVoice();
        return;
      }
      // 1. Intentar Fish Audio API a través de nuestro endpoint server: suena conforme se genera
      const audio = this.audioElement;
      startTimer = setTimeout(useBrowserVoice, SERVER_VOICE_TIMEOUT_MS);
      audio.onplaying = () => clearTimeout(startTimer);
      audio.onended = done;
      audio.onerror = useBrowserVoice;
      audio.volume = this.volume;
      audio.src = `/api/narrator/speak?${new URLSearchParams({ lang: language, text })}`;
      audio.play().catch(useBrowserVoice);
    });
  }

  /**
   * Síntesis robótica de voz nativa (Web Speech API) con entonación metódica y pausada
   */
  fallbackWebSpeech(text, callback) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      if (typeof callback === 'function') callback();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = getLocale();
      const voice = this.resolveVoice();
      if (voice) {
        utterance.voice = voice;
      }
      utterance.rate = this.rate; // Cadencia robótica clara y metódica (ajustable en Ajustes)
      utterance.pitch = 0.95; // Tono serio y profesional
      utterance.volume = this.volume;

      utterance.onend = () => {
        if (typeof callback === 'function') callback();
      };
      utterance.onerror = () => {
        if (typeof callback === 'function') callback();
      };

      window.speechSynthesis.speak(utterance);
    } catch (_) {
      if (typeof callback === 'function') callback();
    }
  }

  // =========================================================================
  // PLANTILLAS ESPECÍFICAS DE NARRACIÓN SÍSMICA (MÉXICO)
  // =========================================================================

  /**
   * 1. Detección Inicial (Triggers de Ondas P / Estaciones Locales)
   */
  announceTrigger(station) {
    if (!this.enabled || !station) return;

    // Ignorar por completo todas las aceleraciones y triggers de Guatemala y El Salvador
    const net = (station.network || '').trim().toUpperCase();
    const code = (station.code || station.id || '').trim().toUpperCase();
    const fullCode = (station.fullCode || '').trim().toUpperCase();
    const state = (station.state || '').toLowerCase();
    const site = (station.site || station.name || '').toLowerCase();
    const netName = (station.networkName || '').toLowerCase();
    const source = (station.source || station.serverSource || '').toLowerCase();

    const isGt = net === 'GI' ||
                 code.startsWith('GI.') ||
                 fullCode.startsWith('GI.') ||
                 state.includes('guatemala') ||
                 site.includes('guatemala') ||
                 netName.includes('guatemala') ||
                 netName.includes('insivumeh') ||
                 source.includes('insivumeh');

    const isSv = net === 'SV' ||
                 code.startsWith('SV.') ||
                 fullCode.startsWith('SV.') ||
                 state.includes('salvador') ||
                 site.includes('salvador') ||
                 netName.includes('salvador') ||
                 netName.includes('marn') ||
                 source.includes('salvador') ||
                 source.includes('marn');

    if (isGt || isSv) {
      return;
    }

    const name = station.site || station.name || station.code || '';
    const full = `${state} ${name}`.toLowerCase();

    let phrase = '';
    if (full.includes('guerrero')) {
      phrase = t('narr.trigger.guerrero');
    } else if (full.includes('oaxaca')) {
      phrase = t('narr.trigger.oaxaca');
    } else if (full.includes('michoac')) {
      phrase = t('narr.trigger.michoacan');
    } else if (full.includes('chiapas')) {
      phrase = t('narr.trigger.chiapas');
    } else if (full.includes('jalisco') || full.includes('colima')) {
      phrase = t('narr.trigger.colimaJalisco');
    } else if (full.includes('puebla') || full.includes('morelos')) {
      phrase = t('narr.trigger.central');
    } else {
      const regionLabel = station.state || name || t('narr.trigger.defaultRegion');
      phrase = t('narr.trigger.unusual', { region: regionLabel });
    }

    this.speak(phrase, { category: 'trigger', urgent: false, shareKey: `trigger:${code}`, shareWindowMs: 35000 });
  }

  /**
   * 2. Alerta Temprana (Advertencias Inmediatas / Estilo SASMEX)
   */
  announceEarlyAlert(options = {}) {
    if (!this.enabled) return;
    const zonas = options.estados || t('narr.early.defaultZones');
    const seconds = options.seconds;

    let phrase = '';
    if (seconds && seconds > 0) {
      const secWord = this.numberToWord(seconds);
      phrase = t('narr.early.withTime', { zones: zonas, seconds: secWord });
    } else {
      phrase = t('narr.early.noTime', { zones: zonas });
    }

    this.speak(phrase, { category: 'alerta_temprana', urgent: true, shareKey: `early:${zonas}:${seconds || 0}`, shareWindowMs: 30000 });
  }

  /**
   * 3. Boletines de Sismo (Actualizaciones Automáticas / Estilo SSN / Internacionales)
   */
  announceBulletin(event) {
    if (!this.enabled || !event) return;

    const isInter = Boolean(
      event.isInter ||
      event.category === 'inter' ||
      (event.source && (event.source.toLowerCase().includes('inter') || event.source.toLowerCase().includes('usgs')))
    );

    if (isInter) {
      this.announceInternationalEarthquake(event);
      return;
    }

    const mag = Number(event.magnitude || event.mag || 0).toFixed(1);
    const loc = spokenPlace(event.location) || t('narr.bulletin.defaultLoc');
    const depth = Math.round(event.depth || 15);
    const reportNum = event.reportNumber || 1;
    const isUpdate = reportNum > 1;

    let phrase = '';
    if (isUpdate) {
      phrase = t('narr.bulletin.update', { loc, mag, depth });
    } else {
      const time = new Date(event.startTimeEpoch || event.timeEpoch || Date.now());
      const timeStr = t('narr.bulletin.time', { h: this.numberToWord(time.getHours(), true), m: this.numberToWord(time.getMinutes()) });
      phrase = t('narr.bulletin.new', { time: timeStr, loc, depth, mag });
    }

    this.speak(phrase, { category: 'boletin', urgent: false, shareKey: `boletin:${loc}:${mag}:${reportNum}`, shareWindowMs: 60000 });
  }

  /**
   * 3.1 Reporte de Sismo Internacional en el Continente Americano
   */
  announceInternationalEarthquake(event) {
    if (!this.enabled || !event) return;
    const mag = Number(event.magnitude || event.mag || 0).toFixed(1);
    const loc = event.location || t('narr.inter.defaultLoc');
    const depth = Math.round(event.depth || 10);

    const phrase = t('narr.inter.body', { loc, mag, depth });
    this.speak(phrase, { category: 'boletin_inter', urgent: false, shareKey: `inter:${loc}:${mag}`, shareWindowMs: 60000 });
  }

  /**
   * 4. Reportes de Intensidad y Alertas Secundarias
   */
  announceIntensity(intensityName, regions = []) {
    if (!this.enabled) return;
    let phrase = '';
    const level = intensityName.toLowerCase();
    if (regions && regions.length > 0) {
      phrase = t('narr.intensity.regions', { level, regions: regions.join(', ') });
    } else {
      phrase = t('narr.intensity.plain', { level });
    }
    this.speak(phrase, { category: 'intensidad', urgent: false, shareKey: `intensidad:${intensityName}:${regions.join('|')}`, shareWindowMs: 60000 });
  }

  announceNoNews() {
    if (!this.enabled) return;
    const phrase = t('narr.noNews');
    this.speak(phrase, { category: 'no_news', urgent: false });
  }

  /** `feminine` para concordar con palabras como "horas" */
  numberToWord(n, feminine = false) {
    // Fuera de español se leen los números como cifras
    if (getLanguage() !== 'es' || !Number.isInteger(n) || n < 0 || n > 99) return String(n);
    const units = n % 10;
    const word = n < 30 ? SPANISH_UNITS[n] : SPANISH_TENS[Math.floor(n / 10)] + (units > 0 ? ` y ${SPANISH_UNITS[units]}` : '');
    return feminine ? word.replace(/[uú]n$/, 'una') : word;
  }
}
