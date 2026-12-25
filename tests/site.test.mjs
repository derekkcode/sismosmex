import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { serveSite } from '../src/server/site.ts';

/** Un sitio mínimo, con la 404 de verdad, en un puerto libre */
async function openSite(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-sitio-'));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist', 'index.html'), 'el monitor');
  fs.copyFileSync('404.html', path.join(root, 'dist', '404.html'));
  fs.writeFileSync(path.join(root, '.env'), 'CLAVE=secreta');
  fs.writeFileSync(path.join(root, 'server.ts'), 'fuentes');

  const app = express();
  serveSite(app, root);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return (address) => fetch(`http://127.0.0.1:${server.address().port}${address}`);
}

test('el inicio abre el monitor, también con parámetros', async (t) => {
  const visit = await openSite(t);
  for (const address of ['/', '/?origen=whatsapp', '/index.html']) {
    const res = await visit(address);
    assert.equal(res.status, 200, address);
    assert.equal(await res.text(), 'el monitor', address);
  }
});

test('una dirección que no existe responde 404 con su página y nadie la guarda en caché', async (t) => {
  const visit = await openSite(t);
  for (const address of ['/no-existe', '/carpeta/no-existe', '/assets/main-viejo.js', '/api']) {
    const res = await visit(address);
    assert.equal(res.status, 404, address);
    assert.equal(res.headers.get('cache-control'), 'no-store', address);
    assert.match(res.headers.get('content-type'), /^text\/html/, address);
    assert.match(await res.text(), /<title>Página no encontrada/, address);
  }
});

test('las fuentes y el .env no se publican', async (t) => {
  const visit = await openSite(t);
  for (const address of ['/.env', '/server.ts', '/../.env', '/%2e%2e/.env']) {
    const res = await visit(address);
    assert.equal(res.status, 404, address);
    assert.doesNotMatch(await res.text(), /secreta|fuentes/, address);
  }
});

test('la página 404 está en los idiomas del monitor y siempre lleva a él', () => {
  const html = fs.readFileSync('404.html', 'utf8');
  const [, supported] = fs.readFileSync('desing/scripts/i18n.js', 'utf8').match(/const SUPPORTED = \[(.+)\];/);
  const languages = supported.match(/\w+/g);
  const sections = [...html.matchAll(/<section lang="(\w+)">(.+?)<\/section>/gs)];
  assert.deepEqual(sections.map(([, lang]) => lang), languages);
  for (const [, lang, body] of sections) assert.match(body, /<h1>.+<\/h1>[\s\S]+<a href="\/">/, lang);
});
