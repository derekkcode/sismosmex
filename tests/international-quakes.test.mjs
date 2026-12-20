import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SeismicDetectorEngine } from '../src/server/seedlink/detector.ts';
import { USGSEarthquakeService } from '../src/server/seedlink/usgs-service.ts';

globalThis.document = { documentElement: {}, getElementById: () => null, querySelectorAll: () => [] };
globalThis.window = { matchMedia: () => ({ matches: false }), dispatchEvent: () => {} };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(`data:text/javascript;base64,${Buffer.from(engineSource).toString('base64')}`);
const { SeismicNarratorClient } = await import('../desing/scripts/narrator-client.js');
const { setLanguage } = await import('../desing/scripts/i18n.js');

const usgs = USGSEarthquakeService.getInstance();

test('los lugares del USGS se traducen, con la dirección incluida', () => {
  assert.equal(usgs.normalizeLocation('100 km SE of Kokopo, Papua New Guinea'), '100 km al Sureste de Kokopo, Papúa Nueva Guinea');
  assert.equal(usgs.normalizeLocation('23 km W of Ovalle, Chile'), '23 km al Oeste de Ovalle, Chile');
  assert.equal(usgs.normalizeLocation('south of the Fiji Islands'), 'al sur de Islas Fiyi');
  assert.equal(usgs.normalizeLocation('Kermadec Islands region'), 'región de Islas Kermadec');
  assert.equal(usgs.normalizeLocation('off the east coast of Honshu, Japan'), 'frente a la costa este de Honshu, Japón');
  assert.equal(usgs.normalizeLocation('near the coast of Ecuador'), 'cerca de la costa de Ecuador');
});

test('del resumen del USGS solo quedan los M7+ de otros países, con su lugar original', async (t) => {
  const now = Date.now();
  const feature = (id, mag, lon, lat, place, ageMin = 10) => ({
    id, properties: { mag, place, time: now - ageMin * 60000, magType: 'mww' }, geometry: { coordinates: [lon, lat, 35] },
  });
  t.mock.method(usgs, 'fetchJson', async () => ({
    features: [
      feature('a', 7.4, 152.5, -4.6, '100 km SE of Kokopo, Papua New Guinea'),
      feature('b', 6.8, 142, 38, 'off the east coast of Honshu, Japan'), // menor a 7
      feature('c', 7.2, -99.5, 16.5, '20 km S of Acapulco, Mexico'), // lo procesan las estaciones locales
      feature('d', 7.1, -72, -33, 'off the coast of Central Chile', 60 * 50), // más de 48 h
    ],
  }));
  const events = await usgs.fetchRecentMajorWorldEarthquakes(7);
  assert.deepEqual(events.map((eq) => eq.id), ['eq-usgs-a']);
  assert.equal(events[0].location, '100 km al Sureste de Kokopo, Papúa Nueva Guinea');
  assert.equal(events[0].placeEn, '100 km SE of Kokopo, Papua New Guinea');
  assert.equal(events[0].isInter, true);
});

test('un M7+ nuevo y reciente se avisa una sola vez; los de hace horas solo van al historial', async (t) => {
  const now = Date.now();
  const quake = (id, ageMin) => ({ id, timeEpoch: now - ageMin * 60000, magnitude: 7.3, location: 'Japón', isInter: true });
  let fetched = [quake('recent', 12), quake('old', 300)];
  t.mock.method(usgs, 'fetchRecentMajorWorldEarthquakes', async () => fetched);
  const detector = SeismicDetectorEngine.createDetached();
  detector.historyReady = true;
  detector.clearedAtMs = 0;
  detector.earthquakes = [];
  detector.saveEarthquakesToDisk = () => {};
  const announced = [];
  detector.setOnInternationalQuake((eq) => announced.push(eq.id));

  await detector.syncMajorWorldEarthquakes(now);
  await detector.syncMajorWorldEarthquakes(now + 60000);
  assert.deepEqual(announced, ['recent']);
  assert.deepEqual(detector.earthquakes.map((eq) => eq.id).sort(), ['old', 'recent']);

  // Uno que ya estaba en el historial al arrancar no se vuelve a avisar
  const restarted = SeismicDetectorEngine.createDetached();
  restarted.announcedInternational.add('recent');
  restarted.historyReady = false;
  restarted.setOnInternationalQuake((eq) => announced.push(`again:${eq.id}`));
  fetched = [quake('recent', 20)];
  await restarted.syncMajorWorldEarthquakes(now);
  assert.deepEqual(announced, ['recent']);
});

