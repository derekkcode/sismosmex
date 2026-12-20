import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { formatInfoDuration, infoCommand, InfoMessages, parseInfoArgs } from '../src/server/seedlink/info-messages.ts';
import { parseChatCommand, WhatsAppReports } from '../src/server/whatsapp/whatsapp-reports.ts';

// Página mínima: el encabezado del reloj y los elementos que se le agregan
function fakeElement(tag) {
  const classes = new Set();
  return {
    tag, id: '', className: '', textContent: '', style: {}, children: [], attributes: {}, removed: false,
    classList: { add: (name) => classes.add(name), contains: (name) => classes.has(name) },
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); child.parent = this; return child; },
    remove() { this.removed = true; if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
  };
}
const header = fakeElement('div');
globalThis.document = {
  documentElement: {},
  createElement: fakeElement,
  getElementById: (id) => (id === 'topFloatingHeader' ? header : header.children.find((child) => child.id === id) ?? null),
};
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const asModuleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const uiSource = (await readFile(path.resolve('desing', 'scripts', 'seedlink-ui.js'), 'utf8')).replaceAll("from './", `from '${scriptsUrl}`);
const { SeedLinkUIManager } = await import(asModuleUrl(uiSource));
const { infoMessageShown, showInfoMessage } = await import(`${scriptsUrl}info-messages.js`);

const boxes = () => (header.children[0]?.children ?? []).filter((box) => !box.classList.contains('leaving'));

test('el mensaje lleva al final su duración y su color, en cualquier orden y en español o inglés', () => {
  const amarillo = { name: 'amarillo', background: '#facc15', foreground: '#111111' };
  assert.deepEqual(parseInfoArgs(['Hola', 'a', 'todos']), { text: 'Hola a todos', seconds: 30, color: amarillo });
  assert.deepEqual(parseInfoArgs(['Mantenimiento', 'a', 'las', '10', 'pm', '5m', 'azul']), {
    text: 'Mantenimiento a las 10 pm', seconds: 300, color: { name: 'azul', background: '#2563eb', foreground: '#ffffff' },
  });
  const swapped = parseInfoArgs(['"Prueba"', 'Red', '45s']);
  assert.equal(swapped.text, 'Prueba', 'sin las comillas');
  assert.equal(swapped.seconds, 45);
  assert.equal(swapped.color.name, 'rojo');
  assert.equal(parseInfoArgs(['Aviso', '2h']).seconds, 7200);
  assert.deepEqual(parseInfoArgs(['Aviso', '#fff']).color, { name: '#ffffff', background: '#ffffff', foreground: '#111111' }, 'letras oscuras sobre un color claro');
  assert.equal(parseInfoArgs(['Aviso', '#123456']).color.foreground, '#ffffff');
  assert.equal(parseInfoArgs(['azul']).text, 'azul', 'una sola palabra siempre es el mensaje');
  assert.equal(parseInfoArgs(['facade']).text, 'facade', 'sin # no es un color');

  assert.match(parseInfoArgs(['Aviso', '1']).error, /de 3 s a 24 h/);
  assert.match(parseInfoArgs(['Aviso', '25h']).error, /de 3 s a 24 h/);
  assert.match(parseInfoArgs(['x'.repeat(201)]).error, /hasta 200 letras/);
  assert.deepEqual([45, 300, 7200, 9000].map(formatInfoDuration), ['45 s', '5 min', '2 h', '2 h 30 min']);
});

test('hay un mensaje a la vez: uno nuevo lo reemplaza, se quita con info stop y termina solo', () => {
  let now = 1_000_000;
  const sent = [];
  const board = new InfoMessages((message) => sent.push(message), () => now);

  assert.match(infoCommand(['Hola', 'monitores', '10', 'verde'], board), /^Mensaje informativo en los monitores durante 10 s, en verde: "Hola monitores"\. No se envía a los grupos/);
  assert.deepEqual(sent[0], {
    type: 'info_message',
    serverTime: now,
    message: { id: sent[0].message.id, text: 'Hola monitores', color: 'verde', background: '#16a34a', foreground: '#ffffff', startedAt: now, expiresAt: now + 10_000 },
  });
  infoCommand(['Otro'], board);
  assert.equal(board.snapshot().text, 'Otro');
  assert.notEqual(sent[1].message.id, sent[0].message.id);

  assert.equal(infoCommand(['stop'], board), 'Mensaje informativo quitado de los monitores.');
  assert.deepEqual(sent.at(-1), { type: 'info_message', message: null, serverTime: now });
  assert.equal(board.snapshot(), null);

  infoCommand(['Breve', '5'], board);
  now += 5_000;
  assert.equal(board.snapshot(), null, 'ya terminó: un monitor que se abre ahora no lo ve');
  assert.match(infoCommand([], board), /No hay ningún mensaje informativo/);
  assert.match(infoCommand(['Aviso', '1'], board), /de 3 s a 24 h[^]*Uso: info/);
  assert.equal(sent.filter(({ message }) => message).length, 3, 'uno con error no llega a los monitores');
});

