import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DiscordReports } from '../src/server/discord/discord-reports.ts';
import { parseWebhooks, sendToDiscord } from '../src/server/discord/discord-webhook.ts';
import { buildDrill } from '../src/server/tsunami/tsunami-service.ts';
import { parseChatCommand } from '../src/server/whatsapp/whatsapp-reports.ts';

const NOW = Date.UTC(2026, 11, 22, 3, 0);
const SETTLE_MS = 45_000;
const TOKEN = 'token-de-prueba_1';
const LINK = `https://discord.com/api/webhooks/111/${TOKEN}`;

const quake = (changes = {}) => ({
  id: 'eq-1', timeEpoch: Date.now() - 60_000, latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 3.4, maxIntensity: 2,
  location: '66 km al Suroeste de Pinotepa Nacional, Oaxaca', status: 'CONFIRMED', confirmationBasis: 'NETWORK', ...changes,
});

/** Un Discord que lee los mensajes como llegan por la red (multipart) y guarda lo que se vería en el canal */
function fakeDiscord() {
  const posted = [];
  const calls = [];
  const answers = [];
  const request = async (url, init) => {
    const incoming = new Request(url, init);
    const { pathname, searchParams } = new URL(url);
    const form = await incoming.formData();
    const payload = JSON.parse(form.get('payload_json'));
    const file = form.get('files[0]');
    calls.push({ method: incoming.method, pathname, wait: searchParams.get('wait'), thread: searchParams.get('thread_id'), agent: incoming.headers.get('user-agent') });
    const planned = answers.shift();
    if (planned) return Response.json(planned.body ?? {}, { status: planned.status });
    const content = { embed: payload.embeds[0], mentions: payload.allowed_mentions.parse, imageBytes: file?.size ?? 0, attachments: payload.attachments };
    const id = pathname.match(/\/messages\/(\d+)$/)?.[1];
    if (!id) {
      posted.push({ id: String(posted.length + 1), ...content });
      return Response.json({ id: String(posted.length) });
    }
    const message = posted.find((candidate) => candidate.id === id && !candidate.deleted);
    if (!message) return Response.json({ code: 10008 }, { status: 404 });
    Object.assign(message, content);
    return Response.json({ id });
  };
  return { posted, calls, answers, request, titles: () => posted.map(({ embed }) => embed.title) };
}

function createReports(t, { links = LINK, active = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
  const logs = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args.map(String).join(' ')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const discord = fakeDiscord();
  const create = () => {
    const reports = new DiscordReports(links, dir, discord.request, 0);
    reports.start();
    return reports;
  };
  // El envío es real (multipart), así que se cede el paso hasta que termine; cada pausa entre mensajes es de 500 ms
  const settle = async (ms = 0) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 25; j++) await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(500);
    }
  };
  const reports = create();
  const ready = active ? reports.command(['activar'], []) : Promise.resolve();
  return { reports, create, dir, logs, settle, ready, ...discord };
}

test('el enlace del webhook se valida y admite varios canales e hilos', () => {
  const { webhooks, invalid } = parseWebhooks(`${LINK}, https://ptb.discord.com/api/v10/webhooks/222/otro?thread_id=333 http://discord.com/api/webhooks/4/a https://ejemplo.com/api/webhooks/5/b hola`);
  assert.deepEqual(webhooks, [{ id: '111', token: TOKEN, threadId: '' }, { id: '222', token: 'otro', threadId: '333' }]);
  assert.equal(invalid, 3);
  assert.deepEqual(parseWebhooks(''), { webhooks: [], invalid: 0 });
});