test('el narrador lee el sismo internacional con la frase pedida', () => {
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  const quake = { id: 'q', magnitude: 7.4, depth: 35.4, location: '100 km al Sureste de Kokopo, Papúa Nueva Guinea', placeEn: '100 km SE of Kokopo, Papua New Guinea' };
  client.announceInternationalEarthquake(quake);
  client.announceInternationalEarthquake({ ...quake, location: 'Islas Kuriles', placeEn: 'Kuril Islands' });
  client.announceInternationalEarthquake({ ...quake, location: 'frente a la costa este de Honshu, Japón' });
  client.announceInternationalEarthquake({ ...quake, location: 'región de Islas Kermadec' });
  setLanguage('en');
  try {
    client.announceInternationalEarthquake(quake);
  } finally {
    setLanguage('es');
  }
  assert.deepEqual(said, [
    'Sismo internacional. Sismo de magnitud 7.4 se detectó a 100 kilómetros al Sureste de Kokopo, Papúa Nueva Guinea. La profundidad fue de 35 kilómetros.',
    'Sismo internacional. Sismo de magnitud 7.4 se detectó en Islas Kuriles. La profundidad fue de 35 kilómetros.',
    'Sismo internacional. Sismo de magnitud 7.4 se detectó frente a la costa este de Honshu, Japón. La profundidad fue de 35 kilómetros.',
    'Sismo internacional. Sismo de magnitud 7.4 se detectó en la región de Islas Kermadec. La profundidad fue de 35 kilómetros.',
    'International earthquake. A magnitude 7.4 earthquake was detected 100 km SE of Kokopo, Papua New Guinea. The depth was 35 kilometers.',
  ]);
});

test('en el mapa del mundo Asia queda al oeste de América, del otro lado del Pacífico, sin cambiar al mapa de Japón', () => {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  Object.assign(engine, { width: 1200, height: 800, zoom: 1, panX: 0, panY: 0, activeMapRegion: 'mexico', maps: { world: {} } });
  engine.state = { lastSavedEvent: null };
  const tokyo = engine.geoToCanvas(139.7, 35.7, 1200, 800);
  const hawaii = engine.geoToCanvas(-155.5, 19.6, 1200, 800);
  const mexico = engine.geoToCanvas(-99.1, 19.4, 1200, 800);
  assert.ok(tokyo.x < hawaii.x && hawaii.x < mexico.x, `${tokyo.x} < ${hawaii.x} < ${mexico.x}`);

  engine.focusInternational(35.7, 139.7);
  assert.equal(engine.activeMapRegion, 'mexico');
  assert.ok(engine.cameraAnim.targetPanX > 0, 'la cámara va hacia el oeste');

  // Sin sismo de otro país el mapa se queda en México, como antes
  engine.cameraAnim = null;
  engine.zoom = 1;
  engine.zoomAt(0.01, 600, 400);
  assert.equal(engine.zoom, 0.95);
  engine.panX = 5000;
  engine.clampPan();
  const limitedPan = engine.panX;
  assert.ok(limitedPan < 2000, `el mapa no se aleja de México (${limitedPan})`);

  // Con un sismo de otro país se puede alejar hasta ver todo el mundo y navegar por él
  engine.state = { lastSavedEvent: { id: 'q', isInter: true, lat: 35.7, lon: 139.7 }, activeEvents: [] };
  assert.equal(engine.isInternationalView(), true);
  engine.zoomAt(0.01, 600, 400);
  assert.ok(engine.zoom < 0.2);
  engine.zoom = 1;
  engine.panX = 5000;
  engine.clampPan();
  assert.ok(engine.panX > limitedPan * 2, `${engine.panX} > ${limitedPan * 2}`);

  // Un sismo aquí manda: el mundo se oculta
  engine.state.activeEvents = [{ id: 'local' }];
  assert.equal(engine.isInternationalView(), false);
});

test('Fiyi y el extremo de Rusia no cruzan todo el mapa con una franja', () => {
  // Un anillo que salta de 179.5° a -179.5° (cruza la línea de cambio de fecha)
  const world = { features: [{ geometry: { type: 'Polygon', coordinates: [[[178, -16], [179.5, -16.5], [-179.5, -17], [-179, -16], [178, -16]]] } }] };
  const [ring] = SeismicMonitorEngine.continuousRings(world).features[0].geometry.coordinates;
  const steps = ring.slice(1).map(([lon], i) => Math.abs(lon - ring[i][0]));
  assert.ok(Math.max(...steps) < 10, `sin saltos de 360° (${steps})`);
});
