/**
 * EL MEJOR CANAL DE CADA ESTACIÓN
 * Muchas estaciones mandan dos verticales: su sismómetro (HHZ, BHZ, EHZ) y su acelerómetro (HNZ, ENZ). El acelerómetro
 * tiene mucho más ruido de fondo (los MEMS de las Raspberry Shake y de varias redes de Centroamérica rondan 0.5 a 1 gal
 * en reposo) y antes se mezclaba con el sismómetro: la estación brincaba al último paquete que llegaba. Ahora cada
 * estación se mide con su mejor canal; el acelerómetro solo cuenta si no hay otro o si registra una sacudida fuerte,
 * que es cuando un sismómetro puede saturarse.
 */

/** Canales que dejan de contar como "transmitiendo" si no mandan nada en este tiempo */
export const CHANNEL_FRESH_MS = 30_000;
/** Desde aquí un acelerómetro cuenta aunque haya un sismómetro: una sacudida que ya se siente */
export const STRONG_MOTION_GAL = 5;

/**
 * Calidad de un canal para medir sacudidas débiles: banda ancha a 100 muestras (4), banda ancha (3), periodo corto
 * (2) y acelerómetro (1).
 */
export function channelQuality(channel: string, inputType?: string): number {
  const band = channel[0] ?? '';
  const instrument = channel[1] ?? '';
  if (inputType === 'ACCELERATION' || instrument === 'N') return 1;
  if (instrument === 'H' && band === 'H') return 4;
  if (instrument === 'H' && band === 'B') return 3;
  return 2;
}

export class BestChannelTracker {
  private readonly best = new Map<string, { channel: string; quality: number; lastMs: number }>();

  /**
   * true si el paquete de este canal cuenta para la estación. Un canal peor que otro que sigue transmitiendo no cuenta,
   * salvo un acelerómetro que registra una sacudida fuerte (`strongMotionGal`). Un canal con la recepción bloqueada
   * (datos planos, huecos o saltos de reloj) no desplaza a otro que sí transmite bien.
   */
  accept(station: string, channel: string, quality: number, pgaGal: number, nowMs: number, strongMotionGal = STRONG_MOTION_GAL, healthy = true): boolean {
    const best = this.best.get(station);
    const otherFresh = Boolean(best) && best!.channel !== channel && nowMs - best!.lastMs < CHANNEL_FRESH_MS;
    if (!healthy) return !otherFresh;
    const dominated = otherFresh && best!.quality > quality;
    if (!dominated) this.best.set(station, { channel, quality, lastMs: nowMs });
    return !dominated || (quality === 1 && pgaGal >= strongMotionGal);
  }
}
