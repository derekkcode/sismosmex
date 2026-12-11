import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeSegment, encodeSegment, EventRecorder } from '../src/server/seedlink/event-recorder.ts';
import { RecordingStore } from '../src/server/seedlink/recording-store.ts';
import { QuakeSimulation } from '../src/server/seedlink/quake-simulation.ts';
import { WaveformStore } from '../src/server/seedlink/waveform-store.ts';

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0); // origen del sismo
const STATIONS = [
  { code: 'NEAR', network: 'IG', lat: 16.9, lon: -99.8, status: 'Recibiendo', packetCount: 50, pga: 0.01, intensity: 0, triggered: false, staLtaRatio: 1 },
  { code: 'FAR', network: 'IG', lat: 31.9, lon: -116.6, status: 'Recibiendo', packetCount: 50, pga: 0.01, intensity: 0, triggered: false, staLtaRatio: 1 },
];
const packet = (station, t, pga, extra = {}) => ({
  type: 'seismic_data', station, network: 'IG', channel: 'HHZ', startTime: new Date(t - 1000).toISOString(), endTime: new Date(t).toISOString(),
  sampleRate: 100, pga, pgaStr: `${pga} gal`, amp: pga * 100, intensity: pga >= 2 ? 3 : 0, delaySec: 0.5, status: 'Recibiendo',
  staLta: { sta: 1, lta: 1, ratio: 1.2, triggered: false, thresholdRatio: 6.5, peakRatio: 1.3 }, noiseClass: 'QUIET', ...extra,
});
const report = (t, status, magnitude, extra = {}) => ({
  type: 'earthquake_detected',
  event: { id: 'eq-1', displayId: 'MON001', timeEpoch: T0, latitude: 16.8, longitude: -99.9, depth: 18, magnitude, location: '20 km al Sur de Acapulco, Guerrero', status, reportNumber: 1, ...extra },
});
const segment = (startMs, sampleRate = 100, seconds = 1) => ({
  startMs,
  sampleRate,
  accelGal: Array.from({ length: sampleRate * seconds }, (_, i) => Number((0.5 * Math.sin(i / 3)).toPrecision(4))),
  staLta: Array.from({ length: sampleRate * seconds }, (_, i) => Number((1 + i / 100).toFixed(2))),
  thresholdRatio: 6.5,
});

test('la señal se guarda comprimida a 50 muestras por segundo y se recupera casi igual', () => {
  const original = segment(T0 + 1000, 100, 2);
  const stored = encodeSegment(original, T0);
  assert.equal(stored.t, 1000);
  assert.equal(stored.rate, 50, 'de 100 a 50 muestras por segundo');
  const restored = decodeSegment(stored, T0);
  assert.equal(restored.startMs, original.startMs);
  assert.equal(restored.accelGal.length, 100);
  // Cada muestra es el promedio de dos originales
  for (let i = 0; i < restored.accelGal.length; i++) {
    const expected = (original.accelGal[2 * i] + original.accelGal[2 * i + 1]) / 2;
    assert.ok(Math.abs(restored.accelGal[i] - expected) < 1e-3, `muestra ${i}`);
  }
  assert.equal(restored.staLta[0], 1.01, 'el STA/LTA guarda el mayor de cada par');
  // A 40 muestras por segundo no se reduce
  assert.equal(encodeSegment(segment(T0, 40), T0).rate, 40);
});

