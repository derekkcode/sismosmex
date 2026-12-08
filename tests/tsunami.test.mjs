import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildAlerts, catEvents, levelForHeight, parseCatBulletin, parsePtwcMessage } from '../src/server/tsunami/bulletins.ts';
import { buildDrill } from '../src/server/tsunami/tsunami-service.ts';

// Boletines reales: sismo M 7.4 de Chiapas (17 de julio de 2026) y M 8.8 de Kamchatka (29 de julio de 2025)
const chiapas = (name) => fs.readFileSync(`src/server/tsunami/samples/${name}`, 'utf8');
const fixture = (name) => fs.readFileSync(`tests/fixtures/tsunami/${name}`, 'utf8');

const CHIAPAS = ['ALERTA_001_20260717_090502', 'SEGUIMIENTO_002_20260717_095640', 'SEGUIMIENTO_003_20260717_110847', 'CANCELACION_004_20260717_113239']
  .map((id) => parseCatBulletin(chiapas(`BOLETIN_${id}.xml`), chiapas(`BOLETIN_${id}.txt`)));
const KAMCHATKA = ['ALERTA_001_20250729_191822', 'ALERTA_003_20250729_225255', 'SEGUIMIENTO_008_20250730_101801']
  .map((id) => parseCatBulletin(fixture(`BOLETIN_${id}.xml`), fixture(`BOLETIN_${id}.txt`)));
const PTWC = [1, 2, 3, 4].map((n) => parsePtwcMessage(chiapas(`PTWC_WEPA40_00${n}.txt`), 'pacific'));

const at = (time) => Date.parse(`2026-07-17T${time}Z`);
const area = (alert, name) => alert.areas.find((a) => a.name === name);
const mexican = (alert) => alert.areas.filter((a) => a.country === 'MX').map((a) => a.name);

test('la altura esperada decide el nivel de peligro', () => {
  assert.deepEqual([null, 0.2, 0.3, 1, 1.05, 3, 3.1].map(levelForHeight), ['unknown', 'minor', 'advisory', 'advisory', 'warning', 'warning', 'major']);
});

test('CAT: lee el sismo, las alturas y las horas de llegada de cada estado', () => {
  const [alert] = buildAlerts(catEvents([CHIAPAS[0]]), [], at('15:10:00'));
  assert.deepEqual(alert.quake, {
    time: '2026-07-17T14:49:00.000Z', lat: 14.59, lon: -93.15, depthKm: 10, magnitude: 7.4, place: '135 km al Suroeste de Ciudad Hidalgo, Chiapas',
  });
  assert.equal(alert.level, 'warning');
  assert.equal(alert.affectsMexico, true);
  assert.deepEqual(mexican(alert), ['Chiapas', 'Oaxaca', 'Guerrero', 'Michoacán', 'Colima', 'Jalisco', 'Baja California Sur']);
  assert.deepEqual([area(alert, 'Chiapas').heightM, area(alert, 'Chiapas').arrival], [1.05, '2026-07-17T15:19:00.000Z']);
  assert.deepEqual([area(alert, 'Oaxaca').heightM, area(alert, 'Oaxaca').level], [0.31, 'advisory']);
  assert.match(alert.evaluation, /105 centimetros/);
  assert.match(alert.instruction, /alejada de las playas/);
});

test('CAT: los seguimientos descartan estados y agregan alturas medidas', () => {
  const [alert] = buildAlerts(catEvents(CHIAPAS.slice(0, 3)), [], at('17:10:00'));
  assert.deepEqual(mexican(alert).sort(), ['Chiapas', 'Oaxaca']);
  assert.deepEqual([area(alert, 'Chiapas').heightM, area(alert, 'Chiapas').observedM, area(alert, 'Chiapas').observedPlace], [1.05, 0.4, 'Puerto Chiapas']);
});

test('CAT: la cancelación y el paso de un día terminan la alerta', () => {
  assert.deepEqual(buildAlerts(catEvents(CHIAPAS), [], at('17:40:00')), []);
  assert.deepEqual(buildAlerts(catEvents([CHIAPAS[0]]), [], at('15:10:00') + 25 * 3600000), []);
});

test('CAT: el informativo de otro sismo no cancela la alerta y por sí solo no la activa', () => {
  const informative = parseCatBulletin(fixture('CAT_informativo.xml'));
  assert.equal(informative.kind, 'info');
  assert.deepEqual(buildAlerts(catEvents([informative]), [], informative.issuedMs + 1000), []);

  const aftershock = { ...informative, issuedMs: at('15:30:00'), originMs: at('15:20:00') };
  assert.equal(buildAlerts(catEvents([CHIAPAS[0], aftershock]), [], at('15:31:00')).length, 1);
});

test('CAT: ignora simulacros y boletines que no son reales', () => {
  const exercise = parseCatBulletin(chiapas('BOLETIN_ALERTA_001_20260717_090502.xml').replace('<status>Actual<', '<status>Exercise<'));
  assert.deepEqual(buildAlerts(catEvents([exercise]), [], at('15:10:00')), []);
  const drill = parseCatBulletin(chiapas('BOLETIN_ALERTA_001_20260717_090502.xml').replace('<description>', '<description>SIMULACRO NACIONAL. '));
  assert.deepEqual(buildAlerts(catEvents([drill]), [], at('15:10:00')), []);
});

