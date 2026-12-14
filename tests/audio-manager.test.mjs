import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/** Sonido de prueba: se reproduce al instante y termina cuando la prueba lo indica */
class FakeAudio {
  constructor(src) {
    Object.assign(this, { src, volume: 1, paused: true, ended: false, currentTime: 0, duration: NaN, listeners: {} });
  }

  play() {
    if (FakeAudio.blocked) return Promise.reject(new Error('NotAllowedError'));
    this.paused = false;
    this.ended = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  load() {}

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((other) => other !== fn);
  }

  finish() {
    this.paused = true;
    this.ended = true;
    for (const fn of [...(this.listeners.ended || [])]) fn();
  }
}

globalThis.Audio = FakeAudio;
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };

const { SeismicAudioManager } = await import('../desing/scripts/audio-manager.js');
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('cada sonido del monitor existe en su carpeta, también los nuevos', () => {
  const manager = new SeismicAudioManager();
  const folders = new Set();
  for (const { id, url } of manager.audioFiles) {
    assert.ok(fs.existsSync(`public${url}`), `${id}: falta public${url}`);
    folders.add(url.split('/').at(-2));
  }
  assert.deepEqual([...folders].sort(), ['alerta', 'general', 'intensidad', 'sismo', 'tsunami']);
  for (const id of ['info_origen', 'jp_tsunami', 'meow2']) assert.ok(manager.audioCache.has(id), id);
});

test('meow2 corta a meow si aún suena y entra enseguida', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const manager = new SeismicAudioManager();
  const meow = manager.audioCache.get('meow');
  const meow2 = manager.audioCache.get('meow2');

  manager.playMeowOnce();
  assert.equal(meow.paused, false);
  manager.playStrongMeow();
  assert.equal(meow2.paused, false, 'meow2 entra de inmediato');
  t.mock.timers.tick(100);
  assert.ok(meow.volume < 1 && !meow.paused, 'meow se va apagando');
  t.mock.timers.tick(150);
  assert.equal(meow.paused, true, 'meow se acortó');
  assert.equal(meow.volume, 1, 'y queda con su volumen para la próxima vez');

  // Si meow ya terminó, solo suena meow2
  meow2.finish();
  manager.playStrongMeow();
  assert.equal(meow.paused, true);
  assert.equal(meow2.paused, false);
});

test('la alerta sísmica suena con wawa-wawa y meow queda para el sismo moderado', () => {
  const manager = new SeismicAudioManager();
  const alert = manager.audioCache.get('alerta_sismica');
  const meow = manager.audioCache.get('meow');
  assert.match(alert.src, /\/alerta\/wawa-wawa\.mp3$/);

  manager.startAlertaSismicaAudio();
  assert.equal(alert.paused, false, 'la alerta suena');
  assert.equal(alert.loop, false, 'una sola vez, con su duración natural');
  assert.equal(meow.paused, true, 'meow no suena con la alerta');

  // El meow de un sismo moderado no se corta al detener la alerta
  manager.playMeowOnce();
  manager.stopAlertaSismicaAudio();
  assert.equal(alert.paused, true);
  assert.equal(meow.paused, false);
});

test('playThen avisa una sola vez cuando el sonido termina, o de inmediato si no puede sonar', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = new SeismicAudioManager();
  let calls = 0;
  manager.playThen('jp_tsunami', () => calls++, 6000);
  assert.equal(calls, 0, 'primero el sonido');
  manager.audioCache.get('jp_tsunami').finish();
  assert.equal(calls, 1, 'el narrador entra al terminar');
  t.mock.timers.tick(6000);
  assert.equal(calls, 1, 'sin repetir');

  // El navegador nunca avisa que terminó: entra al cumplirse el límite
  manager.playThen('jp_tsunami', () => calls++, 6000);
  t.mock.timers.tick(6000);
  assert.equal(calls, 2);

  // Sin permiso para reproducir sonidos, el narrador habla de todos modos
  FakeAudio.blocked = true;
  manager.playThen('pip', () => calls++, 12000);
  await flush();
  assert.equal(calls, 3);
  FakeAudio.blocked = false;

  // Con el sonido apagado no se espera nada
  manager.enabled = false;
  manager.playThen('pip', () => calls++);
  assert.equal(calls, 4);
});

test('el boletín del reporte final espera a que termine el sonido del SSN', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const manager = new SeismicAudioManager(() => true);
  const spoken = [];
  manager.narrator = { announceBulletin: (ev) => spoken.push(ev.id) };
  manager.audioCache.get('info_origen').duration = 5.4;

  manager.playSsnUpdate();
  assert.equal(manager.audioCache.get('info_origen').paused, false);
  manager.narrateBulletin({ id: 'eq-1' });
  assert.deepEqual(spoken, []);
  t.mock.timers.tick(5300);
  assert.deepEqual(spoken, []);
  t.mock.timers.tick(200);
  assert.deepEqual(spoken, ['eq-1']);

  // Sin el sonido del SSN, el boletín sale enseguida
  manager.narrateBulletin({ id: 'eq-2' });
  assert.deepEqual(spoken, ['eq-1', 'eq-2']);
});