test('un sismo real se graba con lo que pasó antes de detectarlo, hasta 5 min después del origen', (t) => {
  let clock = T0 - 100_000;
  const saved = [];
  const waveforms = new WaveformStore();
  const recorder = new EventRecorder({
    stations: () => STATIONS,
    waveforms: (code) => waveforms.get(code),
    save: async (recording) => { saved.push(recording); },
    now: () => clock,
    log: () => {},
  });
  const send = (message) => recorder.capture(message);
  t.after(() => recorder.finish());

  // Antes del sismo: datos de las estaciones y la señal que ya guardaba el servidor
  for (; clock < T0 + 20_000; clock += 1000) {
    send(packet('NEAR', clock, clock > T0 + 8000 ? 3.5 : 0.01));
    send(packet('FAR', clock, 0.01));
  }
  waveforms.add('NEAR', 'HHZ', segment(T0 - 30_000));
  waveforms.add('NEAR', 'HHZ', segment(T0 + 5000));
  waveforms.add('FAR', 'HHZ', segment(T0 + 5000));
  send({ type: 'seismic_candidate', candidate: { stationCount: 3 }, serverTime: clock });
  assert.equal(recorder.isRecording, false, 'un posible sismo no inicia la grabación');

  // Se declara el sismo: empieza a grabar
  send(report(clock, 'PRELIMINARY', 4.4));
  assert.equal(recorder.isRecording, true);
  send({ type: 'earthquake_detected', event: { id: 'sim-1', simulationId: 'sim-1', isSimulation: true, timeEpoch: T0 } });
  send({ type: 'seismic_candidate', candidate: {}, simulationId: 'sim-1' });
  recorder.captureWaveform('NEAR', 'HHZ', segment(T0 + 25_000), { lat: 16.9, lon: -99.8 });
  recorder.captureWaveform('FAR', 'HHZ', segment(T0 + 25_000), { lat: 31.9, lon: -116.6 });
  const batch = { type: 'station_batch_update', stations: STATIONS.map((station) => ({ ...station })) };
  send(batch);
  send({ type: 'station_batch_update', stations: [{ ...STATIONS[0] }, { ...STATIONS[1], status: 'Sin datos' }] });
  clock = T0 + 40_000;
  send(report(clock, 'CONFIRMED', 4.6, { reportNumber: 3, stations: [{ station: 'NEAR' }] }));

  // Termina a los 5 min del origen
  clock = T0 + 299_000;
  send(packet('NEAR', clock, 0.02));
  assert.equal(saved.length, 0);
  clock = T0 + 300_000;
  send(packet('NEAR', clock, 0.02));
  assert.equal(saved.length, 1);
  assert.equal(recorder.isRecording, false);

  const [recording] = saved;
  assert.equal(recording.summary.id, 'eq-1');
  assert.equal(recording.summary.magnitude, 4.6, 'con los datos del último reporte');
  assert.equal(recording.summary.reports, 2);
  assert.ok(recording.messages[0].t >= T0 - 60_000 && recording.messages[0].t < T0 - 50_000, 'desde 1 min antes del origen');
  assert.ok(recording.messages.every((entry, i, all) => i === 0 || all[i - 1].t <= entry.t), 'en orden');
  assert.ok(recording.messages.every(({ m }) => !m.simulationId && !m.event?.isSimulation), 'sin mensajes de simulaciones');
  const data = recording.messages.find(({ m }) => m.type === 'seismic_data').m;
  assert.deepEqual(data.staLta, { ratio: 1.2, triggered: false }, 'sin los detalles internos del STA/LTA');
  assert.equal(data.noiseClass, undefined);
  const batches = recording.messages.filter(({ m }) => m.type === 'station_batch_update').map(({ m }) => m.stations.map((s) => s.code));
  assert.deepEqual(batches, [['NEAR', 'FAR'], ['FAR']], 'de las actualizaciones en bloque solo lo que cambió');
  assert.deepEqual(recording.waveforms.map((w) => w.station), ['NEAR'], 'la señal de las estaciones cercanas');
  assert.deepEqual(recording.waveforms[0].segments.map((s) => s.t), [5000, 25_000], 'del origen -20 s a +180 s');
  assert.equal(recording.stations.length, 2);
});

