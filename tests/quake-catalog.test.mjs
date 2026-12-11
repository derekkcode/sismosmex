import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogRequest, filterCatalog, parseCatalogNumber, QuakeCatalog } from '../src/server/seedlink/quake-catalog.ts';

const usgs = (quakes) => async () => ({
  ok: true,
  json: async () => ({
    features: quakes.map((quake) => ({
      id: quake.id,
      properties: { time: quake.originMs, mag: quake.magnitude },
      geometry: { coordinates: [quake.longitude, quake.latitude, quake.depth] },
    })),
  }),
});

test('el catálogo trae precargados los sismos severos desde 2010, numerados en orden y con su tsunami', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const catalog = new QuakeCatalog(async () => { throw new Error('sin conexión'); });
  const quakes = await catalog.list();
  assert.ok(quakes.length >= 33, 'aunque el USGS no responda');
  assert.deepEqual(quakes.map((quake) => quake.n), quakes.map((_, i) => i + 1));
  assert.ok(quakes.every((quake, i) => i === 0 || quakes[i - 1].originMs <= quake.originMs), 'del más antiguo al más reciente');
  assert.ok(quakes.every((quake) => quake.magnitude >= 6.5 && quake.originMs >= Date.UTC(2010, 0, 1)));

  const chiapas = filterCatalog(quakes, '2017 chiapas');
  assert.equal(chiapas.length, 1);
  assert.equal(chiapas[0].magnitude, 8.2);
  assert.equal(chiapas[0].tsunami, true, 'Chiapas 2017 generó tsunami');
  const puebla = filterCatalog(quakes, '2017 puebla')[0];
  assert.equal(puebla.tsunami, false, 'Puebla 2017 fue en tierra');
  const michoacan = filterCatalog(quakes, '2022 michoacan m7.6')[0];
  assert.equal(michoacan.tsunami, true, 'Michoacán 2022 (costa del Pacífico) también');
  assert.ok(filterCatalog(quakes, 'tsunami').every((quake) => quake.tsunami));

  assert.deepEqual(catalogRequest(chiapas[0]), {
    magnitude: 8.2, latitude: chiapas[0].latitude, longitude: chiapas[0].longitude, depth: chiapas[0].depth, originMs: chiapas[0].originMs,
  });
});

test('los sismos nuevos del USGS se suman al final sin cambiar los números de los demás', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const base = new QuakeCatalog(async () => { throw new Error('x'); });
  const before = await base.list();
  const newest = { id: 'us-nuevo', originMs: Date.UTC(2026, 11, 9, 10, 0, 0), magnitude: 7.0, latitude: 15.5, longitude: -95.5, depth: 15 };
  const catalog = new QuakeCatalog(usgs([...before.slice(5), newest])); // el USGS ya no trae los 5 primeros
  const after = await catalog.list();
  assert.equal(after.length, before.length + 1, 'nada se pierde');
  assert.deepEqual(after.slice(0, before.length).map((quake) => [quake.n, quake.id]), before.map((quake) => [quake.n, quake.id]));
  assert.equal((await catalog.get(after.length)).id, 'us-nuevo');
  assert.equal(await catalog.get(999), null);
});

test('#12 elige un sismo del catálogo; un número suelto sigue siendo la magnitud', () => {
  assert.equal(parseCatalogNumber('#12'), 12);
  assert.equal(parseCatalogNumber(' #3, '), 3);
  assert.equal(parseCatalogNumber('12'), null);
  assert.equal(parseCatalogNumber('7.1'), null);
  assert.equal(parseCatalogNumber(undefined), null);
});
