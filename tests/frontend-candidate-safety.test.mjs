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
const { SeismicMonitorEngine, isTsunamiBlinkVisible, TSUNAMI_BLINK } = await import(asModuleUrl(engineSource));
const { eventMaxIntensity, ZERO_INTENSITY_COLOR } = await import(`${scriptsUrl}quake-colors.js`);
const { quakeCardHtml } = await import(`${scriptsUrl}quake-panel.js`);
const { frontRadiusKm } = await import(`${scriptsUrl}quake-scenario.js`);
const uiSource = (await readFile(path.resolve('desing', 'scripts', 'seedlink-ui.js'), 'utf8'))
  .replaceAll("from './", `from '${scriptsUrl}`);
const { SeedLinkUIManager } = await import(asModuleUrl(uiSource));

function createEngine() {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  engine.state = {
    activeEvents: [], activeEvent: null, lastSavedEvent: null, simTime: 0,
    alertBoxes: [], highestIntensity: 0, realtimeMaxInt: 0, realtimeMaxPga: 0,
  };
  engine.stations = [];
  engine.stationPulses = [];
  engine.resetStationMotions();
  engine.audioManager = {
    playEarthquakeDeclared: () => {},
    playEstimationUpdate: () => {},
    playMeowOnce: () => {},
  };
  engine.onStateChange = () => {};
  engine.getStateSnapshot = () => engine.state;
  engine.resolveMexicanLocation = () => 'Test location';
  engine.updateAlertSectorization = () => {};
  engine.smoothFlyTo = () => {};
  return engine;
}

test('a candidate does not activate an event, history or audio', () => {
  const manager = Object.create(SeedLinkUIManager.prototype);
  let audio = 0;
  manager.earthquakes = [];
  manager.engine = createEngine();
  manager.engine.audioManager = new Proxy({}, { get: () => () => audio++ });
  const candidate = { stationCount: 3, stations: ['IG.A', 'IG.B', 'IG.C'], firstTriggerTime: new Date().toISOString() };
  const estimate = { latitude: 16.8, longitude: -99.6, originTime: new Date().toISOString() };
  for (const value of [candidate, { ...candidate, estimate }, null]) {
    manager.handleWsMessage({ type: 'seismic_candidate', candidate: value, serverTime: Date.now() });
    assert.equal(manager.engine.state.activeEvent, null);
    assert.equal(manager.earthquakes.length, 0);
    assert.equal(audio, 0);
  }
});

test('only a candidate with an estimated epicenter is animated, until it is withdrawn, declared or stale', () => {
  const manager = Object.create(SeedLinkUIManager.prototype);
  const engine = createEngine();
  manager.engine = engine;
  const serverTime = 1_800_000_000_000; // el reloj del navegador no interviene
  const candidate = { stationCount: 3, stations: ['IG.A', 'IG.B', 'IG.C'], firstTriggerTime: new Date(serverTime).toISOString() };
  const estimate = { latitude: 16.8, longitude: -99.6, originTime: new Date(serverTime - 10_000).toISOString() };
  const send = (value) => manager.handleWsMessage({ type: 'seismic_candidate', candidate: value, serverTime });

  send(candidate);
  assert.deepEqual(engine.getEstimations([], performance.now()), []);

  send({ ...candidate, estimate });
  const [shown] = engine.getEstimations([], performance.now());
  assert.ok(Math.abs(shown.pRadiusKm - 60) < 3, `P radius ${shown.pRadiusKm} km`);
  assert.ok(Math.abs(shown.sRadiusKm - 35) < 3, `S radius ${shown.sRadiusKm} km`);
  assert.equal(engine.hasActiveShakingDetection(), true);

  assert.deepEqual(engine.getEstimations([], performance.now() + 61_000), []);
  engine.state.activeEvent = { id: 'real' };
  assert.equal(engine.getCandidateEstimate(performance.now()), null);
  engine.state.activeEvent = null;
  send(null);
  assert.equal(engine.getCandidateEstimate(performance.now()), null);
});

test('an event is animated as an estimate only until it is confirmed', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.triggerEvent({
    id: 'real-3', latitude: 16, longitude: -99, depth: 10, magnitude: 4.1, status: 'PRELIMINARY', isAlert: false,
  });
  const estimations = () => engine.getEstimations(engine.state.activeEvents, performance.now());
  assert.equal(estimations().length, 1);
  engine.confirmCurrentEvent({ id: 'real-3', status: 'CONFIRMED' });
  assert.deepEqual(estimations(), []);
});

test('the estimate flashes once per second', () => {
  const alpha = (ms) => SeismicMonitorEngine.estimationAlpha(ms);
  assert.equal(alpha(0), 1);
  assert.ok(alpha(800) < 0.2);
  assert.equal(alpha(5000), 1);
});

