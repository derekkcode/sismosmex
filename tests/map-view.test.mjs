// Mapa base: descarga de sus archivos, cuándo se vuelve a dibujar y que el mapa clásico se use igual que el de siempre
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const saved = new Map();
globalThis.document = { documentElement: {}, getElementById: () => null };
globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };
const images = [];
globalThis.Image = class { set src(path) { images.push(path); } };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const { getClassicMapEnabled, setClassicMapEnabled } = await import(`${scriptsUrl}display-settings.js`);
const { MapLayers } = await import(`${scriptsUrl}map-layers.js`);
const { ClassicMap } = await import(`${scriptsUrl}map-classic.js`);
const source = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8')).replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const readMap = async (name) => JSON.parse(await readFile(path.resolve('desing', 'map', name), 'utf8'));

function createEngine() {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  Object.assign(engine, { state: { activeEvents: [], lastSavedEvent: null }, maps: {}, width: 900, height: 700, zoom: 1, panX: 0, panY: 0, activeMapRegion: 'mexico', mapCacheDirty: false, mapMovedAt: 0 });
  return engine;
}

/** Contexto de dibujo que acepta cualquier orden */
const drawing = () => new Proxy({}, { get: (target, name) => target[name] ?? (() => {}), set: (target, name, value) => { target[name] = value; return true; } });

test('every map file is accepted and downloaded only once', async () => {
  const downloads = [];
  globalThis.fetch = async (path) => {
    downloads.push(path);
    return { ok: true, json: () => readMap(path.split('/').pop()) };
  };
  const engine = createEngine();
  for (let redraw = 0; redraw < 3; redraw++) {
    engine.loadMap('japan', '/desing/map/jp.json'); // una GeometryCollection
    engine.loadMap('boxes', '/desing/map/box.json');
    engine.loadWorldMap();
    await Promise.all([...engine.mapDownloads.values()]);
  }
  assert.equal(downloads.length, 3);
  assert.ok(engine.maps.japan.geometries.length > 40);
  assert.ok(engine.maps.boxes.features.length > 0 && engine.maps.world.features.length > 100);
  assert.equal(engine.mapCacheDirty, true);
});

test('a map that could not be downloaded is tried again', async () => {
  const engine = createEngine();
  globalThis.fetch = async () => { throw new Error('sin conexión'); };
  engine.loadMap('japan', '/desing/map/jp.json');
  await Promise.all([...engine.mapDownloads.values()]);
  assert.equal(engine.maps.japan, undefined);
  globalThis.fetch = async () => ({ ok: true, json: () => readMap('jp.json') });
  engine.loadMap('japan', '/desing/map/jp.json');
  await Promise.all([...engine.mapDownloads.values()]);
  assert.ok(engine.maps.japan);
});

test('panning reuses the drawn map; it is drawn again at rest, out of its margin or when it is stretched too much', () => {
  const engine = createEngine();
  const draw = () => { engine.mapCacheView = { ...engine.mapView(900, 700, 225, 175), pixelRatio: 1 }; };
  const needs = (now) => engine.needsMapRedraw(engine.mapView(900, 700), now);
  assert.equal(needs(0), true); // aún no hay imagen
  draw();
  assert.equal(needs(1000), false);

  engine.panX = 80;
  assert.equal(needs(2000), false); // en movimiento
  assert.equal(needs(2100), false);
  assert.equal(needs(2125), true); // quieto en otro lugar
  draw();
  assert.equal(needs(2200), false);

  engine.panX = 80 + 230; // la vista se sale de lo dibujado
  assert.equal(needs(3000), true);
  draw();
  engine.zoom = 1.4;
  assert.equal(needs(4000), false);
  engine.zoom = 1.6;
  assert.equal(needs(5000), true);
  draw();
  assert.equal(needs(6000), false);
  engine.mapCacheDirty = true; // cambió lo que muestra
  assert.equal(needs(6001), true);
});

test('the world sea relief is only downloaded when it is on screen', () => {
  const layers = new MapLayers();
  const engine = createEngine();
  engine.zoom = 1.3;
  const phone = [375, 538]; // vista inicial en un teléfono
  const drawSea = () => layers.drawSea(drawing(), engine.mapView(...phone, phone[0] / 4, phone[1] / 4), engine.mapView(...phone));
  drawSea();
  assert.deepEqual(images, []);
  engine.zoom = 0.3; // sismo internacional
  drawSea();
  drawSea();
  assert.deepEqual(images, ['/desing/map/sea-floor-world.webp']);
});

test('the shapes of the map are closed and it has the coasts used by the tsunami alerts', async () => {
  const layers = new MapLayers();
  layers.setGeography(await readMap('geography.json'));
  const { land, nearLand, lakes } = layers.objects;
  const key = (point) => point.map((value) => value.toFixed(4)).join();
  for (const { arcs } of [land, nearLand, lakes]) {
    for (const [ring] of arcs) {
      const ends = ring.map((arc) => { const line = layers.lines[arc >= 0 ? arc : ~arc]; const [a, b] = [line[0], line.at(-1)]; return arc >= 0 ? [a, b] : [b, a]; });
      ends.forEach(([, end], i) => assert.equal(key(end), key(ends[(i + 1) % ends.length][0])));
    }
  }
  const mexican = ['Baja California', 'Baja California Sur', 'Sonora', 'Sinaloa', 'Nayarit', 'Jalisco', 'Colima', 'Michoacán', 'Guerrero', 'Oaxaca', 'Chiapas', 'Veracruz', 'Yucatán'];
  for (const name of mexican) assert.ok(layers.coastOf({ country: 'MX', name }, 'pacific').length > 0, name);
  assert.equal(layers.coastOf({ country: 'MX', name: 'Puebla' }, 'pacific').length, 0);
  for (const country of ['GT', 'SV', 'HN', 'NI', 'CR', 'PA']) {
    const lines = layers.coastOf({ country, name: country }, 'pacific');
    assert.ok(lines.length > 0 && lines.flat().every(([lon, lat]) => lat < 15 && lon < -77), country);
  }
});

test('the classic map is chosen in the settings and is used like the other one', () => {
  assert.equal(getClassicMapEnabled(), false);
  setClassicMapEnabled(true);
  assert.equal(getClassicMapEnabled(), true);
  setClassicMapEnabled(false);

  const engineCalls = [...source.matchAll(/this\.mapLayers\.(\w+)/g)].map((match) => match[1]);
  assert.ok(new Set(engineCalls).size >= 5);
  for (const map of [new MapLayers(), new ClassicMap()]) {
    for (const name of engineCalls) assert.notEqual(map[name], undefined, `${map.constructor.name}.${name}`);
    for (const color of ['land', 'line', 'nearLand', 'nearLine']) assert.ok(map.colors[color], color);
  }
});
