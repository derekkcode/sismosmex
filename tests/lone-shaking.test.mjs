// Ajuste "Ignorar sacudidas sin reportes": una estación que se sacude sin un sismo detectado no abre el panel ni mueve el
// mapa
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const saved = new Map();
globalThis.document = { documentElement: {}, getElementById: () => null };
globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
};

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const { DISPLAY_SETTINGS_EVENT, getIgnoreLoneShakingEnabled, setIgnoreLoneShakingEnabled } = await import(`${scriptsUrl}display-settings.js`);
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(`data:text/javascript;base64,${Buffer.from(engineSource).toString('base64')}`);

const NEAR = { code: 'ACAP', network: 'IG', fullCode: 'IG.ACAP', site: 'Acapulco', state: 'Guerrero', lat: 16.86, lon: -99.88 };
const FAR = { code: 'SMIG', network: 'SV', fullCode: 'SV.SMIG', site: 'San Miguel', state: 'El Salvador', lat: 13.48, lon: -88.18 };

/** Motor con dos estaciones que llevan 5 s sacudiéndose por encima de 0.7 gal */
function createEngine({ ignore }) {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  engine.state = {
    mode: 'NORMAL', activeEvents: [], activeEvent: null, lastSavedEvent: null, activeAlert: null, simTime: 0,
    alertBoxes: [], topRegions: [], highestIntensity: 0, realtimeMaxInt: 0, realtimeMaxPga: 0,
  };
  const now = performance.now();
  engine.stations = [NEAR, FAR].map((st) => ({
    ...st, pga: 1.6, int: 1, triggered: true, staLtaRatio: 8, shaking: true, packetCount: 9, autoZoomActiveAt: now,
  }));
  engine.stationActivityTimes = new Map([['ACAP', now - 5000], ['SMIG', now - 5000]]);
  engine.stationPulses = [];
  engine.resetStationMotions();
  engine.ignoreLoneShaking = ignore;
  engine.autoZoom = { lastCheck: 0, lastRetarget: -10_000, lastCandidateAt: 0, targetCode: null, userPausedUntil: 0, engaged: false };
  engine.isSteadyOn = () => false;
  engine.flights = [];
  engine.smoothFlyTo = (lat, lon) => engine.flights.push([lat, lon]);
  engine.onStateChange = () => {};
  return engine;
}
const shown = (engine) => engine.getStateSnapshot().abnormalStations.map((st) => st.code);
/** Posible sismo en Guerrero que el servidor ya ubicó, con la onda a unos 200 km */
const locateQuake = (engine) => engine.setCandidateEstimate({ lat: 16.6, lon: -99.6, elapsedMs: 30_000 });

test('the setting is on by default and it is remembered', () => {
  assert.equal(getIgnoreLoneShakingEnabled(), true);
  const changes = [];
  window.addEventListener(DISPLAY_SETTINGS_EVENT, ({ detail }) => changes.push(detail));
  setIgnoreLoneShakingEnabled(false);
  assert.equal(getIgnoreLoneShakingEnabled(), false);
  setIgnoreLoneShakingEnabled(true);
  assert.equal(getIgnoreLoneShakingEnabled(), true);
  assert.deepEqual(changes, [{ ignoreLoneShaking: false }, { ignoreLoneShaking: true }]);
});

test('without an earthquake, shaking stations are only listed when the setting is off', () => {
  assert.deepEqual(shown(createEngine({ ignore: false })), ['ACAP', 'SMIG']);
  const engine = createEngine({ ignore: true });
  assert.deepEqual(shown(engine), []);
  assert.equal(engine.getStateSnapshot().hasAbnormalActivity, false);
});

test('a quake being located brings back only the stations its waves have reached', () => {
  const engine = createEngine({ ignore: true });
  locateQuake(engine);
  assert.deepEqual(shown(engine), ['ACAP']);
  engine.setCandidateEstimate(null);
  assert.deepEqual(shown(engine), []);
});

test('with a detected quake the setting changes nothing', () => {
  const quake = { id: 'q1', lat: 16.6, lon: -99.6, mag: 6.2, depth: 15, status: 'CONFIRMED', confirmed: true, pRadiusKm: 60, sRadiusKm: 35 };
  const lists = [true, false].map((ignore) => {
    const engine = createEngine({ ignore });
    engine.state.activeEvents = [{ ...quake }];
    engine.state.activeEvent = engine.state.activeEvents[0];
    return shown(engine);
  });
  assert.ok(lists[0].includes('ACAP'));
  assert.deepEqual(lists[0], lists[1]);
});

test('the simulated shaking is always shown', () => {
  const engine = createEngine({ ignore: true });
  engine.scenarios = new Map([['sim-1', { id: 'sim-1' }]]);
  for (const st of engine.stations) Object.assign(st, { simPga: 4, simInt: 3, simStaltaTriggered: true });
  assert.deepEqual(shown(engine), ['ACAP', 'SMIG']);
});

test('automatic zoom does not follow a lone station', () => {
  const flights = (engine) => {
    engine.updateAutoZoom(performance.now() + 1000);
    return engine.flights.length;
  };
  assert.equal(flights(createEngine({ ignore: false })), 1);
  assert.equal(flights(createEngine({ ignore: true })), 0);
  const engine = createEngine({ ignore: true });
  locateQuake(engine);
  assert.equal(flights(engine), 1);
  assert.deepEqual(engine.flights[0], [16.6, -99.6]);
});