test('el preliminar se publica con su imagen y se corrige en el mismo mensaje con los datos del SSN', async (t) => {
  const { reports, ready, settle, posted, calls } = createReports(t);
  await ready;
  reports.handleEvent(quake());
  await settle(SETTLE_MS - 10_000);
  assert.equal(posted.length, 0, 'el preliminar espera a que la magnitud se estabilice');
  await settle(10_000);
  assert.equal(posted.length, 1);
  const [message] = posted;
  assert.equal(message.embed.title, 'Sismo M 3.4');
  assert.match(message.embed.description, /Pinotepa Nacional, Oaxaca[\s\S]*centro de México\), <t:\d{10}:R>/);
  assert.match(message.embed.footer.text, /preliminar/);
  assert.equal(message.embed.image.url, 'attachment://sismo.jpg');
  assert.ok(message.imageBytes > 10_000, 'lleva la imagen del epicentro');
  assert.deepEqual(message.mentions, [], 'un reporte no puede mencionar a nadie');
  assert.deepEqual([calls[0].method, calls[0].wait], ['POST', 'true']);

  reports.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 3.8 }));
  await settle();
  assert.equal(posted.length, 1, 'no se repite el sismo');
  assert.equal(posted[0].embed.title, 'Actualización: sismo M 3.8');
  assert.match(posted[0].embed.footer.text, /Servicio Sismológico Nacional/);
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(posted[0].attachments.length, 1, 'la imagen nueva reemplaza a la anterior');
});

test('un sismo cancelado se corrige en su mensaje y se avisa aparte', async (t) => {
  const { reports, ready, settle, posted, titles } = createReports(t);
  await ready;
  reports.handleEvent(quake());
  await settle(SETTLE_MS);
  reports.handleCancelled('eq-1');
  await settle();
  assert.deepEqual(titles(), ['Corrección', 'Corrección']);
  assert.match(posted[0].embed.description, /M 3\.4 .* fue descartado/);
  assert.equal(posted[0].imageBytes, 0, 'ya no se ve la imagen del sismo');
  reports.handleCancelled('otro');
  await settle();
  assert.equal(posted.length, 2, 'cancelar algo que no se publicó no envía nada');
});

test('si alguien borró el mensaje, la actualización se publica de nuevo', async (t) => {
  const { reports, ready, settle, posted } = createReports(t);
  await ready;
  reports.handleEvent(quake());
  await settle(SETTLE_MS);
  posted[0].deleted = true;
  reports.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 3.8 }));
  await settle();
  assert.equal(posted[1].embed.title, 'Actualización: sismo M 3.8');
});

test('las reglas son las del canal: México completo, del extranjero desde M 6.5 y la magnitud mínima elegida', async (t) => {
  const { reports, ready, settle, titles } = createReports(t);
  await ready;
  const japan = { latitude: 38.3, longitude: 142.4, confirmationBasis: 'SSN' };
  reports.handleEvent(quake({ id: 'a', confirmationBasis: 'SSN', magnitude: 2.1 }));
  reports.handleEvent(quake({ id: 'b', ...japan, magnitude: 6.4 }));
  reports.handleEvent(quake({ id: 'c', ...japan, magnitude: 6.6, timeEpoch: Date.now() - 30 * 60_000 }));
  await settle();
  assert.deepEqual(titles(), ['Sismo M 2.1', 'Sismo M 6.6']);
  assert.match(await reports.command(['magnitud', '4,5'], []), /desde M 4.5/);
  reports.handleEvent(quake({ id: 'd', confirmationBasis: 'SSN', magnitude: 4.4, latitude: 19, longitude: -103 }));
  await settle();
  assert.equal(titles().length, 2);
});

test('las simulaciones y los simulacros nunca se publican', async (t) => {
  const { reports, ready, settle, posted } = createReports(t);
  await ready;
  reports.handleEvent(quake({ id: 'sim-1', magnitude: 8, confirmationBasis: 'SIMULATION' }));
  reports.handleEvent(quake({ id: 'sim-2', magnitude: 8, confirmationBasis: undefined }));
  reports.handleTsunami({ alerts: [buildDrill()], updatedAt: '' });
  reports.handleTsunami({ alerts: [{ ...buildDrill(), drill: false, simulated: true }], updatedAt: '' });
  await settle(SETTLE_MS);
  assert.equal(posted.length, 0);
});

