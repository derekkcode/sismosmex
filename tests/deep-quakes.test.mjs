import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.document = { documentElement: {}, getElementById: () => null, querySelectorAll: () => [] };
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const asModuleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8')).replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(asModuleUrl(engineSource));
const { frontRadiusKm, sWaveAscent } = await import(`${scriptsUrl}quake-scenario.js`);
const { isIntensityUnknown, magnitudeColor } = await import(`${scriptsUrl}quake-colors.js`);
const { quakeCardHtml } = await import(`${scriptsUrl}quake-panel.js`);
const { SeismicNarratorClient } = await import(`${scriptsUrl}narrator-client.js`);

const DEEP = { id: 'real-hondo', latitude: 15.2, longitude: -92.4, depth: 200, magnitude: 6.3, status: 'CONFIRMED' };

function createEngine() {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  engine.state = {
    activeEvents: [], activeEvent: null, lastSavedEvent: null, simTime: 0,
    alertBoxes: [], highestIntensity: 0, realtimeMaxInt: 0, realtimeMaxPga: 0, topRegions: [],
  };
  engine.zoom = 1;
  engine.stations = [];
  engine.stationPulses = [];
  engine.resetStationMotions();
  engine.bulletins = [];
  engine.audioManager = new Proxy({}, { get: (_t, name) => (name === 'narrateBulletin' ? (ev, kind) => engine.bulletins.push([kind, ev]) : () => {}) });
  engine.onStateChange = () => {};
  engine.getStateSnapshot = () => engine.state;
  engine.resolveMexicanLocation = () => 'Lugar de prueba';
  engine.epicenterRegion = () => ({ name: 'Chiapas', offshore: false });
  engine.updateAlertSectorization = () => {};
  engine.updateStationColors = () => {};
  engine.smoothFlyTo = () => {};
  engine.geoToCanvas = (lon, lat) => ({ x: 500 + (lon + 92.4) * 100, y: 400 - (lat - 15.2) * 100 });
  return engine;
}

/** Lienzo que anota los círculos que se trazan */
function fakeCanvas() {
  const arcs = [];
  let last = null;
  return new Proxy({ arcs }, {
    get: (target, name) => {
      if (name in target) return target[name];
      if (name === 'arc') return (_x, _y, radius, start, end) => { last = { radius, sweep: end - start }; };
      if (name === 'stroke') return () => { if (last) arcs.push({ ...last, color: target.strokeStyle }); last = null; };
      return () => {};
    },
    set: (target, name, value) => { target[name] = value; return true; },
  });
}

test('en un sismo profundo primero sale la onda P; la S va subiendo y sale varios segundos después', () => {
  assert.equal(sWaveAscent(10, 200), null, 'todavía no sale ninguna');
  assert.equal(frontRadiusKm(10, 200, 'P'), 0);

  const early = sWaveAscent(30, 200);
  const late = sWaveAscent(44, 200);
  assert.ok(early > 0 && early < late && late < 1, `${early} → ${late}`);
  assert.ok(frontRadiusKm(30, 200, 'P') > 50, 'la P ya se ve');
  assert.equal(frontRadiusKm(30, 200, 'S'), 0, 'la S todavía no');

  assert.equal(sWaveAscent(50, 200), null, 'ya salió: ahora se ve su círculo');
  assert.ok(frontRadiusKm(50, 200, 'S') > 0);
});

test('un sismo real usa su profundidad para dibujar las ondas, sin dejar fuera a ninguna estación', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  engine.triggerEvent(DEEP);
  const quake = engine.state.activeEvent;
  quake.startTime = performance.now() - 30_000;
  engine.updateSimulation(0.1);

  assert.ok(Math.abs(quake.pRadiusKm - frontRadiusKm(30, 200, 'P')) < 2, `P ${quake.pRadiusKm} km`);
  assert.equal(quake.sRadiusKm, 0);
  assert.ok(quake.sAscent > 0 && quake.sAscent < 1);
  // Las estaciones se siguen registrando con la distancia de antes, por si la profundidad está mal estimada
  assert.ok(Math.abs(quake.pReachKm - 180) < 2 && Math.abs(quake.sReachKm - 105) < 2);
});

test('mientras la S sube se llena un anillo en el epicentro; al salir, lo reemplaza su círculo', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const draw = (elapsedSec, depth = 200) => {
    const quake = { lat: 15.2, lon: -92.4, mag: 6.3, depth, simulated: true };
    engine.advanceWaveFronts(quake, elapsedSec);
    const ctx = fakeCanvas();
    engine.renderSeismicWaves(ctx, 1000, 800, quake);
    return { quake, partial: ctx.arcs.filter((arc) => arc.sweep < Math.PI * 2 - 1e-9), circles: ctx.arcs.filter((arc) => arc.sweep >= Math.PI * 2 - 1e-9) };
  };

  const rising = draw(35);
  assert.equal(rising.circles.length, 1, 'solo el círculo de la P');
  assert.equal(rising.partial.length, 3, 'orilla, contorno blanco y color');
  assert.ok(Math.abs(rising.partial[0].sweep - Math.PI * 2 * rising.quake.sAscent) < 1e-9, 'el arco es lo que lleva subido');
  assert.equal(rising.partial.at(-1).color, magnitudeColor(6.3), 'del color con el que saldrá la S');

  const out = draw(55);
  assert.equal(out.partial.length, 0);
  assert.equal(out.circles.length, 2, 'la P y la S');
  assert.ok(out.circles[0].radius > out.circles[1].radius, 'la P siempre va adelante');
  assert.equal(draw(20, 10).partial.length, 0, 'en uno superficial las dos ya salieron');
});