test('a motion pulses once, and again only when some station records a higher intensity', (t) => {
  const engine = createEngine();
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const sounds = [];
  engine.audioManager.playStationIntensityPulseSound = (_tier, intensity) => sounds.push(intensity);
  const station = (code, lat) => ({ code, fullCode: `IG.${code}`, network: 'IG', lat, lon: -99.6, staLtaRatio: 8, triggered: true });
  const [a, b, c, remote] = [station('A', 16.8), station('B', 17.5), station('C', 18.2), station('R', 27)];
  // El servidor ubicó un posible sismo entre A, B y C: su movimiento no es el ruido de una estación sola
  engine.setCandidateEstimate({ lat: 17.5, lon: -99.6, elapsedMs: 30_000 });
  const shake = (st, intensity) => {
    const before = engine.stationPulses.length;
    engine.checkAndTriggerStationIntensityPulse(st, intensity, 5);
    return engine.stationPulses.length - before;
  };

  assert.equal(shake(a, 1), 1);
  assert.deepEqual([engine.stationPulses[0].lat, engine.stationPulses[0].lon], [16.8, -99.6]);
  assert.equal(engine.stationPulses[0].color, '#007aff');
  assert.equal(shake(a, 1), 0);
  assert.equal(shake(b, 1), 0);
  now += 5000;
  assert.equal(shake(c, 2), 1);
  assert.equal(engine.stationPulses[1].color, '#00d4ba');
  assert.equal(shake(a, 2), 0);
  assert.equal(shake(b, 1), 0);

  // La intensidad sube de golpe: un solo pulso más, con la mayor, al terminar el anterior
  assert.equal(shake(b, 3), 0);
  assert.equal(shake(b, 4), 0);
  now += 1500;
  engine.firePendingPulses(now);
  assert.equal(engine.stationPulses.at(-1).color, '#f97316');
  assert.deepEqual(sounds, [1, 2, 4]);

  // El sismo que se declara es ese mismo movimiento; otro a mil kilómetros es distinto
  engine.triggerEvent({ id: 'real-4', latitude: 16.8, longitude: -99.6, depth: 10, magnitude: 4.1, status: 'PRELIMINARY', isAlert: false });
  assert.equal(shake(a, 4), 0);
  assert.equal(shake(remote, 1), 0, 'a mil kilómetros, sin nada que la respalde, es el ruido de esa estación');
  const distant = station('D', 22.5);
  engine.state.activeEvent.pRadiusKm = 700; // la onda del sismo ya llegó a esta estación: es el mismo movimiento
  assert.equal(shake(distant, 2), 0);
  engine.clearActiveEvent();

  // Una estación que no deja de vibrar no repite el pulso; tras un minuto en calma, sí es otro movimiento
  for (let i = 0; i < 10; i++) {
    now += 30_000;
    engine.setCandidateEstimate({ lat: 16.8, lon: -99.6, elapsedMs: 10_000 });
    assert.equal(shake(a, 1), 0);
  }
  now += 61_000;
  engine.setCandidateEstimate({ lat: 16.8, lon: -99.6, elapsedMs: 10_000 });
  assert.equal(shake(a, 1), 1);
});

test('a confirmed earthquake colors only the area where it is felt, not whole states', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const at = (lat, lon) => SeismicMonitorEngine.shakeIntensityAt(engine.computeShakeMap(), lat, lon);
  engine.triggerEvent({ id: 'real-5', latitude: 16.5, longitude: -94.5, depth: 30, magnitude: 7.5, maxIntensity: 8, status: 'PRELIMINARY', isAlert: false });
  assert.equal(engine.computeShakeMap(), null, 'mientras se calcula no se colorea');

  engine.confirmCurrentEvent({ id: 'real-5', status: 'CONFIRMED' });
  const epicenter = at(16.5, -94.5);
  assert.equal(epicenter, 8, 'en el epicentro, la intensidad máxima estimada');
  assert.ok(at(18.5, -94.5) < epicenter && at(18.5, -94.5) >= 2, 'a 220 km se siente menos');
  assert.ok(at(21.5, -94.5) < at(18.5, -94.5), 'y menos conforme se aleja');
  assert.equal(at(30, -115), 0, 'lejos no se colorea');

  // Se colorea con hexágonos regulares de una malla fija, cada uno con la intensidad de su centro
  const hexMap = engine.buildShakeHexes(engine.computeShakeMap());
  assert.ok(hexMap.hexes.length > 100);
  assert.ok(Math.abs(hexMap.radiusDeg * 111.32 - 15) < 0.01, 'radio de 15 km');
  const dy = 1.5 * hexMap.radiusDeg;
  for (const hex of hexMap.hexes.slice(0, 50)) {
    assert.ok(Math.abs(hex.lat / dy - Math.round(hex.lat / dy)) < 1e-6, 'filas fijas');
    assert.equal(hex.level, at(hex.lat, hex.lon));
    assert.ok(hex.level >= 2);
  }
  const nearest = hexMap.hexes.reduce((best, hex) => (Math.hypot(hex.lat - 16.5, hex.lon + 94.5) < Math.hypot(best.lat - 16.5, best.lon + 94.5) ? hex : best));
  assert.equal(nearest.level, 8, 'el hexágono del epicentro lleva la intensidad máxima');

  // Un sismo pequeño solo colorea los alrededores del epicentro, no todo el estado
  engine.clearActiveEvent();
  engine.triggerEvent({ id: 'real-6', latitude: 17.0, longitude: -100.0, depth: 15, magnitude: 4.2, maxIntensity: 4, status: 'CONFIRMED', isAlert: false });
  assert.ok(at(17.0, -100.0) >= 3);
  assert.equal(at(17.0, -101.5), 0, 'a 160 km, en el mismo estado, ya no se colorea');

  // Lo que registra una estación se ve a su alrededor y se desvanece con la distancia
  engine.state.activeEvent.recordedStations.FAR = { code: 'FAR', lat: 19.4, lon: -99.1, int: 5 };
  assert.equal(at(19.4, -99.1), 5);
  assert.ok(at(19.4, -98.7) < 5 && at(19.4, -98.7) >= 3, 'a 40 km de la estación, menos');
  assert.equal(at(19.4, -97.9), 0, 'a 125 km de la estación ya no se colorea');

  engine.clearActiveEvent();
  assert.equal(engine.computeShakeMap(), null);
});

