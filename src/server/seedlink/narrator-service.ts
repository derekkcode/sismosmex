/**
 * SERVICIO NARRADOR DE VOZ SÍSMICO (FISH AUDIO S2.1 PRO FREE + FALLBACK WEB SPEECH)
 * 
 * Genera locución estructurada, robótica, clara y metódica según las plantillas oficiales:
 * 1. Detección Inicial (Triggers de Ondas P / Estaciones Locales)
 * 2. Alerta Temprana (Aviso / Advertencia preventiva estilo SASMEX)
 * 3. Boletines de Sismo (Actualizaciones y Reportes automáticos estilo SSN)
 * 4. Reportes de Intensidad y Alertas Secundarias (Tsunami / Sin novedades)
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export interface TTSRequestOptions {
  text: string;
  referenceId?: string;
  format?: 'mp3' | 'wav';
}

/** Idiomas que usan Fish Audio. Cualquier otro idioma usa la voz del navegador en el cliente. */
export type NarratorLanguage = 'es' | 'en' | 'ja';

/** Voces públicas de Fish Audio. Sus autores pueden borrarlas: si falta una, se usa la siguiente. */
const DEFAULT_VOICES: Record<NarratorLanguage, string[]> = {
  es: ['056729cc546e48c4aebea75172b21bef', '414c688e981741f8bf8f593c4b75851c', '3f45a7fd7a614655a61eb7027b955783'],
  en: ['906b8b47c30d4ba2a7f1287773e8a3ed'],
  ja: ['b2d9d8db057042688a5e318b8f405bc2', '3b4f79d37f99488b89d8c1c81212f51c', 'cf3ff5142d35408bb66a9965b3d7d04e'],
};

// Un boletín completo tarda unos 8 s en generarse, pero empieza a llegar en menos de 1 s
const API_TIMEOUT_MS = 40000;

export class SeismicNarratorService {
  private static instance: SeismicNarratorService;
  /** La primera es la que está en uso; si falla, pasa al final y se usa la siguiente */
  private apiKeys: string[];
  private voices: Record<NarratorLanguage, string[]>;
  private cacheDir: string;

