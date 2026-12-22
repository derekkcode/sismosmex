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

import { t, getLanguage, getLocale, localizedPlace } from './i18n.js';
import { getIntensityScale, shindoLevel } from './display-settings.js';
import { estimatedIntensity } from './quake-colors.js';

// Idiomas con voz Fish Audio en el servidor; el resto usa la voz del navegador
const FISH_AUDIO_LANGUAGES = ['es', 'en', 'ja'];
// Un aviso no urgente que lleva más de este tiempo en cola ya no es relevante
const NARRATOR_MAX_AGE_MS = 20000;
// Un aviso que el navegador no dejó sonar se repite tras el primer toque solo si sigue siendo reciente
const BLOCKED_RETRY_MAX_AGE_MS = 30000;
// Si la voz del servidor no empieza a sonar en este tiempo se usa la del navegador
const SERVER_VOICE_TIMEOUT_MS = 6000;
// Si la voz del navegador no empieza en este tiempo, el navegador la bloqueó o no tiene voces
const BROWSER_VOICE_START_TIMEOUT_MS = 4000;
// A velocidad 1 la voz del navegador habla así de pausado
const BROWSER_VOICE_RATE = 0.95;
// Chrome corta la voz del navegador hacia los 15 s y Safari pierde el final de los textos largos: se lee por frases
const BROWSER_VOICE_CHUNK_CHARS = 140;
// Varias pestañas abiertas comparten el mismo narrador: solo una reproduce a la vez
const WEB_LOCK_NAME = 'sismosmex_narrator';
const SHARED_LOCK_KEY = 'sismosmex_narrator_lock';
const SHARED_CLAIM_PREFIX = 'sismosmex_narrator_claim_';
const SHARED_LEASE_MS = 4000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let storageUsable = null;
/** false si el navegador bloquea el almacenamiento (cookies bloqueadas, modo estricto o privado) */
function canUseStorage() {
  if (storageUsable === null) {
    try {
      const key = 'sismosmex_storage_probe';
      localStorage.setItem(key, '1');
      storageUsable = localStorage.getItem(key) === '1';
      localStorage.removeItem(key);
    } catch (_) {
      storageUsable = false;
    }
  }
  return storageUsable;
}