test('the shake map uses the same attenuation as the stations: the 2017 M 8.2 was II in Mérida and moderate in Mexico City', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.triggerEvent({ id: 'real-7', latitude: 15.022, longitude: -93.899, depth: 47.4, magnitude: 8.2, maxIntensity: 7, status: 'CONFIRMED', isAlert: false });
  const map = engine.computeShakeMap();
  const at = (lat, lon) => SeismicMonitorEngine.shakeIntensityAt(map, lat, lon);
  assert.equal(at(20.948, -89.640), 2, 'Mérida, como su estación');
  // El suelo del Valle de México amplifica las ondas lentas de un sismo lejano: se sintió moderado
  assert.ok(at(19.43, -99.13) >= 4 && at(19.43, -99.13) <= 5, `CDMX ${at(19.43, -99.13)}`);
  assert.ok(at(19.29, -99.66) <= 3, 'Toluca, fuera del valle, mucho menos');
  engine.clearActiveEvent();

  // Un sismo moderado lejano: fuera del valle ya no se colorea, pero el valle sí lo siente
  engine.triggerEvent({ id: 'real-8', latitude: 17.0, longitude: -100.0, depth: 20, magnitude: 6.0, maxIntensity: 5, status: 'CONFIRMED', isAlert: false });
  const far = engine.computeShakeMap();
  assert.equal(SeismicMonitorEngine.shakeIntensityAt(far, 19.29, -99.66), 0, 'Toluca no lo siente');
  assert.ok(SeismicMonitorEngine.shakeIntensityAt(far, 19.43, -99.13) >= 2, 'la CDMX sí');
  engine.clearActiveEvent();
});

test('real preliminary events cannot self-confirm, drift, or be archived as confirmed', (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  engine.triggerEvent({
    id: 'real-1', latitude: 16, longitude: -99, depth: 2,
    magnitude: 4.1, status: 'PRELIMINARY', isAlert: false,
  });
  const event = engine.state.activeEvent;
  assert.equal(event.lat, 16);
  assert.equal(event.lon, -99);
  assert.equal(event.mag, 4.1);
  assert.equal(event.depth, 2);
  t.mock.timers.tick(10000);
  assert.equal(event.status, 'PRELIMINARY');
  assert.equal(event.confirmed, false);
  engine.confirmCurrentEvent({ id: event.id });
  assert.equal(event.confirmed, false);
  event.startTime = performance.now() - 10000;
  engine.updateSimulation(0.1);
  assert.equal(event.status, 'PRELIMINARY');
  assert.equal(event.confirmed, false);
  assert.equal(event.lat, 16);
  assert.equal(event.lon, -99);
  assert.equal(event.mag, 4.1);
  engine.setLastSavedEvent({ id: event.id, status: 'PRELIMINARY' });
  engine.clearActiveEvent(event.id);
  assert.equal(engine.state.lastSavedEvent, null);
});

test('explicit simulations retain their automatic confirmation', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  engine.triggerEvent({
    id: 'simulation-1', latitude: 16, longitude: -99, depth: 10,
    magnitude: 4.1, status: 'PRELIMINARY', isAlert: false, isSimulation: true,
  });
  const event = engine.state.activeEvent;
  assert.equal(event.simulated, true);
  event.startTime = performance.now() - 3000;
  engine.updateSimulation(0.1);
  assert.equal(event.status, 'IN_PROGRESS');
  t.mock.timers.tick(8000);
  assert.equal(event.status, 'CONFIRMED');
  event.startTime = performance.now() - 9000;
  engine.updateSimulation(0.1);
  assert.equal(event.status, 'CONFIRMED');
});

