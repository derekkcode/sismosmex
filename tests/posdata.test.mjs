import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { POSDATA, isBrowserVisit, missingGlyphs, sendJsonWithPosdata, withPosdata } from '../src/server/seedlink/posdata.ts';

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

test('una persona en el navegador solo ve las letras verdes de la posdata y un iconito al JSON', () => {
  assert.equal(isBrowserVisit(browser('/api/stations')), true);
  assert.equal(isBrowserVisit(browser('/api/stations?raw=1')), false);
  assert.equal(isBrowserVisit({ url: '/api/stations', headers: {} }), false); // curl

  const res = fakeResponse();
  sendJsonWithPosdata(browser('/api/waveform?station=AAIG'), res, 401, [{ site: '<script>alert(1)</script>' }]);
  assert.equal(res.statusCode, 401, 'conserva el código de la respuesta');
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.ok(res.body.includes(`aria-label="${POSDATA.trim()}"`), 'la posdata en letras de píxeles');
  assert.ok(res.body.includes('shape-rendering="crispEdges"'), 'píxeles nítidos estilo 8 bits');
  assert.deepEqual([...new Set(res.body.match(/fill="[^"]+"/g))], ['fill="#00e436"'], 'todo en verde');
  assert.ok(!res.body.includes('alert(1)') && !res.body.includes('<script'), 'el JSON ya no va en la página y no hay scripts');
  assert.ok(res.body.includes('href="/api/waveform?station=AAIG&amp;raw=1"'), 'el iconito lleva al JSON con sus parámetros');
});

test('todas las letras de la posdata y del iconito existen en la fuente de 8 bits', () => {
  assert.equal(missingGlyphs(POSDATA), '');
  assert.equal(missingGlyphs('{}'), '');
});

test('todos los scripts del frontend empiezan con la posdata en cuadro 8 bits', () => {
  for (const file of fs.readdirSync('desing/scripts').filter((f) => f.endsWith('.js'))) {
    const top = fs.readFileSync(`desing/scripts/${file}`, 'utf8').split(/\r?\n/).slice(0, 9);
    assert.equal(top[0], '/*', file);
    assert.ok(top.some((line) => line.includes('les gustan mis endpoints?... o porque los ven tanto,')), file);
    assert.ok(top.some((line) => line.includes('bastaa me chiveo mil jeje uwu #descubierto #chasepa')), file);
  }
});

test('el HTML principal lleva la posdata 8 bits en un comentario sin cambiar la página', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.startsWith('<!DOCTYPE html>'), 'nada antes del DOCTYPE');
  const start = html.indexOf('<!--');
  const end = html.indexOf('-->', start);
  const comment = html.slice(start + 4, end);
  assert.ok(html.indexOf('<meta charset="UTF-8">') < start && start < html.indexOf('<title>'), 'va en el <head>, después del charset');
  assert.ok(comment.includes('<les gustan mis scripts?... o porque los ven tanto,'));
  assert.ok(comment.includes('bastaa me chiveo mil jeje uwu #descubierto #chasepa>'));
  assert.ok(!comment.includes('--'), 'un comentario HTML no debe llevar "--" adentro');
});
