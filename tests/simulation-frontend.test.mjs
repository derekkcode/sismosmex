import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.document = {
  documentElement: {},
  getElementById: () => null,
};
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const asModuleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(asModuleUrl(engineSource));
const uiSource = (await readFile(path.resolve('desing', 'scripts', 'seedlink-ui.js'), 'utf8'))
  .replaceAll("from './", `from '${scriptsUrl}`);
const { SeedLinkUIManager } = await import(asModuleUrl(uiSource));
const { monitorNow, activeSimulation } = await import(`${scriptsUrl}sim-clock.js`);
const { frontRadiusKm, stationArrival } = await import(`${scriptsUrl}quake-scenario.js`);
const { moveOnGlobe } = await import('../src/server/seedlink/gq-geo.ts');

const NOW = Date.UTC(2026, 11, 9, 18, 0, 0);
const ORIGIN = Date.UTC(2017, 8, 19, 18, 14, 40);
const SCENARIO = { id: 'sim-20170919181440-ab12', latitude: 18.4, longitude: -98.72, depth: 57, magnitude: 7.1 };

function station(code, distKm, live = true) {
  const [lat, lon] = moveOnGlobe(SCENARIO.latitude, SCENARIO.longitude, distKm, 45);
  return { code, fullCode: `IG.${code}`, network: 'IG', lat, lon, alt: 0, state: 'Puebla', site: code, packetCount: live ? 10 : 0, status: live ? 'Recibiendo' : 'Sin datos' };
}

function createEngine() {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  engine.state = {
    activeEvents: [], activeEvent: null, lastSavedEvent: null, simTime: 0,
    alertBoxes: [], highestIntensity: 0, realtimeMaxInt: 0, realtimeMaxPga: 0, maxPga: 0,
  };
  engine.stations = [];
  engine.stationPulses = [];
  engine.resetStationMotions();
  engine.narrated = [];
  engine.sounds = [];
  engine.pulseSounds = [];
  engine.audioManager = new Proxy({}, {
    get: (_target, name) => (name === 'narrateTrigger' ? (st) => engine.narrated.push(st.code)
      : name === 'playEarthquakeDeclared' ? () => engine.sounds.push('deteccion')
        : name === 'playStationIntensityPulseSound' ? (tier, intensity) => engine.pulseSounds.push(intensity)
          : name === 'narrateBulletin' ? (_ev, kind) => engine.sounds.push(kind && kind !== 'eew' ? `boletin:${kind}` : 'boletin') : () => {}),
  });
  engine.onStateChange = () => {};
  engine.getStateSnapshot = () => engine.state;
  engine.resolveMexicanLocation = () => 'Lugar de prueba';
  engine.updateAlertSectorization = () => {};
  engine.updateStationColors = () => {};
  engine.smoothFlyTo = () => {};
  engine.focusOnCoordinates = () => {};
  engine.setLastSavedEvent = (event) => { engine.state.lastSavedEvent = event; };
  return engine;
}

function createManager() {
  const manager = Object.create(SeedLinkUIManager.prototype);
  manager.engine = createEngine();
  manager.earthquakes = [];
  manager.historyRequestSequence = 0;
  manager.historyReloads = 0;
  manager.renderEarthquakeHistory = () => {};
  manager.loadEarthquakeHistory = () => { manager.historyReloads++; };
  manager.keepStationArrivals = () => {};
  return manager;
}

test('las estaciones se mueven desde el origen del sismo simulado, antes de que se declare', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  const engine = createEngine();
  const near = station('NEAR', 30);
  const far = station('FAR', 300);
  const offline = station('OFF', 40, false);
  const foreign = station('GTX', 25, false);
  engine.stations = [near, far, offline, foreign];
  // El servidor manda las estaciones que lo registran: las de México aunque no transmitan
  engine.setScenario({ ...SCENARIO, originMs: NOW, stations: ['NEAR', 'FAR', 'OFF'] });
  assert.equal(engine.isSimulatedMotion(), true);
  assert.equal(engine.state.activeEvent, null);

  const arrival = stationArrival(SCENARIO, near);
  const at = (sec) => {
    clock = NOW + sec * 1000;
    engine.updateSimulation(0.016);
  };

  at(arrival.pSec - 0.5);
  assert.equal(near.simPga, 0, 'antes de la onda P no hay movimiento');
  at((arrival.pSec + arrival.sSec) / 2);
  const pPga = near.simPga;
  assert.ok(pPga > 0 && near.simStaltaTriggered, 'la onda P ya dispara la estación');
  at(arrival.sSec + 6);
  assert.ok(near.simPga > pPga * 3, 'la onda S sacude mucho más');
  assert.ok(near.simInt >= 5);
  assert.equal(far.simPga, 0, 'a 300 km todavía no llega nada');
  assert.ok(offline.simPga > 0, 'una estación de México sin datos también registra el sismo');
  assert.equal(foreign.simPga, 0, 'una estación que el servidor no incluye no se mueve');
  assert.deepEqual(engine.narrated, ['NEAR'], 'la primera estación que lo siente se anuncia una sola vez');

  engine.clearScenario();
  assert.equal(engine.isSimulatedMotion(), false);
  assert.equal(near.simPga, 0);
});