let silentAudioUrl = '';
/** Una décima de segundo de silencio: reproducirla durante un toque deja libre el reproductor en iPhone y Safari */
function silentAudio() {
  if (!silentAudioUrl) {
    const samples = 800;
    const bytes = new Uint8Array(44 + samples).fill(128);
    const view = new DataView(bytes.buffer);
    const ascii = (offset, text) => [...text].forEach((c, i) => { bytes[offset + i] = c.charCodeAt(0); });
    ascii(0, 'RIFF');
    view.setUint32(4, 36 + samples, true);
    ascii(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, 8000, true);
    view.setUint32(28, 8000, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    ascii(36, 'data');
    view.setUint32(40, samples, true);
    let binary = '';
    bytes.forEach((b) => { binary += String.fromCharCode(b); });
    silentAudioUrl = `data:audio/wav;base64,${btoa(binary)}`;
  }
  return silentAudioUrl;
}

/** Frases de un aviso. El punto de un decimal (7.4) no corta la frase */
function sentencesOf(text) {
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const ends = '。！？'.includes(c) || ('.!?'.includes(c) && (i + 1 === text.length || /\s/.test(text[i + 1])));
    if (ends) {
      sentences.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  sentences.push(text.slice(start));
  return sentences.map((s) => s.trim()).filter(Boolean);
}

/** Parte un aviso en trozos de hasta `maxChars` letras, por frases y, si una frase es muy larga, por comas o espacios */
export function splitSpeech(text, maxChars = BROWSER_VOICE_CHUNK_CHARS) {
  const chunks = [];
  let current = '';
  const push = (part) => {
    if (!part) return;
    if (current && (current + ' ' + part).length > maxChars) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current} ${part}` : part;
  };
  for (let sentence of sentencesOf(String(text || ''))) {
    while (sentence.length > maxChars) {
      let cut = sentence.lastIndexOf(', ', maxChars);
      if (cut < maxChars / 3) cut = sentence.lastIndexOf(' ', maxChars);
      if (cut < 1) cut = maxChars - 1;
      push(sentence.slice(0, cut + 1).trim());
      sentence = sentence.slice(cut + 1).trim();
    }
    push(sentence);
  }
  if (current) chunks.push(current);
  return chunks;
}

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
const maxSpeechMs = (text, rate = 1) => 20000 + (text.length * 150) / Math.max(0.5, rate);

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

/** Estado o país de un lugar como "105 km al Suroeste de Pijijiapan, Chis": "Chiapas" */
export function regionFromPlace(place) {
  const text = String(place || '').replace(/\([^)]*\)/g, '').trim();
  if (!text || /^fuera de/i.test(text)) return '';
  const last = text.split(',').pop().trim().replace(/\.$/, '');
  return STATE_NAMES[last] || last;
}

/** Cómo se lee el epicentro en la información sísmica: "a 105 kilómetros al Suroeste de Pijijiapan, Chiapas" */
export function epicenterPhrase(place) {
  const text = spokenPlace(place)
    .replace(/\s*\(Océano ([^)]+)\)/i, ', en el Océano $1')
    .replace(/[()]/g, '')
    .trim();
  if (!text) return '';
  return /^\d/.test(text) ? `a ${text}` : text.charAt(0).toLowerCase() + text.slice(1);
}

export class SeismicNarratorClient {
  constructor(options = {}) {
    this.enabled = true;
    this.volume = 1.0;
    this.rate = 1;
    this.voiceName = '';
    this.isSpeaking = false;
    this.queue = [];
    // Un solo bucle de reproducción: evita que dos avisos suenen a la vez
    this.draining = false;
    this.playToken = 0;
    this.cancelCurrent = null;
    this.abortLockWait = null;
    this.tabId = `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    this.audioElement = typeof Audio === 'function' ? new Audio() : null;
    // Chrome descarta un aviso del navegador que nadie guarda y nunca avisa que terminó
    this.currentUtterance = null;
    this.voicesWaited = false;
    // Reproducción automática: muchos navegadores exigen un toque, clic o tecla antes de dejar sonar la voz
    this.audioUnlocked = false;
    this.speechUnlocked = false;
    this.unlockingAudio = false;
    this.removeUnlockListeners = null;
    this.blocked = false;
    this.blockedItem = null;
    this.onStateChange = options.onStateChange || (() => {});
    this.onSpeakingChange = options.onSpeakingChange || (() => {});
    this.onBlockedChange = options.onBlockedChange || (() => {});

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
    this.applyRate();

    this.initWebSpeech();
    this.installUnlockListeners();
  }

  initWebSpeech() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    // Algunos navegadores cargan las voces de forma asíncrona
    try {
      window.speechSynthesis.getVoices();
    } catch (_) {}
  }

  /** Voces del navegador que coinciden con el idioma activo */
  getVoicesForLanguage() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
    const prefix = getLanguage();
    try {
      return (window.speechSynthesis.getVoices() || []).filter((v) => (v.lang || '').toLowerCase().startsWith(prefix));
    } catch (_) {
      return [];
    }
  }

  /** Voz elegida por el usuario o, si no hay, la mejor del idioma activo */
  resolveVoice() {
    const voices = this.getVoicesForLanguage();
    if (this.voiceName) {
      const chosen = voices.find((v) => v.name === this.voiceName);
      if (chosen) return chosen;
    }
    // Android escribe es_MX en lugar de es-MX
    const locale = getLocale().toLowerCase();
    return voices.find((v) => (v.lang || '').toLowerCase().replace('_', '-') === locale) || voices[0] || null;
  }

  setVoiceName(name) {
    this.voiceName = name || '';
    try {
      localStorage.setItem('sismosmex_narrator_voice', this.voiceName);
    } catch (_) {}
  }

  setRate(value) {
    this.rate = Math.min(1.5, Math.max(0.5, Number(value)));
    this.applyRate();
    try {
      localStorage.setItem('sismosmex_narrator_rate', String(this.rate));
    } catch (_) {}
  }

  /** La voz del servidor cambia de velocidad al momento y conserva su tono */
  applyRate() {
    if (!this.audioElement) return;
    this.audioElement.playbackRate = this.rate;
    // Al cargar otro aviso, el navegador regresa a esta velocidad
    this.audioElement.defaultPlaybackRate = this.rate;
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, Number(value)));
    if (this.audioElement) this.audioElement.volume = this.volume;
    try {
      localStorage.setItem('sismosmex_narrator_volume', String(this.volume));
    } catch (_) {}
  }

  testVoice() {
    this.lastSpokenKey = ''; // se puede probar varias veces seguidas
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
    this.blockedItem = null;
    this.setBlocked(false);
    this.playToken++;
    const wasSpeaking = this.isSpeaking;
    this.isSpeaking = false;
    this.silenceAudio();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
    // Deja de esperar turno entre pestañas para que un aviso urgente no quede detrás de uno viejo
    if (this.abortLockWait) {
      const abort = this.abortLockWait;
      this.abortLockWait = null;
      abort();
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
    if (!audio) return;
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
    } catch (_) {}
  }

  // =========================================================================
  // DESBLOQUEO DEL AUDIO (iPhone, iPad, Safari y navegadores que bloquean la reproducción automática)
  // =========================================================================

  /** El primer toque, clic o tecla en cualquier parte de la página deja lista la voz */
  installUnlockListeners() {
    if (this.removeUnlockListeners || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const events = ['pointerup', 'touchend', 'click', 'keydown'];
    const onGesture = () => this.unlockAudio();
    events.forEach((type) => window.addEventListener(type, onGesture, { capture: true, passive: true }));
    this.removeUnlockListeners = () => {
      events.forEach((type) => window.removeEventListener(type, onGesture, { capture: true }));
      this.removeUnlockListeners = null;
    };
  }

  /**
   * Debe llamarse durante un toque, clic o tecla: el navegador solo deja sonar después de algo que hizo el usuario.
   * Si un aviso no se escuchó por eso, se repite.
   */
  unlockAudio() {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!this.speechUnlocked && synth && typeof SpeechSynthesisUtterance === 'function' && !synth.speaking && !synth.pending) {
      // En iPhone la voz del navegador solo suena si la primera se pidió durante un toque
      try {
        const primer = new SpeechSynthesisUtterance(' ');
        primer.volume = 0;
        synth.speak(primer);
        this.speechUnlocked = true;
      } catch (_) {}
    }

    const audio = this.audioElement;
    if (!audio || this.audioUnlocked) {
      this.afterUnlock();
      return;
    }
    // Si ya está sonando un aviso, el reproductor funciona: no se interrumpe
    if (this.unlockingAudio || !audio.paused) return;
    this.unlockingAudio = true;
    const silence = silentAudio();
    audio.onplaying = null;
    audio.onended = null;
    audio.onerror = null;
    audio.src = silence;
    const finish = (unlocked) => {
      this.unlockingAudio = false;
      if (!unlocked) return; // el navegador no lo tomó como gesto del usuario: se espera el siguiente
      this.audioUnlocked = true;
      this.afterUnlock();
    };
    let attempt = null;
    try {
      attempt = audio.play();
    } catch (_) {}
    if (attempt && typeof attempt.then === 'function') {
      attempt.then(() => {
        if (audio.src === silence) audio.pause();
        finish(true);
      }, (err) => finish(!err || err.name !== 'NotAllowedError'));
    } else {
      finish(true);
    }
  }

  afterUnlock() {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if ((this.audioUnlocked || !this.audioElement) && (this.speechUnlocked || !synth) && this.removeUnlockListeners) {
      this.removeUnlockListeners();
    }
    const item = this.blockedItem;
    this.blockedItem = null;
    this.setBlocked(false);
    if (item && this.enabled && Date.now() - item.createdAt <= BLOCKED_RETRY_MAX_AGE_MS) this.enqueue(item);
  }

  /** Ninguna voz pudo sonar porque el navegador exige un toque: se avisa en pantalla y el aviso se repite después */
  markBlocked(item) {
    this.audioUnlocked = false;
    this.speechUnlocked = false;
    this.installUnlockListeners();
    // Si ya se repitió tras un toque y tampoco sonó, el problema es otro (ej. sin voces): no se insiste
    if (item.retried) return;
    this.blockedItem = { ...item, retried: true };
    this.setBlocked(true);
  }

  setBlocked(value) {
    const blocked = Boolean(value);
    if (blocked === this.blocked) return;
    this.blocked = blocked;
    try { this.onBlockedChange(blocked); } catch (_) {}
  }

  /**
   * Encola o reproduce una frase de narración
   */
  speak(text, options = {}) {
    if (!this.enabled || !text) return;
    const cleanText = String(text).trim();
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

    this.enqueue({ text: cleanText, options, createdAt: now });
  }

  enqueue(item) {
    // Si es urgente (ej. Alerta Sísmica), interrumpir y reproducir de inmediato
    if (item.options?.urgent) {
      this.stop();
      this.queue = [item];
    } else {
      // Un aviso que reemplaza a los de su tipo (la intensidad estimada que vuelve a subir) descarta los pendientes
      if (item.options?.replaceSameCategory) {
        this.queue = this.queue.filter((queued) => queued.options?.category !== item.options.category);
      }
      // Máximo 2 pendientes y se descartan avisos caducados para no hablar sobre hechos viejos
      while (this.queue.length >= 2) {
        this.queue.shift();
      }
      this.queue.push(item);
    }
    this.processQueue();
  }

  /** true mientras el aviso siga siendo el que toca y no haya caducado */
  isItemCurrent(item, token) {
    if (!this.enabled || token !== this.playToken) return false;
    return Boolean(item.options?.urgent) || Date.now() - item.createdAt <= NARRATOR_MAX_AGE_MS;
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
        const token = this.playToken;
        if (!this.isItemCurrent(item, token)) continue;
        const release = await this.acquireSharedLock(item, token);
        if (!release) continue;
        try {
          await this.speakSingleItem(item, token);
        } catch (err) {
          console.warn('[SeismicNarrator] Error en locución:', err);
        } finally {
          release();
        }
        // Pausa entre frases solo si nadie interrumpió el aviso
        if (token === this.playToken && this.queue.length > 0) {
          await wait(350);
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
   * Usa Web Locks (no depende de temporizadores, que el navegador frena en pestañas de fondo); si no existen,
   * localStorage; y si el almacenamiento está bloqueado, esta pestaña habla sin esperar a las demás.
   */
  async acquireSharedLock(item, token) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
    if (locks && typeof locks.request === 'function') {
      try {
        return await this.acquireWebLock(locks, item, token);
      } catch (_) {}
    }
    if (!canUseStorage()) return () => {};
    return this.acquireStorageLock(item, token);
  }

  acquireWebLock(locks, item, token) {
    return new Promise((resolve, reject) => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const abort = () => controller?.abort();
      this.abortLockWait = abort;
      let granted = false;
      let request;
      try {
        request = locks.request(WEB_LOCK_NAME, controller ? { signal: controller.signal } : {}, () => {
          granted = true;
          if (this.abortLockWait === abort) this.abortLockWait = null;
          if (!this.isItemCurrent(item, token)) {
            resolve(null);
            return undefined;
          }
          // El turno se conserva hasta que se llama a la función que recibe el bucle
          return new Promise((release) => resolve(() => release()));
        });
      } catch (err) {
        if (this.abortLockWait === abort) this.abortLockWait = null;
        reject(err);
        return;
      }
      Promise.resolve(request).catch((err) => {
        if (this.abortLockWait === abort) this.abortLockWait = null;
        if (granted) return;
        if (err && err.name === 'AbortError') resolve(null);
        else reject(err);
      });
    });
  }

  async acquireStorageLock(item, token) {
    while (this.isItemCurrent(item, token)) {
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

  speakSingleItem(item, token = this.playToken) {
    const { text } = item;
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
      const watchdog = setTimeout(done, maxSpeechMs(text, this.rate));
      // Un aviso interrumpido ya no debe sonar aunque su audio llegue después
      const isStale = () => settled || token !== this.playToken;
      if (isStale()) {
        done();
        return;
      }
      this.cancelCurrent = done;

      let usesBrowserVoice = false;
      let serverBlocked = false;
      const useBrowserVoice = () => {
        if (isStale()) {
          done();
          return;
        }
        if (usesBrowserVoice) return;
        usesBrowserVoice = true;
        clearTimeout(startTimer);
        this.silenceAudio();
        this.speakWithBrowserVoice(text, token, (result) => {
          if (result === 'blocked' || (result === 'unavailable' && serverBlocked)) this.markBlocked(item);
          done();
        });
      };

      // Fish Audio tiene voz para español, inglés y japonés; el resto usa la voz del navegador
      const language = getLanguage();
      const audio = this.audioElement;
      if (!FISH_AUDIO_LANGUAGES.includes(language) || !audio) {
        useBrowserVoice();
        return;
      }
      // 1. Intentar Fish Audio API a través de nuestro endpoint server: suena conforme se genera
      startTimer = setTimeout(useBrowserVoice, SERVER_VOICE_TIMEOUT_MS);
      audio.onplaying = () => {
        clearTimeout(startTimer);
        this.setBlocked(false);
      };
      audio.onended = done;
      audio.onerror = useBrowserVoice;
      audio.volume = this.volume;
      audio.src = `/api/narrator/speak?${new URLSearchParams({ lang: language, text })}`;
      let attempt = null;
      try {
        attempt = audio.play();
      } catch (_) {
        useBrowserVoice();
        return;
      }
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch((err) => {
          // El navegador no deja sonar audio hasta que el usuario toque la página
          if (err && err.name === 'NotAllowedError') serverBlocked = true;
          useBrowserVoice();
        });
      }
    });
  }

  /** Chrome carga sus voces poco después de abrir la página: la primera vez se esperan un momento */
  waitForVoices(synth) {
    if (this.voicesWaited) return Promise.resolve();
    this.voicesWaited = true;
    let count = 0;
    try {
      count = (synth.getVoices() || []).length;
    } catch (_) {}
    if (count > 0 || typeof synth.addEventListener !== 'function') return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        synth.removeEventListener('voiceschanged', finish);
        resolve();
      };
      const timer = setTimeout(finish, 800);
      synth.addEventListener('voiceschanged', finish);
    });
  }

  /**
   * Síntesis robótica de voz nativa (Web Speech API) con entonación metódica y pausada. Lee el aviso por frases y
   * avisa cómo terminó: 'done', 'stopped', 'blocked' (el navegador exige un toque) o 'unavailable' (sin voz).
   */
  async speakWithBrowserVoice(text, token, callback) {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
      callback('unavailable');
      return;
    }
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      this.currentUtterance = null;
      callback(result);
    };
    const isStale = () => finished || token !== this.playToken || !this.enabled;

    try {
      // Chrome y Safari a veces ignoran lo que se pide justo después de cancelar: se espera un instante
      if (synth.speaking || synth.pending) {
        synth.cancel();
        await wait(120);
      }
      await this.waitForVoices(synth);
    } catch (_) {}
    if (isStale()) {
      finish('stopped');
      return;
    }

    const chunks = splitSpeech(text, Math.round(BROWSER_VOICE_CHUNK_CHARS * Math.min(1.5, Math.max(0.5, this.rate))));
    let index = 0;
    let anyStarted = false;
    const speakChunk = (withVoice = true) => {
      if (isStale()) {
        finish('stopped');
        return;
      }
      if (index >= chunks.length) {
        finish('done');
        return;
      }
      let utterance;
      try {
        utterance = new SpeechSynthesisUtterance(chunks[index]);
        utterance.lang = getLocale();
        const voice = withVoice ? this.resolveVoice() : null;
        if (voice) utterance.voice = voice;
        utterance.rate = BROWSER_VOICE_RATE * this.rate; // Cadencia robótica clara y metódica (ajustable en Ajustes)
        utterance.pitch = 0.95; // Tono serio y profesional
        utterance.volume = this.volume;
      } catch (_) {
        finish('unavailable');
        return;
      }

      let ended = false;
      let started = false;
      const end = () => {
        if (ended) return false;
        ended = true;
        clearTimeout(startTimer);
        return true;
      };
      const startTimer = setTimeout(() => {
        // Ni empezó ni suena nada: el navegador bloqueó la voz o no tiene voces
        if (started || synth.speaking || !end()) return;
        try { synth.cancel(); } catch (_) {}
        finish(anyStarted ? 'done' : 'blocked');
      }, BROWSER_VOICE_START_TIMEOUT_MS);
      utterance.onstart = () => {
        started = true;
        anyStarted = true;
        this.setBlocked(false);
      };
      utterance.onend = () => {
        if (!end()) return;
        index++;
        speakChunk();
      };
      utterance.onerror = (event) => {
        if (!end()) return;
        const error = event && event.error;
        if (error === 'not-allowed') {
          finish('blocked');
        } else if (error === 'interrupted' || error === 'canceled') {
          finish('stopped');
        } else if (withVoice && utterance.voice) {
          // La voz elegida falló: se repite la frase con la voz predeterminada
          speakChunk(false);
        } else {
          index++;
          speakChunk();
        }
      };
      this.currentUtterance = utterance;
      try {
        synth.speak(utterance);
      } catch (_) {
        end();
        finish('unavailable');
      }
    };
    speakChunk();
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
      const regionLabel = station.state || name ? localizedPlace(station.state || name) : t('narr.trigger.defaultRegion');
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
   * 3. Avisos de un sismo, al estilo de la televisión japonesa (NHK) y con los datos de México:
   * - 'eew': al detectarse, dónde fue y la intensidad máxima estimada ("Sismo frente a la costa de Guerrero.
   *   Intensidad máxima estimada: cuatro.")
   * - 'eew-update': cada vez que sube la intensidad máxima estimada ("Intensidad máxima estimada: cinco.")
   * - 'final': la información sísmica del reporte final: hora, intensidad máxima observada, avisos de tsunami vigentes,
   *   epicentro, profundidad y magnitud
   * El monitor manda en `event.region` si el epicentro está en tierra o en el mar, y en `event.intensity` la intensidad
   * máxima de la tarjeta. Los sismos internacionales tienen su propio boletín
   */
  announceBulletin(event, kind = event?.isLocked ? 'final' : 'eew') {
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

    const mag = Number(event.magnitude ?? event.mag ?? 0);
    const id = event.id || event.location || '';
    const level = Number(event.intensity ?? estimatedIntensity({ ...event, mag }));
    const intensity = this.spokenIntensity(level);
    const region = this.spokenRegion(event);

    if (kind === 'eew-update') {
      // Si ya sube otra vez, solo se lee la estimación más reciente
      this.speak(t('narr.eew.update', { intensity }), {
        category: 'intensidad_estimada', replaceSameCategory: true, shareKey: `eew:${id}:${level}`, shareWindowMs: 60000,
      });
      return;
    }
    if (kind !== 'final' && kind !== 'ssn') {
      this.speak(t(event.intensityUnknown ? 'narr.eew.deep' : 'narr.eew.first', { region, intensity }), { category: 'boletin', shareKey: `eew:${id}`, shareWindowMs: 60000 });
      return;
    }

    // 'ssn': la información del Servicio Sismológico Nacional que actualizó el reporte, con su hora, epicentro y magnitud
    const time = new Date(event.startTimeEpoch || event.timeEpoch || Date.now());
    const phrase = t(kind === 'ssn' ? 'narr.info.ssn' : 'narr.info.final', {
      time: t('narr.info.time', this.spokenClock(time)),
      intensity,
      tsunami: event.tsunamiActive ? t('narr.info.tsunami') : '',
      loc: epicenterPhrase(event.location) || region,
      region,
      depth: Math.round(event.depth ?? 15),
      mag: mag.toFixed(1),
    });
    this.speak(phrase, { category: 'boletin', shareKey: `${kind === 'ssn' ? 'ssn' : 'info'}:${id}:${mag.toFixed(1)}`, shareWindowMs: 60000 });
  }

  /** "frente a la costa de Guerrero" (epicentro en el mar) o "en Oaxaca" (en tierra) */
  spokenRegion(event) {
    const region = event.region || { name: regionFromPlace(event.location), offshore: false };
    // En japonés el estado se dice en japonés (ゲレロ州沖)
    const name = region.name ? localizedPlace(region.name) : t('narr.bulletin.defaultLoc');
    return t(region.offshore ? 'narr.place.offshore' : 'narr.place.inland', { name });
  }

  /**
   * Intensidad en la escala que eligió el usuario: Mercalli ("cuatro") o Shindo ("cinco débil"). En japonés siempre
   * en Shindo ("5弱"): las frases dicen 震度, como los avisos de Japón
   */
  spokenIntensity(level) {
    const value = Math.max(1, Math.min(10, Math.round(Number(level) || 1)));
    const word = (n) => (getLanguage() === 'es' ? (n === 1 ? 'uno' : this.numberToWord(n)) : String(n));
    if (getIntensityScale() !== 'shindo' && getLanguage() !== 'ja') return word(value);
    const label = shindoLevel(value);
    const split = /^(\d)([+-])$/.exec(label);
    if (!split) return word(Number(label) || 0);
    return t(split[2] === '-' ? 'narr.shindo.lower' : 'narr.shindo.upper', { n: word(Number(split[1])) });
  }

  /** Hora del sismo: en español con palabras ("quince horas con veintisiete minutos") */
  spokenClock(date) {
    const lang = getLanguage();
    if (lang === 'es') return { h: this.numberToWord(date.getHours(), true), m: this.numberToWord(date.getMinutes()) };
    const minutes = String(date.getMinutes());
    return { h: String(date.getHours()), m: lang === 'en' ? minutes.padStart(2, '0') : minutes };
  }

  /** Un sismo cancelado: "Este sismo ha sido cancelado." */
  announceCancellation() {
    if (!this.enabled) return;
    this.speak(t('narr.cancelled'), { category: 'cancelacion', urgent: true, shareKey: 'cancelacion', shareWindowMs: 8000 });
  }

  /**
   * 3.1 Sismo internacional (USGS): "Sismo internacional. Sismo de magnitud 7.4 se detectó a 100 kilómetros al Sureste
   * de Kokopo, Papúa Nueva Guinea. La profundidad fue de 35 kilómetros."
   */
  announceInternationalEarthquake(event) {
    if (!this.enabled || !event) return;
    const mag = Number(event.magnitude || event.mag || 0).toFixed(1);
    const depth = Math.round(event.depth || 10);
    const lang = getLanguage();
    // En español el lugar ya viene traducido; en inglés y japonés se usa el original del USGS
    const place = lang === 'es' ? event.location : (event.placeEn || event.location);
    let loc = t('narr.inter.defaultLoc');
    if (place && lang === 'es') {
      // "a 100 kilómetros al…", "frente a la costa…", "al sur de…" van tal cual; un lugar suelto lleva "en"
      const phrase = epicenterPhrase(place);
      if (/^(a|al|frente|cerca|entre)\b/.test(phrase)) loc = phrase;
      else if (/^región\b/i.test(place)) loc = `en la ${phrase}`;
      else loc = `en ${place}`;
    } else if (place && lang === 'en') {
      loc = /^(\d|off\b|near\b|south\b|north\b|east\b|west\b)/i.test(place) ? place : `in ${place}`;
    } else if (event.location) {
      // En japonés, el lugar traducido: パプアニューギニア、ココポの南東100km
      loc = localizedPlace(event.location);
    }

    const text = t('narr.inter.body', { loc, mag, depth });
    this.speak(text, { category: 'boletin_inter', urgent: false, shareKey: `inter:${event.id || place}:${mag}`, shareWindowMs: 60000 });
  }

  /**
   * 4. Reportes de Intensidad y Alertas Secundarias
   */
  announceIntensity(intensityName, regions = [], mmi = null) {
    if (!this.enabled) return;
    let phrase = '';
    // En japonés la frase dice 震度: va el nivel Shindo ("5弱") y no el nombre ("非常に強い")
    const level = getLanguage() === 'ja' && mmi ? this.spokenIntensity(mmi) : intensityName.toLowerCase();
    if (regions && regions.length > 0) {
      phrase = t('narr.intensity.regions', { level, regions: regions.map(localizedPlace).join(getLanguage() === 'ja' ? '、' : ', ') });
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