test('por WhatsApp, "info" pone el mensaje en los monitores y solo responde a quien lo pidió', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sismosmex-wa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  assert.deepEqual(parseChatCommand('Info Hola a todos 20 rojo'), { action: 'info', values: ['Hola', 'a', 'todos', '20', 'rojo'] });

  const reports = new WhatsAppReports(dir);
  const sent = [];
  const broadcasts = [];
  reports.client.send = async (jid, { text }) => sent.push([jid, text]);
  reports.infoMessages = new InfoMessages((message) => broadcasts.push(message));
  await reports.chatCommand('info Hola a todos 20 rojo', 'yo@lid');
  await reports.chatCommand('info stop', 'yo@lid');
  await reports.chatCommand('ayuda', 'yo@lid');

  assert.equal(broadcasts[0].message.text, 'Hola a todos');
  assert.equal(broadcasts[0].message.color, 'rojo');
  assert.equal(broadcasts[1].message, null);
  assert.deepEqual([...new Set(sent.map(([jid]) => jid))], ['yo@lid']);
  assert.match(sent[0][1], /^\[SismosMex\] Mensaje informativo en los monitores durante 20 s, en rojo: "Hola a todos"/);
  assert.match(sent[1][1], /quitado/);
  assert.match(sent[2][1], /`info \[mensaje\] \[duración\] \[color\]`/, 'aparece en la lista de comandos');
});

test('el monitor muestra el mensaje bajo el reloj y el narrador solo lee los que se publican con info', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = Object.create(SeedLinkUIManager.prototype);
  const spoken = [];
  manager.engine = { audioManager: { narrator: {}, narratePhrase: (text, options) => spoken.push([text, options]) } };
  const message = { id: 'info_1', text: '<b>Hola</b> a todos', color: 'azul', background: '#2563eb', foreground: '#ffffff', expiresAt: 31_000 };

  manager.handleWsMessage({ type: 'info_message', message, serverTime: 1_000 });
  assert.equal(header.children[0].id, 'infoMessageStack', 'va dentro del encabezado del reloj');
  assert.equal(boxes().length, 1);
  assert.equal(boxes()[0].textContent, '<b>Hola</b> a todos', 'el texto tal cual, nunca como HTML');
  assert.deepEqual(boxes()[0].style, { background: '#2563eb', color: '#ffffff' });
  assert.deepEqual(spoken, [['<b>Hola</b> a todos', { category: 'aviso', shareKey: 'aviso:info_1', shareWindowMs: 60000 }]]);

  // Al reconectarse sigue el mismo mensaje: no se vuelve a animar ni a leer
  manager.applyInfoMessage(message, 11_000);
  assert.equal(boxes().length, 1);
  assert.equal(spoken.length, 1);
  t.mock.timers.tick(19_999);
  assert.equal(infoMessageShown('server'), true);
  t.mock.timers.tick(1);
  assert.equal(infoMessageShown('server'), false, 'se quita al terminar su tiempo');

  manager.handleWsMessage({ type: 'info_message', message: { ...message, id: 'info_2' }, serverTime: 1_000 });
  manager.handleWsMessage({ type: 'info_message', message: null, serverTime: 2_000 });
  assert.equal(infoMessageShown('server'), false, '"info stop" lo quita');

  // El aviso de versión nueva usa el mismo recuadro amarillo, sin narrador
  spoken.length = 0;
  manager.showUpdateReloadNotification('Se encontró una versión nueva, actualizando página...');
  assert.equal(infoMessageShown('update'), true);
  assert.equal(boxes().at(-1).style.background, '#facc15');
  assert.equal(spoken.length, 0);

  // Un color que no es hexadecimal no llega al estilo
  showInfoMessage({ key: 'prueba', text: 'x', background: 'red;position:fixed', foreground: 'url(x)' });
  assert.deepEqual(boxes().at(-1).style, { background: '#facc15', color: '#111111' });
});