test('si la S va subiendo, las ondas se ven aunque el sismo no esté confirmado, y ya no regresan los círculos amarillos', (t) => {
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const now = performance.now();
  const quake = { lat: 15.2, lon: -92.4, mag: 6.3, depth: 200, simulated: true, confirmed: false, status: 'PRELIMINARY', startTime: now - 35_000 };
  assert.equal(SeismicMonitorEngine.isEstimating(quake, now), true);
  engine.advanceWaveFronts(quake, 35);
  assert.equal(SeismicMonitorEngine.isEstimating(quake, now), false);
  engine.advanceWaveFronts(quake, 55);
  assert.equal(SeismicMonitorEngine.isEstimating(quake, now), false, 'la S ya salió: sigue con sus ondas');

  const shallow = { ...quake, depth: 10, wavesShown: undefined };
  engine.advanceWaveFronts(shallow, 35);
  assert.equal(SeismicMonitorEngine.isEstimating(shallow, now), true, 'uno superficial sin confirmar sigue en cálculo');
});

test('la tarjeta de un sismo profundo dice que su intensidad es desconocida, hasta que se mide fuerte o llega el final', () => {
  const quake = { mag: 6.3, depth: 200, maxIntensity: 5, location: 'Lugar', confirmed: true, reportNumber: 1, timeEpoch: 0 };
  const card = quakeCardHtml(quake);
  assert.match(card, /is-unknown[^]*Por ser un sismo profundo[^]*Intensidad desconocida/);
  assert.match(card, /puede sentirse más fuerte en lugares lejos del epicentro/);
  assert.doesNotMatch(card, /quake-intensity-num/, 'no escribe un número que no se conoce');

  assert.equal(isIntensityUnknown({ ...quake, depth: 149 }), false);
  assert.match(quakeCardHtml({ ...quake, depth: 20 }), /quake-intensity-num/);
  assert.match(quakeCardHtml({ ...quake, observedMaxInt: 6 }), /quake-intensity-num/, 'una sacudida fuerte ya medida se muestra');
  assert.match(quakeCardHtml({ ...quake, isLocked: true }), /quake-intensity-num/);
  const strong = quakeCardHtml({ ...quake, mag: 7.6, maxIntensity: 8 });
  assert.match(strong, /is-unknown/);
  assert.match(strong, /Se espera movimiento fuerte\. Por ser profundo/, 'no pierde el aviso de movimiento fuerte');
});

test('el mapa de un sismo profundo solo se colorea con lo que midieron las estaciones', () => {
  const engine = createEngine();
  engine.state.activeEvents = [{ id: 'a', lat: 15.2, lon: -92.4, mag: 6.8, depth: 200, maxIntensity: 6, confirmed: true, recordedStations: {} }];
  assert.equal(engine.computeShakeMap(), null);
  engine.state.activeEvents[0].recordedStations.TPUX = { code: 'TPUX', lat: 14.9, lon: -92.3, int: 4 };
  assert.ok(SeismicMonitorEngine.shakeIntensityAt(engine.computeShakeMap(), 14.9, -92.3) >= 3.5);
  const before = engine.shakeMapSignature();
  engine.state.activeEvents[0].isLocked = true;
  assert.notEqual(engine.shakeMapSignature(), before, 'con el reporte final se vuelve a calcular');
});

test('el narrador dice que es profundo y no lee una intensidad que no se conoce', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = createEngine();
  engine.triggerEvent(DEEP);
  const quake = engine.state.activeEvent;
  t.mock.timers.tick(2000);
  assert.equal(engine.bulletins.length, 1);
  engine.narrateReportUpdate(quake, {});
  t.mock.timers.tick(2000);
  assert.equal(engine.bulletins.length, 1, 'sigue sin conocerse: no se lee otra vez');
  quake.observedMaxInt = 6;
  engine.narrateReportUpdate(quake, {});
  t.mock.timers.tick(2000);
  assert.equal(engine.bulletins.at(-1)[0], 'eew-update');

  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  for (const [kind, ev] of engine.bulletins) client.announceBulletin(ev, kind);
  assert.deepEqual(said, ['Sismo profundo en Chiapas. Intensidad máxima desconocida.', 'Intensidad máxima estimada: seis.']);
});