test('las alertas de tsunami reales se publican y se avisa cuando terminan', async (t) => {
  const { reports, ready, settle, posted, titles } = createReports(t);
  await ready;
  const alert = { ...buildDrill(), drill: false, simulated: false };
  reports.handleTsunami({ alerts: [alert], updatedAt: '' });
  await settle(1);
  assert.deepEqual(titles(), ['Alerta de tsunami']);
  assert.match(posted[0].embed.description, /\*\*Costas de México\*\*/, 'las negritas usan el formato de Discord');
  assert.ok(posted[0].imageBytes > 10_000);
  reports.handleTsunami({ alerts: [], updatedAt: '' });
  await settle();
  assert.deepEqual(titles(), ['Alerta de tsunami', 'Fin de la alerta de tsunami']);
  assert.notEqual(posted[0].embed.color, posted[1].embed.color);
});

test('sin enlace, en pausa o antes de arrancar no se publica nada, y la prueba solo sale cuando se pide', async (t) => {
  const { reports, settle, posted, titles } = createReports(t, { active: false });
  reports.handleEvent(quake({ confirmationBasis: 'SSN' }));
  await settle(SETTLE_MS);
  assert.equal(posted.length, 0, 'en una computadora empieza en pausa');
  const answer = reports.command(['prueba'], []);
  await settle();
  assert.match(await answer, /Prueba publicada en Discord \(1 canal\)/);
  const tsunami = reports.command(['prueba', 'tsunami'], []);
  await settle();
  await tsunami;
  assert.match(titles()[0], /^PRUEBA: sismo M 5\.2/);
  assert.equal(titles()[1], 'PRUEBA: alerta de tsunami');
  assert.match(posted[1].embed.description, /^\*Esto es una prueba/);
  assert.match(await new DiscordReports('', os.tmpdir(), async () => assert.fail('no debe enviar')).command(['prueba'], []), /DISCORD_WEBHOOK_URL/);
});

test('al reiniciar el servidor no se repiten los sismos y se sigue corrigiendo el mismo mensaje', async (t) => {
  const { reports, create, ready, settle, posted, dir } = createReports(t);
  await ready;
  reports.handleEvent(quake());
  await settle(SETTLE_MS);
  const restarted = create();
  restarted.handleEvent(quake());
  restarted.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 3.8 }));
  await settle(SETTLE_MS);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].embed.title, 'Actualización: sismo M 3.8');
  assert.ok(!fs.readFileSync(path.join(dir, 'reportes.json'), 'utf8').includes(TOKEN), 'el enlace no se guarda');
});

test('si Discord falla se reintenta sin repetir ni mostrar el enlace en los registros', async (t) => {
  const { reports, ready, settle, posted, answers, logs } = createReports(t);
  await ready;
  answers.push({ status: 500 });
  reports.handleEvent(quake());
  await settle(SETTLE_MS);
  assert.equal(posted.length, 0);
  // Mientras tanto llegan los datos del SSN: el preliminar atrasado ya no debe salir
  reports.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 3.8 }));
  await settle(60_000);
  await settle(60_000);
  assert.deepEqual(posted.map(({ embed }) => embed.title), ['Actualización: sismo M 3.8']);
  answers.push({ status: 404 });
  const answer = reports.command(['prueba'], []);
  await settle();
  assert.match(await answer, /No se pudo publicar la prueba en 1 de 1 canales.*ya no existe/);
  assert.ok(logs.some((line) => line.startsWith('[Discord] No se pudo enviar')), 'el registro dice que es de Discord');
  assert.ok(!logs.join('\n').includes(TOKEN));
});

test('espera lo que Discord pide cuando hay demasiados mensajes', async () => {
  const { request, answers, calls } = fakeDiscord();
  answers.push({ status: 429, body: { retry_after: 0.05 } });
  const [webhook] = parseWebhooks(`${LINK}?thread_id=9`).webhooks;
  const started = Date.now();
  assert.equal(await sendToDiscord(webhook, { title: 'Hola', description: 'x', color: 0 }, { request }), '1');
  assert.ok(Date.now() - started >= 45);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].thread, '9');
  answers.push({ status: 429, body: { retry_after: 600 } });
  await assert.rejects(sendToDiscord(webhook, { title: 'Hola', description: 'x', color: 0 }, { request }), /demasiados mensajes/);
});

test('discord también es un comando de WhatsApp', () => {
  assert.deepEqual(parseChatCommand('discord magnitud 4'), { action: 'discord', values: ['magnitud', '4'] });
});
