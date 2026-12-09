import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildAlerts, catEvents, parseCatBulletin, parsePtwcMessage } from '../src/server/tsunami/bulletins.ts';
import { buildDrill } from '../src/server/tsunami/tsunami-service.ts';
import { buildTsunamiMessage, TsunamiReporter } from '../src/server/whatsapp/tsunami-reporter.ts';

// Boletines reales del sismo M 7.4 de Chiapas (17 de julio de 2026)
const sample = (name) => fs.readFileSync(`src/server/tsunami/samples/${name}`, 'utf8');
const CAT = ['ALERTA_001_20260717_090502', 'SEGUIMIENTO_002_20260717_095640', 'SEGUIMIENTO_003_20260717_110847', 'CANCELACION_004_20260717_113239']
  .map((id) => parseCatBulletin(sample(`BOLETIN_${id}.xml`), sample(`BOLETIN_${id}.txt`)));
const PTWC = parsePtwcMessage(sample('PTWC_WEPA40_002.txt'), 'pacific');

const at = (time) => Date.parse(`2026-07-17T${time}Z`);
const SETTLE_MS = 60_000;
/** Estado del servicio de tsunamis con los primeros `count` boletines del CAT */
const stateWith = (count, now, ptwc = []) => ({ alerts: buildAlerts(catEvents(CAT.slice(0, count)), ptwc, now), sources: [] });

function createReporter(t, changes = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('15:06:00') });
  t.mock.method(console, 'log', () => {});
  const state = { enabled: true, groups: [{ id: 'a@g.us', name: 'A' }], minMagnitude: 4.5, sent: [], tsunamis: [], ...changes };
  const sent = [];
  const reporter = new TsunamiReporter(state, () => {}, (message) => sent.push(message.text));
  return { reporter, state, sent, titles: () => sent.map((text) => text.split('\n')[0]) };
}

test('una alerta de tsunami para México llega a los grupos con cada boletín nuevo y su fin', (t) => {
  const { reporter, state, titles } = createReporter(t);
  reporter.handleState(stateWith(1, at('15:06:00')));
  t.mock.timers.tick(SETTLE_MS - 1);
  assert.deepEqual(titles(), [], 'espera a que llegue la tabla de alturas');
  t.mock.timers.tick(1);
  assert.deepEqual(titles(), ['*Alerta de tsunami*']);

  reporter.handleState(stateWith(1, at('15:08:00')));
  reporter.handleState(stateWith(1, at('15:08:00'), [PTWC]));
  assert.equal(titles().length, 1, 'el mismo boletín no se repite');

  reporter.handleState(stateWith(2, at('16:00:00')));
  reporter.handleState(stateWith(3, at('17:10:00')));
  reporter.handleState(stateWith(4, at('17:40:00')));
  reporter.handleState(stateWith(4, at('17:41:00')));
  assert.deepEqual(titles(), ['*Alerta de tsunami*', '*Actualización: alerta de tsunami*', '*Actualización: alerta de tsunami*', '*Fin de la alerta de tsunami*']);
  assert.equal(state.tsunamis.length, 1);
  assert.equal(state.tsunamis[0].ended, true);
});

test('al reiniciar el servidor una alerta ya enviada no se repite', (t) => {
  const { reporter, state, sent } = createReporter(t);
  reporter.handleState(stateWith(1, at('15:06:00')));
  t.mock.timers.tick(SETTLE_MS);
  const restarted = new TsunamiReporter(JSON.parse(JSON.stringify(state)), () => {}, (message) => sent.push(message.text));
  restarted.handleState(stateWith(1, at('15:10:00')));
  t.mock.timers.tick(SETTLE_MS);
  assert.equal(sent.length, 1);
});

test('los simulacros, las alertas de otros países y los reportes en pausa no se envían', (t) => {
  const { reporter, state, sent } = createReporter(t);
  reporter.handleState({ alerts: [buildDrill(Date.now())], sources: [] });
  const abroad = { ...stateWith(1, at('15:06:00')).alerts[0], affectsMexico: false };
  reporter.handleState({ alerts: [abroad], sources: [] });
  t.mock.timers.tick(SETTLE_MS);
  assert.equal(sent.length, 0);

  state.enabled = false;
  reporter.handleState(stateWith(1, at('15:08:00')));
  t.mock.timers.tick(SETTLE_MS);
  assert.equal(sent.length, 0);
});

test('una alerta que termina antes de enviarse no llega a los grupos', (t) => {
  const { reporter, sent } = createReporter(t);
  reporter.handleState(stateWith(1, at('15:06:00')));
  reporter.handleState({ alerts: [], sources: [] });
  t.mock.timers.tick(SETTLE_MS);
  assert.equal(sent.length, 0);
});

test('el mensaje de tsunami trae su imagen, el peligro por estado, la indicación oficial y el crédito de las fuentes', () => {
  const [alert] = buildAlerts(catEvents(CAT.slice(0, 1)), [PTWC], at('15:10:00'));
  const { text, picture } = buildTsunamiMessage(alert);
  assert.deepEqual([...picture.image.subarray(0, 2)], [0xff, 0xd8], 'lleva la imagen con las costas en peligro');
  const lines = text.split('\n');
  assert.deepEqual(lines.slice(0, 3), ['*Alerta de tsunami*', 'Peligro alto en las costas de México', 'Sismo M 7.4: 135 km al Suroeste de Ciudad Hidalgo, Chiapas']);
  assert.match(text, /Hora del sismo: 17 de julio de 2026 a las 08:49:00 \(centro de México\)/);
  assert.match(text, /• Chiapas: peligro alto, olas de hasta 1\.05 m, llegada estimada 09:19/);
  assert.match(text, /• Oaxaca: precaución, olas de hasta 0\.31 m/);
  assert.match(text, /• Guerrero, Michoacán, Colima, Jalisco y Baja California Sur: cambio leve del mar, menos de 0\.3 m/);
  assert.match(text, /Otros países con peligro: Guatemala \(precaución\)/);
  assert.match(text, /Indicación del Centro de Alerta de Tsunamis: Mantener a la poblacion alejada de las playas/);
  assert.match(text, /Fuente: Centro de Alerta de Tsunamis de la Secretaría de Marina .* y Centro de Alerta de Tsunamis del Pacífico .*todos los créditos corresponden a los centros de alerta\.$/);
  assert.doesNotMatch(text, /ALERTA S[IÍ]SMICA|sin aviso de tsunami/i);
});
