import test from 'node:test';
import assert from 'node:assert/strict';
import { planTsunami, tsunamiAlertAt } from '../src/server/tsunami/tsunami-scenario.ts';
import { TsunamiService } from '../src/server/tsunami/tsunami-service.ts';
import { QuakeSimulation } from '../src/server/seedlink/quake-simulation.ts';
import { TsunamiReporter } from '../src/server/whatsapp/tsunami-reporter.ts';
import { moveOnGlobe } from '../src/server/seedlink/gq-geo.ts';

const MIN = 60_000;
// Sismo M 8.2 del Golfo de Tehuantepec, 7 de septiembre de 2017, 23:49:18 hora de México
const CHIAPAS = { id: 'chiapas-2017', magnitude: 8.2, latitude: 14.761, longitude: -94.103, depth: 45.9, originMs: Date.UTC(2017, 8, 8, 4, 49, 18), place: '141 km al Suroeste de Pijijiapan, Chiapas' };

const planOf = (source) => {
  const result = planTsunami(source);
  assert.ok('plan' in result, result.reason);
  return result.plan;
};

test('un sismo grande en el mar genera olas que llegan primero a la costa más cercana', () => {
  const plan = planOf(CHIAPAS);
  assert.equal(plan.coast, 'pacific');
  const byName = Object.fromEntries(plan.mexico.map((area) => [area.name, area]));
  assert.ok(byName.Chiapas.heightM >= 1 && byName.Chiapas.heightM <= 2, `Chiapas ${byName.Chiapas.heightM} m (en 2017 se midieron hasta 1.75 m)`);
  assert.ok(byName.Oaxaca.heightM > byName.Guerrero.heightM, 'la altura baja con la distancia');
  assert.ok(byName.Chiapas.arrivalMs < byName.Oaxaca.arrivalMs && byName.Oaxaca.arrivalMs < byName.Guerrero.arrivalMs);
  const minutes = (byName.Chiapas.arrivalMs - CHIAPAS.originMs) / MIN;
  assert.ok(minutes > 10 && minutes < 30, `llega a Chiapas en ${minutes.toFixed(0)} min`);
  assert.ok(plan.abroad.some((area) => area.country === 'GT'), 'también a Guatemala');
  assert.ok(plan.mexico.every((area) => area.heightM >= 0.03), 'sin zonas con olas imperceptibles');
  // Olas de unos centímetros a más de 1500 km no se pronostican: un sismo de Chiapas no pone tsunami en el Golfo de
  // California ni en Baja California
  for (const far of ['Sonora', 'Sinaloa', 'Baja California', 'Baja California Sur', 'Nayarit']) assert.equal(byName[far], undefined, far);
  assert.equal(plan.abroad.some((area) => area.country === 'US'), false);

  // A los puertos del Golfo de California llega rodeando Cabo San Lucas (un sismo frente a Colima sí los alcanza)
  const colima = Object.fromEntries(planOf({ ...CHIAPAS, id: 'colima', latitude: 18.5, longitude: -105.0, depth: 20, magnitude: 8.0 }).mexico.map((area) => [area.name, area]));
  assert.ok(colima.Sonora.arrivalMs > colima['Baja California Sur'].arrivalMs);
});

test('los sismos en tierra, profundos o menores a M 7 no generan tsunami', () => {
  const reason = (changes) => planTsunami({ ...CHIAPAS, ...changes }).reason;
  assert.match(reason({ magnitude: 7.1, latitude: 18.4, longitude: -98.72, depth: 57 }), /tierra/, 'Puebla 2017');
  assert.match(reason({ depth: 150 }), /profundo/);
  assert.match(reason({ magnitude: 6.8 }), /magnitud/);
  // El de Huatulco 2020 (M 7.4, en la costa) sí generó un tsunami de ~0.7 m
  const huatulco = planOf({ ...CHIAPAS, id: 'huatulco', magnitude: 7.4, latitude: 15.784, longitude: -96.12, depth: 22.6 });
  const oaxaca = huatulco.mexico.find((area) => area.name === 'Oaxaca');
  assert.ok(oaxaca.heightM > 0.3 && oaxaca.heightM < 1.2, `Oaxaca ${oaxaca.heightM} m`);
});

test('la alerta sale como la de los centros oficiales: PTWC, CAT, seguimientos con lo medido y cancelación', () => {
  const plan = planOf(CHIAPAS);
  const at = (min) => tsunamiAlertAt(plan, CHIAPAS.originMs + min * MIN);
  assert.equal(at(5), null, 'los primeros minutos todavía no hay boletín');

  const ptwc = at(7);
  assert.deepEqual(ptwc.bulletins.map((b) => `${b.source} ${b.kind} ${b.number}`), ['PTWC alert 1']);
  assert.equal(ptwc.drill, false, 'se ve como una alerta real');
  assert.equal(ptwc.simulated, true);
  assert.ok(ptwc.areas.filter((area) => area.country === 'MX').every((area) => area.heightM === null), 'el PTWC no da alturas para México');
  // Cada estado con su rango, no todos con el mayor
  const ptwcLevel = (name) => ptwc.areas.find((area) => area.name === name)?.level;
  assert.deepEqual(['Chiapas', 'Oaxaca', 'Guerrero'].map(ptwcLevel), ['warning', 'advisory', 'minor']);

  const cat = at(10);
  assert.deepEqual(cat.bulletins.map((b) => `${b.source} ${b.kind} ${b.number}`), ['CAT alert 1', 'PTWC alert 1']);
  const chiapas = cat.areas.find((area) => area.name === 'Chiapas');
  assert.ok(chiapas.heightM > 1 && chiapas.observedM === null);
  assert.equal(cat.level, 'warning');
  assert.equal(cat.affectsMexico, true);
  assert.match(cat.evaluation, /magnitud 8\.2 localizado a 141 km/);
  assert.match(cat.instruction, /Evacuar/);

  const later = at(45);
  assert.equal(later.bulletins[0].kind, 'update');
  assert.ok(later.areas.find((area) => area.name === 'Chiapas').observedM > 0, 'ya se midió la ola en Chiapas');
  assert.equal(later.areas.find((area) => area.name === 'Jalisco').observedM, null, 'a Jalisco aún no llega');

  assert.equal(tsunamiAlertAt(plan, plan.endMs), null, 'al final se cancela');
});