test('un sismo que se cancela o que no llega a la magnitud mínima no se guarda', () => {
  let clock = T0 + 20_000;
  const saved = [];
  const recorder = new EventRecorder({ stations: () => STATIONS, waveforms: () => ({ channel: null, segments: [] }), save: async (r) => { saved.push(r); }, now: () => clock, log: () => {}, minMagnitude: 3 });
  recorder.capture(report(clock, 'PRELIMINARY', 4.0));
  recorder.capture({ type: 'earthquake_cancelled', eventId: 'eq-1' });
  clock = T0 + 400_000;
  recorder.capture(packet('NEAR', clock, 0.01));
  assert.equal(saved.length, 0, 'cancelado');

  clock = T0 + 20_000;
  recorder.capture(report(clock, 'CONFIRMED', 2.4));
  clock = T0 + 400_000;
  recorder.capture(packet('NEAR', clock, 0.01));
  assert.equal(saved.length, 0, 'M 2.4 es menor a 3');

  // Un reporte de un sismo de hace horas (por ejemplo, del SSN) no inicia una grabación
  recorder.capture({ type: 'earthquake_detected', event: { id: 'old', timeEpoch: clock - 3_600_000, magnitude: 5, status: 'CONFIRMED' } });
  assert.equal(recorder.isRecording, false);
});

