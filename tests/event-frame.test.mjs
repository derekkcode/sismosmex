import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.document = { documentElement: {}, getElementById: () => null };
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(`data:text/javascript;base64,${Buffer.from(engineSource).toString('base64')}`);

function createEngine(events) {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  Object.assign(engine, { width: 1200, height: 800, zoom: 1, panX: 0, panY: 0, cameraAnim: null, activeMapRegion: 'mexico' });
  engine.state = { activeEvents: events };
  engine.autoZoom = { lastCheck: 0, lastRetarget: 0, lastCandidateAt: 0, targetCode: null, engaged: false, userPausedUntil: 0 };
  return engine;
}

test('al declararse un sismo la cámara ve toda la zona donde se siente: más lejos entre más grande', () => {
  const quake = (mag) => createEngine([{ id: 'q', lat: 16.5, lon: -98.5, mag, depth: 20 }]).eventFrame();
  const small = quake(4.5);
  const large = quake(7.5);
  const huge = quake(8.2);
  // Un sismo pequeño no acerca la cámara más que el tope, y siempre queda más lejos que la vista de la detección
  assert.equal(small.zoom, 2.6);
  assert.ok(large.zoom < small.zoom && huge.zoom < large.zoom, `${small.zoom} > ${large.zoom} > ${huge.zoom}`);
  assert.ok(huge.zoom >= 1, 'nunca más lejos que la vista general');
  assert.ok(Math.abs(large.lat - 16.5) < 0.01 && Math.abs(large.lon + 98.5) < 0.01, 'centrada en el epicentro');
  assert.equal(createEngine([]).eventFrame(), null);
});

test('la zona incluye los hexágonos ya coloreados, como el Valle de México', () => {
  const engine = createEngine([{ id: 'q', lat: 16.5, lon: -98.5, mag: 6, depth: 20 }]);
  const before = engine.eventFrame();
  engine.shakeHexes = { hexes: [{ lat: 19.4, lon: -99.1, level: 3 }] };
  const after = engine.eventFrame();
  assert.ok(after.lat > before.lat, 'el centro sube hacia el valle');
});

test('un reporte nuevo solo mueve la cámara si la zona se ve distinta', () => {
  const engine = createEngine([{ id: 'q', lat: 16.5, lon: -98.5, mag: 7.2, depth: 20 }]);
  const flights = [];
  engine.smoothFlyTo = (lat, lon, zoom) => flights.push(zoom);
  assert.equal(engine.frameActiveEvents(), true);
  engine.state.activeEvents[0].mag = 7.25; // casi igual
  engine.frameActiveEvents({ onlyIfChanged: true });
  assert.equal(flights.length, 1);
  engine.state.activeEvents[0].mag = 8.0; // la zona crece: se aleja
  engine.frameActiveEvents({ onlyIfChanged: true });
  assert.equal(flights.length, 2);
  assert.ok(flights[1] < flights[0]);
  // Sin sismo no hay nada que encuadrar
  assert.equal(createEngine([]).frameActiveEvents(), false);
});

test('antes del sismo la cámara no se mueve mientras la actividad siga en la parte central del mapa', () => {
  const engine = createEngine([]);
  engine.zoom = 3.4;
  engine.geoToCanvas = (lon, lat) => ({ x: 600 + (lon + 99) * 100, y: 400 - (lat - 17) * 100 });
  assert.equal(engine.isSteadyOn(17.2, -98.8, 3.4), true);
  assert.equal(engine.isSteadyOn(14.0, -92.0, 3.4), false, 'lejos del centro');
  assert.equal(engine.isSteadyOn(17.2, -98.8, 1.6), false, 'con otro zoom');
});