test('an explicit confirmation stays confirmed and cannot affect a different event', (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.triggerEvent({
    id: 'real-2', latitude: 16, longitude: -99, depth: 10,
    magnitude: 4.1, status: 'PRELIMINARY', isAlert: false,
  });
  const event = engine.state.activeEvent;
  engine.updateEventEstimation({ id: 'different', latitude: 0 });
  assert.equal(event.lat, 16);
  engine.confirmCurrentEvent({ id: 'different', status: 'CONFIRMED' });
  assert.equal(event.id, 'real-2');
  assert.equal(event.confirmed, false);
  engine.confirmCurrentEvent({ id: 'real-2', status: 'CONFIRMED' });
  event.startTime = performance.now() - 10000;
  engine.updateSimulation(0.1);
  assert.equal(event.status, 'CONFIRMED');
  assert.equal(event.confirmed, true);
  assert.equal(event.serverConfirmed, true);
  assert.equal(event.lat, 16);
  assert.equal(event.lon, -99);
});

test('meow plays once per confirmed moderate earthquake and meow2 once per strong one', () => {
  const engine = createEngine();
  const sounds = [];
  engine.audioManager.playMeowOnce = () => sounds.push('meow');
  engine.audioManager.playStrongMeow = () => sounds.push('meow2');
  const soundsFor = (event) => {
    sounds.length = 0;
    engine.checkAndPlayModerateMeow(event);
    engine.checkAndPlayModerateMeow(event);
    return sounds.join();
  };
  const confirmed = { status: 'CONFIRMED' };
  assert.equal(soundsFor({ ...confirmed, id: 'light', mag: 4.9, maxIntensity: 3 }), '');
  assert.equal(soundsFor({ ...confirmed, id: 'moderate-intensity', mag: 4.3, maxIntensity: 4 }), 'meow');
  assert.equal(soundsFor({ ...confirmed, id: 'moderate-magnitude', mag: 5, maxIntensity: 2 }), 'meow');
  // Fuerte desde el principio (la tarjeta dice "Sismo fuerte"): directo meow2
  assert.equal(soundsFor({ ...confirmed, id: 'great', mag: 8.2, maxIntensity: 10 }), 'meow2');
  assert.equal(soundsFor({ ...confirmed, id: 'server-payload', magnitude: 7.4, maxIntensity: 7 }), 'meow2');
  // Mientras se calcula el epicentro no suena, aunque parezca fuerte; suena al confirmarse
  assert.equal(soundsFor({ id: 'pending', status: 'PRELIMINARY', mag: 6.1, maxIntensity: 6 }), '');
  assert.equal(soundsFor({ id: 'pending', status: 'CONFIRMED', mag: 6.1, maxIntensity: 6 }), 'meow2');

  // Moderado que pasa a fuerte: primero meow y, al cambiar, meow2 (que corta a meow si aún suena); ya no se repiten
  const growing = { ...confirmed, id: 'growing', mag: 6.0, maxIntensity: 5 };
  assert.equal(soundsFor(growing), 'meow');
  assert.equal(soundsFor({ ...growing, maxIntensity: 6 }), 'meow2');
  assert.equal(soundsFor({ ...growing, mag: 6.6, maxIntensity: 7 }), '');
});

/** Contexto de canvas que anota cada número que se dibuja con el color de la insignia sobre la que va */
function recordingContext() {
  const log = [];
  const ctx = new Proxy({}, {
    get(target, name) {
      if (name === 'fill') return () => log.push({ fill: target.fillStyle });
      if (name === 'fillText') return (text) => log.push({ text, bg: [...log].reverse().find((entry) => entry.fill)?.fill });
      return name in target ? target[name] : () => {};
    },
    set(target, name, value) {
      target[name] = value;
      return true;
    },
  });
  return { ctx, badges: () => log.filter((entry) => entry.text !== undefined).map(({ text, bg }) => `${text} ${bg}`) };
}