test('el sismo de la simulación sigue los reportes del servidor, sin variaciones propias', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  engine.stations = [station('NEAR', 30), station('MID', 120)];
  engine.setScenario({ ...SCENARIO, originMs: NOW });

  const report = {
    id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'PRELIMINARY', reportNumber: 1,
    latitude: 18.42, longitude: -98.67, depth: 10, magnitude: 5.2, timeEpoch: NOW + 300, isAlert: false,
  };
  clock = NOW + 18_000;
  engine.triggerEvent(report, 17_700);
  const quake = engine.state.activeEvent;
  assert.equal(quake.scenarioDriven, true);
  assert.deepEqual([quake.lat, quake.lon, quake.mag, quake.reportNumber], [18.42, -98.67, 5.2, 1]);

  // Pasan 20 s sin reportes: no se mueve ni se confirma solo
  t.mock.timers.tick(20_000);
  for (let i = 0; i < 5; i++) engine.updateSimulation(0.016);
  assert.deepEqual([quake.lat, quake.lon, quake.mag], [18.42, -98.67, 5.2]);
  assert.equal(quake.confirmed, false);

  // Frentes de onda con el modelo de tiempos de viaje, desde el hipocentro estimado
  const elapsedSec = (performance.now() - quake.startTime) / 1000;
  assert.ok(Math.abs(quake.pRadiusKm - frontRadiusKm(elapsedSec, 10, 'P')) < 1);
  assert.ok(quake.sRadiusKm < quake.pRadiusKm);

  // Lo que sintieron las estaciones queda registrado en el sismo
  clock = NOW + 40_000;
  engine.updateSimulation(0.016);
  assert.ok(quake.recordedStations.NEAR.int >= 5);

  // El reporte siguiente corrige epicentro, magnitud y origen
  const before = quake.startTime;
  engine.updateEventEstimation({ ...report, reportNumber: 2, latitude: 18.4, longitude: -98.72, magnitude: 6.8, depth: 41, timeEpoch: NOW });
  assert.deepEqual([quake.lat, quake.lon, quake.mag, quake.depth, quake.reportNumber], [18.4, -98.72, 6.8, 41, 2]);
  assert.ok(Math.abs(before - quake.startTime - 300) < 0.001); // con decimales: no siempre da 300 exacto
  t.mock.timers.tick(2000);
  assert.deepEqual(engine.sounds, [], 'mientras se calcula el epicentro no suena la detección');

  // Con el epicentro ubicado (sismo confirmado) suena una sola vez
  const confirmed = { ...report, status: 'CONFIRMED', confirmed: true, reportNumber: 3, latitude: 18.4, longitude: -98.72, magnitude: 7.1, depth: 57, timeEpoch: NOW };
  engine.updateEventEstimation(confirmed);
  engine.confirmCurrentEvent(confirmed);
  engine.confirmCurrentEvent(confirmed);
  t.mock.timers.tick(2000);
  assert.deepEqual(engine.sounds, ['deteccion']);
});

test('cada intensidad pulsa una sola vez en todo el sismo, aunque la alcancen estaciones lejanas entre sí', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  // Estaciones a más de 300 km entre sí: antes contaban como movimientos distintos y repetían los pulsos
  const codes = ['N1', 'N2', 'F1', 'F2', 'F3'];
  engine.stations = [station('N1', 25), station('N2', 60), station('F1', 380), station('F2', 520), station('F3', 700)];
  engine.setScenario({ ...SCENARIO, originMs: NOW, stations: codes });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (let sec = 0; sec <= 200; sec += 0.5) {
    clock = NOW + sec * 1000;
    now = sec * 1000;
    engine.updateSimulation(0.5);
    engine.firePendingPulses(now);
    if (sec === 20) engine.triggerEvent({ id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'CONFIRMED', reportNumber: 3, latitude: 18.4, longitude: -98.72, depth: 57, magnitude: 7.1, timeEpoch: NOW }, 20_000);
  }
  assert.ok(engine.pulseSounds.length >= 3, `pulsos: ${engine.pulseSounds}`);
  assert.equal(new Set(engine.pulseSounds).size, engine.pulseSounds.length, `ninguna intensidad se repite: ${engine.pulseSounds}`);
  assert.deepEqual([...engine.pulseSounds].sort((a, b) => a - b), engine.pulseSounds, 'solo sube');
});

