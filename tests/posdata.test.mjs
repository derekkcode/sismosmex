import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { POSDATA, isBrowserVisit, sendJsonWithPosdata, withPosdata } from '../src/server/seedlink/posdata.ts';

/** Respuesta mínima para capturar lo que se envía */
function fakeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(body) { this.body = body; this.headersSent = true; },
  };
}

const browser = (url) => ({ url, method: 'GET', headers: { 'sec-fetch-dest': 'document' } });
const app = (url) => ({ url, method: 'GET', headers: { 'sec-fetch-dest': 'empty' } });

test('apps y fetch reciben el mismo JSON: campo en objetos, listas sin tocar', () => {
  const list = [{ code: 'AAIG' }];
  assert.deepEqual(withPosdata(list), list);
  assert.deepEqual(withPosdata({ ok: true }), { ok: true, posdata: POSDATA });

  const res = fakeResponse();
  sendJsonWithPosdata(app('/api/stations'), res, 200, list);
  assert.equal(res.headers['content-type'], 'application/json');
  assert.equal(res.headers['x-posdata'], POSDATA);
  assert.deepEqual(JSON.parse(res.body), list);
});

test('una persona en el navegador ve la posdata en grande y el JSON escapado', () => {
  assert.equal(isBrowserVisit(browser('/api/stations')), true);
  assert.equal(isBrowserVisit(browser('/api/stations?raw=1')), false);
  assert.equal(isBrowserVisit({ url: '/api/stations', headers: {} }), false); // curl

  const res = fakeResponse();
  sendJsonWithPosdata(browser('/api/waveform?station=AAIG'), res, 200, [{ site: '<script>alert(1)</script>' }]);
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.match(res.body, /<h1>les gustan mis endpoints\?\.\.\./);
  assert.ok(!res.body.includes('<script>'), 'el contenido del JSON se escapa');
  assert.ok(res.body.includes('href="/api/waveform?station=AAIG&amp;raw=1"'), 'el enlace al JSON puro conserva los parámetros');
});

test('todos los scripts del frontend empiezan con la posdata', () => {
  const posdata = POSDATA.trim();
  for (const file of fs.readdirSync('desing/scripts').filter((f) => f.endsWith('.js'))) {
    const firstLine = fs.readFileSync(`desing/scripts/${file}`, 'utf8').split('\n')[0];
    assert.ok(firstLine.includes(posdata), file);
  }
});
