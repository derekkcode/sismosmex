/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * GESTOR DE AUDIO SÍSMICO (ESTILO JQUAKE / EEW)
 * Controla tonos de alerta, anuncios de intensidad y avisos audibles
 */

import { SeismicNarratorClient } from './narrator-client.js';

// Sonidos por carpeta: sismo (detección, epicentro, reportes), intensidad, alerta (sismo moderado o fuerte),
// tsunami y general
const AUDIO_DIR = '/desing/audio';
// Lo que tarda meow.mp3 en apagarse cuando el sismo pasa a fuerte y entra meow2.mp3
const MEOW_CUT_MS = 200;
// Sonido de la Alerta Sísmica (terminal, WhatsApp o simulacro)
const ALERTA_SISMICA_URL = `${AUDIO_DIR}/alerta/wawa-wawa.mp3`;

/**
 * Sonido de cada intensidad: mm1 (I), mm2 (II), mm_3_4 (III y IV), mm_5_6 (V y VI), mm_7_8 (VII) y mm_9_10
 * (VIII o más). Sin intensidad, ninguno
 */
export function intensitySoundId(intensity) {
  const level = Math.max(0, Math.min(10, Math.round(Number(intensity) || 0)));
  if (level >= 8) return 'mm_9_10';
  if (level === 7) return 'mm_7_8';
  if (level >= 5) return 'mm_5_6';
  if (level >= 3) return 'mm_3_4';
  if (level === 2) return 'mm2';
  return level === 1 ? 'mm1' : null;
}

export class SeismicAudioManager {
  constructor(isSeismicEventActive = () => false) {
    this.enabled = true;
    this.isSeismicEventActive = isSeismicEventActive;
    this.initialized = false;
    this.audioCache = new Map();
    this.lastVoiceIntensity = 0;
    this.alertaSismicaSound = 'alerta_sismica';
    this.sirenActive = false;
    this.sirenCtx = null;
    this.sirenTimer = null;
    this.speechTimer = null;
    this.sirenNodes = null;
    this.narrator = new SeismicNarratorClient();
    this.speakAfterMs = 0; // el boletín espera a que termine info_origen_terremoto.mp3
    this.audioFiles = [
      { id: 'deteccion', url: `${AUDIO_DIR}/sismo/deteccion.mp3`, vol: 1.0 },
      { id: 'eqk_detected', url: `${AUDIO_DIR}/sismo/eqk_detected.mp3`, vol: 1.0 },
      { id: 'estimacion', url: `${AUDIO_DIR}/sismo/estimacion.mp3`, vol: 0.90 },
      { id: 'reporte', url: `${AUDIO_DIR}/sismo/reporte.mp3`, vol: 0.90 },
      { id: 'info_origen', url: `${AUDIO_DIR}/sismo/info_origen_terremoto.mp3`, vol: 0.95 },
      { id: 'desconfirmacion', url: `${AUDIO_DIR}/sismo/desconfirmacion.mp3`, vol: 0.85 },
      { id: 'mm1', url: `${AUDIO_DIR}/intensidad/mm1.mp3`, vol: 0.90 },
      { id: 'mm2', url: `${AUDIO_DIR}/intensidad/mm2.mp3`, vol: 0.90 },
      { id: 'mm_3_4', url: `${AUDIO_DIR}/intensidad/mm_3_4.mp3`, vol: 0.90 },
      { id: 'mm_5_6', url: `${AUDIO_DIR}/intensidad/mm_5_6.mp3`, vol: 0.90 },
      { id: 'mm_7_8', url: `${AUDIO_DIR}/intensidad/mm_7_8.mp3`, vol: 0.95 },
      { id: 'mm_9_10', url: `${AUDIO_DIR}/intensidad/mm_9_10.mp3`, vol: 1.0 },
      { id: 'meow', url: `${AUDIO_DIR}/alerta/meow.mp3`, vol: 1.0 },
      { id: 'meow2', url: `${AUDIO_DIR}/alerta/meow2.mp3`, vol: 1.0 },
      { id: 'alerta_sismica', url: ALERTA_SISMICA_URL, vol: 1.0 },
      { id: 'tsunami', url: `${AUDIO_DIR}/tsunami/tsunami.mp3`, vol: 1.0 },
      { id: 'jp_tsunami', url: `${AUDIO_DIR}/tsunami/jp-tsunami.mp3`, vol: 1.0 },
      { id: 'pip', url: `${AUDIO_DIR}/general/pip.mp3`, vol: 0.75 },
    ];

    this.initAudioElements();
  }