test('la aceleración de cada estado en Sacudida Detectada no baja ni parpadea durante el sismo', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.stations = [station('NEAR', 30), station('MID', 120)];
  engine.setScenario({ ...SCENARIO, originMs: NOW, stations: ['NEAR', 'MID'] });
  engine.triggerEvent({ id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'CONFIRMED', reportNumber: 3, latitude: 18.4, longitude: -98.72, depth: 57, magnitude: 7.1, timeEpoch: NOW }, 0);
  let previous = 0;
  let peak = 0;
  for (let sec = 1; sec <= 150; sec += 0.25) {
    clock = NOW + sec * 1000;
    engine.updateSimulation(0.25);
    const pga = engine.state.topRegions[0]?.pga ?? 0;
    assert.ok(pga >= previous, `a los ${sec} s bajó de ${previous} a ${pga} gal`);
    previous = pga;
    peak = Math.max(peak, engine.stations[0].simPga);
  }
  assert.ok(previous > 10, 'registró la sacudida fuerte');
  assert.ok(Math.abs(previous - peak) < 0.1, 'el panel muestra el máximo que alcanzó la estación');
});

test('el narrador avisa cada vez que sube la intensidad estimada, como la alerta temprana, y siempre con el reporte final', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  const base = { id: 'eq-n', status: 'CONFIRMED', latitude: 16.8, longitude: -99.9, depth: 20, magnitude: 6.0, timeEpoch: NOW, reportNumber: 2 };
  engine.triggerEvent(base, 0);
  t.mock.timers.tick(2000);
  assert.deepEqual(engine.sounds, ['deteccion', 'boletin']);
  const report = (changes, afterMs = 3000) => {
    clock += afterMs;
    engine.sounds.length = 0;
    engine.updateEventEstimation({ ...base, ...changes });
    t.mock.timers.tick(1000);
    return engine.sounds.filter((sound) => sound.startsWith('boletin')).join();
  };
  assert.equal(report({ reportNumber: 3, magnitude: 6.1 }), '', 'la misma intensidad estimada no se repite');
  assert.equal(report({ reportNumber: 4, magnitude: 6.5 }), 'boletin:eew-update', 'sube a VII: se avisa enseguida');
  assert.equal(report({ reportNumber: 5, magnitude: 6.3 }), '', 'cuando baja, no');
  assert.equal(report({ reportNumber: 6, magnitude: 6.6, isLocked: true }), 'boletin:final', 'el reporte final siempre');
  assert.equal(report({ reportNumber: 7, magnitude: 7.2 }, 30_000), '', 'después del final ya no');
});

test('en el historial el sismo queda con su fecha y la magnitud del reporte final, no la mayor de los preliminares', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  const origin = NOW - 30_000; // sismo en curso
  const report = (changes) => manager.handleEarthquakeDetected({
    id: 'eq-h', simulationId: 'eq-h', isSimulation: true, source: 'Simulación', status: 'CONFIRMED',
    latitude: 14.76, longitude: -94.1, depth: 46, timeEpoch: origin, time: new Date(origin).toISOString(), ...changes,
  });
  report({ reportNumber: 12, magnitude: 8.3 });
  report({ reportNumber: 13, magnitude: 8.2, isLocked: true });
  report({ reportNumber: 11, magnitude: 8.4 }); // un preliminar atrasado
  assert.equal(manager.earthquakes[0].magnitude, 8.2);

  // Al archivarse el sismo conserva la fecha de su origen (no solo la hora)
  globalThis.window.SeedLinkUIInstance = manager;
  try {
    manager.engine.archiveEventToSaved(manager.engine.state.activeEvent);
  } finally {
    delete globalThis.window.SeedLinkUIInstance;
  }
  assert.equal(manager.engine.state.lastSavedEvent?.id, 'eq-h', 'se archivó');
  assert.equal(manager.earthquakes[0].time, new Date(origin).toISOString());
  assert.equal(manager.earthquakes[0].magnitude, 8.2);
});

test('un sismo que llega ya confirmado suena de inmediato, seguido de su boletín', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  engine.triggerEvent({ id: 'ssn-1', status: 'CONFIRMED', latitude: 16.8, longitude: -99.9, depth: 20, magnitude: 5.6, timeEpoch: Date.now() - 30_000, isAlert: true }, 30_000);
  assert.deepEqual(engine.sounds, ['deteccion']);
  t.mock.timers.tick(1100);
  assert.deepEqual(engine.sounds, ['deteccion', 'boletin']);
});