test('during an earthquake, stations of the felt zone without intensity show a gray 0 once the P wave reaches them', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.audioManager.playStationIntensityPulseSound = () => {};
  engine.zoom = 1;
  engine.geoToCanvas = (lon, lat) => ({ x: 500 + (lon + 99) * 100, y: 500 - (lat - 17) * 100 });
  engine.drawStationStatusRing = () => {};
  const live = { network: 'IG', packetCount: 50, status: 'OK', pga: 0.01, int: 0, triggered: false, staLtaRatio: 1 };
  engine.stations = [
    { ...live, code: 'FELT', lat: 17.05, lon: -99.05, int: 3, pga: 6 }, // a 7 km, ya sintió III
    { ...live, code: 'WEAK', lat: 17.1, lon: -99.0, int: 2, pga: 2 }, // a 11 km, II
    { ...live, code: 'NEAR', lat: 17.3, lon: -99 }, // a 33 km, dentro de la zona de un M 5 (~116 km) y sin intensidad
    { ...live, code: 'FAR', lat: 19.5, lon: -99 }, // a 278 km, fuera de la zona
  ];
  engine.triggerEvent({ id: 'cero', latitude: 17, longitude: -99, depth: 15, magnitude: 5.0, status: 'CONFIRMED', isAlert: false });
  const draw = () => {
    const recorder = recordingContext();
    engine.renderStations(recorder.ctx, 1000, 1000);
    return recorder.badges();
  };
  const gray = ZERO_INTENSITY_COLOR;

  // La onda P aún no llega a 33 km: ahí todavía no hay 0
  assert.deepEqual(draw(), ['III #059669', 'II #00d4ba']);

  // A los 10 s ya llegó: el 0 gris aparece; la estación fuera de la zona sigue sin número
  engine.state.activeEvent.startTime = performance.now() - 10_000;
  engine.updateSimulation(0.1);
  assert.deepEqual(draw(), ['III #059669', 'II #00d4ba', `0 ${gray}`]);

  // En Shindo, Mercalli I y II también son 0 y van en gris
  const { getItem } = globalThis.localStorage;
  globalThis.localStorage.getItem = (key) => (key === 'sismosmex_intensity_scale' ? 'shindo' : null);
  try {
    assert.deepEqual(draw(), ['1 #059669', `0 ${gray}`, `0 ${gray}`]);
  } finally {
    globalThis.localStorage.getItem = getItem;
  }

  // Si llega otro sismo lejos, las estaciones se siguen midiendo con el que tienen más cerca
  engine.triggerEvent({ id: 'lejos', latitude: 32, longitude: -115.5, depth: 10, magnitude: 4.5, status: 'CONFIRMED', isAlert: false });
  assert.equal(engine.state.activeEvent.id, 'lejos');
  assert.deepEqual(draw(), ['III #059669', 'II #00d4ba', `0 ${gray}`]);

  // Sin sismo en curso no hay ceros
  engine.clearActiveEvent();
  assert.ok(!draw().some((badge) => badge.startsWith('0 ')));
});

test('when the stations record more than estimated, the quake card and meow follow them', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const sounds = [];
  engine.audioManager.playMeowOnce = () => sounds.push('meow');
  engine.audioManager.playStrongMeow = () => sounds.push('meow2');
  engine.audioManager.playStationIntensityPulseSound = () => {};
  // M 7.1 preliminar: por su magnitud la tarjeta estimaría VII, pero una estación a 4 km ya registra VIII
  engine.stations = [{ code: 'EPI', network: 'IG', lat: 17.03, lon: -99.02, pga: 150, int: 8, triggered: true, staLtaRatio: 30, packetCount: 50, status: 'OK', lastPacketTime: new Date().toISOString() }];
  engine.triggerEvent({ id: 'fuerte', latitude: 17, longitude: -99, depth: 15, magnitude: 7.1, status: 'PRELIMINARY', isAlert: false });
  const event = engine.state.activeEvent;
  assert.equal(eventMaxIntensity(event), 7, 'antes de que llegue la onda, la estimada');
  event.startTime = performance.now() - 20_000;
  engine.updateSimulation(0.1);
  assert.equal(event.observedMaxInt, 8);
  assert.equal(eventMaxIntensity(event), 8);
  assert.match(quakeCardHtml(event), /quake-intensity-num">VIII</);

  // Al confirmarse suena como lo que dice la tarjeta: fuerte
  engine.confirmCurrentEvent({ id: 'fuerte', status: 'CONFIRMED', latitude: 17, longitude: -99, depth: 15, magnitude: 7.1 });
  assert.deepEqual(sounds, ['meow2']);
});

test('the noise of a far station does not raise the intensity of a small earthquake nor play meow', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const sounds = [];
  engine.audioManager.playMeowOnce = () => sounds.push('meow');
  engine.audioManager.playStrongMeow = () => sounds.push('meow2');
  engine.audioManager.playStationIntensityPulseSound = () => {};
  const live = { packetCount: 50, status: 'OK', lastPacketTime: new Date().toISOString(), triggered: true, staLtaRatio: 8 };
  // M 4.1 en la costa de Chiapas: la estación cercana siente intensidad II
  const near = { ...live, code: 'NEAR', network: 'MX', lat: 15.0, lon: -92.6, pga: 2.5, int: 2, shaking: true };
  // Honduras, a ~585 km, marca con su propio ruido una intensidad V
  const honduras = { ...live, code: 'HON', network: 'HN', lat: 14.1, lon: -87.2, pga: 45, int: 5, shaking: true };
  engine.stations = [near, honduras];
  engine.triggerEvent({ id: 'chiapas', latitude: 14.9, longitude: -92.5, depth: 40, magnitude: 4.1, maxIntensity: 2, status: 'CONFIRMED', isAlert: false });
  const event = engine.state.activeEvent;
  // Ya pasaron 200 s: las ondas llegaron a las dos estaciones
  event.startTime = performance.now() - 200_000;
  engine.updateSimulation(0.1);

  assert.equal(engine.state.realtimeMaxInt, 2);
  assert.deepEqual(engine.state.topRegions.map((r) => r.int), [2]);
  assert.deepEqual(sounds, []);
  // Ni con una intensidad inflada (de un servidor anterior): un M 4.1 no llega a moderado
  engine.checkAndPlayModerateMeow(event, 5);
  assert.deepEqual(sounds, []);
  assert.equal(engine.eventCappedIntensity(honduras, honduras.int), 1, 'its badge shows at most I');
});

