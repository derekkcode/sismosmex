import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { channelAudience, QuakeReporter } from '../src/server/whatsapp/quake-reporter.ts';
import { channelInfo, WhatsAppClient } from '../src/server/whatsapp/whatsapp-client.ts';
import { WhatsAppReports } from '../src/server/whatsapp/whatsapp-reports.ts';

const NOW = Date.UTC(2026, 11, 9, 1, 30);
const SETTLE_MS = 45_000;
const CHANNEL = { id: '120363000000000000@newsletter', name: 'Canal', link: '', enabled: true, minMagnitude: 0, sent: [], tsunamis: [] };

const quake = (changes = {}) => ({
  id: 'eq-1', timeEpoch: Date.now() - 60_000, latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 3.4, maxIntensity: 2,
  location: '66 km al Suroeste de Pinotepa Nacional, Oaxaca', status: 'CONFIRMED', confirmationBasis: 'NETWORK', ...changes,
});

/** Los grupos y el canal reciben los mismos sismos, cada uno con sus reglas */
function createReporters(t, channel = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
  t.mock.method(console, 'log', () => {});
  const state = { enabled: true, groups: [{ id: 'a@g.us', name: 'A' }], minMagnitude: 4.5, sent: [], channel: { ...CHANNEL, sent: [], tsunamis: [], ...channel } };
  const sent = [];
  const send = async (jid, message) => sent.push({ jid, title: message.text.split('\n')[0], picture: message.picture });
  const groups = new QuakeReporter(state, () => {}, send, 0);
  const channelReporter = new QuakeReporter(state, () => {}, send, 0, channelAudience(state));
  const handle = (event) => [groups, channelReporter].forEach((reporter) => reporter.handleEvent(event));
  const settle = async (ms = SETTLE_MS) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const to = (jid) => sent.filter((message) => message.jid === jid).map(({ title }) => title);
  return { state, sent, handle, settle, channel: () => to(CHANNEL.id), groups: () => to('a@g.us') };
}

test('el canal recibe los sismos chicos de México y los preliminares del monitor, con su actualización', async (t) => {
  const { handle, settle, channel, groups, sent } = createReporters(t);
  handle(quake({ id: 'ssn-chico', confirmationBasis: 'SSN', magnitude: 3.1, latitude: 23.0, longitude: -109.8 }));
  await settle(0);
  assert.deepEqual(channel(), ['*Sismo M 3.1*'], 'el SSN se publica al momento');

  handle(quake());
  await settle(SETTLE_MS - 1);
  assert.deepEqual(channel(), ['*Sismo M 3.1*'], 'el preliminar espera a que la magnitud se estabilice');
  await settle(1);
  handle(quake({ confirmationBasis: 'SSN', magnitude: 3.6 }));
  await settle(0);
  assert.deepEqual(channel(), ['*Sismo M 3.1*', '*Sismo M 3.4*', '*Actualización: sismo M 3.6*']);
  assert.deepEqual(groups(), [], 'a los grupos solo llegan desde su magnitud mínima');
  assert.ok(sent.every(({ picture }) => picture?.image.length > 0), 'todos llevan su imagen');
});

test('del extranjero el canal solo recibe los sismos desde M 6.5', async (t) => {
  const { handle, settle, channel, groups } = createReporters(t);
  const japan = { latitude: 38.3, longitude: 142.4, confirmationBasis: 'SSN' };
  handle(quake({ id: 'japon-1', ...japan, magnitude: 6.4 }));
  handle(quake({ id: 'japon-2', ...japan, magnitude: 6.5, timeEpoch: Date.now() - 30 * 60_000 }));
  await settle(0);
  assert.deepEqual(channel(), ['*Sismo M 6.5*']);
  assert.deepEqual(groups(), ['*Sismo M 6.4*', '*Sismo M 6.5*'], 'los grupos siguen desde M 6');
});

test('el canal en pausa, sin elegir o con magnitud mínima no publica lo que no corresponde', async (t) => {
  const { state, handle, settle, channel } = createReporters(t, { minMagnitude: 3.5 });
  handle(quake({ id: 'chico', confirmationBasis: 'SSN', magnitude: 3.4 }));
  state.channel.enabled = false;
  handle(quake({ id: 'pausa', confirmationBasis: 'SSN', magnitude: 4, latitude: 19, longitude: -103 }));
  state.channel = null;
  handle(quake({ id: 'sin-canal', confirmationBasis: 'SSN', magnitude: 4, latitude: 17, longitude: -100 }));
  await settle();
  assert.deepEqual(channel(), []);
});

