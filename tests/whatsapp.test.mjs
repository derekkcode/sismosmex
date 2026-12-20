import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SeismicDetectorEngine } from '../src/server/seedlink/detector.ts';
import { buildReport, QuakeReporter } from '../src/server/whatsapp/quake-reporter.ts';
import { distanceToMexicoKm } from '../src/server/whatsapp/report-image.ts';
import { WhatsAppClient } from '../src/server/whatsapp/whatsapp-client.ts';
import { defaultWhatsAppDir, normalizePhone, parseChatCommand, phoneKey, WhatsAppReports } from '../src/server/whatsapp/whatsapp-reports.ts';

const NO_EVENTS = { onOpen() {}, onOwnChatMessage() {}, onOwnGroupMessage() {}, onDirectMessage() {} };

const NOW = Date.UTC(2026, 11, 9, 1, 30);
const SETTLE_MS = 45_000;

const quake = (changes = {}) => ({
  id: 'eq-1', timeEpoch: Date.now() - 60_000, latitude: 15.95, longitude: -98.47, depth: 18, magnitude: 5.2, maxIntensity: 4,
  location: '66 km al Suroeste de Pinotepa Nacional, Oaxaca', status: 'CONFIRMED', confirmationBasis: 'NETWORK', ...changes,
});

/** Reportero activado cuyo WhatsApp se puede desconectar */
function createReporter(t, changes = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
  const state = { enabled: true, groups: [{ id: 'a@g.us', name: 'A' }], minMagnitude: 4.5, sent: [], ...changes };
  const sent = [];
  const whatsapp = { online: true, brokenGroup: null };
  t.mock.method(console, 'warn', () => {});
  const reporter = new QuakeReporter(state, () => {}, async (groupId, message) => {
    if (!whatsapp.online || groupId === whatsapp.brokenGroup) throw new Error('sin conexión');
    sent.push({ groupId, ...message });
  }, 0);
  const settle = async (ms = SETTLE_MS) => {
    t.mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { reporter, state, sent, whatsapp, settle, titles: () => sent.map(({ text }) => text.split('\n')[0]) };
}

test('un sismo fuerte que confirma el monitor se reporta una sola vez, con la magnitud más reciente y su imagen', async (t) => {
  const { reporter, sent, settle, titles } = createReporter(t);
  reporter.handleEvent(quake());
  await settle(SETTLE_MS - 1);
  assert.equal(sent.length, 0, 'espera a que la magnitud se estabilice');
  reporter.handleEvent(quake({ magnitude: 5.6 }));
  await settle(1);
  assert.deepEqual(titles(), ['*Sismo M 5.6*']);
  assert.deepEqual([...sent[0].picture.image.subarray(0, 2)], [0xff, 0xd8]);

  reporter.handleEvent(quake({ magnitude: 5.7 }));
  reporter.handleEvent(quake({ id: 'eq-fusionado', latitude: 16.1 }));
  await settle();
  assert.equal(sent.length, 1);
});

test('una simulación nunca llega al grupo', async (t) => {
  const { reporter, sent, settle } = createReporter(t);
  const detector = Object.create(SeismicDetectorEngine.prototype);
  const statuses = [];
  detector.activePreliminaryIds = new Set();
  detector.onEventDetectedCallback = (event) => {
    statuses.push(event.status);
    reporter.handleEvent(event);
  };
  detector.simulateSeismicEvent({ magnitude: 8.1, confirmationBasis: 'NETWORK' });
  await settle(10_000);
  detector.simulateSeismicEvent({ magnitude: 7.5, status: 'CONFIRMED', confirmationBasis: 'SSN' });
  await settle(120_000);
  assert.deepEqual(statuses, ['PRELIMINARY', 'CONFIRMED', 'CONFIRMED']);
  assert.equal(sent.length, 0);
});

test('solo se reportan sismos del SSN, o del monitor arriba de 5.0, recientes y en México', async (t) => {
  const { reporter, state, sent, settle, titles } = createReporter(t);
  const ssn = { confirmationBasis: 'SSN' };
  const guatemala = { latitude: 14.63, longitude: -90.51 };
  const ignored = [
    quake({ magnitude: 5 }),
    quake({ magnitude: 4.8, confirmationBasis: 'S_WAVE' }),
    quake({ status: 'PRELIMINARY' }),
    quake({ confirmationBasis: undefined }),
    quake({ confirmationBasis: 'USGS' }),
    quake({ isInter: true, magnitude: 7 }),
    quake({ ...ssn, magnitude: 4.4 }),
    quake({ ...ssn, timeEpoch: NOW - 61 * 60_000 }),
    quake({ ...ssn, ...guatemala }),
  ];
  for (const event of ignored) {
    reporter.handleEvent(event);
    await settle();
  }
  const { groups } = state;
  state.enabled = false;
  reporter.handleEvent(quake(ssn));
  state.enabled = true;
  state.groups = [];
  reporter.handleEvent(quake(ssn));
  await settle();
  assert.equal(sent.length, 0);

  state.groups = groups;
  reporter.handleEvent(quake({ ...ssn, magnitude: 4.5 }));
  reporter.handleEvent(quake({ id: 'eq-2', ...guatemala, magnitude: 6.4, confirmationBasis: 'S_WAVE' }));
  reporter.handleEvent(quake({ id: 'eq-3', latitude: 19, longitude: -103, magnitude: 5.1 }));
  await settle();
  assert.deepEqual(titles(), ['*Sismo M 4.5*', '*Sismo M 6.4*', '*Sismo M 5.1*']);
  assert.equal(distanceToMexicoKm(19.43, -99.13), 0);
});

test('el reporte llega a los tres grupos, y uno que falla no detiene a los demás ni se repite', async (t) => {
  const groups = ['a', 'b', 'c'].map((name) => ({ id: `${name}@g.us`, name }));
  const { reporter, sent, whatsapp, settle } = createReporter(t, { groups });
  whatsapp.brokenGroup = 'b@g.us';
  reporter.handleEvent(quake({ confirmationBasis: 'SSN' }));
  await settle(0);
  assert.deepEqual(sent.map(({ groupId }) => groupId), ['a@g.us', 'c@g.us']);
  whatsapp.brokenGroup = null;
  await settle(60_000);
  assert.deepEqual(sent.map(({ groupId }) => groupId), ['a@g.us', 'c@g.us', 'b@g.us']);
  await settle(600_000);
  assert.equal(sent.length, 3);
});

test('el SSN se reporta al momento y actualiza una sola vez el reporte preliminar del monitor', async (t) => {
  const { reporter, settle, titles, sent } = createReporter(t);
  reporter.handleEvent(quake());
  await settle();
  reporter.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 4.3 }));
  reporter.handleEvent(quake({ confirmationBasis: 'SSN', magnitude: 4.9 }));
  await settle();
  assert.deepEqual(titles(), ['*Sismo M 5.2*', '*Actualización: sismo M 4.3*']);

  const far = { id: 'eq-2', latitude: 19, longitude: -103 };
  reporter.handleEvent(quake(far));
  reporter.handleEvent(quake({ ...far, confirmationBasis: 'SSN', magnitude: 5 }));
  await settle(0);
  assert.equal(sent.length, 3, 'sin espera');
  await settle();
  assert.equal(sent.length, 3, 'la espera anterior ya no envía');
  assert.match(sent[2].text, /Servicio Sismológico Nacional/);
});