test('CAT: una alerta sin tabla cubre toda la costa del Pacífico con la altura del texto', () => {
  const [first] = buildAlerts(catEvents(KAMCHATKA.slice(0, 1)), [], Date.parse('2025-07-30T01:30Z'));
  assert.equal(first.areas.length, 11);
  assert.ok(first.areas.every((a) => a.level === 'minor' && a.heightM === 0.2));

  const [later] = buildAlerts(catEvents(KAMCHATKA), [], Date.parse('2025-07-30T17:00Z'));
  assert.equal(later.quake.magnitude, 8.8);
  assert.deepEqual([area(later, 'Baja California').heightM, area(later, 'Baja California').arrival], [1, '2025-07-30T08:22:00.000Z']);
  assert.deepEqual([area(later, 'Colima').observedM, area(later, 'Colima').observedPlace], [0.7, 'Manzanillo']);
  assert.equal(area(later, 'Sonora'), undefined);
});

test('PTWC: lee países, niveles y horas de llegada', () => {
  const [first] = buildAlerts([], [PTWC[0]], at('15:00:00'));
  assert.deepEqual(first.areas.map((a) => [a.country, a.name, a.level, a.arrival]), [
    ['MX', 'Chiapas', 'unknown', '2026-07-17T15:26:00.000Z'],
    ['GT', 'Guatemala', 'unknown', '2026-07-17T15:35:00.000Z'],
  ]);

  const [second] = buildAlerts([], [PTWC[2]], at('16:20:00'));
  assert.deepEqual(mexican(second), ['Chiapas', 'Oaxaca']);
  assert.equal(area(second, 'Guatemala').level, 'advisory');
  assert.deepEqual(second.areas.filter((a) => a.level === 'minor').map((a) => a.country), ['CO', 'CR', 'EC', 'SV', 'HN', 'NI', 'PA', 'PE']);
  assert.equal(area(second, 'Chiapas').observedM, 0.33);
});

test('PTWC: reconoce olas de más de 1 y 3 m y los países con "and" en el nombre', () => {
  const text = chiapas('PTWC_WEPA40_002.txt')
    .replace('REACHING 0.3 TO 1 METERS', 'REACHING MORE THAN 3 METERS')
    .replace('ARE FORECAST TO BE LESS THAN 0.3 METERS ABOVE', 'REACHING 1 TO 3 METERS ABOVE')
    .replace('AND PERU.', 'WALLIS AND FUTUNA... AND PERU.');
  const [alert] = buildAlerts([], [parsePtwcMessage(text, 'pacific')], at('15:40:00'));
  assert.equal(area(alert, 'Guatemala').level, 'major');
  assert.equal(area(alert, 'Wallis and Futuna').country, 'WF');
  assert.equal(area(alert, 'Peru').level, 'warning');
});

test('PTWC: ignora las pruebas, los informativos, el mensaje final y los mensajes viejos', () => {
  assert.equal(parsePtwcMessage(fixture('PTWC_prueba_mensual.txt'), 'pacific'), null);
  const info = parsePtwcMessage(fixture('PTWC_informativo.txt'), 'pacific');
  assert.equal(info.kind, 'info');
  assert.equal(info.quake.place, 'Chiapas, Mexico');
  assert.deepEqual(buildAlerts([], [info], info.issuedMs + 1000), []);
  assert.equal(PTWC[3].kind, 'cancel');
  assert.deepEqual(buildAlerts([], [PTWC[3]], at('17:05:00')), []);
  assert.deepEqual(buildAlerts([], [PTWC[0]], at('15:00:00') + 6 * 3600000), []);
});

test('ambas fuentes dan una sola alerta y en México manda el CAT', () => {
  const alerts = buildAlerts(catEvents([CHIAPAS[0]]), [PTWC[1]], at('15:40:00'));
  assert.equal(alerts.length, 1);
  assert.deepEqual(alerts[0].bulletins.map((b) => [b.source, b.number]), [['CAT', 1], ['PTWC', 2]]);
  assert.equal(area(alerts[0], 'Chiapas').level, 'warning');
  assert.equal(area(alerts[0], 'Guatemala').level, 'advisory');

  const [abroad] = buildAlerts(catEvents(CHIAPAS), [PTWC[2]], at('17:40:00'));
  assert.deepEqual(mexican(abroad), []);
  assert.equal(abroad.affectsMexico, false);
});

test('el simulacro está marcado y ocurre ahora', () => {
  const now = Date.now();
  const drill = buildDrill(now);
  assert.equal(drill.drill, true);
  assert.ok(now - Date.parse(drill.quake.time) < 20 * 60000);
  assert.ok(drill.areas.filter((a) => a.arrival).every((a) => Date.parse(a.arrival) > now));
});