test('con fecha pasada el monitor cambia su reloj y su historial, y al terminar regresa a lo real', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  const changes = [];
  manager.onSimulationChange = (simulation) => changes.push(simulation?.id ?? null);
  const simulation = {
    ...SCENARIO, location: 'Puebla', originMs: ORIGIN, originTime: new Date(ORIGIN).toISOString(),
    startMs: ORIGIN - 15_000, realStartMs: NOW - 2000, past: true,
  };
  const history = [
    { id: 'hist-1', timeEpoch: ORIGIN - 3_600_000, status: 'CONFIRMED', latitude: 16, longitude: -98, magnitude: 4.4 },
    { id: 'hist-2', timeEpoch: ORIGIN - 7_200_000, status: 'CONFIRMED', latitude: 15, longitude: -94, magnitude: 4.0 },
  ];

  // Llega 2 s después de que el servidor arrancó la simulación
  manager.handleWsMessage({ type: 'simulation_start', simulation, history, serverTime: NOW });
  assert.equal(monitorNow(), ORIGIN - 13_000, 'el reloj marca la fecha simulada');
  assert.equal(activeSimulation().id, SCENARIO.id);
  assert.deepEqual(manager.earthquakes.map((e) => e.id), ['hist-1', 'hist-2']);
  assert.equal(manager.engine.state.lastSavedEvent.id, 'hist-1');
  assert.equal(manager.engine.scenario.originMs, ORIGIN);
  assert.deepEqual(changes, [SCENARIO.id]);
  assert.equal(manager.historyRequestSequence, 1, 'una carga del historial real en curso queda descartada');

  // Un posible sismo real del detector no se mezcla con la simulación
  manager.handleWsMessage({ type: 'seismic_candidate', candidate: { stationCount: 3, estimate: { latitude: 30, longitude: -110, originTime: new Date(NOW).toISOString() } }, serverTime: NOW });
  assert.equal(manager.engine.candidateEstimate ?? null, null);

  // La recarga periódica del historial real no borra el de la fecha simulada
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('no debe pedirse'); });
  SeedLinkUIManager.prototype.loadEarthquakeHistory.call(manager);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(manager.earthquakes.map((e) => e.id), ['hist-1', 'hist-2']);

  // El reporte de la simulación se mide con el reloj simulado
  clock = NOW + 31_000; // 18 s después del origen
  manager.handleWsMessage({
    type: 'earthquake_detected',
    event: { id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'PRELIMINARY', reportNumber: 1, latitude: 18.42, longitude: -98.67, depth: 10, magnitude: 5.2, timeEpoch: ORIGIN, isAlert: false },
  });
  const quake = manager.engine.state.activeEvent;
  assert.equal(quake.id, SCENARIO.id);
  assert.ok(Math.abs((performance.now() - quake.startTime) - 18_000) < 50, 'propaga desde los 18 s, no desde 2017');
  assert.equal(manager.earthquakes[0].id, SCENARIO.id);

  manager.handleWsMessage({ type: 'simulation_end', id: SCENARIO.id, reason: 'stopped' });
  assert.equal(monitorNow(), clock, 'el reloj vuelve a la hora real');
  assert.equal(activeSimulation(), null);
  assert.equal(manager.engine.scenario, null);
  assert.equal(manager.engine.state.activeEvent, null);
  assert.equal(manager.historyReloads, 1, 'se vuelve a cargar el historial real');
  assert.deepEqual(changes, [SCENARIO.id, null]);

  // Lo que llegue tarde de esa simulación ya no hace nada
  manager.handleWsMessage({ type: 'earthquake_detected', event: { id: SCENARIO.id, simulationId: SCENARIO.id, latitude: 18, longitude: -98, magnitude: 7, timeEpoch: ORIGIN } });
  assert.equal(manager.engine.state.activeEvent, null);
});

test('un sismo real termina la simulación y se muestra con la hora real', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  manager.handleWsMessage({
    type: 'simulation_start',
    simulation: { ...SCENARIO, originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW, past: true },
    history: [],
    serverTime: NOW,
  });
  manager.handleWsMessage({
    type: 'earthquake_detected',
    event: { id: 'eq-real', status: 'CONFIRMED', confirmationBasis: 'NETWORK', latitude: 16.2, longitude: -98.4, depth: 20, magnitude: 5.1, timeEpoch: NOW - 20_000, isAlert: false },
  });
  assert.equal(activeSimulation(), null);
  assert.equal(monitorNow(), NOW);
  assert.equal(manager.engine.state.activeEvent.id, 'eq-real');
  assert.equal(manager.engine.state.activeEvent.scenarioDriven, false);
});