test('un sismo del SSN que las estaciones no detectaron también se reporta', async (t) => {
  t.mock.method(console, 'log', () => {});
  const detector = Object.create(SeismicDetectorEngine.prototype);
  Object.assign(detector, { ssnHandled: new Set(), earthquakes: [], pipeline: { stations: [] } });
  const { reporter, settle, titles } = createReporter(t);
  detector.setOnSsnOnly((event) => reporter.handleEvent({ ...event, confirmationBasis: 'SSN' }));

  const published = quake({ id: 'eq-ssn-1', timeEpoch: NOW - 120_000, confirmationBasis: undefined, category: 'ssn', intensityKnown: false, maxIntensity: 0 });
  detector.reconcileWithSsn([published], NOW);
  detector.reconcileWithSsn([published], NOW + 60_000);
  await settle();
  assert.deepEqual(titles(), ['*Sismo M 5.2*']);
});

test('un sismo cancelado no se envía y, si ya se envió, se avisa a los grupos', async (t) => {
  const { reporter, sent, settle } = createReporter(t);
  reporter.handleEvent(quake());
  reporter.handleCancelled('eq-1');
  await settle();
  assert.equal(sent.length, 0);

  reporter.handleEvent(quake());
  await settle();
  reporter.handleCancelled('otro');
  reporter.handleCancelled('eq-1');
  await settle(0);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Corrección[\s\S]*M 5\.2[\s\S]*descartado/);
  assert.equal(sent[1].picture, undefined);
});

