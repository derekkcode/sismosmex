import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDrill } from '../src/server/tsunami/tsunami-service.ts';

globalThis.document = { documentElement: {}, getElementById: () => null, querySelectorAll: () => [] };
globalThis.window = { dispatchEvent: () => {} };
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const { coastLegendHtml, tsunamiCardHtml, tsunamiPanelHtml } = await import('../desing/scripts/tsunami-panel.js');
const { setLanguage } = await import('../desing/scripts/i18n.js');
const { TsunamiMonitor } = await import('../desing/scripts/tsunami-monitor.js');
const { CoastlineFinder, isPacificSide } = await import('../desing/scripts/tsunami-coasts.js');

const alert = { ...buildDrill(), id: 'real', drill: false };
const sourcesWith = (cat, ptwc) => [{ id: 'CAT', ok: cat }, { id: 'PTWC', ok: ptwc }];
const sources = sourcesWith(true, true);

test('la tarjeta agrupa las zonas por altura, de mayor a menor peligro', () => {
  const html = tsunamiCardHtml(alert);
  const order = ['>1–3m', '>Chiapas<', '>0.3–1m', '>Oaxaca<', '>Guatemala<', '>&lt;0.3m', '>Guerrero<', 'Panamá'].map((text) => html.indexOf(text));
  assert.ok(order.every((position, i) => position > (order[i - 1] ?? -1)), order.join());
  assert.match(html, /Alerta de tsunami/);
  assert.match(tsunamiCardHtml({ ...alert, drill: true }), /Simulacro de tsunami/);
});

test('la llegada pasa de estimada a inmediata cuando llega su hora', () => {
  const arrival = Date.parse(alert.areas[0].arrival);
  const one = { ...alert, areas: [alert.areas[0]] };
  assert.match(tsunamiCardHtml(one, arrival - 60000), /Llegada estimada/);
  assert.match(tsunamiCardHtml(one, arrival), /Las olas pueden estar llegando/);
});

test('sin alertas solo se muestra el estado de los centros y no hay leyenda', () => {
  const html = tsunamiPanelHtml({ alerts: [], sources });
  assert.match(html, /Vigilancia de tsunamis/);
  assert.doesNotMatch(html, /sin aviso|tsunami-card/i);
  assert.equal(coastLegendHtml([]), '');
});

test('el texto indica qué centros oficiales responden', () => {
  const textFor = (state) => tsunamiPanelHtml({ alerts: [], sources: state });
  assert.match(textFor(sourcesWith(true, true)), /correctamente los dos servicios oficiales/);
  assert.match(textFor(sourcesWith(false, true)), /sin embargo, el Centro [^.]*Marina de México \(CAT\) no está disponible/);
  assert.match(textFor(sourcesWith(true, false)), /sin embargo, el Centro [^.]*Pacífico \(PTWC\) no está disponible/);
  assert.match(textFor(sourcesWith(false, false)), /Ningún centro .* reintentando la conexión/);
  assert.match(textFor([]), /Ningún centro/);
});

test('los textos del estado existen en todos los idiomas', (t) => {
  t.after(() => setLanguage('es'));
  const seen = new Set();
  for (const language of ['es', 'en', 'ja']) {
    setLanguage(language);
    for (const state of [sourcesWith(true, true), sourcesWith(false, true), sourcesWith(true, false), []]) {
      const html = tsunamiPanelHtml({ alerts: [], sources: state });
      assert.doesNotMatch(html, /tsunami\.(status|center)|[{}]/);
      seen.add(html);
    }
  }
  assert.equal(seen.size, 12);
});

test('al perder el servidor se conservan las alertas pero no el estado de los centros', (t) => {
  const { monitor } = createMonitor(t);
  monitor.update({ alerts: [alert], sources });
  monitor.loseSources();
  assert.deepEqual(monitor.state, { alerts: [alert], sources: [] });
});

test('el texto de los boletines se escapa', () => {
  const html = tsunamiCardHtml({ ...alert, evaluation: '<img src=x>', quake: { ...alert.quake, place: '<b>x' } });
  assert.ok(!html.includes('<img') && !html.includes('<b>x'));
});

function createMonitor(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const log = [];
  const record = (name) => (...args) => log.push([name, ...args]);
  const engine = {
    setTsunamiAlerts: () => {},
    showTsunamiCoasts: () => {},
    audioManager: { playTsunami: record('alarma'), playPing: record('tono'), stopTsunami: () => {}, narrateTsunami: record('voz') },
  };
  const monitor = new TsunamiMonitor(engine, { onShow: record('abre'), onEnd: record('cierra') });
  const take = () => log.splice(0).map(([name]) => name);
  return { monitor, take, log, tick: (ms) => t.mock.timers.tick(ms) };
}

test('una alerta para México suena y se narra una vez, y vuelve a sonar solo si sube de nivel', (t) => {
  const { monitor, take, log, tick } = createMonitor(t);
  monitor.update({ alerts: [], sources });
  assert.deepEqual(take(), []);

  monitor.update({ alerts: [alert], sources });
  assert.deepEqual(take(), ['abre', 'alarma']);
  tick(16000);
  assert.match(log[0][1], /Chiapas y Oaxaca/);
  assert.deepEqual(take(), ['voz']);

  monitor.update({ alerts: [{ ...alert, level: 'advisory' }], sources });
  assert.deepEqual(take(), []);
  monitor.update({ alerts: [{ ...alert, level: 'major' }], sources });
  assert.deepEqual(take(), ['abre', 'alarma']);

  monitor.update({ alerts: [], sources });
  tick(16000);
  assert.deepEqual(take(), ['voz', 'cierra']);
});

test('una alerta que no afecta a México solo da un tono', (t) => {
  const { monitor, take, tick } = createMonitor(t);
  monitor.update({ alerts: [{ ...alert, affectsMexico: false }], sources });
  tick(16000);
  assert.deepEqual(take(), ['abre', 'tono']);
  monitor.update({ alerts: [], sources });
  assert.deepEqual(take(), ['cierra']);
});

test('las costas de un país se separan en Pacífico y Atlántico', () => {
  assert.ok(isPacificSide(-99.9, 16.8)); // Acapulco
  assert.ok(isPacificSide(-79.5, 8.9)); // Ciudad de Panamá
  assert.ok(isPacificSide(-70.4, -18.5)); // Arica
  assert.ok(!isPacificSide(-79.9, 9.4)); // Colón
  assert.ok(!isPacificSide(-83, 10)); // Limón
});

test('la costa de un estado no incluye sus fronteras', () => {
  const map = (name) => JSON.parse(fs.readFileSync(`desing/map/${name}.json`, 'utf8'));
  const finder = new CoastlineFinder(map('mx_states'), map('america'));
  const points = (area) => finder.find(area, 'pacific').flat();

  const chiapas = points({ country: 'MX', name: 'Chiapas' });
  assert.ok(chiapas.length > 5 && chiapas.every(([lon, lat]) => lon < -92 && lat < 16.1));
  assert.ok(points({ country: 'MX', name: 'Michoacán' }).length > 5);
  assert.ok(points({ country: 'GT' }).every(([, lat]) => lat < 14.6));
  assert.deepEqual(finder.find({ country: 'JP' }, 'pacific'), []);
  assert.deepEqual(finder.find({ country: null, name: 'Hawaii' }, 'pacific'), []);
});