  private constructor() {
    this.apiKeys = [process.env.FISH_AUDIO_API_KEY, process.env.FISH_AUDIO_API_KEY_BACKUP].filter((key): key is string => Boolean(key));
    const voicesFor = (language: NarratorLanguage, chosen?: string) => [...new Set([chosen, ...DEFAULT_VOICES[language]])].filter((id): id is string => Boolean(id));
    this.voices = {
      es: voicesFor('es', process.env.FISH_AUDIO_REFERENCE_ID),
      en: voicesFor('en', process.env.FISH_AUDIO_REFERENCE_ID_EN),
      ja: voicesFor('ja', process.env.FISH_AUDIO_REFERENCE_ID_JA),
    };
    this.cacheDir = path.join(process.cwd(), 'data', 'narrator_cache');

    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }
    } catch (_) {}
  }

  public static getInstance(): SeismicNarratorService {
    if (!SeismicNarratorService.instance) {
      SeismicNarratorService.instance = new SeismicNarratorService();
    }
    return SeismicNarratorService.instance;
  }

  /** Voz en uso de cada idioma; nula si ya no queda ninguna disponible */
  public getReferenceIds(): Record<NarratorLanguage, string | null> {
    return { es: this.voices.es[0] ?? null, en: this.voices.en[0] ?? null, ja: this.voices.ja[0] ?? null };
  }

  /**
   * Audio de una frase: el guardado en disco o el que Fish Audio va generando, que puede sonar desde el primer trozo.
   * Si no hay voz disponible (ej. error 402 créditos agotados), retorna null para que el frontend use Web Speech API.
   */
  public async openSpeech(text: string, language: string = 'es'): Promise<Buffer | AsyncGenerator<Buffer> | null> {
    const cleanText = text.trim();
    const voices = this.voices[language as NarratorLanguage] ?? [];
    const failedKeys = new Set<string>();
    while (cleanText && voices.length > 0) {
      const referenceId = voices[0];
      const hash = crypto.createHash('md5').update(`${cleanText}_${referenceId}`).digest('hex');
      const cachedFilePath = path.join(this.cacheDir, `${hash}.mp3`);

      // 1. Revisar caché local en disco
      if (fs.existsSync(cachedFilePath)) {
        try {
          return fs.readFileSync(cachedFilePath);
        } catch (_) {}
      }

      // 2. Si no queda ninguna API key por probar, salir para fallback
      const apiKey = this.apiKeys.find((key) => !failedKeys.has(key));
      if (!apiKey) return null;

      // 3. Llamar a Fish Audio API
      try {
        const resp = await fetch('https://api.fish.audio/v1/tts', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'model': 's2.1-pro-free',
          },
          body: JSON.stringify({
            text: cleanText,
            reference_id: referenceId,
            format: 'mp3',
          }),
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        });
        if (resp.ok && resp.body) return this.readAndCache(resp.body, cachedFilePath);

        const errorText = await resp.text().catch(() => '');
        if (!errorText.includes('Reference not found')) {
          failedKeys.add(apiKey);
          // Otra petición simultánea pudo haberla cambiado ya
          if (this.apiKeys[0] === apiKey) this.apiKeys.push(this.apiKeys.shift()!);
          console.warn(`[SeismicNarrator] Fish Audio API error (${resp.status}): ${errorText}. ${failedKeys.size < this.apiKeys.length ? 'Se probará la otra clave.' : 'Se usará fallback Web Speech.'}`);
          continue;
        }
        // Otra petición simultánea pudo haberla descartado ya
        if (voices[0] === referenceId) voices.shift();
        console.warn(`[SeismicNarrator] La voz ${referenceId} (${language}) ya no existe en Fish Audio. ${voices.length > 0 ? 'Se usará la siguiente.' : 'No queda otra: se usará la voz del navegador.'}`);
      } catch (err: any) {
        console.warn(`[SeismicNarrator] Excepción en llamada Fish Audio: ${err.message}. Se usará fallback.`);
        return null;
      }
    }
    return null;
  }

  /** Entrega el audio conforme llega y lo guarda en caché al completarse */
  private async *readAndCache(body: AsyncIterable<Uint8Array>, cachedFilePath: string): AsyncGenerator<Buffer> {
    const chunks: Buffer[] = [];
    for await (const data of body) {
      const chunk = Buffer.from(data);
      chunks.push(chunk);
      yield chunk;
    }
    try {
      fs.writeFileSync(cachedFilePath, Buffer.concat(chunks));
    } catch (_) {}
  }

  // =========================================================================
  // GENERADORES DE PLANTILLAS OFICIALES DE NARRACIÓN (MÉXICO)
  // =========================================================================

  /**
   * 1. Detección Inicial (Triggers de Ondas P / Estaciones Locales)
   */
  public generateInitialTriggerPhrase(stationName: string, stateName: string, pga?: number): string {
    const region = stateName || stationName || 'Pacífico Sur';
    if (region.toLowerCase().includes('guerrero')) {
      return 'Costa de Guerrero: vibración detectada.';
    }
    if (region.toLowerCase().includes('oaxaca')) {
      return 'Oaxaca, región costera: movimiento detectado en estación remota.';
    }
    if (region.toLowerCase().includes('michoacán') || region.toLowerCase().includes('michoacan')) {
      return 'Michoacán: señal sísmica registrada en la red local.';
    }
    if (region.toLowerCase().includes('chiapas')) {
      return 'Chiapas: actividad sísmica detectada en estación de monitoreo.';
    }
    if (region.toLowerCase().includes('jalisco') || region.toLowerCase().includes('colima')) {
      return `${region}: vibración detectada en sensores costeros.`;
    }
    return `Aviso: Actividad inusual detectada en el sector ${region}.`;
  }

  /**
   * 2. Alerta Temprana (Advertencias Inmediatas / Estilo SASMEX)
   */
  public generateEarlyAlertPhrase(zones: string[] | string, secondsToCapital?: number): string {
    const zonesStr = Array.isArray(zones) ? zones.join(', ') : zones;
    if (secondsToCapital && secondsToCapital > 0) {
      const secWords = this.numberToWords(secondsToCapital);
      return `Alerta sísmica activada. Zonas en prevención: ${zonesStr}. Tiempo estimado para la llegada de ondas principales a la región centro: ${secWords} segundos.`;
    }
    return `Aviso de alerta sísmica. Zonas en prevención: ${zonesStr}. Prepárense ante la llegada de movimiento fuerte. Mantenga la calma y ubíquese en zona de seguridad.`;
  }

  /**
   * 3. Boletines de Sismo (Actualizaciones Automáticas / Estilo SSN)
   */
  public generateBulletinPhrase(ev: {
    location: string;
    magnitude: number;
    depth?: number;
    reportNumber?: number;
    isUpdate?: boolean;
    date?: Date;
  }): string {
    const now = ev.date || new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const timePhrase = `A las ${this.numberToWords(hours)} horas con ${this.numberToWords(minutes)} minutos`;
    const magStr = Number(ev.magnitude || 0).toFixed(1);
    const depthStr = Math.round(ev.depth || 10);

    if (ev.isUpdate && (ev.reportNumber || 1) > 1) {
      return `Actualización de sismo. Epicentro recalculado: ${ev.location}. Magnitud ajustada: ${magStr}. Profundidad focal: ${depthStr} kilómetros.`;
    }

    return `Información sísmica. ${timePhrase}, se registró un sismo. Epicentro: ${ev.location}. Profundidad focal: ${depthStr} kilómetros. Magnitud estimada: ${magStr}.`;
  }

  /**
   * 4. Reporte de Sismo Internacional en el Continente Americano
   */
  public generateInternationalEarthquakePhrase(ev: {
    location: string;
    magnitude: number;
    depth?: number;
    source?: string;
  }): string {
    const magStr = Number(ev.magnitude || 0).toFixed(1);
    const depthStr = Math.round(ev.depth || 10);
    const place = ev.location || 'el continente americano';
    
    return `Boletín internacional. Se registró un sismo en el continente americano. Ubicación: ${place}. Magnitud: ${magStr}. Profundidad: ${depthStr} kilómetros. Sin riesgo para la red nacional.`;
  }

  /**
   * 5. Reportes de Intensidad y Alertas Secundarias
   */
  public generateIntensityReportPhrase(intensityName: string, regions: string[]): string {
    if (!regions || regions.length === 0) {
      return `Aviso de intensidad. Se observó intensidad ${intensityName.toLowerCase()}.`;
    }
    return `Aviso de intensidad. Se observó intensidad ${intensityName.toLowerCase()} en ${regions.join(', ')}.`;
  }

  private numberToWords(n: number): string {
    const units = ['cero', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
      'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte',
      'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve', 'treinta',
      'treinta y uno', 'treinta y dos', 'treinta y tres', 'treinta y cuatro', 'treinta y cinco', 'treinta y seis', 'treinta y siete', 'treinta y ocho', 'treinta y nueve', 'cuarenta',
      'cuarenta y cinco', 'cincuenta', 'cincuenta y cinco', 'sesenta'
    ];
    if (n >= 0 && n < units.length && units[n]) {
      return units[n];
    }
    return String(n);
  }
}
