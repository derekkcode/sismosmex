import test from 'node:test';
import assert from 'node:assert/strict';
import { describePlace, REFERENCE_PLACES } from '../desing/scripts/place-names.js';
import { resolveLocationName } from '../src/server/seedlink/location-names.ts';

test('the epicenter is named after the nearest real place, also outside Mexico', () => {
  // El sismo simulado de Nicaragua que salía como "Región de Nicaragua / Costa Rica (Fuera de cobertura)"
  assert.equal(describePlace(12.049, -86.885), '20 km al Suroeste de Puerto Sandino, Nicaragua');
  assert.equal(describePlace(13.3, -89.3), '21 km al Sur de La Libertad, El Salvador');
  assert.equal(describePlace(9.5, -85.5), '42 km al Sur de Sámara, Costa Rica');
  assert.equal(describePlace(16.85, -99.9), 'Cerca de Acapulco, Guerrero');
  assert.equal(describePlace(32.4, -115.5), '28 km al Sur de Mexicali, Baja California');
  assert.equal(describePlace(15.0, -101.0), '237 km al Suroeste de Acapulco, Guerrero');
});

test('no epicenter of Mexico, Central America or nearby seas is called "out of coverage"', () => {
  const format = /^(\d+ km al (Norte|Noreste|Este|Sureste|Sur|Suroeste|Oeste|Noroeste) de|Cerca de) [^,]+, .+$/;
  for (let lat = 5; lat <= 34; lat += 0.5) {
    for (let lon = -118; lon <= -77; lon += 0.5) {
      const place = describePlace(lat, lon);
      assert.match(place, format, `${lat}, ${lon}`);
      assert.doesNotMatch(place, /fuera|cobertura|región/i, `${lat}, ${lon}`);
    }
  }
  // Cada localidad tiene nombre, estado o país y coordenadas en tierra firme o en su isla
  for (const { name, state, lat, lon } of REFERENCE_PLACES) {
    assert.ok(name && state && Number.isFinite(lat) && Number.isFinite(lon), name);
  }
});

test('the server uses the same names as the monitor, and keeps the regions of Japan', () => {
  for (const [lat, lon] of [[12.049, -86.885], [13.3, -89.3], [16.85, -99.9], [24.5, -110.0]]) {
    assert.equal(resolveLocationName(lat, lon), describePlace(lat, lon));
  }
  assert.equal(resolveLocationName(38.3, 142.0), 'Sendai / Costa de Miyagi (Japón)');
});