test('un monitor que se conecta a media simulación entra en ella', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  manager.resumeSimulation({
    simulation: { ...SCENARIO, originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW - 60_000, past: true },
    history: [{ id: 'hist-1', timeEpoch: ORIGIN - 60_000, status: 'CONFIRMED' }],
    event: { id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'CONFIRMED', reportNumber: 6, latitude: 18.39, longitude: -98.72, depth: 41, magnitude: 6.9, timeEpoch: ORIGIN, isAlert: false },
    candidate: null,
    serverTime: NOW,
    virtualTime: ORIGIN + 45_000,
  });
  assert.equal(monitorNow(), ORIGIN + 45_000);
  assert.equal(manager.engine.state.activeEvent.reportNumber, 6);
  assert.ok(Math.abs((performance.now() - manager.engine.state.activeEvent.startTime) - 45_000) < 50);
  manager.endSimulation();
});

test('al reconectarse a media simulación sigue la misma: no se repiten los pulsos ni se reinicia el sismo', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  manager.renderSummaryCounters = () => {};
  manager.renderStationsTable = () => {};
  manager.renderServersTable = () => {};
  const simulation = { ...SCENARIO, originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW, past: true, stations: ['NEAR'] };
  const event = { id: SCENARIO.id, simulationId: SCENARIO.id, isSimulation: true, source: 'Simulación', status: 'CONFIRMED', reportNumber: 5, latitude: 18.4, longitude: -98.72, depth: 57, magnitude: 7.0, timeEpoch: ORIGIN };
  manager.handleWsMessage({ type: 'simulation_start', simulation, history: [], serverTime: NOW });
  clock = NOW + 40_000;
  manager.handleWsMessage({ type: 'earthquake_detected', event });
  const quake = manager.engine.state.activeEvent;
  quake.recordedStations.NEAR = { code: 'NEAR', lat: 18.6, lon: -98.5, int: 6 };
  const motion = { stations: [], maxInt: 6, lastNewsAt: 0, lastPulseAt: 0, pending: null, quake: true };
  manager.engine.motions = [motion];

  // El servidor manda el estado inicial al reconectar, con la misma simulación en curso
  clock = NOW + 45_000;
  manager.handleWsMessage({
    type: 'initial_state', stations: [], servers: [], events: [], serverTime: clock,
    simulation: { simulation, history: [], event: { ...event, reportNumber: 6, magnitude: 7.1 }, candidate: null, serverTime: clock, virtualTime: ORIGIN + 30_000 },
  });
  assert.equal(manager.engine.state.activeEvent, quake, 'el mismo sismo sigue');
  assert.equal(quake.reportNumber, 6);
  assert.equal(quake.recordedStations.NEAR.int, 6, 'lo que registraron las estaciones se conserva');
  assert.deepEqual(manager.engine.motions, [motion], 'las intensidades que ya pulsaron no se repiten');
  assert.equal(monitorNow(), ORIGIN + 30_000);
  manager.endSimulation();
});

test('al reproducir un sismo grabado, el monitor procesa lo grabado como en vivo y no los datos en vivo', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  const near = station('NEAR', 30);
  near.pga = 0.4;
  manager.engine.stations = [near];
  manager.engine.sectorAlertThreshold = { minInt: 3, minPga: 1.5 };
  manager.stations = new Map([['NEAR', { ...near }]]);
  manager.announcedTriggerStations = new Map();
  manager.updateSingleStationRow = () => {};
  manager.renderSummaryCounters = () => {};
  manager.activeStation = null;
  let reloads = 0;
  manager.reloadStationsAndServers = () => { reloads++; };
  const replayId = 'replay-20170919181440-ab12';
  const simulation = { ...SCENARIO, id: replayId, originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW, past: true, stations: [], replay: { recordingId: 'eq-1', displayId: 'MON001' } };
  const data = (pga, extra = {}) => ({ type: 'seismic_data', station: 'NEAR', channel: 'HHZ', pga, intensity: 3, endTime: new Date(ORIGIN + 5000).toISOString(), staLta: { ratio: 4, triggered: false }, ...extra });

  manager.handleWsMessage({ type: 'simulation_start', simulation, history: [], serverTime: NOW });
  assert.equal(manager.engine.scenario, null, 'sin escenario: el motor funciona como en vivo');
  assert.equal(near.pga, 0, 'las estaciones empiezan en reposo');
  assert.equal(monitorNow(), ORIGIN - 15_000);

  manager.handleWsMessage(data(5.5)); // en vivo
  assert.equal(near.pga, 0, 'los datos en vivo se ignoran durante la reproducción');
  manager.handleWsMessage(data(2.5, { simulationId: replayId }));
  assert.equal(near.pga, 2.5, 'lo grabado se aplica');
  manager.handleWsMessage(data(9, { simulationId: 'replay-otra' }));
  assert.equal(near.pga, 2.5);

  clock = NOW + 31_000;
  manager.handleWsMessage({
    type: 'earthquake_detected', simulationId: replayId,
    event: { id: 'eq-1-rab12', status: 'CONFIRMED', reportNumber: 3, latitude: 18.4, longitude: -98.72, depth: 57, magnitude: 7.1, timeEpoch: ORIGIN, isAlert: true },
  });
  const quake = manager.engine.state.activeEvent;
  assert.equal(quake.id, 'eq-1-rab12');
  assert.equal(quake.scenarioDriven, false, 'llega como el sismo real que fue');
  assert.equal(manager.engine.state.simulationMode, false);
  t.mock.timers.tick(2000);
  assert.deepEqual(manager.engine.sounds, ['deteccion', 'boletin'], 'suena igual que cuando ocurrió');

  // Un sismo real termina la reproducción: se limpia lo reproducido y vuelven las estaciones en vivo
  manager.handleWsMessage({ type: 'earthquake_detected', event: { id: 'real-9', status: 'PRELIMINARY', latitude: 17, longitude: -100, depth: 20, magnitude: 5, timeEpoch: Date.now() - 20_000, isAlert: false } });
  assert.equal(manager.simulation, null);
  assert.equal(reloads, 1);
  assert.equal(monitorNow(), clock, 'regresa a la hora real');
  assert.deepEqual(manager.engine.state.activeEvents.map((event) => event.id), ['real-9']);
});

