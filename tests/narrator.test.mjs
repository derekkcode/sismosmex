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

test('el boletín dice la hora del sismo y no la del momento en que se lee', () => {
  const client = new SeismicNarratorClient();
  let phrase = '';
  client.speak = (text) => { phrase = text; };
  client.announceBulletin({ startTimeEpoch: new Date(2026, 11, 8, 21, 47).getTime(), mag: 5.2, depth: 20, location: 'Guerrero', reportNumber: 1 });
  assert.match(phrase, /A las veintiuna horas con cuarenta y siete minutos/);
});
