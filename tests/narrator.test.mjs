import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// Antes de crear el servicio, que lee las claves una sola vez
process.env.FISH_AUDIO_API_KEY = 'clave-principal';
process.env.FISH_AUDIO_API_KEY_BACKUP = 'clave-respaldo';

import { SeismicNarratorService } from '../src/server/seedlink/narrator-service.ts';

globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// El servidor no tiene voz: el audio falla y habla el navegador
let audioDelayMs = () => 0;
globalThis.Audio = class {
  pause() {}
  async play() {
    await wait(audioDelayMs(new URLSearchParams(this.src.split('?')[1]).get('text')));
    throw new Error('sin voz');
  }
};

const spoken = [];
globalThis.window = {
  speechSynthesis: {
    getVoices: () => [],
    cancel: () => {},
    speak: (utterance) => {
      spoken.push(utterance.text);
      setTimeout(utterance.onend, 0);
    },
  },
};
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) { this.text = text; }
};

const { SeismicNarratorClient } = await import('../desing/scripts/narrator-client.js');

test('si una voz de Fish Audio ya no existe se usa la siguiente y no se vuelve a pedir', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(fs, 'existsSync', () => false);
  t.mock.method(fs, 'mkdirSync', () => {});
  const saved = t.mock.method(fs, 'writeFileSync', () => {});
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    asked.push(JSON.parse(body).reference_id);
    return asked.length === 1
      ? new Response('{"message":"Reference not found","status":400}', { status: 400 })
      : new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
  });

  const narrator = SeismicNarratorService.getInstance();
  const bytesOf = async (text) => {
    let bytes = 0;
    for await (const chunk of await narrator.openSpeech(text, 'es')) bytes += chunk.length;
    return bytes;
  };
  assert.equal(await bytesOf('Hola'), 3);
  assert.equal(await bytesOf('Adiós'), 3);
  assert.equal(saved.mock.callCount(), 2);
  assert.equal(asked.length, 3);
  assert.notEqual(asked[0], asked[1]);
  assert.equal(asked[1], asked[2]);
  assert.equal(narrator.getReferenceIds().es, asked[1]);
});

test('si la clave de Fish Audio falla se usa la de respaldo, y si fallan ambas habla el navegador', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(fs, 'existsSync', () => false);
  t.mock.method(fs, 'writeFileSync', () => {});
  const used = [];
  let broken = ['clave-principal'];
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    const key = headers.Authorization.replace('Bearer ', '');
    used.push(key);
    return broken.includes(key)
      ? new Response('{"message":"Insufficient balance","status":402}', { status: 402 })
      : new Response(new Uint8Array([1, 2, 3]));
  });

  const narrator = SeismicNarratorService.getInstance();
  assert.ok(await narrator.openSpeech('Uno', 'es'));
  assert.deepEqual(used, ['clave-principal', 'clave-respaldo']);
  // Sigue con la que funciona, sin perder tiempo en la otra
  assert.ok(await narrator.openSpeech('Dos', 'es'));
  assert.deepEqual(used.slice(2), ['clave-respaldo']);

  broken = ['clave-principal', 'clave-respaldo'];
  assert.equal(await narrator.openSpeech('Tres', 'es'), null);
  assert.deepEqual(used.slice(3), ['clave-respaldo', 'clave-principal']);
});

test('un aviso urgente calla al anterior aunque su respuesta llegue después', async (t) => {
  let shared = null;
  t.mock.method(globalThis.localStorage, 'getItem', (key) => (key.endsWith('_lock') ? shared : null));
  t.mock.method(globalThis.localStorage, 'setItem', (key, value) => { if (key.endsWith('_lock')) shared = value; });
  audioDelayMs = (text) => (text === 'viejo' ? 250 : 10);

  spoken.length = 0;
  const client = new SeismicNarratorClient();
  client.speak('viejo');
  await wait(100);
  client.speak('urgente', { urgent: true });
  await wait(600);
  assert.deepEqual(spoken, ['urgente']);
  assert.equal(client.isSpeaking, false);
});

test('los números se leen bien', () => {
  const client = new SeismicNarratorClient();
  const minutes = [0, 1, 16, 21, 30, 31, 45, 46, 48, 50, 59].map((n) => client.numberToWord(n));
  assert.deepEqual(minutes, ['cero', 'un', 'dieciséis', 'veintiún', 'treinta', 'treinta y un', 'cuarenta y cinco', 'cuarenta y seis', 'cuarenta y ocho', 'cincuenta', 'cincuenta y nueve']);
  assert.deepEqual([1, 11, 20, 21, 23].map((n) => client.numberToWord(n, true)), ['una', 'once', 'veinte', 'veintiuna', 'veintitrés']);
});