test('cuando el servidor adelanta el reloj de la simulación, el monitor salta con él', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(console, 'log', () => {});
  const manager = createManager();
  const changes = [];
  manager.onSimulationChange = (simulation) => changes.push(simulation?.id ?? null);
  const simulation = { ...SCENARIO, originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW, past: true, stations: [] };
  manager.handleWsMessage({ type: 'simulation_start', simulation, history: [], serverTime: NOW });
  manager.handleWsMessage({ type: 'simulation_clock', id: 'otra', virtualTime: ORIGIN + 999_000 });
  assert.equal(monitorNow(), ORIGIN - 15_000, 'el de otra simulación no cuenta');
  manager.handleWsMessage({ type: 'simulation_clock', id: SCENARIO.id, virtualTime: ORIGIN + 350_000 });
  assert.equal(monitorNow(), ORIGIN + 350_000);
  assert.deepEqual(changes, [SCENARIO.id, SCENARIO.id], 'el reloj y el panel de tsunamis se actualizan');
  manager.endSimulation();
});

test('en un sismo real, las estaciones lejanas que alcanza la P antes que el frente del mapa no repiten pulsos', (t) => {
  let now = 100_000;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const at = (code, distKm) => {
    const [lat, lon] = moveOnGlobe(16.8, -99.6, distKm, 30);
    return { code, fullCode: `IG.${code}`, network: 'IG', lat, lon, staLtaRatio: 8, triggered: true };
  };
  const shake = (st, intensity) => {
    const before = engine.pulseSounds.length;
    engine.checkAndTriggerStationIntensityPulse(st, intensity, 5);
    engine.firePendingPulses(now += 1500);
    return engine.pulseSounds.slice(before);
  };

  // Mientras se calcula el posible sismo (hace 50 s), estaciones a 300 km entre sí ya son el mismo movimiento
  engine.setCandidateEstimate({ lat: 16.8, lon: -99.6, elapsedMs: 50_000 });
  assert.deepEqual(shake(at('A', 20), 4), [4]);
  assert.deepEqual(shake(at('B', 380), 2), [], 'a 380 km: ya la alcanzó la onda del posible sismo');

  // Ya declarado: el frente del mapa va a 6 km/s (300 km a los 50 s), pero la P regional llega antes
  engine.triggerEvent({ id: 'real-p', status: 'CONFIRMED', latitude: 16.8, longitude: -99.6, depth: 15, magnitude: 6.4, timeEpoch: Date.now() - 50_000, isAlert: false }, 50_000);
  engine.state.activeEvent.pRadiusKm = 300;
  assert.deepEqual(shake(at('C', 420), 3), [], 'a 420 km con el frente en 300 km: es el mismo sismo');
  assert.deepEqual(shake(at('D', 30), 5), [5], 'una intensidad mayor sí pulsa');
  assert.deepEqual(shake(at('LEJOS', 1500), 2), [], 'muy lejos de la onda y sola: es su ruido, no pulsa');
});