test('la simulación del sismo sigue con su tsunami y lo quita al terminar; WhatsApp nunca lo recibe', async (t) => {
  t.mock.method(console, 'log', () => {});
  let clock = Date.UTC(2026, 11, 10, 18, 0, 0);
  const alerts = [];
  const service = new TsunamiService(() => {});
  const stations = Array.from({ length: 24 }, (_, i) => {
    const [lat, lon] = moveOnGlobe(16.2, -94.5, 60 + (i % 6) * 70, i * 15);
    return { code: `S${i}`, network: 'IG', channel: 'HHZ', lat, lon, elevationM: 0 };
  });
  const sent = [];
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => stations,
    historyBefore: async () => [],
    tsunami: (alert) => {
      alerts.push(alert);
      service.setSimulation(alert);
    },
    now: () => clock,
    log: () => {},
  });
  const info = await simulation.start({ magnitude: 8.2, latitude: 14.761, longitude: -94.103, depth: 45.9, originMs: CHIAPAS.originMs }, { autoRun: false, seed: 0.3 });
  assert.equal(info.tsunami, true);
  const advance = (ms) => {
    clock += ms;
    simulation.tick();
  };

  advance(15_000 + 5 * MIN);
  assert.equal(alerts.at(-1), null, 'a los 5 min aún no hay alerta');
  // Al terminar el sismo el reloj salta a 10 s antes de la alerta, en el servidor y en los monitores
  advance(10_000);
  const jump = sent.find((message) => message.type === 'simulation_clock');
  assert.equal(jump?.virtualTime, CHIAPAS.originMs + 6 * MIN - 10_000);
  assert.equal(simulation.virtualNow(), CHIAPAS.originMs + 6 * MIN - 10_000);
  assert.equal(alerts.at(-1), null, 'todavía sin alerta');
  advance(10_000);
  assert.equal(alerts.at(-1).bulletins[0].source, 'PTWC', 'a los 10 s sale la alerta');
  assert.equal(sent.filter((message) => message.type === 'simulation_clock').length, 1, 'salta una sola vez');
  assert.equal(service.getState().alerts[0].id, alerts.at(-1).id, 'los monitores la reciben con las alertas oficiales');
  advance(10 * MIN);
  assert.ok(simulation.info, 'sigue después de los 5 min del sismo, mientras dure la alerta');

  // El reportero de WhatsApp la ignora aunque afecte a México
  const whatsapp = [];
  const reporter = new TsunamiReporter({ enabled: true, groups: [{ id: 'a@g.us', name: 'A' }], minMagnitude: 4.5, sent: [], tsunamis: [] }, () => {}, (message) => whatsapp.push(message), 0);
  reporter.handleState(service.getState());
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(whatsapp, []);

  simulation.stop();
  assert.equal(alerts.at(-1), null);
  assert.deepEqual(service.getState().alerts, [], 'al terminar se quita la alerta');
});

test('con otra simulación en curso el reloj no salta a la alerta de tsunami, y cada alerta es de su simulación', async (t) => {
  t.mock.method(console, 'log', () => {});
  let clock = Date.UTC(2026, 11, 10, 18, 0, 0);
  const service = new TsunamiService(() => {});
  const stations = Array.from({ length: 24 }, (_, i) => {
    const [lat, lon] = moveOnGlobe(16.2, -94.5, 60 + (i % 6) * 70, i * 15);
    return { code: `S${i}`, network: 'IG', channel: 'HHZ', lat, lon, elevationM: 0 };
  });
  const sent = [];
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => stations,
    historyBefore: async () => [],
    tsunami: (alert, simulationId) => service.setSimulation(alert, simulationId),
    now: () => clock,
    log: () => {},
  });
  const sea = await simulation.start({ magnitude: 8.2, latitude: 14.761, longitude: -94.103, depth: 45.9, originMs: CHIAPAS.originMs }, { autoRun: false, seed: 0.3 });
  const advance = (ms) => {
    clock += ms;
    simulation.tick();
  };
  advance(15_000 + 4 * MIN);
  // A los 4 min se suma otro sismo: su sacudida dura 5 min más
  const other = await simulation.start({ magnitude: 5.5, latitude: 16.5, longitude: -95, depth: 30, originMs: null }, { autoRun: false });
  assert.equal(other.number, 2);
  advance(2 * MIN);
  assert.equal(sent.filter((message) => message.type === 'simulation_clock').length, 0, 'no salta: el otro sismo sigue');
  advance(10_000);
  assert.equal(service.getState().alerts.length, 1, 'la alerta sale a su hora, sin saltar');
  assert.equal(service.getState().alerts[0].simulated, true);

  // Terminar la otra simulación no quita la alerta del tsunami
  simulation.stop('stopped', other.id);
  advance(1000);
  assert.equal(service.getState().alerts.length, 1);
  simulation.stop('stopped', sea.id);
  assert.deepEqual(service.getState().alerts, [], 'al terminar su simulación se quita');
});