test('el narrador habla como la televisión japonesa: dónde fue, la intensidad estimada y la información final', () => {
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  const quake = {
    id: 'eq-1', startTimeEpoch: new Date(2026, 11, 8, 21, 47).getTime(), mag: 7.2, depth: 20,
    location: '105 km al Suroeste de Pijijiapan, Chis', intensity: 3, region: { name: 'Chiapas', offshore: true },
  };
  client.announceBulletin(quake, 'eew');
  client.announceBulletin({ ...quake, intensity: 4 }, 'eew-update');
  client.announceBulletin({ ...quake, intensity: 7, isLocked: true, tsunamiActive: true });
  client.announceBulletin({ ...quake, intensity: 1, region: { name: 'Oaxaca', offshore: false } }, 'eew');
  assert.deepEqual(said, [
    'Sismo frente a la costa de Chiapas. Intensidad máxima estimada: tres.',
    'Intensidad máxima estimada: cuatro.',
    'Información sísmica. Alrededor de las veintiuna horas con cuarenta y siete minutos, se registró un sismo con una '
      + 'intensidad máxima observada de siete. Actualmente se encuentran emitidos avisos de tsunami. El epicentro se localiza '
      + 'a 105 kilómetros al Suroeste de Pijijiapan, Chiapas, la profundidad es de 20 kilómetros, y la magnitud, que indica '
      + 'el tamaño del sismo, se estima en 7.2.',
    'Sismo en Oaxaca. Intensidad máxima estimada: uno.',
  ]);
});

test('el narrador usa la escala que eligió el usuario y lee el lugar del epicentro', async () => {
  const { regionFromPlace, epicenterPhrase } = await import('../desing/scripts/narrator-client.js');
  assert.equal(regionFromPlace('105 km al Suroeste de Pijijiapan, Chis'), 'Chiapas');
  assert.equal(regionFromPlace('264 km al Sureste de Loreto, Baja California Sur (Océano Pacífico)'), 'Baja California Sur');
  assert.equal(regionFromPlace('Fuera de región nacional (300 km al Sur de la frontera mexicana)'), '');
  assert.equal(epicenterPhrase('Cerca de Izúcar de Matamoros, Puebla'), 'cerca de Izúcar de Matamoros, Puebla');
  assert.equal(epicenterPhrase('264 km al Sureste de Loreto, Baja California Sur (Océano Pacífico)'),
    'a 264 kilómetros al Sureste de Loreto, Baja California Sur, en el Océano Pacífico');

  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  const savedGet = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = (key) => (key === 'sismosmex_intensity_scale' ? 'shindo' : null);
  try {
    // En Shindo, Mercalli VII es 5 débil y VIII es 5 fuerte
    client.announceBulletin({ id: 'eq-2', intensity: 7, region: { name: 'Guerrero', offshore: true } }, 'eew');
    client.announceBulletin({ id: 'eq-2', intensity: 8 }, 'eew-update');
  } finally {
    globalThis.localStorage.getItem = savedGet;
  }
  assert.deepEqual(said, ['Sismo frente a la costa de Guerrero. Intensidad máxima estimada: cinco débil.', 'Intensidad máxima estimada: cinco fuerte.']);
});

test('una intensidad estimada nueva reemplaza a la que aún no se leía', () => {
  const client = new SeismicNarratorClient();
  client.processQueue = () => {};
  client.enqueue({ text: 'Sismo frente a la costa de Guerrero.', options: { category: 'boletin' }, createdAt: Date.now() });
  client.enqueue({ text: 'Intensidad máxima estimada: tres.', options: { category: 'intensidad_estimada', replaceSameCategory: true }, createdAt: Date.now() });
  client.enqueue({ text: 'Intensidad máxima estimada: cuatro.', options: { category: 'intensidad_estimada', replaceSameCategory: true }, createdAt: Date.now() });
  assert.deepEqual(client.queue.map((item) => item.text), ['Sismo frente a la costa de Guerrero.', 'Intensidad máxima estimada: cuatro.']);
});

const { splitSpeech } = await import('../desing/scripts/narrator-client.js');

test('la voz del navegador lee el aviso por frases cortas sin partir los decimales', () => {
  assert.deepEqual(splitSpeech('Magnitud estimada: 7.4. Profundidad: 16 kilómetros.', 30), ['Magnitud estimada: 7.4.', 'Profundidad: 16 kilómetros.']);
  const long = 'Epicentro: 12 km al sur de Pinotepa Nacional, Oaxaca, a 45 km de la costa, con réplicas, en la región de la Costa Chica';
  const parts = splitSpeech(long, 40);
  assert.ok(parts.length > 1 && parts.every((part) => part.length <= 40), parts.join(' | '));
  assert.equal(parts.join(' '), long);
  assert.deepEqual(splitSpeech('地震を検知しました。震源は沖合です。', 10), ['地震を検知しました。', '震源は沖合です。']);
});

test('habla aunque el navegador bloquee el almacenamiento y no tenga Web Locks', async (t) => {
  const savedStorage = globalThis.localStorage;
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const blocked = () => { throw new Error('SecurityError'); };
  globalThis.localStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  t.after(() => {
    globalThis.localStorage = savedStorage;
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  });
  audioDelayMs = () => 10;

  spoken.length = 0;
  const client = new SeismicNarratorClient();
  client.speak('Aviso sin almacenamiento');
  await wait(300);
  assert.deepEqual(spoken, ['Aviso sin almacenamiento']);
});

