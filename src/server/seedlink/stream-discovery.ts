/**
 * QUÉ TRANSMITE CADA SERVIDOR SEEDLINK
 * Antes de suscribirse, el monitor le pregunta al servidor (INFO STREAMS) qué estaciones está transmitiendo. Así pide
 * todas las del catálogo que el servidor tenga en ese momento, en lugar de una lista fija que se queda vieja: las redes
 * de Centroamérica cambian de servidor y de estaciones con frecuencia.
 */
import net from 'net';

export interface StationKey {
  net: string;
  code: string;
}

/** Una estación cuenta como viva si su canal vertical mandó datos en la última media hora */
const LIVE_MAX_AGE_SEC = 1800;
const DISCOVERY_TIMEOUT_MS = 45_000; // la lista de EarthScope pesa varios MB
const PACKET_BYTES = 520; // 8 de cabecera SeedLink y 512 del registro miniSEED

/** Hora de un `end_time` de SeedLink: "2026/12/13 07:10:59.1234" (SeisComP) o "2026-12-13T07:10:59Z" (ringserver) */
function parseStreamTime(text: string): number {
  const iso = text.trim().replace(/\//g, '-').replace(' ', 'T').replace(/(\.\d+)?Z?$/, 'Z');
  return Date.parse(iso);
}

/**
 * Estaciones con datos recientes en su canal vertical, de la respuesta XML de INFO STREAMS.
 */
export function liveStationsFromXml(xml: string, nowMs = Date.now(), maxAgeSec = LIVE_MAX_AGE_SEC): StationKey[] {
  const stations: StationKey[] = [];
  const stationPattern = /<station\b([^>]*)>([\s\S]*?)<\/station>/g;
  for (const match of xml.matchAll(stationPattern)) {
    const attrs = match[1];
    const code = /\bname="([^"]+)"/.exec(attrs)?.[1];
    const network = /\bnetwork="([^"]+)"/.exec(attrs)?.[1];
    if (!code || !network) continue;
    let newest = -Infinity;
    for (const stream of match[2].matchAll(/<stream\b([^>]*)\/?>/g)) {
      const channel = /\bseedname="([^"]+)"/.exec(stream[1])?.[1] ?? '';
      const end = /\bend_time="([^"]+)"/.exec(stream[1])?.[1];
      if (!channel.endsWith('Z') || !end) continue;
      newest = Math.max(newest, parseStreamTime(end));
    }
    if (nowMs - newest <= maxAgeSec * 1000) stations.push({ net: network.toUpperCase(), code: code.toUpperCase() });
  }
  return stations;
}

/** Texto (XML) dentro de los paquetes SLINFO de la respuesta; `done` cuando llegó el último */
export function readInfoPackets(buffer: Buffer): { text: string; rest: Buffer; done: boolean } {
  let text = '';
  let offset = 0;
  while (buffer.length - offset >= PACKET_BYTES) {
    const header = buffer.subarray(offset, offset + 8).toString('ascii');
    if (!header.startsWith('SLINFO')) return { text, rest: Buffer.alloc(0), done: true };
    const record = buffer.subarray(offset + 8, offset + PACKET_BYTES);
    let dataOffset = record.readUInt16BE(44);
    let length = record.readUInt16BE(30);
    if (dataOffset >= 512 || dataOffset + length > 512) {
      // Registro en little-endian
      dataOffset = record.readUInt16LE(44);
      length = record.readUInt16LE(30);
    }
    if (dataOffset < 512) text += record.subarray(dataOffset, Math.min(512, dataOffset + length)).toString('latin1');
    offset += PACKET_BYTES;
    // "SLINFO *": siguen más paquetes; "SLINFO  ": es el último
    if (header[7] !== '*') return { text, rest: Buffer.alloc(0), done: true };
  }
  return { text, rest: buffer.subarray(offset), done: false };
}

/**
 * Pregunta al servidor qué estaciones están transmitiendo. Devuelve null si no responde o no permite INFO: entonces el
 * monitor usa su lista fija para ese servidor.
 */
export function discoverLiveStations(host: string, port: number, timeoutMs = DISCOVERY_TIMEOUT_MS): Promise<StationKey[] | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let phase: 'hello' | 'info' = 'hello';
    let pending: Buffer = Buffer.alloc(0);
    let xml = '';
    let settled = false;
    const finish = (result: StationKey[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (_) {}
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(xml.includes('</seedlink>') ? liveStationsFromXml(xml) : null));
    socket.connect(port, host, () => socket.write('HELLO\r\n'));
    let started = false;
    socket.on('data', (chunk: Buffer) => {
      if (phase === 'hello') {
        // El servidor saluda con su versión y su organización; después se pide la lista de estaciones
        phase = 'info';
        socket.write('INFO STREAMS\r\n');
        return;
      }
      let buffer: Buffer = Buffer.concat([pending, chunk]);
      if (!started) {
        // Puede llegar todavía la segunda línea del saludo antes de los paquetes
        const start = buffer.indexOf('SLINFO');
        if (start < 0) {
          pending = buffer.subarray(Math.max(0, buffer.length - 5));
          return;
        }
        started = true;
        buffer = buffer.subarray(start);
      }
      const read = readInfoPackets(buffer);
      xml += read.text;
      pending = read.rest;
      if (read.done) finish(xml.includes('<station') || xml.includes('</seedlink>') ? liveStationsFromXml(xml) : null);
    });
  });
}

/**
 * Estaciones a las que se suscribe un servidor: las del catálogo que transmite en este momento o, si no se pudo
 * preguntar, su lista fija. Sin repetidas y sin las excluidas.
 */
export function stationsToSubscribe(
  live: StationKey[] | null,
  fixed: StationKey[],
  isKnown: (net: string, code: string) => boolean,
  isExcluded: (net: string, code: string) => boolean = () => false,
): StationKey[] {
  const fromServer = live?.filter((station) => isKnown(station.net, station.code)) ?? [];
  const chosen = live && fromServer.length > 0 ? fromServer : fixed;
  const seen = new Set<string>();
  return chosen.filter((station) => {
    const key = `${station.net}.${station.code}`;
    if (seen.has(key) || isExcluded(station.net, station.code)) return false;
    seen.add(key);
    return true;
  });
}
