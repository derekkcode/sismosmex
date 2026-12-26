import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { click, createManager as openMonitor, cursor, list, pickedIds as picked, quake, scriptsUrl, source } from './helpers/history-page.mjs';

const { historyItemHtml } = await import(`${scriptsUrl}quake-panel.js`);
const { setLanguage } = await import(`${scriptsUrl}i18n.js`);

/** El monitor con tres sismos en el historial */
function createManager() {
  const manager = openMonitor();
  Object.assign(manager, { historyStatus: 'ready', earthquakes: [quake('c', '18'), quake('b', '12'), quake('a', '09')] });
  manager.showLatestQuake();
  manager.renderEarthquakeHistory();
  return manager;
}

test('each card of the history has its button in the three languages', () => {
  for (const [lang, show, back] of [['es', 'Ver en el mapa', 'Volver'], ['en', 'Show on map', 'Go back'], ['ja', '地図に表示', '戻る']]) {
    setLanguage(lang);
    const html = historyItemHtml(quake('a', '09'), false);
    assert.match(html, /<button type="button" class="history-map-btn">/, lang);
    assert.ok(html.includes(`>${show}<`) && html.includes(`>${back}<`), lang);
    assert.doesNotMatch(html, /history-card-item selected/, lang);
    assert.match(historyItemHtml(quake('a', '09'), false, true), /history-card-item selected/, lang);
  }
  setLanguage('es');
});

test('with a cursor, the first click shows the quake and the second goes back to the latest one', () => {
  const manager = createManager();
  assert.deepEqual(picked(), []);
  click('a');
  assert.deepEqual([manager.engine.state.lastSavedEvent.id, picked(), manager.camera], ['a', ['a'], ['sismo']]);
  click('b');
  assert.deepEqual([manager.engine.state.lastSavedEvent.id, picked(), manager.camera], ['b', ['b'], ['sismo', 'sismo']]);
  click('b');
  assert.deepEqual([manager.engine.state.lastSavedEvent.id, picked(), manager.camera], ['c', [], ['sismo', 'sismo', 'general']]);
});

test('without a cursor there is no button: tapping the picked quake centers it again', () => {
  const manager = createManager();
  cursor.matches = false;
  click('a');
  click('a');
  assert.deepEqual([manager.engine.state.lastSavedEvent.id, picked(), manager.camera], ['a', ['a'], ['sismo', 'sismo']]);
});

test('going back while a quake is in progress takes the camera to that quake', () => {
  const manager = createManager();
  click('a');
  manager.engine.state.activeEvents = [{ id: 'nuevo' }];
  click('a');
  assert.deepEqual(manager.camera, ['sismo', 'en curso']);
  assert.equal(manager.engine.state.activeEvents.length, 1);
});

test('the picked quake stays marked when the list is written again, until another one takes its place', () => {
  const manager = createManager();
  click('a');
  manager.renderEarthquakeHistory();
  assert.deepEqual(picked(), ['a']);
  manager.engine.setLastSavedEvent(quake('d', '20'));
  manager.renderEarthquakeHistory();
  assert.deepEqual(picked(), []);
  assert.equal(manager.pickedQuakeId, null);
});

test('an international quake that arrives takes the place of the picked one', () => {
  const manager = createManager();
  click('a');
  manager.handleInternationalEarthquake(quake('usgs-1', '21', { latitude: 38, longitude: 142, magnitude: 7.4 }));
  assert.equal(manager.engine.state.lastSavedEvent.id, 'usgs-1');
  assert.deepEqual([picked(), manager.camera], [[], ['sismo', 'mundo']]);
  assert.equal(list.items[0].id, 'usgs-1');
});

test('the button only appears where there is a cursor, with the same condition in the styles and in the scripts', () => {
  const css = fs.readFileSync(new URL('../desing/styles/quake-panel.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const hover = css.slice(css.indexOf('@media (hover: hover) {'));
  assert.ok(source.includes("window.matchMedia('(hover: hover)')"));
  assert.match(css, /\n\.history-map-btn \{\n  display: none;\n\}/);
  assert.match(hover, /\.history-card-item:hover \.history-map-btn,\n  \.history-map-btn:focus-visible \{\n    opacity: 1;/);
});