test('simultaneous quakes all move their waves, each one has its card and each one ends on its own time', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.state.topRegions = [];
  const quake = (id, latitude, longitude, magnitude) => ({ id, latitude, longitude, depth: 15, magnitude, status: 'CONFIRMED', isAlert: false });
  engine.triggerEvent(quake('oaxaca', 16.0, -98.0, 5.0));
  const first = engine.state.activeEvent;
  first.startTime = performance.now() - 30_000;
  engine.triggerEvent(quake('baja', 32.0, -115.5, 4.5));
  engine.triggerEvent(quake('jalisco', 19.0, -104.5, 4.8));
  assert.deepEqual(engine.state.activeEvents.map((ev) => ev.id), ['oaxaca', 'baja', 'jalisco']);

  // Las ondas del primero siguen avanzando aunque ya no sea el más reciente
  engine.updateSimulation(0.1);
  const radius = first.pRadiusKm;
  assert.ok(Math.abs(radius - frontRadiusKm(30, 15, 'P')) < 2, `P a 30 s: ${radius} km`);
  first.startTime -= 10_000;
  engine.updateSimulation(0.1);
  assert.ok(first.pRadiusKm >= radius + 60, `P a 40 s: ${first.pRadiusKm} km`);

  // Cada uno lleva su tarjeta en Actividad
  const snapshot = SeismicMonitorEngine.prototype.getStateSnapshot.call(engine);
  assert.deepEqual(snapshot.activeEvents.map((ev) => ev.id), ['oaxaca', 'baja', 'jalisco']);

  // Una estación de Oaxaca se mide con el sismo que la sacude, no con el más reciente (en Jalisco)
  assert.equal(engine.eventCappedIntensity({ lat: 16.05, lon: -98.0 }, 4), 4);

  // El primero concluye a su tiempo sin llevarse a los demás
  first.startTime = performance.now() - 301_000;
  engine.updateSimulation(0.1);
  assert.deepEqual(engine.state.activeEvents.map((ev) => ev.id), ['baja', 'jalisco']);
  assert.equal(engine.state.activeEvent.id, 'jalisco');

  // Se siguen hasta tres a la vez: el cuarto manda al historial al más antiguo
  engine.triggerEvent(quake('chiapas', 15.0, -93.0, 4.6));
  engine.triggerEvent(quake('guerrero', 17.0, -100.0, 4.4));
  assert.deepEqual(engine.state.activeEvents.map((ev) => ev.id), ['jalisco', 'chiapas', 'guerrero']);
});

test('tsunami coasts stay lit twice as long as the epicenter X, then blink off', () => {
  assert.deepEqual(TSUNAMI_BLINK, { visibleMs: 1200, hiddenMs: 400 });
  for (const ms of [0, 600, 1199, 1600, 2799]) assert.equal(isTsunamiBlinkVisible(ms), true, `${ms} ms encendidas`);
  for (const ms of [1200, 1599, 2800, 3199]) assert.equal(isTsunamiBlinkVisible(ms), false, `${ms} ms apagadas`);
});

test('the SSN information plays info_origen once, when it replaces the preliminary report', (t) => {
  t.mock.method(console, 'log', () => {});
  const manager = Object.create(SeedLinkUIManager.prototype);
  manager.earthquakes = [];
  manager.engine = createEngine();
  manager.renderEarthquakeHistory = () => {};
  let ssnSounds = 0;
  manager.engine.audioManager.playSsnUpdate = () => ssnSounds++;
  const origin = Date.now() - 400_000; // ya terminó de propagarse: solo se actualiza el historial
  const preliminary = { id: 'eq-1', latitude: 16.2, longitude: -98.4, depth: 20, magnitude: 4.6, timeEpoch: origin, status: 'CONFIRMED', reportNumber: 2 };
  manager.handleEarthquakeDetected(preliminary);
  manager.handleEarthquakeDetected({ ...preliminary, reportNumber: 3, confirmationBasis: 'NETWORK', isLocked: true });
  assert.equal(ssnSounds, 0, 'los reportes del propio monitor no la hacen sonar');

  const ssn = { ...preliminary, magnitude: 4.8, magnitudeType: 'M (SSN)', confirmationBasis: 'SSN', isLocked: true };
  manager.handleEarthquakeDetected(ssn);
  assert.equal(ssnSounds, 1, 'el SSN ajustó el reporte preliminar');
  manager.handleEarthquakeDetected(ssn);
  assert.equal(ssnSounds, 1, 'el mismo reporte final no vuelve a sonar');

  // Un sismo que llega ya con los datos del SSN no actualiza nada
  manager.handleEarthquakeDetected({ ...ssn, id: 'eq-2', latitude: 20.5, longitude: -105.2, timeEpoch: origin - 3_600_000 });
  assert.equal(ssnSounds, 1);
});

