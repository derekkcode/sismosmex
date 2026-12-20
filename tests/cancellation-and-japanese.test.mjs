import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.document = { documentElement: {}, getElementById: () => null, querySelectorAll: () => [] };
globalThis.window = { matchMedia: () => ({ matches: false }), dispatchEvent: () => {} };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine } = await import(`data:text/javascript;base64,${Buffer.from(engineSource).toString('base64')}`);
const { quakeCardHtml, shakingCardHtml, historyItemHtml } = await import('../desing/scripts/quake-panel.js');
const { toJapanesePlace, spanishToKatakana } = await import('../desing/scripts/place-names-ja.js');
const { setLanguage, localizedPlace } = await import('../desing/scripts/i18n.js');
const { SeismicNarratorClient } = await import('../desing/scripts/narrator-client.js');

const quake = { id: 'eq-1', mag: 5.8, depth: 20, maxIntensity: 6, location: '10 km al Norte de Acapulco, Guerrero', timeEpoch: 0, confirmed: true };

test('un sismo cancelado deja su tarjeta en gris con "Cancelado / Este sismo ha sido cancelado."', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'log', () => {});
  const engine = Object.create(SeismicMonitorEngine.prototype);
  const calls = [];
  engine.state = { activeEvents: [{ ...quake }, { ...quake, id: 'eq-2' }], activeEvent: null, topRegions: [] };
  engine.stations = [];
  engine.audioManager = { narrateCancellation: () => calls.push('narrar'), playDisconfirmation: () => calls.push('sonido') };
  const snapshots = [];
  engine.onStateChange = () => snapshots.push((engine.state.cancelledEvents || []).map((ev) => ev.id));
  engine.getStateSnapshot = () => null;

  assert.equal(engine.dismissActiveEvent('eq-1'), 1);
  assert.deepEqual(engine.state.activeEvents.map((ev) => ev.id), ['eq-2']);
  assert.deepEqual(engine.state.cancelledEvents.map((ev) => ev.id), ['eq-1']);
  assert.deepEqual(calls, ['narrar']);
  // Un sismo que no estaba en pantalla solo suena
  assert.equal(engine.dismissActiveEvent('no-existe'), 0);
  assert.deepEqual(calls, ['narrar', 'sonido']);
  // La tarjeta se quita sola
  t.mock.timers.tick(12000);
  assert.deepEqual(snapshots.at(-1), []);

  const html = quakeCardHtml(quake, null, { cancelled: true });
  assert.match(html, /is-cancelled/);
  assert.match(html, /<b>Cancelado<\/b><span>Este sismo ha sido cancelado\.<\/span>/);
  assert.doesNotMatch(quakeCardHtml(quake), /Cancelado/);
});

test('el narrador dice "Este sismo ha sido cancelado." y se calla lo que decía', () => {
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text, options) => said.push([text, options.urgent]);
  client.announceCancellation();
  assert.deepEqual(said, [['Este sismo ha sido cancelado.', true]]);
});

test('los lugares se escriben en japonés, en el orden japonés', () => {
  assert.equal(toJapanesePlace('10 km al Norte de Acapulco, Guerrero'), 'ゲレロ州アカプルコの北10km');
  assert.equal(toJapanesePlace('Cerca de Acapulco, Guerrero'), 'ゲレロ州アカプルコ付近');
  assert.equal(toJapanesePlace('113 km al SUR de SALINA CRUZ, OAX'), 'オアハカ州サリナ・クルスの南113km');
  assert.equal(toJapanesePlace('148 km al SUROESTE de CD HIDALGO, CHIS'), 'チアパス州シウダー・イダルゴの南西148km');
  assert.equal(toJapanesePlace('264 km al Sureste de Loreto, Baja California Sur (Océano Pacífico)'), 'バハ・カリフォルニア・スル州ロレトの南東264km（太平洋）');
  assert.equal(toJapanesePlace('100 km al Sureste de Kokopo, Papúa Nueva Guinea'), 'パプアニューギニア、ココポの南東100km');
  assert.equal(toJapanesePlace('Islas Kuriles'), '千島列島');
  assert.equal(toJapanesePlace('frente a la costa este de Honshu, Japón'), '日本、本州東方沖');
  assert.equal(toJapanesePlace('Ciudad de México'), 'メキシコシティ');
  assert.equal(toJapanesePlace('Quiché, Guatemala'), 'グアテマラ、キチェ');
  assert.equal(toJapanesePlace('QCIX'), 'QCIX', 'las claves de estación se quedan');
  const katakana = ['Chilpancingo', 'Zihuatanejo', 'Juchitán', 'Oaxaca', 'Quetzaltenango', 'Huatulco', 'Monterrey', 'Tlaxcala'].map(spanishToKatakana);
  assert.deepEqual(katakana, ['チルパンシンゴ', 'シワタネホ', 'フチタン', 'オアハカ', 'ケツァルテナンゴ', 'ワトゥルコ', 'モンテレイ', 'トラスカラ']);
});

test('con el monitor en japonés las tarjetas, el historial y el narrador usan los lugares en japonés', () => {
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  setLanguage('ja');
  try {
    assert.match(quakeCardHtml(quake), /ゲレロ州アカプルコの北10km/);
    assert.match(shakingCardHtml([{ name: 'Oaxaca', int: 5, pga: 40 }], 5), /オアハカ州/);
    assert.match(historyItemHtml(quake, false), /ゲレロ州アカプルコの北10km/);
    assert.match(quakeCardHtml(quake, null, { cancelled: true }), /キャンセル.*この地震は取り消されました/s);
    client.announceBulletin({ id: 'x', intensity: 6, region: { name: 'Guerrero', offshore: true } }, 'eew');
    client.announceIntensity('Fuerte', ['Oaxaca', 'Guerrero'], 6);
    client.announceInternationalEarthquake({ id: 'k', magnitude: 7.4, depth: 35, location: '100 km al Sureste de Kokopo, Papúa Nueva Guinea' });
  } finally {
    setLanguage('es');
  }
  assert.match(said[0], /^ゲレロ州沖で地震。/);
  assert.equal(said[1], '震度情報です。オアハカ州、ゲレロ州で震度4を観測しました。');
  assert.equal(said[2], '海外の地震です。パプアニューギニア、ココポの南東100kmでマグニチュード7.4の地震を検知しました。震源の深さは35キロです。');
  // En español los lugares se quedan igual
  assert.equal(localizedPlace('Cerca de Acapulco, Guerrero'), 'Cerca de Acapulco, Guerrero');
});
