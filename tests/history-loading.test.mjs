import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { click, createManager, list, loadingCards, pickedIds, quake, shownIds, stored } from './helpers/history-page.mjs';

const HISTORY = [quake('c', '18'), quake('b', '12'), quake('a', '09')];
const isLoading = () => !loadingCards.hidden && list.hidden;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

/** Pedidos que se contestan a mano, en el orden que quiera la prueba */
function fakeServer(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url) => new Promise((resolve, reject) => {
    requests.push({
      url,
      answer: async (events, ok = true) => { resolve({ ok, status: ok ? 200 : 500, json: async () => events }); await settle(); },
      fail: async () => { reject(new TypeError('Failed to fetch')); await settle(); },
    });
  }));
  return requests;
}

test('while the history loads the sample cards are shown, and then the list', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  assert.ok(isLoading());
  manager.renderEarthquakeHistory(); // un cambio de idioma o de ajustes a media carga
  assert.ok(isLoading());
  await requests[0].answer(HISTORY);
  assert.deepEqual([isLoading(), list.hidden, loadingCards.hidden, shownIds()], [false, false, true, ['c', 'b', 'a']]);
  assert.equal(manager.engine.state.lastSavedEvent.id, 'c');
  assert.equal(list.fades, 1);
});

test('it only says that there are no earthquakes once the history has loaded', async (t) => {
  const requests = fakeServer(t);
  createManager().loadEarthquakeHistory();
  assert.doesNotMatch(list.html, /Sin eventos/);
  await requests[0].answer([]);
  assert.ok(!isLoading());
  assert.match(list.html, /Sin eventos sísmicos registrados/);
});

test('a history that does not load says so and is asked for again until it does', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  await requests[0].fail();
  assert.ok(!isLoading());
  assert.match(list.html, /No se pudo cargar el historial\. Reintentando…/);
  t.mock.timers.tick(5000);
  assert.equal(requests.length, 2);
  await requests[1].answer(null, false);
  assert.match(list.html, /Reintentando/);
  t.mock.timers.tick(5000);
  await requests[2].answer(HISTORY);
  assert.deepEqual([shownIds(), manager.historyStatus], [['c', 'b', 'a'], 'ready']);
  t.mock.timers.tick(60_000);
  assert.equal(requests.length, 3, 'ya cargado, no se vuelve a pedir');
});

test('several failed requests leave a single retry waiting', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  for (let i = 0; i < 4; i++) manager.loadEarthquakeHistory();
  for (const request of [...requests]) await request.fail();
  t.mock.timers.tick(5000);
  assert.equal(requests.length, 5);
});

test('the routine refresh neither shows the sample cards nor takes away the picked quake', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  await requests[0].answer(HISTORY);
  click('a');
  manager.loadEarthquakeHistory();
  assert.ok(!isLoading());
  await requests[1].answer([quake('d', '20'), ...HISTORY]);
  assert.deepEqual([shownIds(), pickedIds(), manager.engine.state.lastSavedEvent.id], [['d', 'c', 'b', 'a'], ['a'], 'a']);
  assert.equal(list.fades, 1);
  // Si el sismo elegido ya no viene en el historial, se ve el último
  manager.loadEarthquakeHistory();
  await requests[2].answer([quake('d', '20')]);
  assert.deepEqual([pickedIds(), manager.engine.state.lastSavedEvent.id], [[], 'd']);
  // Un repaso que falla deja la lista como estaba
  manager.loadEarthquakeHistory();
  await requests[3].fail();
  assert.deepEqual([shownIds(), manager.historyStatus], [['d'], 'ready']);
  t.mock.timers.tick(5000);
  assert.equal(requests.length, 4);
});