test('la velocidad elegida cambia la voz del servidor y la del navegador, y se puede probar varias veces seguidas', async (t) => {
  const rates = [];
  t.mock.method(globalThis.window.speechSynthesis, 'speak', (utterance) => {
    rates.push(utterance.rate);
    setTimeout(utterance.onend, 0);
  });
  audioDelayMs = () => 0;

  const client = new SeismicNarratorClient();
  assert.equal(client.audioElement.playbackRate, 1, 'sin elegir nada, la voz del servidor suena a su velocidad');
  client.testVoice();
  await wait(400);
  const normal = rates.splice(0);
  client.setRate(1.5);
  assert.equal(client.audioElement.playbackRate, 1.5);
  assert.equal(client.audioElement.defaultPlaybackRate, 1.5, 'cargar otro aviso no la regresa a 1');
  client.testVoice();
  await wait(400);
  assert.ok(normal.length > 0 && rates.length > 0, 'la prueba suena aunque se repita enseguida');
  assert.ok(rates.every((rate) => Math.abs(rate - normal[0] * 1.5) < 1e-9), rates.join(' '));
});

test('si el navegador bloquea el audio se avisa, y el aviso se repite con el primer toque', async (t) => {
  let allowed = false;
  const notAllowed = () => Object.assign(new Error('bloqueado'), { name: 'NotAllowedError' });
  const client = new SeismicNarratorClient();
  client.audioElement = {
    paused: true,
    src: '',
    volume: 1,
    play() {
      if (!allowed) return Promise.reject(notAllowed());
      // Tras el toque el reproductor queda libre, pero el servidor no tiene voz: habla el navegador
      return this.src.startsWith('data:audio/wav') ? Promise.resolve() : Promise.reject(new Error('sin voz'));
    },
    pause() {},
  };
  const heard = [];
  t.mock.method(globalThis.window.speechSynthesis, 'speak', (utterance) => {
    setTimeout(() => {
      if (!allowed) {
        utterance.onerror?.({ error: 'not-allowed' });
        return;
      }
      if (utterance.text.trim()) heard.push(utterance.text);
      utterance.onend?.();
    }, 0);
  });
  const states = [];
  client.onBlockedChange = (blocked) => states.push(blocked);

  client.speak('Sismo detectado');
  await wait(150);
  assert.deepEqual(states, [true]);
  assert.deepEqual(heard, []);

  allowed = true;
  client.unlockAudio();
  await wait(300);
  assert.deepEqual(heard, ['Sismo detectado']);
  assert.deepEqual(states, [true, false]);
});

test('con la actualización del SSN, el narrador lee la información del Servicio Sismológico Nacional', () => {
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  client.announceBulletin({
    id: 'eq-3', timeEpoch: new Date(2026, 11, 13, 9, 5).getTime(), magnitude: 4.8, depth: 16,
    location: '12 km al Sur de Pinotepa Nacional, Oax', intensity: 4, region: { name: 'Oaxaca', offshore: false },
  }, 'ssn');
  assert.deepEqual(said, [
    'Información del Servicio Sismológico Nacional. Alrededor de las nueve horas con cinco minutos, se registró un sismo '
      + 'con una intensidad máxima observada de cuatro. El epicentro se localiza a 12 kilómetros al Sur de Pinotepa Nacional, '
      + 'Oaxaca, la profundidad es de 16 kilómetros, y la magnitud, que indica el tamaño del sismo, es de 4.8.',
  ]);
});

test('en japonés la narración siempre dice el Shindo, aunque la pantalla esté en Mercalli', async () => {
  const { setLanguage } = await import('../desing/scripts/i18n.js');
  globalThis.window.dispatchEvent ??= () => {};
  const client = new SeismicNarratorClient();
  const said = [];
  client.speak = (text) => said.push(text);
  setLanguage('ja');
  try {
    client.announceBulletin({ id: 'eq-ja', intensity: 7, region: { name: 'ゲレーロ', offshore: false } }, 'eew');
    client.announceBulletin({ id: 'eq-ja', intensity: 6 }, 'eew-update');
    client.announceIntensity('非常に強い', ['オアハカ'], 8);
  } finally {
    setLanguage('es');
  }
  assert.match(said[0], /推定最大震度5弱。$/);
  assert.equal(said[1], '推定最大震度4。');
  assert.equal(said[2], '震度情報です。オアハカで震度5強を観測しました。');
  // En español sigue la escala elegida (Mercalli por defecto) y el nombre de la intensidad
  said.length = 0;
  client.announceIntensity('Muy fuerte', ['Oaxaca'], 7);
  assert.match(said[0], /muy fuerte/);
});

test('la voz japonesa en uso es Kyoko', { skip: Boolean(process.env.FISH_AUDIO_REFERENCE_ID_JA) }, () => {
  assert.equal(SeismicNarratorService.getInstance().getReferenceIds().ja, 'b2d9d8db057042688a5e318b8f405bc2');
});