test('the estimation sound plays only when the epicenter is recalculated', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  let sounds = 0;
  engine.audioManager.playEstimationUpdate = () => sounds++;
  engine.audioManager.narrateBulletin = () => {};
  const base = { id: 'real-6', latitude: 16.5, longitude: -98.2, depth: 20, magnitude: 5.1, reportNumber: 1, status: 'PRELIMINARY' };
  const soundsAfter = (action) => {
    sounds = 0;
    action();
    return sounds;
  };
  const update = (changes) => soundsAfter(() => engine.updateEventEstimation({ ...base, ...changes }));

  assert.equal(soundsAfter(() => engine.triggerEvent({ ...base, isAlert: false })), 0);
  assert.equal(update({}), 0);
  assert.equal(update({ magnitude: 5.6 }), 0);
  assert.equal(update({ depth: 45 }), 0);
  assert.equal(update({ reportNumber: 2 }), 0);
  assert.equal(update({ latitude: 16.503 }), 0);
  assert.equal(update({ latitude: 16.62, longitude: -98.31 }), 1);
  assert.equal(update({ latitude: 16.62, longitude: -98.31 }), 0);

  const confirmed = { ...base, latitude: 16.62, longitude: -98.31, status: 'CONFIRMED' };
  assert.equal(soundsAfter(() => engine.confirmCurrentEvent(confirmed)), 0);
  assert.equal(soundsAfter(() => engine.confirmCurrentEvent({ ...confirmed, latitude: 16.8 })), 1);
});

test('the Swarm viewer marks the P and S waves of active quakes and forgets a cancelled one', () => {
  const manager = Object.create(SeedLinkUIManager.prototype);
  const engine = createEngine();
  manager.engine = engine;
  manager.activeStation = { code: 'CAIG', network: 'IG', lat: 17.048, lon: -100.267 };
  assert.deepEqual(manager.swarmPhases(), []);

  const originMs = 1_800_000_000_000;
  const quake = { id: 'eq-1', lat: 16.2, lon: -98.1, depth: 18, startTimeEpoch: originMs };
  engine.state.activeEvents = [quake];
  const [[estimated]] = manager.swarmPhases();
  assert.equal(estimated.detected, false);
  assert.ok(estimated.timeMs > originMs);

  const tP = originMs + 39_000;
  manager.keepStationArrivals({ id: 'eq-1', timeEpoch: originMs - 500, stations: [{ station: 'CAIG', network: 'IG', tP }] });
  const [[detected]] = manager.swarmPhases();
  assert.deepEqual(detected, { name: 'P', timeMs: tP, detected: true });

  engine.state.activeEvents = [];
  manager.keepStationArrivals({ id: 'eq-1', timeEpoch: originMs, stations: [] });
  assert.deepEqual(manager.swarmPhases(), []);
});

test('a lone noisy station neither pulses nor sounds; the stations of a located possible quake do', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const manager = Object.create(SeedLinkUIManager.prototype);
  const engine = createEngine();
  manager.engine = engine;
  const sounds = [];
  engine.audioManager.playStationIntensityPulseSound = (_tier, intensity) => sounds.push(intensity);
  // Una estación urbana con trenes de vibración: dispara su STA/LTA, pero ninguna otra la acompaña
  const lolo = { code: 'LOLO', fullCode: 'SV.LOLO', network: 'SV', lat: 13.69, lon: -89.2, staLtaRatio: 60, triggered: true };
  for (let i = 0; i < 5; i++) {
    engine.checkAndTriggerStationIntensityPulse(lolo, 2, 2.9);
    engine.firePendingPulses(now += 30_000);
  }
  assert.equal(engine.stationPulses.length, 0, 'sin pulso');
  assert.deepEqual(sounds, [], 'y sin sonido');

  // Varias estaciones ruidosas de la ciudad coinciden y el servidor no las puede ubicar: tampoco
  const candidate = { stationCount: 3, stations: ['SV.INTP', 'SV.LOLO', 'SV.SJTE'], firstTriggerTime: new Date().toISOString() };
  manager.handleWsMessage({ type: 'seismic_candidate', candidate, serverTime: Date.now() });
  engine.checkAndTriggerStationIntensityPulse(lolo, 2, 2.9);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(sounds, []);

  // El servidor ya ubicó el posible sismo y su onda alcanzó la estación: entonces sí
  const estimate = { latitude: 13.7, longitude: -89.25, originTime: new Date(Date.now() - 5000).toISOString() };
  manager.handleWsMessage({ type: 'seismic_candidate', candidate: { ...candidate, estimate }, serverTime: Date.now() });
  engine.checkAndTriggerStationIntensityPulse(lolo, 2, 2.9);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(sounds, [2]);
  // El posible sismo se retira: vuelve a ser una estación sola
  manager.handleWsMessage({ type: 'seismic_candidate', candidate: null, serverTime: Date.now() });
  engine.checkAndTriggerStationIntensityPulse(lolo, 4, 9);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(sounds, [2]);
});

