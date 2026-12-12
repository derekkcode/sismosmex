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
    this.alertaSismicaSound = 'meow';
    this.sirenActive = false;
    this.sirenCtx = null;
    this.sirenTimer = null;
    this.speechTimer = null;
    this.sirenNodes = null;
    this.narrator = new SeismicNarratorClient();
    this.audioFiles = [
      { id: 'alerta_sismica', url: '/desing/audio/meow.mp3', vol: 1.0 },
      { id: 'meow', url: '/desing/audio/meow.mp3', vol: 1.0 },
      { id: 'deteccion', url: '/desing/audio/deteccion.mp3', vol: 1.0 },
      { id: 'eqk_detected', url: '/desing/audio/eqk_detected.mp3', vol: 1.0 },
      { id: 'pip', url: '/desing/audio/pip.mp3', vol: 0.75 },
      { id: 'estimacion', url: '/desing/audio/estimacion.mp3', vol: 0.90 },
      { id: 'reporte', url: '/desing/audio/reporte.mp3', vol: 0.90 },
      { id: 'mm1', url: '/desing/audio/mm1.mp3', vol: 0.90 },
      { id: 'mm2', url: '/desing/audio/mm2.mp3', vol: 0.90 },
      { id: 'mm_3_4', url: '/desing/audio/mm_3_4.mp3', vol: 0.90 },
      { id: 'mm_5_6', url: '/desing/audio/mm_5_6.mp3', vol: 0.90 },
      { id: 'mm_7_8', url: '/desing/audio/mm_7_8.mp3', vol: 0.95 },
      { id: 'mm_9_10', url: '/desing/audio/mm_9_10.mp3', vol: 1.0 },
      { id: 'desconfirmacion', url: '/desing/audio/desconfirmacion.mp3', vol: 0.85 },
      { id: 'tsunami', url: '/desing/audio/tsunami.mp3', vol: 1.0 },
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
        audio = new Audio('/desing/audio/deteccion.mp3');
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
          const fallback = new Audio('/desing/audio/eqk_detected.mp3');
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
        meowAudio = new Audio('/desing/audio/meow.mp3');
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
   * Inicia el audio de Alerta Sísmica con meow.mp3 (reproduciendo una sola vez su duración natural)
   */
  startAlertaSismicaAudio(config = {}) {
    if (!this.enabled) return;
    this.stopAlertaSismicaAudio();
    this.sirenActive = true;
    this.playMeowOnce();
  }

  /**
   * Detiene el audio de la Alerta Sísmica (meow.mp3)
   */
  stopAlertaSismicaAudio() {
    this.sirenActive = false;

    // Detener meow.mp3
    const meowAudio = this.audioCache.get('meow');
    if (meowAudio) {
      try {
        meowAudio.pause();
        meowAudio.currentTime = 0;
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

  playTsunami() {
    this.play('tsunami');
  }

  stopTsunami() {
    this.audioCache.get('tsunami')?.pause();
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

  narrateBulletin(event) {
    if (!this.canNarrateSeismicEvent()) return;
    this.narrator.announceBulletin(event);
  }

  narrateIntensity(intensityName, regions) {
    if (!this.canNarrateSeismicEvent()) return;
    this.narrator.announceIntensity(intensityName, regions);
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