test('una simulación cancelada deja su sismo como cancelado, igual que uno real', () => {
  const manager = createManager();
  const dismissed = [];
  const cleared = [];
  manager.engine.dismissActiveEvent = (id) => dismissed.push(id);
  manager.engine.clearActiveEvent = (id) => cleared.push(id);
  manager.engine.clearScenario = () => {};
  manager.engine.setCandidateEstimate = () => {};
  const simulated = { id: 'sim-1', scenarioDriven: true };
  const real = { id: 'eq-real' };

  manager.simulation = { id: 'sim-1' };
  manager.engine.state.activeEvents = [simulated, real];
  manager.handleWsMessage({ type: 'simulation_end', id: 'sim-1', reason: 'cancelled' });
  assert.deepEqual(dismissed, ['sim-1'], 'tarjeta en gris con "Cancelado"');
  assert.deepEqual(cleared, [], 'el sismo real no se toca');

  // Terminada o detenida de otra forma, su sismo solo se quita
  manager.simulation = { id: 'sim-2' };
  manager.engine.state.activeEvents = [{ id: 'sim-2', scenarioDriven: true }];
  manager.handleWsMessage({ type: 'simulation_end', id: 'sim-2', reason: 'stopped' });
  assert.deepEqual(cleared, ['sim-2']);
  assert.deepEqual(dismissed, ['sim-1']);
});

test('con dos simulaciones a la vez el monitor muestra los dos sismos; al cancelar una, la otra sigue', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  const first = { ...SCENARIO, id: 'sim-20261209180002-aaaa', originMs: NOW + 2000, startMs: NOW, realStartMs: NOW, past: false, stations: [] };
  const second = { id: 'sim-20261209180012-bbbb', latitude: 16.9, longitude: -99.8, depth: 20, magnitude: 6.2, originMs: NOW + 12_000, startMs: NOW + 10_000, realStartMs: NOW + 10_000, past: false, stations: [] };
  manager.handleWsMessage({ type: 'simulation_start', simulation: first, history: null, serverTime: NOW });
  clock = NOW + 10_000;
  manager.handleWsMessage({ type: 'simulation_start', simulation: second, history: null, serverTime: clock, joined: true });
  assert.equal(manager.engine.scenarios.size, 2, 'los dos sismos mueven estaciones');
  assert.equal(manager.simulation.id, second.id);
  assert.equal(monitorNow(), clock, 'el mismo reloj');

  // El posible sismo de una no lo borra la otra
  const candidate = { stationCount: 3, estimate: { latitude: 18.4, longitude: -98.7, originTime: new Date(NOW + 2000).toISOString() } };
  manager.handleWsMessage({ type: 'seismic_candidate', candidate, serverTime: clock, simulationId: first.id });
  manager.handleWsMessage({ type: 'seismic_candidate', candidate: null, serverTime: clock, simulationId: second.id });
  assert.ok(manager.engine.candidateEstimate, 'sigue el posible sismo de la primera');
  manager.handleWsMessage({ type: 'seismic_candidate', candidate: null, serverTime: clock, simulationId: first.id });
  assert.equal(manager.engine.candidateEstimate ?? null, null);

  clock = NOW + 30_000;
  const report = (simulation, magnitude) => manager.handleWsMessage({
    type: 'earthquake_detected',
    event: { id: simulation.id, simulationId: simulation.id, isSimulation: true, source: 'Simulación', status: 'PRELIMINARY', reportNumber: 1, latitude: simulation.latitude, longitude: simulation.longitude, depth: 20, magnitude, timeEpoch: simulation.originMs, isAlert: false },
  });
  report(first, 6.8);
  report(second, 6.0);
  assert.deepEqual(manager.engine.state.activeEvents.map((event) => event.id).sort(), [first.id, second.id].sort());

  const dismissed = [];
  manager.engine.dismissActiveEvent = (id) => {
    dismissed.push(id);
    manager.engine.state.activeEvents = manager.engine.state.activeEvents.filter((event) => event.id !== id);
  };
  manager.handleWsMessage({ type: 'simulation_end', id: second.id, reason: 'cancelled' });
  assert.deepEqual(dismissed, [second.id], 'solo su sismo queda como cancelado');
  assert.deepEqual(manager.engine.state.activeEvents.map((event) => event.id), [first.id]);
  assert.deepEqual([...manager.engine.scenarios.keys()], [first.id]);
  assert.equal(activeSimulation().id, first.id);
  assert.equal(manager.historyReloads, 0, 'sigue en la simulación');

  // Al terminar la última, regresa a lo real
  manager.handleWsMessage({ type: 'simulation_end', id: first.id, reason: 'stopped' });
  assert.equal(manager.simulation, null);
  assert.equal(manager.engine.scenario, null);
  assert.equal(activeSimulation(), null);
  assert.equal(manager.historyReloads, 1);
});