test('sin conexión el reporte espera, pero no se envía si ya es viejo', async (t) => {
  const { reporter, sent, whatsapp, settle } = createReporter(t);
  whatsapp.online = false;
  reporter.handleEvent(quake());
  await settle();
  assert.equal(sent.length, 0);
  whatsapp.online = true;
  await reporter.flush();
  await reporter.flush();
  assert.equal(sent.length, 1);

  whatsapp.online = false;
  reporter.handleEvent(quake({ id: 'eq-2', latitude: 19, longitude: -103 }));
  await settle();
  await settle(16 * 60_000);
  whatsapp.online = true;
  await reporter.flush();
  assert.equal(sent.length, 1);
});

test('un enjambre no satura al grupo, salvo por los sismos fuertes', async (t) => {
  const recent = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, sentMs: NOW, timeEpoch: 0, latitude: 0, longitude: 0, magnitude: 5, fromSsn: true }));
  const { reporter, settle, titles } = createReporter(t, { sent: recent });
  reporter.handleEvent(quake());
  reporter.handleEvent(quake({ id: 'eq-2', latitude: 19, longitude: -103, magnitude: 6.1 }));
  await settle();
  assert.deepEqual(titles(), ['*Sismo M 6.1*']);
});

test('el texto del reporte trae los datos del sismo, sin presentarse como alerta', () => {
  const { text } = buildReport(quake({ timeEpoch: Date.UTC(2026, 11, 9, 1, 28, 14) }), 'Sismo');
  assert.match(text, /^\*Sismo M 5\.2\*\n66 km al Suroeste de Pinotepa Nacional, Oaxaca\n/);
  assert.match(text, /8 de diciembre de 2026.*19:28:14 \(centro de México\)/);
  assert.match(text, /Profundidad: 18 km\nIntensidad máxima estimada: IV\n/);
  assert.match(text, /preliminar/);
  assert.doesNotMatch(text, /créditos/);
  assert.match(buildReport(quake({ confirmationBasis: 'SSN' }), 'Sismo').text, /sitio oficial del Servicio Sismológico Nacional \(http:\/\/www\.ssn\.unam\.mx\/\)[\s\S]*Todos los créditos corresponden al SSN\.$/);
  assert.doesNotMatch(text, /alerta/i);
  assert.doesNotMatch(buildReport(quake({ intensityKnown: false }), 'Sismo').text, /Intensidad/);
});

test('los comandos exigen elegir y activar los grupos, y los ajustes se conservan', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = [];
  t.mock.method(console, 'log', (line) => output.push(line));
  const reports = new WhatsAppReports(dir);
  const run = async (...args) => {
    await reports.command(args, []);
    return output.at(-1);
  };

  assert.match(await run(), /Estado: sin vincular[\s\S]*sin elegir[\s\S]*en pausa/);
  assert.match(await run('activar'), /elige los grupos/);
  assert.match(await run('pruebwhatsapp', 'prueba'), /No entendí "pruebwhatsapp"/);
  assert.match(await run('grupos'), /no está conectado/);
  assert.match(await run('grupo', '1'), /Primero/);

  // La prueba va al propio número, aunque aún no haya sismos
  const testMessages = [];
  reports.client.ownChat = async () => 'yo@s.whatsapp.net';
  reports.client.send = async (jid, message) => testMessages.push([jid, message.text.split('\n')[0]]);
  await run('prueba');
  assert.deepEqual(testMessages, [['yo@s.whatsapp.net', '*PRUEBA: sismo M 5.2*']]);

  reports.listedGroups = ['A', 'B', 'C', 'D'].map((name) => ({ id: `${name}@g.us`, name, members: 438 }));
  assert.match(await run('grupo', '2', '9'), /números de la lista/);
  assert.match(await run('grupo', '1', '2', '3', '4'), /hasta 3/);
  assert.match(await run('grupo', '2,', '4', '2'), /B \(438 personas\)[\s\S]*D \(438 personas\)/);
  assert.equal(reports.state.enabled, false);
  assert.match(await run('magnitud', 'x'), /de 2 a 9/);
  await run('magnitud', '4,8');
  assert.match(await run('activar'), /M 4\.8 y alertas de tsunami en: B, D/);

  const { enabled, groups, minMagnitude } = new WhatsAppReports(dir).state;
  assert.deepEqual([enabled, groups.map(({ id }) => id), minMagnitude], [true, ['B@g.us', 'D@g.us'], 4.8]);
  await run('grupos', '1');
  assert.equal(reports.state.enabled, false, 'cambiar de grupos pausa los reportes');

  // Sin que el servidor lo inicie no prepara nada
  await run('activar');
  reports.handleEvent(quake());
  assert.equal(reports.reporter.pending.size, 0);
});