test('las grabaciones se guardan comprimidas; quedan las más recientes y las fuertes', async (t) => {
  t.mock.method(console, 'log', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabaciones-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new RecordingStore(dir, 2, undefined);
  const recording = (id, originMs, magnitude) => ({
    version: 1, startMs: originMs - 60_000, endMs: originMs + 300_000, stations: [], waveforms: [], tsunami: [],
    messages: [{ t: originMs, m: { type: 'seismic_data', station: 'NEAR', pga: 1.5 } }],
    summary: { id, displayId: `MON-${id}`, originMs, magnitude, latitude: 16.8, longitude: -99.9, depth: 20, location: 'Guerrero', reports: 4, createdAt: new Date(originMs).toISOString() },
  });
  await store.save(recording('fuerte', T0 - 3 * 86_400_000, 6.1));
  await store.save(recording('viejo', T0 - 2 * 86_400_000, 4.0));
  await store.save(recording('medio', T0 - 86_400_000, 4.5));
  await store.save(recording('nuevo', T0, 3.8));

  const list = await store.list();
  assert.deepEqual(list.map((item) => item.id), ['nuevo', 'medio', 'fuerte'], 'el viejo de M 4.0 se borró; el fuerte se queda');
  assert.ok(list[0].sizeBytes > 0);
  assert.equal((await store.find('1')).id, 'nuevo', 'por número: 1 es el más reciente');
  assert.equal((await store.find('MON-medio')).id, 'medio', 'o por su id');
  const loaded = await store.load('fuerte');
  assert.equal(loaded.summary.magnitude, 6.1);
  assert.equal(loaded.messages[0].m.pga, 1.5);
  await store.delete('nuevo');
  assert.equal((await store.list()).length, 2);
});

test('la reproducción manda lo grabado a la misma hora, con su señal y su alerta de tsunami', async () => {
  let clock = Date.UTC(2026, 11, 11, 12, 0, 0); // hora real de la reproducción
  const sent = [];
  const swarm = [];
  const tsunamis = [];
  const viewers = new Set();
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => [],
    historyBefore: async (beforeMs) => [{ id: 'antes', timeEpoch: beforeMs - 3_600_000 }],
    tsunami: (alert) => tsunamis.push(alert),
    viewedStations: () => viewers,
    sendSwarm: (station, message) => swarm.push(message),
    now: () => clock,
    log: () => {},
  });
  const alert = { id: 'tsunami-1', coast: 'pacific', level: 'advisory', affectsMexico: true, drill: false, quake: { time: new Date(T0).toISOString() }, areas: [], bulletins: [] };
  const recording = {
    version: 1,
    summary: { id: 'eq-1', displayId: 'MON001', originMs: T0, magnitude: 5.8, latitude: 16.8, longitude: -99.9, depth: 18, location: 'Guerrero', reports: 2, createdAt: '' },
    startMs: T0 - 60_000,
    endMs: T0 + 120_000,
    // Al grabar (ya detectado), la estación estaba sacudiéndose; al empezar la reproducción, en reposo
    stations: [{ code: 'NEAR', network: 'IG', lat: 16.9, lon: -99.8, status: 'Recibiendo', packetCount: 9, pga: 3.2, intensity: 4, triggered: true, staLtaRatio: 9 }],
    messages: [
      { t: T0 - 30_000, m: packet('NEAR', T0 - 30_000, 0.01) },
      { t: T0 + 5000, m: packet('NEAR', T0 + 5000, 2.5) },
      { t: T0 + 8000, m: { type: 'seismic_candidate', candidate: { stationCount: 3 }, serverTime: T0 + 8000 } },
      { t: T0 + 15_000, m: report(T0 + 15_000, 'PRELIMINARY', 5.5) },
      { t: T0 + 30_000, m: { type: 'earthquake_cancelled', eventId: 'otro' } },
      { t: T0 + 40_000, m: report(T0 + 40_000, 'CONFIRMED', 5.8) },
    ],
    waveforms: [{ station: 'NEAR', channel: 'HHZ', segments: [segment(T0 - 10_000), segment(T0), segment(T0 + 10_000), segment(T0 + 30_000)].map((s) => encodeSegment(s, T0)) }],
    tsunami: [{ t: T0 + 60_000, alert }],
  };

  const info = await simulation.startReplay(recording, { autoRun: false });
  assert.equal(info.replay.recordingId, 'eq-1');
  assert.equal(info.past, true);
  assert.equal(info.startMs, T0 - 15_000, '15 s antes del origen');
  assert.equal(sent[0].type, 'simulation_start');
  assert.equal(sent[0].history[0].id, 'antes', 'con el historial de esa fecha');
  const initial = sent[1];
  assert.equal(initial.type, 'station_batch_update');
  assert.equal(initial.simulationId, info.id);
  assert.equal(initial.stations[0].pga, 0.01, 'como estaba 15 s antes del sismo');
  assert.equal(initial.stations[0].triggered, false);

  const advance = (ms) => {
    clock += ms;
    simulation.tick();
  };
  const types = () => sent.slice(2).map((message) => message.type);
  advance(10_000); // origen -5 s
  assert.deepEqual(types(), []);
  advance(10_000); // origen +5 s
  assert.deepEqual(types(), ['seismic_data']);
  assert.equal(sent[2].simulationId, info.id);
  assert.equal(sent[2].pga, 2.5);
  advance(11_000); // origen +16 s
  assert.deepEqual(types(), ['seismic_data', 'seismic_candidate', 'earthquake_detected']);
  const replayed = sent.find((message) => message.type === 'earthquake_detected');
  assert.match(replayed.event.id, /^eq-1-r[a-z0-9]{1,4}$/, 'cada reproducción con su propio id');
  assert.equal(replayed.event.isSimulation, undefined, 'llega igual que el sismo real');
  assert.equal(replayed.simulationId, info.id);

  // Un monitor abre la estación en el visor Swarm: recibe lo grabado hasta ahora y luego lo nuevo
  const opened = simulation.replayWaveform('NEAR');
  assert.equal(opened.simulationId, info.id);
  assert.deepEqual(opened.segments.map((s) => s.startMs), [T0 - 10_000, T0, T0 + 10_000]);
  assert.equal(simulation.replayWaveform('OTRA').segments.length, 0);
  viewers.add('NEAR');
  advance(1000);
  assert.deepEqual(swarm, [], 'nada nuevo todavía');

  advance(45_000); // origen +62 s
  assert.deepEqual(swarm.map((message) => [message.type, message.station, message.segment.startMs, message.simulationId]), [['swarm_data', 'NEAR', T0 + 30_000, info.id]]);
  assert.equal(sent.filter((message) => message.type === 'earthquake_cancelled')[0].eventId, `otro-r${info.id.slice(-4)}`);
  assert.equal(tsunamis.at(-1).simulated, true, 'la alerta de tsunami grabada, como simulación: nunca va a WhatsApp');
  assert.match(tsunamis.at(-1).id, /^tsunami-1-r/);

  advance(60_000); // origen +122 s: terminó lo grabado
  assert.equal(sent.at(-1).type, 'simulation_end');
  assert.equal(simulation.info, null);
  assert.equal(tsunamis.at(-1), null, 'se quita la alerta');
});