test('el canal se elige con su enlace, solo si el número lo administra, y tiene sus propios comandos', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-canal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  const reports = new WhatsAppReports(dir);
  const sent = [];
  reports.client.send = async (jid, { text }) => sent.push([jid, text.split('\n')[0]]);
  reports.client.publish = async (jid, { text }) => sent.push([jid, text.split('\n')[0]]) > 0;
  const channels = {
    propio: channelInfo({ id: CHANNEL.id, thread_metadata: { name: { text: 'SismosMex' }, invite: 'propio' }, viewer_metadata: { role: 'OWNER' } }),
    ajeno: channelInfo({ id: 'otro@newsletter', thread_metadata: { name: { text: 'Otro' } }, viewer_metadata: { role: 'SUBSCRIBER' } }),
  };
  reports.client.channel = async (code) => channels[code] ?? null;
  const run = async (...words) => {
    const lines = [];
    t.mock.method(console, 'log', (text) => lines.push(text));
    await reports.command(words, []);
    return lines.join('\n');
  };

  assert.match(await run('canal', 'activar'), /Primero elige el canal/);
  assert.match(await run('canal', 'https://whatsapp.com/channel/ajeno'), /no es administrador/);
  assert.match(await run('canal', 'https://whatsapp.com/channel/nada'), /No encontré/);
  assert.match(await run('canal', 'https://whatsapp.com/channel/propio'), /Canal elegido: SismosMex/);
  assert.deepEqual(
    [reports.state.channel.id, reports.state.channel.link, reports.state.channel.enabled, reports.state.channel.minMagnitude],
    [CHANNEL.id, 'https://whatsapp.com/channel/propio', false, 0],
  );
  assert.match(await run('canal', 'activar'), /todos los sismos de México.*extranjero desde M 6\.5 y las alertas de tsunami/);
  assert.match(await run('canal', 'magnitud', 'x'), /de 0 a 9/);
  assert.match(await run('canal', 'magnitud', '3,5'), /sismos de México desde M 3\.5/);
  assert.match(await run(), /Canal: SismosMex \(publicando\)/);
  assert.match(await run('canal', 'prueba'), /WhatsApp confirmó el reporte de prueba/);
  assert.deepEqual(sent.at(-1), [CHANNEL.id, '*PRUEBA: sismo M 5.2*']);

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'reportes.json'), 'utf8'));
  assert.equal(saved.channel.minMagnitude, 3.5);
  assert.match(await run('canal', 'quitar'), /Sin canal/);
  assert.equal(reports.state.channel, null);
});

/** WhatsApp simulado: guarda lo que se publica y contesta como el servidor */
async function fakeChannel(t, { rejectImage = false, upload = { url: 'https://mmg.whatsapp.net/n/x', direct_path: '/n/x', handle: 'h-123' } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const client = new WhatsAppClient(dir, () => false, { onOpen() {}, onOwnChatMessage() {}, onOwnGroupMessage() {}, onDirectMessage() {} });
  client.lib = await import('baileys');
  const nodes = [];
  const uploads = [];
  client.socket = {
    user: { id: '5215500000009:3@s.whatsapp.net' },
    refreshMediaConn: async () => ({ auth: 'a/b', hosts: [{ hostname: 'mmg.whatsapp.net' }] }),
    query: async (node) => {
      nodes.push(node);
      return { tag: 'ack', attrs: { id: node.attrs.id, ...(rejectImage && node.attrs.media_id ? { error: '479' } : {}) } };
    },
  };
  client.status = 'conectado';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    uploads.push({ url, init });
    return new Response(JSON.stringify(upload), { status: 200 });
  });
  t.mock.method(console, 'warn', () => {});
  const decode = (node) => client.lib.proto.Message.decode(node.content[0].content);
  return { client, nodes, uploads, decode };
}

const PICTURE = { image: Buffer.from('imagen jpeg'), thumbnail: Buffer.from('miniatura'), size: 1080 };

test('la imagen del canal se sube al servidor de canales y se publica con su identificador', async (t) => {
  const { client, nodes, uploads, decode } = await fakeChannel(t);
  assert.equal(await client.publish(CHANNEL.id, { text: '*Sismo M 4.1*', picture: PICTURE }), true);
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].url, /^https:\/\/mmg\.whatsapp\.net\/newsletter\/newsletter-image\/[\w-]+\?auth=a%2Fb&token=[\w-]+$/);
  assert.equal(nodes.length, 1);
  assert.deepEqual(nodes[0].attrs, { to: CHANNEL.id, id: nodes[0].attrs.id, type: 'media', media_id: 'h-123' });
  assert.deepEqual(nodes[0].content[0].attrs, { mediatype: 'image' });
  const { imageMessage } = decode(nodes[0]);
  assert.deepEqual([imageMessage.directPath, imageMessage.caption, imageMessage.mimetype], ['/n/x', '*Sismo M 4.1*', 'image/jpeg']);
  assert.equal(imageMessage.mediaKey?.length ?? 0, 0, 'las imágenes de los canales no van cifradas');
});

test('si WhatsApp rechaza la imagen del canal se publica solo el texto, y un texto rechazado es un error', async (t) => {
  const { client, nodes, decode } = await fakeChannel(t, { rejectImage: true });
  await client.send(CHANNEL.id, { text: '*Sismo M 4.1*', picture: PICTURE });
  assert.deepEqual(nodes.map(({ attrs }) => attrs.type), ['media', 'text']);
  assert.equal(decode(nodes[1]).extendedTextMessage.text, '*Sismo M 4.1*');

  client.socket.query = async (node) => ({ tag: 'ack', attrs: { id: node.attrs.id, error: '400' } });
  await assert.rejects(client.send(CHANNEL.id, { text: 'hola' }), /rechazó la publicación en el canal \(código 400\)/);
});

test('una subida fallida de la imagen del canal también deja el texto', async (t) => {
  const { client, nodes } = await fakeChannel(t, { upload: { error: 'sin permiso' } });
  assert.equal(await client.publish(CHANNEL.id, { text: 'hola', picture: PICTURE }), false);
  assert.deepEqual(nodes.map(({ attrs }) => attrs.type), ['text']);
});