  initAudioElements() {
    this.audioFiles.forEach((item) => {
      try {
        const audio = new Audio(item.url);
        audio.preload = 'auto';
        audio.volume = item.vol;
        this.audioCache.set(item.id, audio);
      } catch (e) {
        console.warn('Error precargando audio:', item.id, e);
      }
    });

    // Desbloquear los sonidos con la primera interacción del usuario: en iPhone y Safari cada sonido puede sonar
    // solo si antes se cargó durante un toque, clic o tecla
    const events = ['pointerup', 'touchend', 'click', 'keydown'];
    const unlock = () => {
      this.initialized = true;
      events.forEach((type) => window.removeEventListener(type, unlock, { capture: true }));
      this.audioCache.forEach((audio) => {
        if (!audio.paused) return; // no cortar un sonido que ya está sonando
        try {
          audio.load();
        } catch (_) {}
      });
    };
    if (typeof window.addEventListener === 'function') {
      events.forEach((type) => window.addEventListener(type, unlock, { capture: true, passive: true }));
    }
  }

  play(id) {
    if (!this.enabled) return;
    const audio = this.audioCache.get(id);
    if (audio) {
      try {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } catch (_) {}
    }
  }

  /**
   * Reproduce de manera robusta y garantizada el sonido de detección sísmica (deteccion.mp3 / eqk_detected.mp3).
   * Maneja restricciones de autoplay, caché y rutas fallback.
   */
  playDeteccion() {
    if (!this.enabled) return;
    try {
      let audio = this.audioCache.get('deteccion') || this.audioCache.get('eqk_detected');
      if (!audio) {
        audio = new Audio(`${AUDIO_DIR}/sismo/deteccion.mp3`);
        audio.preload = 'auto';
        audio.volume = 1.0;
        this.audioCache.set('deteccion', audio);
      }
      audio.currentTime = 0;
      audio.volume = 1.0;
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          console.warn('[AudioManager] Reintentando reproduccion de deteccion.mp3:', err);
          const fallback = new Audio(`${AUDIO_DIR}/sismo/eqk_detected.mp3`);
          fallback.volume = 1.0;
          fallback.play().catch(() => {});
        });
      }
    } catch (err) {
      console.warn('[AudioManager] Error al reproducir deteccion.mp3:', err);
    }
  }

  /**
   * Alerta inicial al declarar/detectar un sismo
   */
  playEarthquakeDeclared() {
    if (!this.enabled) return;
    this.lastVoiceIntensity = 0;

    // Reproducir tono principal de detección sísmica (deteccion.mp3)
    this.playDeteccion();
  }

  /**
   * Alerta Sísmica oficial configurada
   */
  playAlertaSismica() {
    if (!this.enabled) return;
    this.playDeteccion();
  }

  /**
   * Reproduce el audio meow.mp3 UNA SOLA VEZ y solo durante la duración exacta del audio (loop = false).
   */
  playMeowOnce() {
    if (!this.enabled) return;
    try {
      let meowAudio = this.audioCache.get('meow');
      if (!meowAudio) {
        meowAudio = new Audio(`${AUDIO_DIR}/alerta/meow.mp3`);
        meowAudio.preload = 'auto';
        this.audioCache.set('meow', meowAudio);
      }
      meowAudio.loop = false; // Se asegura de que se reproduzca solo una vez y solo la duración del audio
      meowAudio.currentTime = 0;
      meowAudio.volume = 1.0;
      const playPromise = meowAudio.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          console.warn('[AudioManager] Reproducción automática de meow.mp3 pendiente de interacción:', err);
        });
      }
    } catch (err) {
      console.warn('[AudioManager] Error al reproducir meow.mp3:', err);
    }
  }

  /**
   * El sismo pasó de moderado a fuerte: suena meow2.mp3. Si meow.mp3 aún suena, se acorta con un desvanecido rápido
   * y entra meow2.mp3 enseguida
   */
  playStrongMeow() {
    if (!this.enabled) return;
    const meow = this.audioCache.get('meow');
    if (meow && !meow.paused && !meow.ended) this.fadeOut(meow, MEOW_CUT_MS);
    this.play('meow2');
  }

  /** Baja el volumen de un sonido en `ms` y lo detiene (donde el volumen no se puede cambiar, solo se detiene) */
  fadeOut(audio, ms) {
    const volume = audio.volume;
    const steps = 8;
    let step = 0;
    const timer = setInterval(() => {
      step++;
      try {
        audio.volume = Math.max(0, volume * (1 - step / steps));
      } catch (_) {}
      if (step < steps) return;
      clearInterval(timer);
      try {
        audio.pause();
        audio.currentTime = 0;
        audio.volume = volume;
      } catch (_) {}
    }, ms / steps);
  }

  /**
   * El SSN publicó su información del sismo y el reporte preliminar pasa a ser el final: info_origen_terremoto.mp3.
   * El boletín que se narra con ese reporte espera a que el sonido termine
   */
  playSsnUpdate() {
    if (!this.enabled) return;
    const audio = this.audioCache.get('info_origen');
    const durationMs = Number.isFinite(audio?.duration) && audio.duration > 0 ? audio.duration * 1000 : 5500;
    this.speakAfterMs = Date.now() + durationMs;
    this.play('info_origen');
  }

  /**
   * Reproduce un sonido y, al terminar, llama a `done` (también si no se pudo reproducir). `maxMs` por si el
   * navegador nunca avisa que terminó
   */
  playThen(id, done, maxMs = 20000) {
    const audio = this.enabled ? this.audioCache.get(id) : null;
    let timer = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      audio?.removeEventListener?.('ended', finish);
      done();
    };
    if (!audio) {
      finish();
      return;
    }
    timer = setTimeout(finish, maxMs);
    audio.addEventListener('ended', finish);
    try {
      audio.currentTime = 0;
      const playing = audio.play();
      if (playing && typeof playing.catch === 'function') playing.catch(finish);
    } catch (_) {
      finish();
    }
  }

  /**
   * Inicia el audio de la Alerta Sísmica con wawa-wawa.mp3, una sola vez y con su duración natural. Solo suena con la
   * alerta (la de la terminal, la de WhatsApp o el simulacro); meow.mp3 es el sonido del sismo moderado
   */
  startAlertaSismicaAudio(config = {}) {
    if (!this.enabled) return;
    this.stopAlertaSismicaAudio();
    this.sirenActive = true;
    try {
      let alertAudio = this.audioCache.get(this.alertaSismicaSound);
      if (!alertAudio) {
        alertAudio = new Audio(ALERTA_SISMICA_URL);
        alertAudio.preload = 'auto';
        this.audioCache.set(this.alertaSismicaSound, alertAudio);
      }
      alertAudio.loop = false;
      alertAudio.currentTime = 0;
      alertAudio.volume = 1.0;
      const playing = alertAudio.play();
      if (playing && typeof playing.catch === 'function') {
        playing.catch((err) => console.warn('[AudioManager] La alerta sísmica sonará al tocar la página:', err));
      }
    } catch (err) {
      console.warn('[AudioManager] Error al reproducir la alerta sísmica:', err);
    }
  }

  /**
   * Detiene el audio de la Alerta Sísmica (wawa-wawa.mp3)
   */
  stopAlertaSismicaAudio() {
    this.sirenActive = false;

    // Detener wawa-wawa.mp3
    const alertAudio = this.audioCache.get(this.alertaSismicaSound);
    if (alertAudio) {
      try {
        alertAudio.pause();
        alertAudio.currentTime = 0;
      } catch (_) {}
    }

    if (this.speechTimer) {
      clearInterval(this.speechTimer);
      this.speechTimer = null;
    }

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }

    if (this.sirenNodes) {
      try {
        const { osc, lfo, ampLfo, gainNode } = this.sirenNodes;
        if (this.sirenCtx && gainNode) {
          gainNode.gain.setTargetAtTime(0, this.sirenCtx.currentTime, 0.05);
        }
        setTimeout(() => {
          try {
            osc?.stop();
            lfo?.stop();
            ampLfo?.stop();
            osc?.disconnect();
            lfo?.disconnect();
            ampLfo?.disconnect();
            gainNode?.disconnect();
          } catch (_) {}
        }, 80);
      } catch (_) {}
      this.sirenNodes = null;
    }
  }

  /**
   * Se ejecuta solo cuando se recalcula el epicentro de un sismo
   */
  playEstimationUpdate() {
    if (!this.enabled) return;
    this.play('estimacion');
  }

  /**
   * Se ejecuta cuando se emite un reporte oficial o reporte final
   */
  playReportIssued(isFinal = false) {
    if (!this.enabled) return;
    this.play('reporte');
  }

  /**
   * Desconfirmación o cancelación de evento sísmico
   */
  playDisconfirmation() {
    if (!this.enabled) return;
    this.play('desconfirmacion');
  }

  /**
   * Beep/Pip de actualización
   */
  playPip() {
    if (!this.enabled) return;
    this.play('pip');
  }

  /**
   * Anuncio de voz por escala de intensidad Mercalli alcanzada
   */
  playIntensityVoice(intVal) {
    if (!this.enabled) return;
    if (intVal <= this.lastVoiceIntensity) return;
    this.lastVoiceIntensity = intVal;
    const sound = intensitySoundId(intVal);
    if (sound) this.play(sound);
  }

  /**
   * Reproduce el sonido de pulso por intensidad de estación según el Tier alcanzado
   */
  playStationIntensityPulseSound(_tier, intensity) {
    if (!this.enabled) return;
    const sound = intensitySoundId(intensity);
    if (sound) this.play(sound);
  }

  playPing() {
    if (!this.enabled) return;
    this.play('pip');
  }

  stopTsunami() {
    this.audioCache.get('tsunami')?.pause();
    this.audioCache.get('jp_tsunami')?.pause();
  }

  toggle() {
    this.enabled = !this.enabled;
    if (!this.enabled) this.stopTsunami();
    return this.enabled;
  }

  // =========================================================================
  // INTEGRACIÓN CON NARRADOR DE VOZ METÓDICO (PLANTILLAS MÉXICO)
  // =========================================================================

  // Las locuciones sísmicas automáticas solo suenan durante un sismo activo
  canNarrateSeismicEvent() {
    return this.enabled && Boolean(this.narrator) && this.isSeismicEventActive();
  }

  narrateTrigger(station) {
    if (!this.canNarrateSeismicEvent()) return;
    this.narrator.announceTrigger(station);
  }

  narrateEarlyAlert(options) {
    if (!this.enabled || !this.narrator) return;
    this.narrator.announceEarlyAlert(options);
  }

  /** `kind`: 'eew' al detectarse, 'eew-update' cuando sube la intensidad estimada y 'final' con el reporte final */
  narrateBulletin(event, kind) {
    if (!this.canNarrateSeismicEvent()) return;
    const waitMs = this.speakAfterMs - Date.now();
    if (waitMs > 0) {
      setTimeout(() => this.narrateBulletin(event, kind), waitMs);
      return;
    }
    this.narrator.announceBulletin(event, kind);
  }

  /**
   * La información del SSN que actualizó el reporte de un sismo: se lee al terminar info_origen_terremoto.mp3, aunque
   * el sismo ya no esté en el mapa
   */
  narrateSsnBulletin(event) {
    if (!this.enabled || !this.narrator) return;
    const waitMs = this.speakAfterMs - Date.now();
    if (waitMs > 0) {
      setTimeout(() => this.narrateSsnBulletin(event), waitMs);
      return;
    }
    this.narrator.announceBulletin(event, 'ssn');
  }

  /**
   * Sismo cancelado: el narrador deja lo que decía de ese sismo, suena desconfirmacion.mp3 y al terminar dice
   * "Este sismo ha sido cancelado."
   */
  narrateCancellation() {
    if (!this.enabled) return;
    this.narrator?.stop();
    this.playThen('desconfirmacion', () => this.narrator?.announceCancellation(), 8000);
  }

  /** Sismo internacional M7+ del USGS: suena info_origen_terremoto.mp3 y al terminar el narrador lo lee */
  narrateInternational(event) {
    if (!this.enabled || !this.narrator) return;
    this.playSsnUpdate();
    const speak = () => {
      const waitMs = this.speakAfterMs - Date.now();
      if (waitMs > 0) setTimeout(speak, waitMs);
      else this.narrator.announceInternationalEarthquake(event);
    };
    speak();
  }

  narrateIntensity(intensityName, regions, mmi = null) {
    if (!this.canNarrateSeismicEvent()) return;
    this.narrator.announceIntensity(intensityName, regions, mmi);
  }

  /** `key` evita que varias pestañas abiertas lean el mismo aviso */
  narrateTsunami(phrase, key) {
    this.narratePhrase(phrase, { category: 'tsunami', urgent: true, shareKey: `tsunami:${key}`, shareWindowMs: 60000 });
  }

  narratePhrase(phrase, options = {}) {
    if (!this.enabled || !this.narrator) return;
    this.narrator.speak(phrase, options);
  }
}