test('si WhatsApp cierra la sesión se borra; con otros cortes se reconecta', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'creds.json'), JSON.stringify({ me: { id: '1@s.whatsapp.net', lid: '2@lid' } }));
  const client = new WhatsAppClient(dir, () => false, NO_EVENTS);
  const connect = t.mock.method(client, 'connect', async () => {});
  assert.equal(client.status, 'desconectado');

  client.handleClose(428);
  assert.equal(client.status, 'conectando');
  t.mock.timers.tick(2000);
  assert.equal(connect.mock.callCount(), 1);
  client.handleClose(440);
  t.mock.timers.tick(600_000);
  assert.equal(connect.mock.callCount(), 1, 'otro programa usa la sesión: no se pelea por ella');

  client.handleClose(401);
  assert.equal(client.status, 'sin vincular');
  assert.equal(fs.existsSync(dir), false);
});

test('sin consola: la sesión va al volumen de Railway y el número se vincula con un código', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  assert.equal(defaultWhatsAppDir({ WHATSAPP_DIR: '/a', RAILWAY_VOLUME_MOUNT_PATH: '/data' }), '/a');
  assert.equal(defaultWhatsAppDir({ RAILWAY_VOLUME_MOUNT_PATH: '/data' }), path.join('/data', 'whatsapp'));
  assert.equal(defaultWhatsAppDir({}), path.join(os.homedir(), '.sismosmex', 'whatsapp'));
  assert.equal(normalizePhone('+52 1 (55) 1234-5678'), '5215512345678');
  assert.equal(normalizePhone('5512345678'), '', 'sin código de país');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Pedir el código ya guarda el número, pero aún no está vinculado
  fs.writeFileSync(path.join(dir, 'creds.json'), JSON.stringify({ me: { id: '5215512345678@s.whatsapp.net', name: '~' } }));
  const client = new WhatsAppClient(dir, () => false, NO_EVENTS);
  assert.equal(client.isLinked, false);
  const connect = t.mock.method(client, 'connect', async () => {});
  client.pairing = { phone: '5215512345678', codes: 1 };
  client.handleClose(408);
  t.mock.timers.tick(2000);
  assert.equal(connect.mock.callCount(), 1, 'el código venció: se pide otro');
  client.pairing.codes = 3;
  client.handleClose(408);
  t.mock.timers.tick(600_000);
  assert.equal(connect.mock.callCount(), 1, 'no se piden códigos sin fin');
});

