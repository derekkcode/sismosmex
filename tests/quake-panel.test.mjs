import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = { documentElement: {} };
globalThis.window = {};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const { displayedMotion, estimatedIntensity, formatGal, historyItemHtml, quakeCardHtml, shakingCardHtml, shakingRegions } =
  await import('../desing/scripts/quake-panel.js');

const quake = { mag: 5.2, depth: 15, maxIntensity: 5, location: 'San Marcos, Gro', reportNumber: 2, timeEpoch: 0, confirmed: true };

test('the quake card turns to the strong style from intensity VI', () => {
  assert.ok(!quakeCardHtml(quake).includes('is-strong'));
  assert.ok(quakeCardHtml({ ...quake, mag: 7.1, maxIntensity: 8 }).includes('is-strong'));
});

test('simultaneous quakes are numbered and a report that no longer changes is marked final', () => {
  assert.match(quakeCardHtml(quake, 2), /Sismo detectado 2/);
  assert.match(quakeCardHtml(quake), /Reporte #02/);
  assert.match(quakeCardHtml({ ...quake, isLocked: true }), /Reporte final/);
  assert.match(quakeCardHtml({ ...quake, finalized: true }), /Reporte final/);
});

test('the panel never uses seismic alert or tsunami titles', () => {
  const strong = { ...quake, mag: 9.1, maxIntensity: 10 };
  const html = [quake, strong, { ...quake, confirmed: false }].map((ev) => quakeCardHtml(ev)).join('') + shakingCardHtml([], 7) + historyItemHtml(strong, false);
  assert.doesNotMatch(html, /alerta|tsunami|maremoto/i);
});

test('estimated intensity stays within what the magnitude allows', () => {
  assert.equal(estimatedIntensity({ mag: 9.1, maxIntensity: 10 }), 9);
  assert.equal(estimatedIntensity({ mag: 3, maxIntensity: 8 }), 2);
  assert.equal(estimatedIntensity({ mag: 6 }), 6);
});

test('shaking stations are grouped by region with their highest intensity', () => {
  const regions = shakingRegions([
    { state: 'Oaxaca', int: 3, pga: 4 },
    { state: 'Chiapas', int: 4, pga: 9 },
    { state: 'Oaxaca', int: 5, pga: 2 },
    { state: 'Red Ciudadana UNAM', site: 'Coyoacán', int: 1, pga: 0.8 },
  ]);
  assert.deepEqual(regions, [
    { name: 'Oaxaca', int: 5, pga: 4 },
    { name: 'Chiapas', int: 4, pga: 9 },
    { name: 'Coyoacán', int: 1, pga: 0.8 },
  ]);
});

test('event text is escaped', () => {
  assert.ok(!quakeCardHtml({ ...quake, location: '<img src=x>' }).includes('<img'));
});

test('en una simulación la sacudida detectada escribe la aceleración simulada de la estación, no su ruido en vivo', () => {
  // La señal en vivo sigue llegando durante la simulación (0.02 gal de ruido)
  const station = { state: 'Guerrero', code: 'ACAG', pga: 0.02, int: 0, simPga: 35.42, simInt: 6 };
  assert.deepEqual(displayedMotion(station, false), station);
  const regions = shakingRegions([displayedMotion(station, true)]);
  assert.deepEqual(regions, [{ name: 'Guerrero', int: 6, pga: 35.42 }]);
  assert.match(shakingCardHtml(regions, 6), /35\.4 gal/);
});

test('la aceleración se escribe con las cifras que se alcanzan a leer', () => {
  assert.deepEqual([0, 0.004, 0.75, 3.456, 9.998, 12.34, 99.96, 245.6, 1234.5].map(formatGal), ['0.01', '0.01', '0.75', '3.46', '10.0', '12.3', '100', '246', '1235']);
});

test('in Japanese: 第2報, 5弱 / 5強, 揺れを検知 and 到達予想時刻 …頃', async () => {
  const { setLanguage, t } = await import('../desing/scripts/i18n.js');
  const { formatIntensity } = await import('../desing/scripts/display-settings.js');
  const { legendRows } = await import('../desing/scripts/map-legend.js');
  globalThis.document.querySelectorAll = () => [];
  globalThis.window.dispatchEvent = () => {};
  setLanguage('ja');
  try {
    assert.match(quakeCardHtml(quake), /第2報/);
    assert.match(quakeCardHtml(quake), /地震を検知しました（レベル 3）。/);
    assert.match(shakingCardHtml([], 7), /揺れを検知/);
    assert.equal(t('tsunami.arrival', { time: '05:16' }), '到達予想時刻 05:16頃');
    assert.deepEqual([6, 7, 8, 9, 10].map((mmi) => formatIntensity(mmi, 'shindo')), ['4', '5弱', '5強', '6弱', '6強']);
    // The legend shows 5強 but keeps reading its description from the same key
    const row = legendRows('shindo').find((r) => r.label === '5強');
    assert.equal(row.descriptionKey, 'legend.shindo.5+');
  } finally {
    setLanguage('es');
  }
  assert.match(quakeCardHtml(quake), /Reporte #02/);
  assert.equal(formatIntensity(7, 'shindo'), '5-');
});
