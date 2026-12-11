/**
 * REPRODUCCIÓN DE UN SISMO GRABADO
 * Envía a los monitores los mismos mensajes que recibieron cuando ocurrió, en el mismo orden y a la misma hora
 * (simulada), marcados con el id de la simulación para que no se mezclen con los datos en vivo. Los ids de los
 * sismos cambian en cada reproducción para que los sonidos se repitan aunque ya se haya reproducido antes.
 */
import { decodeSegment, type EventRecording, type RecordedMessage } from './event-recorder';
import type { WaveformSegment } from './waveform-store';
import type { TsunamiAlert } from '../tsunami/bulletins';

/** Lo que muestra el visor Swarm al abrir una estación */
const SWARM_WINDOW_MS = 65_000;

// Campos de una estación que cambian con cada paquete: al empezar se toman del último paquete antes del inicio
const QUIET_STATION = { pga: 0, acceleration: 0, intensity: 0, triggered: false, staLtaRatio: 1 };

export class ReplayPlayer {
  private cursor = 0;
  private readonly stations = new Map<string, any>();
  private readonly waveforms = new Map<string, { channel: string; segments: WaveformSegment[] }>();
  lastReport: any = null;
  lastCandidate: any = null;

  constructor(private readonly recording: EventRecording, private readonly simulationId: string) {
    for (const waveform of recording.waveforms) {
      this.waveforms.set(waveform.station, {
        channel: waveform.channel,
        segments: waveform.segments.map((segment) => decodeSegment(segment, recording.summary.originMs)),
      });
    }
  }

  /** Id del sismo en esta reproducción */
  private mapId(id: string): string {
    return `${id}-r${this.simulationId.slice(-4)}`;
  }

  get originMs(): number {
    return this.recording.summary.originMs;
  }

  get endMs(): number {
    return this.recording.endMs;
  }

  /** Estado de las estaciones a la hora `atMs`: el grabado al detectar, con la sacudida del último paquete previo */
  initialStations(atMs: number): any[] {
    const latest = new Map<string, any>();
    for (const { t, m } of this.recording.messages) {
      if (t >= atMs) break;
      if (m.type === 'seismic_data') latest.set(String(m.station).toUpperCase(), m);
    }
    for (const base of this.recording.stations) {
      const packet = latest.get(String(base.code).toUpperCase());
      this.stations.set(base.code, {
        ...base,
        ...QUIET_STATION,
        ...(packet && {
          pga: packet.pga,
          acceleration: packet.pga,
          pgaStr: packet.pgaStr,
          intensity: packet.intensity,
          triggered: packet.staLta?.triggered ?? false,
          staLtaRatio: packet.staLta?.ratio ?? 1,
          lastPacketTime: packet.endTime,
          status: packet.status ?? base.status,
        }),
      });
    }
    // Lo anterior al inicio ya quedó aplicado en el estado de las estaciones
    while (this.cursor < this.recording.messages.length && this.recording.messages[this.cursor].t < atMs) {
      this.remember(this.recording.messages[this.cursor]);
      this.cursor++;
    }
    return [...this.stations.values()];
  }

  /** Estado actual de las estaciones (para un monitor que se conecta a media reproducción) */
  currentStations(): any[] {
    return [...this.stations.values()];
  }

  /** Mensajes que ya deben enviarse a la hora (simulada) `t`, listos para difundir */
  next(t: number): object[] {
    const out: object[] = [];
    while (this.cursor < this.recording.messages.length && this.recording.messages[this.cursor].t <= t) {
      const entry = this.recording.messages[this.cursor++];
      this.remember(entry);
      out.push(this.prepare(entry.m));
    }
    return out;
  }

  /** Guarda lo último que se sabe: estado de cada estación, último reporte y posible sismo */
  private remember({ m }: RecordedMessage): void {
    if (m.type === 'seismic_data') {
      const station = this.stations.get(m.station);
      if (station) {
        Object.assign(station, {
          pga: m.pga, acceleration: m.pga, pgaStr: m.pgaStr, intensity: m.intensity, lastPacketTime: m.endTime,
          staLtaRatio: m.staLta?.ratio ?? station.staLtaRatio, triggered: m.staLta?.triggered ?? false, status: m.status ?? station.status,
        });
      }
    } else if (m.type === 'station_batch_update') {
      for (const station of m.stations ?? []) this.stations.set(station.code, { ...this.stations.get(station.code), ...station });
    } else if (m.type === 'earthquake_detected') {
      this.lastReport = this.prepare(m).event;
    } else if (m.type === 'seismic_candidate') {
      this.lastCandidate = m.candidate ?? null;
    }
  }

  private prepare(message: any): any {
    const out = { ...message, simulationId: this.simulationId };
    if (message.type === 'earthquake_detected' && message.event) out.event = { ...message.event, id: this.mapId(message.event.id) };
    if (message.type === 'earthquake_cancelled' && message.eventId) out.eventId = this.mapId(message.eventId);
    return out;
  }

  /** Señal grabada de una estación hasta la hora `t` (lo que el visor tendría al abrirla) */
  waveformAt(station: string, t: number): { channel: string | null; segments: WaveformSegment[] } {
    const waveform = this.waveforms.get(station);
    if (!waveform) return { channel: null, segments: [] };
    return { channel: waveform.channel, segments: waveform.segments.filter((segment) => segment.startMs <= t && segment.startMs > t - SWARM_WINDOW_MS) };
  }

  /** Segmentos que empiezan después de `afterMs` y hasta `t` */
  segmentsBetween(station: string, afterMs: number, t: number): { channel: string; segments: WaveformSegment[] } | null {
    const waveform = this.waveforms.get(station);
    if (!waveform) return null;
    const segments = waveform.segments.filter((segment) => segment.startMs > afterMs && segment.startMs <= t);
    return segments.length > 0 ? { channel: waveform.channel, segments } : null;
  }

  /** Alerta de tsunami vigente a la hora `t`, marcada como simulación para que nunca salga a WhatsApp */
  tsunamiAt(t: number): TsunamiAlert | null {
    let alert: TsunamiAlert | null = null;
    for (const entry of this.recording.tsunami) {
      if (entry.t > t) break;
      alert = entry.alert;
    }
    return alert && { ...alert, id: `${alert.id}-r${this.simulationId.slice(-4)}`, simulated: true };
  }
}