test('con dos sismos simulados, cada estación marca el que más la sacude y cada sismo registra lo suyo', (t) => {
  let clock = NOW;
  t.mock.method(Date, 'now', () => clock);
  const engine = createEngine();
  const near = station('NEAR', 30);
  engine.stations = [near];
  engine.setScenario({ ...SCENARIO, originMs: NOW, stations: ['NEAR'] });
  const farId = 'sim-20261209180000-cccc';
  const [lat, lon] = moveOnGlobe(SCENARIO.latitude, SCENARIO.longitude, 250, 225);
  engine.setScenario({ id: farId, latitude: lat, longitude: lon, depth: 20, magnitude: 5.0, originMs: NOW, stations: ['NEAR'] });

  clock = NOW + 40_000;
  engine.updateSimulation(0.016);
  const strong = engine.scenarios.get(SCENARIO.id).levels.get('NEAR');
  const weak = engine.scenarios.get(farId).levels.get('NEAR');
  assert.equal(near.simScenarioId, SCENARIO.id);
  assert.ok(strong.int > weak.int, `${strong.int} > ${weak.int}`);
  assert.equal(near.simInt, strong.int);
  assert.equal(engine.waveAt(near, 0).id, SCENARIO.id, 'sus pulsos son de ese sismo');

  // El sismo lejano registra lo que le tocó a la estación con él, no lo del otro
  const farQuake = { id: farId, scenarioDriven: true };
  engine.recordScenarioStations(farQuake, new Map());
  assert.equal(farQuake.recordedStations.NEAR?.int, weak.int >= 1 ? weak.int : undefined);

  engine.removeScenario(SCENARIO.id);
  engine.updateSimulation(0.016);
  assert.equal(near.simScenarioId, farId, 'sin el fuerte, marca el otro');
  engine.removeScenario(farId);
  assert.equal(engine.isSimulatedMotion(), false);
});

test('un monitor que se conecta con dos simulaciones en curso entra en las dos', (t) => {
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createManager();
  const a = { ...SCENARIO, id: 'sim-20170919181440-aaaa', originMs: ORIGIN, startMs: ORIGIN - 15_000, realStartMs: NOW - 60_000, past: true, stations: [] };
  const b = { ...SCENARIO, id: 'sim-20170919181500-bbbb', latitude: 17.2, longitude: -99.5, magnitude: 5.6, originMs: ORIGIN + 20_000, startMs: ORIGIN + 18_000, realStartMs: NOW - 27_000, past: true, stations: [] };
  const eventA = { id: a.id, simulationId: a.id, isSimulation: true, source: 'Simulación', status: 'CONFIRMED', reportNumber: 6, latitude: 18.39, longitude: -98.72, depth: 41, magnitude: 6.9, timeEpoch: ORIGIN, isAlert: false };
  const candidateB = { stationCount: 4, estimate: { latitude: 17.2, longitude: -99.5, originTime: new Date(ORIGIN + 20_000).toISOString() } };
  manager.resumeSimulation({
    simulation: a, event: eventA, candidate: null,
    simulations: [{ simulation: a, event: eventA, candidate: null }, { simulation: b, event: null, candidate: candidateB }],
    history: [{ id: 'hist-1', timeEpoch: ORIGIN - 60_000, status: 'CONFIRMED' }],
    serverTime: NOW, virtualTime: ORIGIN + 45_000,
  });
  assert.deepEqual([...manager.simulations.keys()], [a.id, b.id]);
  assert.equal(manager.engine.scenarios.size, 2);
  assert.equal(monitorNow(), ORIGIN + 45_000);
  assert.ok(manager.earthquakes.some((event) => event.id === 'hist-1'), 'con el historial de esa fecha');
  assert.equal(manager.engine.state.activeEvent.id, a.id);
  assert.ok(manager.engine.candidateEstimate, 'y el posible sismo de la segunda');

  // Al reconectar, la que terminó se quita y la que sigue continúa
  manager.renderSummaryCounters = () => {};
  manager.renderStationsTable = () => {};
  manager.renderServersTable = () => {};
  manager.handleWsMessage({
    type: 'initial_state', stations: [], servers: [], events: [], serverTime: NOW,
    simulation: { simulation: b, event: null, candidate: candidateB, simulations: [{ simulation: b, event: null, candidate: candidateB }], history: null, serverTime: NOW, virtualTime: ORIGIN + 50_000 },
  });
  assert.deepEqual([...manager.simulations.keys()], [b.id]);
  assert.deepEqual([...manager.engine.scenarios.keys()], [b.id]);
  assert.equal(monitorNow(), ORIGIN + 50_000);
  manager.endSimulation();
});
