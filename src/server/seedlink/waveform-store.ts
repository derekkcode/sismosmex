/**
 * Señal reciente de cada estación para el visor Swarm.
 * Una estación puede enviar varios sensores a la vez: se guardan por separado y se muestra solo uno.
 */

export interface WaveformSegment {
  startMs: number;
  sampleRate: number;
  accelGal: number[];
  /** STA/LTA de cada muestra, el mismo que usa la detección */
  staLta: number[];
  /** STA/LTA a partir del cual se dispara la estación */
  thresholdRatio: number;
}

export interface StationWaveform {
  channel: string | null;
  segments: WaveformSegment[];
}

// El visor muestra 60 s; el resto permite que sus filtros se asienten antes de la parte visible
const KEEP_MS = 65000;
// Un sensor que deja de transmitir este tiempo cede su lugar a otro de la misma estación
const CHANNEL_STALE_MS = 120000;

const segmentEndMs = (segment: WaveformSegment): number => segment.startMs + (segment.accelGal.length / segment.sampleRate) * 1000;

/** Se prefiere el sensor de velocidad vertical: es el más sensible. Otros instrumentos solo si no hay sismómetro */
function channelRank(channel: string, sampleRate: number): number {
  const sensor = channel[1] === 'H' || channel[1] === 'L' ? 2 : channel[1] === 'N' ? 1 : -10;
  const vertical = channel.endsWith('Z') ? 4 : 0;
  return sensor + vertical + Math.min(sampleRate, 500) / 1000;
}

export class WaveformStore {
  private readonly stations = new Map<string, Map<string, WaveformSegment[]>>();

  public add(station: string, channel: string, segment: WaveformSegment): void {
    if (segment.accelGal.length === 0) return;
    let channels = this.stations.get(station);
    if (!channels) this.stations.set(station, (channels = new Map()));
    const oldestMs = segmentEndMs(segment) - KEEP_MS;
    const kept = (channels.get(channel) ?? []).filter((previous) => segmentEndMs(previous) > oldestMs);
    channels.set(channel, [...kept, segment]);
  }

  /** Señal del sensor que se muestra de la estación */
  public get(station: string): StationWaveform {
    const channels = [...(this.stations.get(station) ?? [])].map(([channel, segments]) => ({ channel, segments, last: segments[segments.length - 1] }));
    const newestMs = Math.max(...channels.map(({ last }) => segmentEndMs(last)));
    const [best] = channels
      .filter(({ last }) => segmentEndMs(last) >= newestMs - CHANNEL_STALE_MS)
      .sort((a, b) => channelRank(b.channel, b.last.sampleRate) - channelRank(a.channel, a.last.sampleRate));
    return best ? { channel: best.channel, segments: best.segments } : { channel: null, segments: [] };
  }
}