test('without a quake, a station that only vibrates with its usual noise looks at rest and has no ring', () => {
  const engine = createEngine();
  const resting = engine.getStationColor({ code: 'QUIETA', network: 'IG', lat: 18, lon: -99, pga: 0.001, int: 0 });
  // El acelerómetro de QCIX vibra a 2 gal todo el tiempo; el servidor dice que no es una sacudida
  const noisy = { code: 'QCIX', network: 'GI', lat: 14.8, lon: -91.5, pga: 2.1, int: 0, shaking: false, staLtaRatio: 1.2, triggered: false };
  assert.equal(engine.getStationColor(noisy), resting, 'su ruido no la pinta');
  const shaken = engine.getStationColor({ ...noisy, shaking: true });
  assert.notEqual(shaken, resting, 'una sacudida real sí');
  assert.equal(engine.getStationColor({ ...noisy, shaking: undefined }), shaken, 'sin el dato del servidor, como antes');

  const strokes = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, arc() {}, stroke() { strokes.push(1); }, strokeStyle: '', lineWidth: 0 };
  engine.drawStationStatusRing(ctx, 0, 0, noisy, 4, 0);
  assert.equal(strokes.length, 0, 'ni anillo');
  engine.drawStationStatusRing(ctx, 0, 0, { ...noisy, shaking: true, triggered: true, staLtaRatio: 9 }, 4, 0);
  assert.equal(strokes.length, 1, 'con una sacudida real, anillo');

  engine.state.activeEvent = { id: 'real' };
  assert.equal(engine.getStationColor(noisy), shaken, 'durante un sismo se ve toda su aceleración');
});

test('with the SSN update the narrator reads its information once, also when the quake already left the map', (t) => {
  t.mock.method(console, 'log', () => {});
  const manager = Object.create(SeedLinkUIManager.prototype);
  manager.earthquakes = [];
  manager.engine = createEngine();
  manager.renderEarthquakeHistory = () => {};
  const read = [];
  manager.engine.audioManager.playSsnUpdate = () => {};
  manager.engine.audioManager.narrateSsnBulletin = (event) => read.push(event);
  const origin = Date.now() - 400_000; // ya terminó de propagarse
  const own = {
    id: 'eq-1', latitude: 16.2, longitude: -98.4, depth: 20, magnitude: 4.6, timeEpoch: origin, maxIntensity: 4,
    status: 'CONFIRMED', confirmationBasis: 'NETWORK', isLocked: true, reportNumber: 3, location: 'Cerca de Pinotepa Nacional, Oax',
  };
  manager.handleEarthquakeDetected(own);
  assert.equal(read.length, 0, 'el reporte del propio monitor no se lee como del SSN');

  const ssn = { ...own, latitude: 16.25, longitude: -98.31, depth: 16, magnitude: 4.8, magnitudeType: 'M (SSN)', confirmationBasis: 'SSN', location: '12 km al Sur de Pinotepa Nacional, Oax' };
  manager.handleEarthquakeDetected(ssn);
  manager.handleEarthquakeDetected(ssn);
  assert.equal(read.length, 1, 'se lee una sola vez');
  // La intensidad es la de la tabla para M 4.8 a 16 km de profundidad
  assert.deepEqual([read[0].magnitude, read[0].depth, read[0].region.name, read[0].intensity], [4.8, 16, 'Oaxaca', 5], 'con los datos del SSN');

  // De un sismo de hace horas ya no
  const old = { ...own, id: 'eq-old', timeEpoch: Date.now() - 3 * 3600_000 };
  manager.handleEarthquakeDetected(old);
  manager.handleEarthquakeDetected({ ...old, confirmationBasis: 'SSN' });
  assert.equal(read.length, 1);
});

test('if the quake is still on the map, the SSN information is its final bulletin and nothing is read twice', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said = [];
  const run = (reports) => {
    const manager = Object.create(SeedLinkUIManager.prototype);
    manager.earthquakes = [];
    manager.engine = createEngine();
    manager.engine.focusOnCoordinates = () => {};
    manager.renderEarthquakeHistory = () => {};
    Object.assign(manager.engine.audioManager, {
      playSsnUpdate: () => {},
      narrateBulletin: (_event, kind) => said.push(kind),
      narrateSsnBulletin: () => said.push('ssn'),
    });
    for (const report of reports) {
      manager.handleEarthquakeDetected(report);
      t.mock.timers.tick(5000);
    }
    return said.splice(0);
  };
  const quake = { id: 'eq-9', latitude: 16.5, longitude: -98.6, depth: 20, magnitude: 5.0, timeEpoch: Date.now() - 20_000, status: 'PRELIMINARY', reportNumber: 1 };
  const confirmed = { ...quake, status: 'CONFIRMED', confirmationBasis: 'NETWORK', isLocked: true, reportNumber: 2 };
  const ssn = { ...confirmed, latitude: 16.42, longitude: -98.5, magnitude: 5.2, confirmationBasis: 'SSN' };
  assert.deepEqual(run([quake, confirmed, ssn]), ['final', 'ssn'], 'el reporte final del monitor y después la información del SSN');
  assert.deepEqual(run([quake, ssn]), ['ssn'], 'si el SSN llega antes que la confirmación propia, solo se lee la del SSN');
});
