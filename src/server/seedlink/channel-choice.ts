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
 * (2) y acelerómetro (1). Un canal lento (de periodo largo o de estado del equipo, menos de 10 muestras por segundo)
 * o que no es de un sismómetro (magnetómetro, posición de la masa, temperatura...) no mide sacudidas: 0
 */
export function channelQuality(channel: string, inputType?: string, sampleRate?: number): number {
  const band = channel[0] ?? '';
  const instrument = channel[1] ?? '';
  if ((sampleRate !== undefined && sampleRate > 0 && sampleRate < 10) || !band || 'LVUR'.includes(band)) return 0;
  // N es acelerómetro; L, sismómetro de baja ganancia (de movimiento fuerte, casi siempre un acelerómetro). Entre dos
  // acelerómetros, el de banda H (100 muestras o más)
  if (inputType === 'ACCELERATION' || instrument === 'N' || instrument === 'L') return band === 'H' ? 1.5 : 1;
  if (instrument !== 'H' && instrument !== 'P') return 0;
  if (instrument === 'H' && band === 'H') return 4;
  if (instrument === 'H' && band === 'B') return 3;
  return 2;
}

export interface ShakingEvidence {
  pga: number; // gal, pico del paquete
  triggered: boolean; // disparo STA/LTA calibrado del canal (en curso o abierto en el paquete)
  minPgaGal: number; // piso de aceleración aprendido del ruido del canal
  strongMotionGal: number; // aceleración muy por encima del ruido del canal
  quarantined: boolean; // el canal dispara solo y está en cuarentena
}

/**
 * true si el paquete registra una sacudida y no el ruido de su canal: su disparo STA/LTA calibrado con la aceleración
 * sobre el piso aprendido (fuera de cuarentena), o una aceleración muy por encima de su ruido. Un acelerómetro que
 * siempre vibra a 2 gal no cuenta como sacudida por estar sobre un umbral fijo
 */
export function isRealShaking(p: ShakingEvidence): boolean {
  const floor = p.minPgaGal || 0;
  if (p.pga >= Math.max(floor, p.strongMotionGal || 2)) return true;
  return !p.quarantined && p.triggered && p.pga >= floor;
}

export class BestChannelTracker {
  private readonly best = new Map<string, { channel: string; quality: number; lastMs: number }>();

  /**
   * true si el paquete de este canal cuenta para la estación. Un canal peor que otro que sigue transmitiendo no cuenta,
   * salvo un acelerómetro que registra una sacudida fuerte (`strongMotionGal`); entre dos iguales se queda el que ya
   * estaba, para que la estación no brinque de uno a otro. Un canal con la recepción bloqueada (datos planos, huecos o
   * saltos de reloj) no desplaza a otro que sí transmite bien. `channel` lleva el código de ubicación si lo hay.
   */
  accept(station: string, channel: string, quality: number, pgaGal: number, nowMs: number, strongMotionGal = STRONG_MOTION_GAL, healthy = true): boolean {
    if (quality <= 0) return false; // un canal que no mide sacudidas nunca representa a la estación
    const best = this.best.get(station);
    const otherFresh = Boolean(best) && best!.channel !== channel && nowMs - best!.lastMs < CHANNEL_FRESH_MS;
    if (!healthy) return !otherFresh;
    const dominated = otherFresh && best!.quality >= quality;
    if (!dominated) this.best.set(station, { channel, quality, lastMs: nowMs });
    return !dominated || (quality < 2 && pgaGal >= strongMotionGal);
  }
}