test('se atienden los mensajes del número consigo mismo, sus reportes en los grupos y los chats directos', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const client = new WhatsAppClient(dir, (jid) => jid === 'grupo@g.us', {
    onOpen() {},
    onOwnChatMessage: (text, chat) => seen.push(['chat', text, chat]),
    onOwnGroupMessage: (text, group) => seen.push(['grupo', text, group]),
    onDirectMessage: (text, chat, sender) => seen.push(['directo', text, chat, sender]),
  });
  client.lib = await import('baileys');
  const lids = { '999@lid': '5215500000002@s.whatsapp.net' };
  const socket = {
    user: { id: '5215512345678:3@s.whatsapp.net', lid: '123456:3@lid' },
    signalRepository: { lidMapping: { getPNForLID: async (lid) => lids[lid] ?? null } },
  };
  const now = Math.floor(Date.now() / 1000);
  const receive = (id, remoteJid, message, { fromMe = true, time = now } = {}) =>
    client.handleMessage(socket, { key: { id, remoteJid, fromMe }, messageTimestamp: time, message });

  await receive('1', '123456@lid', { conversation: 'grupos' });
  await receive('1', '123456@lid', { conversation: 'grupos' });
  await receive('2', '5215512345678@s.whatsapp.net', { extendedTextMessage: { text: ' activar ' } });
  await receive('4', '5215500000001@s.whatsapp.net', { conversation: 'pausar' });
  await receive('5', '123456@lid', { conversation: 'pausar' }, { time: now - 3600 });
  await receive('6', 'grupo@g.us', { imageMessage: { caption: '*Sismo M 5.1*' } });
  client.remember('7');
  await receive('7', '123456@lid', { conversation: '[SismosMex] Grupos:' });
  // Otras personas: solo los chats directos, con su número aunque WhatsApp solo dé su LID
  await receive('8', '5215500000001@s.whatsapp.net', { conversation: 'estado' }, { fromMe: false });
  await receive('9', '999@lid', { conversation: 'grupos' }, { fromMe: false });
  await receive('10', '888@lid', { conversation: 'grupos' }, { fromMe: false });
  await receive('11', 'grupo@g.us', { conversation: 'pausar' }, { fromMe: false });
  assert.deepEqual(seen, [
    ['chat', 'grupos', '123456@lid'],
    ['chat', 'activar', '5215512345678@s.whatsapp.net'],
    ['grupo', '*Sismo M 5.1*', 'grupo@g.us'],
    ['directo', 'estado', '5215500000001@s.whatsapp.net', '5215500000001'],
    ['directo', 'grupos', '999@lid', '5215500000002'],
  ]);
});

test('los comandos del chat responden en el mismo chat, y la computadora le deja los envíos a otro servidor', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  assert.deepEqual(parseChatCommand('Grupo 1 2'), { action: 'grupo', values: ['1', '2'] });
  assert.deepEqual(parseChatCommand('whatsapp'), { action: 'estado', values: [] });
  assert.equal(parseChatCommand('hola, nota para mí'), null);
  assert.equal(parseChatCommand('*PRUEBA: sismo M 5.2*'), null);

  const reports = new WhatsAppReports(dir);
  const sent = [];
  reports.client.send = async (jid, { text }) => sent.push([jid, text]);
  reports.client.ownChat = async () => 'yo@s.whatsapp.net';
  reports.client.groups = async () => [{ id: 'A@g.us', name: 'A', members: 438 }];
  for (const text of ['hola', 'grupos', 'grupo 1', 'activar', 'whatsapp hola']) await reports.chatCommand(text, 'yo@lid');
  assert.deepEqual(sent.map(([jid]) => jid), ['yo@lid', 'yo@lid', 'yo@lid', 'yo@lid']);
  assert.match(sent[0][1], /^\[SismosMex\] Grupos:\n {2}1\. A \(438 personas\)/);
  assert.match(sent[2][1], /Reportes activados/);
  assert.match(sent[3][1], /No entendí "hola"/);
  assert.equal(reports.state.enabled, true);

  await reports.reportFromAnotherServer('Hola grupo');
  assert.equal(reports.state.enabled, true);
  await reports.reportFromAnotherServer('*Sismo M 4.8*\n12 km al Sur de Pinotepa');
  assert.equal(reports.state.enabled, false);
  assert.match(sent.at(-1)[1], /^\[SismosMex\] Otro servidor/);
});

test('el comando alerta hace sonar la alerta sísmica en los monitores, sin enviar nada a los grupos', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  assert.deepEqual(parseChatCommand('Alerta 30'), { action: 'alerta', values: ['30'] });

  const reports = new WhatsAppReports(dir);
  const sent = [];
  const alerts = [];
  reports.client.send = async (jid, { text }) => sent.push([jid, text]);
  reports.onSeismicAlert = (seconds) => alerts.push(seconds);
  for (const text of ['alerta', 'alerta 30', 'alerta stop', 'alerta 2', 'alerta mucho']) await reports.chatCommand(text, 'yo@lid');

  assert.deepEqual(alerts, [45, 30, 0], 'por omisión 45 s; "stop" la detiene; fuera de 5 a 300 s no suena');
  assert.deepEqual([...new Set(sent.map(([jid]) => jid))], ['yo@lid'], 'solo responde a quien lo pidió');
  assert.match(sent[1][1], /^\[SismosMex\] Alerta sísmica sonando en los monitores conectados durante 30 s/);
  assert.match(sent[2][1], /detenida/);
  assert.match(sent[3][1], /de 5 a 300/);
});