test('another source of the history shows that it is loading and ignores the answer of the old one', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  await requests[0].answer(HISTORY);
  manager.loadEarthquakeHistory();
  stored.set('sismosmex_history_source', 'ssn');
  manager.loadEarthquakeHistory();
  assert.deepEqual(requests.map((request) => request.url), ['/api/events', '/api/events', '/api/events/ssn']);
  assert.ok(isLoading());
  await requests[1].answer(HISTORY);
  assert.ok(isLoading());
  await requests[2].answer([quake('ssn-1', '17')]);
  assert.deepEqual([isLoading(), shownIds()], [false, ['ssn-1']]);
});

test('with two requests at once the list appears with the first answer, and an older one never replaces it', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  manager.loadEarthquakeHistory();
  await requests[0].answer(HISTORY);
  assert.deepEqual(shownIds(), ['c', 'b', 'a']);
  await requests[1].answer([quake('d', '20'), ...HISTORY]);
  assert.deepEqual(shownIds(), ['d', 'c', 'b', 'a']);
  manager.loadEarthquakeHistory();
  manager.loadEarthquakeHistory();
  await requests[3].answer([quake('e', '21')]);
  await requests[2].answer(HISTORY);
  assert.deepEqual(shownIds(), ['e']);
});

test('a quake that arrives while the history loads is shown, and the rest comes a few seconds later', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.keepStationArrivals = () => {};
  manager.handleEarthquakeDetected = (event) => { manager.earthquakes.unshift(event); manager.renderEarthquakeHistory(); };
  manager.loadEarthquakeHistory();
  manager.handleWsMessage({ type: 'earthquake_detected', event: quake('nuevo', '21') });
  assert.deepEqual([isLoading(), shownIds()], [false, ['nuevo']]);
  await requests[0].answer(HISTORY); // esa respuesta es de antes del sismo
  assert.deepEqual(shownIds(), ['nuevo']);
  t.mock.timers.tick(5000);
  await requests[1].answer([quake('nuevo', '21'), ...HISTORY]);
  assert.deepEqual(shownIds(), ['nuevo', 'c', 'b', 'a']);
});

test('clearing the history while it loads does not leave it loading forever', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  manager.handleWsMessage({ type: 'earthquake_history_cleared' });
  assert.ok(!isLoading());
  assert.match(list.html, /Sin eventos/);
  await requests[0].answer(HISTORY);
  assert.deepEqual(shownIds(), []);
});

test('after the simulation of a past day, the real history shows that it is loading', async (t) => {
  const requests = fakeServer(t);
  const manager = createManager();
  manager.loadEarthquakeHistory();
  await requests[0].answer(HISTORY);
  // Lo que deja una simulación de un día pasado: su propia lista, que no viene de ningún endpoint
  Object.assign(manager, { simulation: { past: true }, historyEndpoint: null, earthquakes: [quake('2017', '10')] });
  manager.renderEarthquakeHistory();
  await manager.loadEarthquakeHistory();
  assert.deepEqual([requests.length, shownIds()], [1, ['2017']]);
  manager.simulation = null;
  manager.loadEarthquakeHistory();
  assert.ok(isLoading());
  await requests[1].answer(HISTORY);
  assert.deepEqual([isLoading(), shownIds()], [false, ['c', 'b', 'a']]);
});

test('the page starts with the sample cards, without saying that there are no earthquakes', () => {
  const read = (name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const html = read('index.html');
  const section = html.slice(html.indexOf('<div class="sidebar-history-section">'), html.indexOf('PANEL 2'));
  assert.match(section, /id="historyLoading" role="status" data-i18n-aria-label="history\.loading"/);
  assert.match(section, /<div class="history-scroll-list" id="historyList" hidden><\/div>/);
  assert.equal(section.match(/class="history-ghost"/g).length, 10);
  assert.match(html, /id="jquakeLocationTitle" data-i18n="history\.loading"/);
  assert.match(read('desing/styles/quake-panel.css'), /@media \(prefers-reduced-motion: reduce\) \{\n  \.history-ghost \{\n    opacity: 0\.7;\n    animation: none;/);
});
