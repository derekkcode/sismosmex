import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { NoiseCalibrator } from '../src/server/seedlink/noise-calibrator.ts';
import { SeismicDspEngine } from '../src/server/seedlink/seismic-dsp.ts';
import { SeedLinkService } from '../src/server/seedlink/service.ts';
import { WaveformStore } from '../src/server/seedlink/waveform-store.ts';

globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
globalThis.window = {};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

globalThis.getComputedStyle = () => ({ fontSize: '10px' });

const { PHASE_COLORS, SWARM_WINDOW_SEC, SwarmTrace, SwarmView } = await import('../desing/scripts/swarm-view.js');
const { stationPhases } = await import('../desing/scripts/swarm-phases.js');

const T0 = Date.UTC(2026, 11, 8, 20);
const segment = (startSec, seconds, sampleRate, value = () => 0.001) => ({
  startMs: T0 + startSec * 1000,
  sampleRate,
  accelGal: Array.from({ length: seconds * sampleRate }, (_, i) => value(startSec + i / sampleRate)),
  staLta: new Array(seconds * sampleRate).fill(1),
  thresholdRatio: 2.1,
});

test('una estación con varios sensores muestra uno solo, el sismómetro vertical', () => {
  const store = new WaveformStore();
  for (let second = 0; second < 10; second++) {
    store.add('JAYA', 'HNZ', segment(second, 1, 200));
    store.add('JAYA', 'VFZ', segment(second, 1, 5));
    store.add('JAYA', 'HHN', segment(second, 1, 100));
    store.add('JAYA', 'HHZ', segment(second, 1, 100));
  }
  const { channel, segments } = store.get('JAYA');
  assert.equal(channel, 'HHZ');
  assert.deepEqual(segments.map(({ startMs }) => (startMs - T0) / 1000), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // Si ese sensor deja de transmitir se usa otro
  for (let second = 10; second < 200; second++) store.add('JAYA', 'HNZ', segment(second, 1, 200));
  assert.equal(store.get('JAYA').channel, 'HNZ');
  assert.deepEqual(store.get('NADA'), { channel: null, segments: [] });
});

test('todas las estaciones muestran la misma ventana de tiempo y el servidor guarda suficiente señal', () => {
  for (const [sampleRate, packetSec] of [[20, 22], [100, 4], [200, 1]]) {
    const store = new WaveformStore();
    for (let second = 0; second < 300; second += packetSec) store.add('X', 'HHZ', segment(second, packetSec, sampleRate));
    const trace = new SwarmTrace();
    const { channel, segments } = store.get('X');
    trace.load(channel, segments);
    const visible = trace.times.filter((time) => time >= trace.startMs).length;
    assert.ok(Math.abs(visible / sampleRate - SWARM_WINDOW_SEC) < 0.1, `${sampleRate} sps muestra ${visible / sampleRate} s`);
    assert.ok(trace.times.length <= (SWARM_WINDOW_SEC + 6) * sampleRate);
  }
});

test('la señal del visor no se repite ni retrocede y los huecos no crean saltos falsos', () => {
  const trace = new SwarmTrace();
  trace.load('BHZ', [segment(0, 10, 20), segment(10, 10, 20)]);
  trace.append(segment(15, 10, 20));
  trace.append(segment(3, 2, 20));
  assert.equal(trace.times.length, 25 * 20);
  assert.ok(trace.times.every((time, i) => i === 0 || time > trace.times[i - 1]));

  // Tras el hueco la señal vuelve con otro nivel base
  trace.load('HNZ', [segment(0, 10, 100, () => 5), segment(30, 10, 100, () => -5)]);
  assert.equal(trace.peakGal, 0);
});

test('la señal de una estación tranquila no se pierde por redondeo', () => {
  const dsp = new SeismicDspEngine({ noiseCalibrator: new NoiseCalibrator({ persist: false }) });
  const channel = { code: 'BHZ', sensitivity: 628460000, inputType: 'VELOCITY' };
  let packet;
  for (let n = 0; n < 8; n++) {
    const samples = Int32Array.from({ length: 400 }, (_, i) => Math.round(1264 + 40 * Math.sin(2 * Math.PI * 2 * (n * 20 + i / 20))));
    packet = dsp.processSamples('IG', 'CMIG', 'BHZ', 20, new Date(T0 + n * 20000).toISOString(), samples, channel);
  }
  const peak = Math.max(...packet.accelerationGal.map(Math.abs));
  assert.ok(peak > 0 && peak < 0.0002, `pico ${peak} gal`);
  assert.ok(new Set(packet.accelerationGal.map((value) => value.toPrecision(4))).size > 8);
  // Con ruido estable el STA/LTA de cada muestra ronda 1
  assert.equal(packet.staLta.ratios.length, 400);
  assert.ok(packet.staLta.ratios.every((ratio) => ratio > 0.5 && ratio < 1.5));
});

test('cada monitor recibe la estación que abrió aunque otros vean o cierren la suya', () => {
  const service = Object.create(SeedLinkService.prototype);
  service.waveforms = new WaveformStore();
  service.swarmViewers = new Map();
  service.hiddenClients = new Set();
  service.tsunami = { start: () => {}, getState: () => null };
  service.pool = { getAllStatuses: () => [] };
  service.liveStates = new Map();
  service.detector = { getEarthquakeHistory: () => [], getSeismicCandidate: () => null };
  const wss = new EventEmitter();
  service.attachWebSocketServer(wss);

  const connect = () => {
    const ws = new EventEmitter();
    ws.readyState = WebSocket.OPEN;
    ws.received = [];
    ws.send = (text) => ws.received.push(JSON.parse(text));
    wss.emit('connection', ws);
    ws.ask = (message) => ws.emit('message', JSON.stringify(message));
    return ws;
  };
  const publish = (station, channel = 'HHZ') => service.publishWaveform(station, channel, 100, T0, {
    accelerationGal: [0.00012341], staLta: { ratios: [1.234], thresholdRatio: 2.1 },
  });
  const live = (ws) => ws.received.filter(({ type }) => type === 'swarm_data').map(({ station, channel }) => `${station}.${channel}`);

  const a = connect();
  const b = connect();
  publish('JAYA');
  a.ask({ type: 'set_active_station', station: 'JAYA' });
  b.ask({ type: 'set_active_station', station: 'SV.UNM' });
  const snapshot = a.received.find(({ type }) => type === 'station_waveform');
  assert.equal(snapshot.channel, 'HHZ');
  assert.deepEqual(snapshot.segments[0].accelGal, [0.0001234]);

  publish('JAYA');
  publish('JAYA', 'HNZ');
  publish('UNM');
  assert.deepEqual(live(a), ['JAYA.HHZ']);
  assert.deepEqual(live(b), ['UNM.HHZ']);

  b.ask({ type: 'clear_active_station' });
  publish('JAYA');
  publish('UNM');
  assert.deepEqual(live(a), ['JAYA.HHZ', 'JAYA.HHZ']);
  assert.deepEqual(live(b), ['UNM.HHZ']);

  a.emit('close');
  assert.equal(service.swarmViewers.size, 0);
});

const STATION = { code: 'CAIG', network: 'IG', lat: 17.048, lon: -100.267 };
const QUAKE = { lat: 16.2, lon: -98.1, depth: 18, originMs: T0 };

test('la hora de las ondas P y S corresponde a la distancia al epicentro', () => {
  const [p, s] = stationPhases(STATION, QUAKE);
  assert.deepEqual([p.name, s.name, p.detected, s.detected], ['P', 'S', false, false]);
  const pSec = (p.timeMs - T0) / 1000;
  const sSec = (s.timeMs - T0) / 1000;
  // ~250 km: unos 35-42 s la P; la S tarda 1.73 veces más
  assert.ok(pSec > 34 && pSec < 43, `P a los ${pSec} s`);
  assert.ok(Math.abs(sSec / pSec - 1.732) < 0.01, `S a los ${sSec} s`);

  // Al recalcular el epicentro más cerca de la estación las ondas llegan antes
  const [nearP] = stationPhases(STATION, { ...QUAKE, lat: 17, lon: -100 });
  assert.ok(nearP.timeMs < p.timeMs);

  assert.deepEqual(stationPhases(STATION, { ...QUAKE, lat: 45, lon: -120 }), [], 'demasiado lejos');
  assert.deepEqual(stationPhases({ code: 'X', network: 'IG' }, QUAKE), [], 'estación sin coordenadas');
});

test('la onda P que detectó la estación manda sobre la calculada', () => {
  const [, theoreticalS] = stationPhases(STATION, QUAKE);
  const [theoreticalP] = stationPhases(STATION, QUAKE);
  const tP = theoreticalP.timeMs + 2300;
  const record = { station: 'CAIG', network: 'IG', tP };

  const [p, s] = stationPhases(STATION, { ...QUAKE, arrivals: [record] });
  assert.deepEqual(p, { name: 'P', timeMs: tP, detected: true });
  assert.ok(Math.abs(s.timeMs - theoreticalS.timeMs - 2300) < 1e-3 && !s.detected);
  assert.ok(stationPhases(STATION, { ...QUAKE, arrivals: [{ ...record, sWaveArrived: true }] })[1].detected);

  // Otra estación con la misma clave pero de otra red no cuenta
  assert.ok(!stationPhases(STATION, { ...QUAKE, arrivals: [{ ...record, network: 'AM' }] })[0].detected);
});

/** Lienzo de prueba que anota las líneas verticales, los rótulos y la posición de las horas dibujadas */
function fakeCanvas(w, h) {
  const marks = [];
  const clocks = [];
  let from = null;
  let dash = [];
  const ctx = new Proxy({}, {
    get: (target, name) => {
      if (name in target) return target[name];
      if (name === 'setLineDash') return (value) => { dash = value; };
      if (name === 'moveTo') return (x) => { from = x; };
      if (name === 'stroke') return () => {
        const phase = Object.keys(PHASE_COLORS).find((key) => PHASE_COLORS[key] === target.strokeStyle);
        if (phase && target.lineWidth === 2) marks.push({ phase, x: Math.round(from), solid: dash.length === 0 });
      };
      if (name === 'fillText') return (text, x) => {
        if (text in PHASE_COLORS) marks.push({ tag: text });
        if (/^\d\d:\d\d:\d\d$/.test(text)) clocks.push(Math.round(x));
      };
      if (name === 'measureText') return () => ({ width: 60 });
      return () => {};
    },
  });
  return { clientWidth: w, clientHeight: h, getBoundingClientRect: () => ({ width: w }), getContext: () => ctx, marks, clocks };
}

test('las ondas P y S se marcan en su hora en ambas gráficas, solo dentro de la ventana visible', () => {
  const wave = fakeCanvas(600, 140);
  const ratio = fakeCanvas(600, 70);
  const view = new SwarmView(wave, ratio);
  view.trace.load('BHZ', [segment(0, 120, 20)]);
  const at = (sec) => view.trace.startMs + sec * 1000;
  const phases = [
    { name: 'P', timeMs: at(15), detected: true },
    { name: 'S', timeMs: at(30), detected: false },
    { name: 'P', timeMs: at(-5), detected: false },
    { name: 'S', timeMs: at(90), detected: false },
  ];
  view.draw('', phases);

  const lines = [{ phase: 'P', x: 150, solid: true }, { phase: 'S', x: 300, solid: false }];
  assert.deepEqual(wave.marks, [lines[0], { tag: 'P' }, lines[1], { tag: 'S' }]);
  assert.deepEqual(ratio.marks, lines);
});

test('en una gráfica angosta van menos horas para que no se encimen', () => {
  const clocksAt = (w) => {
    const wave = fakeCanvas(w, 140);
    const view = new SwarmView(wave, fakeCanvas(w, 70));
    view.trace.load('BHZ', [segment(0, 120, 20)]);
    view.draw('');
    return wave.clocks;
  };
  assert.deepEqual(clocksAt(540), [180, 270, 360, 450]);
  assert.deepEqual(clocksAt(300), [100, 200]);
});