test('solo los administradores dan comandos por WhatsApp, y la prueba puede ir a un grupo de prueba', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  assert.equal(phoneKey('5215500000001'), phoneKey('+52 55 0000 0001'));
  assert.notEqual(phoneKey('15500000001'), phoneKey('525500000001'));

  const reports = new WhatsAppReports(dir);
  const sent = [];
  reports.client.send = async (jid, { text }) => sent.push([jid, text.split('\n')[0]]);
  reports.client.ownChat = async () => 'yo@s.whatsapp.net';
  reports.client.groups = async () => ['A', 'B'].map((name) => ({ id: `${name}@g.us`, name, members: 5 }));
  const direct = (text, sender) => reports.client.events.onDirectMessage(text, `${sender}@s.whatsapp.net`, sender);
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  direct('estado', '5215500000001');
  await settle();
  assert.equal(sent.length, 0, 'un número que no es administrador no recibe respuesta');

  await reports.command(['admin', 'agregar', '+52', '55', '0000', '0001'], []);
  assert.equal(reports.isAdmin('5215500000001'), true);
  direct('hola', '5215500000001');
  await settle();
  assert.deepEqual(sent.at(-1), ['5215500000001@s.whatsapp.net', '[SismosMex] No entendí "hola". Los comandos son:']);

  // Sin grupo de prueba, la prueba llega a quien la pide
  direct('prueba', '5215500000001');
  await settle();
  await settle();
  assert.deepEqual(sent.slice(-2).map(([jid]) => jid), ['5215500000001@s.whatsapp.net', '5215500000001@s.whatsapp.net']);
  assert.match(sent.at(-1)[1], /a este chat/);

  await reports.command(['grupos'], []);
  await reports.command(['grupo', 'prueba', '2'], []);
  assert.deepEqual(reports.state.testGroup, { id: 'B@g.us', name: 'B' });
  assert.deepEqual(reports.state.groups, [], 'el grupo de prueba no recibe reportes reales');
  await reports.command(['prueba'], []);
  assert.deepEqual(sent.at(-1), ['B@g.us', '*PRUEBA: sismo M 5.2*']);
  await reports.command(['prueba', 'tsunami'], []);
  assert.deepEqual(sent.at(-1), ['B@g.us', '*PRUEBA: alerta de tsunami*']);
  await reports.command(['grupo', 'prueba', 'quitar'], []);
  assert.equal(reports.state.testGroup, null);

  await reports.command(['admin', 'quitar', '525500000001'], []);
  assert.equal(reports.isAdmin('5215500000001'), false);
  process.env.WHATSAPP_ADMINS = '525500000003';
  t.after(() => delete process.env.WHATSAPP_ADMINS);
  assert.equal(reports.isAdmin('5215500000003'), true, 'también los de la variable WHATSAPP_ADMINS');
});

test('por WhatsApp la lista de comandos va por secciones y sin la palabra whatsapp', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = [];
  t.mock.method(console, 'log', (line) => output.push(line));
  const reports = new WhatsAppReports(dir);
  const sent = [];
  reports.client.send = async (_jid, { text }) => sent.push(text);
  await reports.chatCommand('ayuda', 'yo@lid');
  await reports.chatCommand('canal', 'yo@lid');
  const [help, channel] = sent;

  assert.match(help, /^\[SismosMex\] \*Estado:\* /, 'empieza con la marca del bot: no se lee como comando');
  assert.equal(parseChatCommand(help), null);
  for (const section of ['*Sismos*', '*Reportes en los grupos*', '*Canal*', '*Número*']) assert.ok(help.includes(section), section);
  assert.ok(help.indexOf('`cancelar [código]`') < help.indexOf('`activar`'), 'los comandos de sismos van primero');
  assert.match(help, /`alerta \[segundos\]`/);
  assert.doesNotMatch(help, /whatsapp (vincular|grupos|cancelar|alerta)|`vincular/, 'sin "whatsapp" delante, y sin vincular (ya está vinculado)');
  assert.doesNotMatch(channel, /whatsapp canal/);
  assert.match(channel, /canal \[enlace\]/);

  // En la consola del servidor sigue la lista de siempre, con "whatsapp" delante
  await reports.command([], []);
  assert.match(output.at(-1), /whatsapp cancelar \[código\]/);
});
