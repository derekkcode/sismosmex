import test from 'node:test';
import assert from 'node:assert/strict';
import { tableIntensity } from '../desing/scripts/intensity-table.js';
import { estimatedIntensity, ssnIntensity } from '../desing/scripts/quake-colors.js';
import { parseSsnRss } from '../src/server/seedlink/ssn-history.ts';

test('the intensity table gives the values of the spreadsheet', () => {
  // [profundidad km, magnitud, intensidad] leídos de "Intensity by Depth & Mag"
  const cells = [[0, 4.0, 5], [10, 4.0, 4], [10, 5.0, 6], [20, 5.0, 5], [40, 4.0, 3], [60, 6.0, 5], [20, 7.0, 8], [50, 7.2, 7], [100, 5.0, 3], [150, 6.0, 4]];
  for (const [depth, mag, intensity] of cells) assert.equal(tableIntensity(mag, depth), intensity, `M ${mag} a ${depth} km`);
});

test('between rows and columns the table interpolates, and never drops with magnitude nor rises with depth', () => {
  // M 4.8 a 16 km queda entre las filas de 15 y 20 km, que dicen V
  assert.equal(tableIntensity(4.8, 16), 5);
  for (let depth = 0; depth <= 800; depth += 7) {
    for (let mag = 1; mag <= 10; mag += 0.1) {
      assert.ok(tableIntensity(mag + 0.1, depth) >= tableIntensity(mag, depth), `M ${mag.toFixed(1)} a ${depth} km`);
      assert.ok(tableIntensity(mag, depth + 7) <= tableIntensity(mag, depth), `M ${mag.toFixed(1)} a ${depth} km`);
    }
  }
  // Fuera de la tabla se usa su borde
  assert.equal(tableIntensity(12, -5), tableIntensity(10, 0));
});

test('SSN reports take their intensity from the table, the others keep the magnitude limit', () => {
  // Un M 4.0 somero: la tabla dice V aunque el tope por magnitud del monitor sea III
  assert.equal(estimatedIntensity({ category: 'ssn', magnitude: 4.0, depth: 5 }), 5);
  assert.equal(estimatedIntensity({ confirmationBasis: 'SSN', mag: 4.0, depth: 5, maxIntensity: 2 }), 5);
  assert.equal(estimatedIntensity({ mag: 4.0, depth: 5, maxIntensity: 5 }), 3);
  // Se estima en la localidad de referencia del SSN, no en el punto encima del foco (casi siempre en el mar)
  assert.equal(ssnIntensity({ magnitude: 4.1, depth: 10, location: '129 km al SUROESTE de CD HIDALGO, CHIS' }), 1);
  assert.equal(ssnIntensity({ magnitude: 3.7, depth: 5, location: '32 km al OESTE de S PEDRO POCHUTLA, OAX' }), 3);
  assert.equal(ssnIntensity({ magnitude: 5.2, depth: 15, location: '32 km al SURESTE de PUERTO ESCONDIDO, OAX' }), 5);
  assert.equal(ssnIntensity({ magnitude: 4.2, depth: 12, location: '15 km al NORTE de RIO GRANDE, OAX' }), 4);
  // Siempre entre I y X
  assert.equal(ssnIntensity({ magnitude: 2.0, depth: 300 }), 1);
  assert.equal(ssnIntensity({ magnitude: 9.5, depth: 5 }), 10);
});

test('the SSN catalog comes with the intensity of the table', () => {
  const xml = `<rss><channel><item>
    <title>4.8, 12 km al SUR de PINOTEPA NACIONAL, OAX</title>
    <description>&lt;p&gt;Fecha: 2026-12-13 10:15:02 Lat/Lon: 16.25/-98.31 Profundidad: 16.0 km&lt;/p&gt;</description>
    <geo:lat>16.25</geo:lat><geo:long>-98.31</geo:long>
  </item></channel></rss>`;
  const [event] = parseSsnRss(xml);
  assert.equal(event.magnitude, 4.8);
  assert.equal(event.depth, 16);
  assert.equal(event.maxIntensity, 5);
  assert.equal(event.intensityKnown, true);
});
