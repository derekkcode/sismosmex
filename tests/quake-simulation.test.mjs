import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadHistoryBefore,
  parseSimulationArgs,
  PAST_LEAD_MS,
  QuakeSimulation,
  SimulationPlanner,
} from '../src/server/seedlink/quake-simulation.ts';
import {
  expectedPgaGal,
  frontRadiusKm,
  magnitudeFromPga,
  P_AMPLITUDE_RATIO,
  shakingFraction,
  siteFactor,
  stationArrival,
} from '../desing/scripts/quake-scenario.js';
import { calculateTravelTime1D } from '../src/server/seedlink/travel-time.ts';
import { greatCircleKm, moveOnGlobe } from '../src/server/seedlink/gq-geo.ts';
import { SeismicDspEngine } from '../src/server/seedlink/seismic-dsp.ts';
import { SeedLinkService } from '../src/server/seedlink/service.ts';

const NOW = Date.UTC(2026, 11, 9, 18, 0, 0);
const ORIGIN = Date.UTC(2017, 8, 19, 18, 14, 40);

/** Red de prueba: anillos de estaciones alrededor del epicentro, como una red regional */
function ringStations(lat, lon, radii = [35, 80, 140, 220, 320, 450], perRing = 8) {
  const stations = [];
  radii.forEach((radius, ring) => {
    for (let i = 0; i < perRing; i++) {
      const [sLat, sLon] = moveOnGlobe(lat, lon, radius, (360 / perRing) * i + ring * 17);
      stations.push({ code: `T${ring}${i}`, network: 'IG', channel: 'BHZ', lat: sLat, lon: sLon, elevationM: 500, site: `Sitio ${ring}${i}`, state: 'Prueba' });
    }
  });
  return stations;
}

function runPlanner(planner, fromMs, toMs, stepMs = 250) {
  const out = [];
  for (let t = fromMs; t <= toMs && !planner.done; t += stepMs) {
    for (const message of planner.advance(t)) out.push({ t, ...message });
  }
  return out;
}

test('el comando sim entiende magnitud, coordenadas, profundidad y fecha en hora de México', () => {
  assert.deepEqual(parseSimulationArgs(['6.8'], NOW), {
    ok: true,
    request: { magnitude: 6.8, latitude: 16.85, longitude: -99.9, depth: 15, originMs: null },
  });

  // 2017 tenía horario de verano: 13:14:40 en la Ciudad de México eran las 18:14:40 UTC
  const puebla = parseSimulationArgs('7.1 18.40 -98.72 57 2017-09-19 13:14:40'.split(' '), NOW);
  assert.deepEqual(puebla, { ok: true, request: { magnitude: 7.1, latitude: 18.4, longitude: -98.72, depth: 57, originMs: ORIGIN } });

  // En 1985 no había horario de verano (UTC-6); acepta paréntesis, comas y fecha día/mes/año
  const michoacan = parseSimulationArgs(['M8.1', '(18.19,', '-102.53)', '15', '19/09/1985', '07:17:47'], NOW);
  assert.equal(michoacan.ok, true);
  assert.equal(michoacan.request.originMs, Date.UTC(1985, 8, 19, 13, 17, 47));
  assert.equal(michoacan.request.latitude, 18.19);

  const utc = parseSimulationArgs('7.4 15.89 -96.01 22 2020-06-23 15:29:04 UTC'.split(' '), NOW);
  assert.equal(utc.request.originMs, Date.UTC(2020, 5, 23, 15, 29, 4));
  // Desde 2023 México ya no cambia de horario: UTC-6 todo el año
  assert.equal(parseSimulationArgs('5 16 -99 10 2025-07-01T12:00:00'.split(' '), NOW).request.originMs, Date.UTC(2025, 6, 1, 18, 0, 0));
});

test('el comando sim explica qué falta o qué está mal', () => {
  const error = (text) => parseSimulationArgs(text.split(' ').filter(Boolean), NOW).error;
  assert.match(error(''), /magnitud/);
  assert.match(error('6.8 16.85'), /latitud y la longitud juntas/);
  assert.match(error('12 16 -99'), /entre 1 y 9.5/);
  assert.match(error('6 95 -99'), /latitud/);
  assert.match(error('6 16 -99 800'), /profundidad/);
  assert.match(error('6 16 -99 20 2017-09-19'), /hora/);
  assert.match(error('6 16 -99 20 2017-02-30 10:00:00'), /fecha no es válida/);
  assert.match(error('6 16 -99 20 2030-01-01 10:00:00'), /todavía no llega/);
  assert.match(error('6 16 -99 hola'), /No entendí "hola"/);
});

test('las ondas llegan con el modelo de tiempos de viaje y la sacudida sigue a la P y a la S', () => {
  const scenario = { latitude: 17, longitude: -99, depth: 20, magnitude: 7 };
  const [lat, lon] = moveOnGlobe(17, -99, 150, 40);
  const arrival = stationArrival(scenario, { code: 'X1', lat, lon, elevationM: 0 });
  assert.ok(Math.abs(arrival.distKm - 150) < 0.5);
  assert.ok(Math.abs(arrival.pSec - calculateTravelTime1D(arrival.distKm, 20, 'P')) < 1e-9);
  assert.ok(arrival.sSec > arrival.pSec * 1.7);

  assert.equal(shakingFraction(arrival, 7, arrival.pSec - 0.1), 0);
  const pPhase = shakingFraction(arrival, 7, (arrival.pSec + arrival.sSec) / 2);
  assert.ok(pPhase > 0 && pPhase <= P_AMPLITUDE_RATIO);
  assert.equal(shakingFraction(arrival, 7, arrival.sSec + 12), 1);
  assert.ok(shakingFraction(arrival, 7, arrival.sSec + 400) < 0.05);

  // El frente de onda está donde el tiempo de viaje lo dice, también cuando la P ya viaja por el manto
  for (const km of [30, 150, 400, 900]) {
    const t = calculateTravelTime1D(km, 20, 'P');
    assert.ok(Math.abs(frontRadiusKm(t, 20, 'P') - km) < 1, `P a ${km} km`);
  }
  assert.equal(frontRadiusKm(1, 60, 'P'), 0, 'un sismo profundo tarda en salir a la superficie');
});

test('la aceleración simulada se apaga con la distancia como la que midieron las estaciones en el M 8.2 de 2017', () => {
  const quake = { latitude: 15.022, longitude: -93.899, depth: 47.4, magnitude: 8.2 };
  const pgaAt = (lat, lon) => {
    const km = greatCircleKm(quake.latitude, quake.longitude, lat, lon);
    return expectedPgaGal(quake.magnitude, Math.hypot(km, quake.depth), quake.depth);
  };
  // Aceleración máxima medida (gal), ShakeMap del USGS del sismo us2000ahv0
  const measured = [
    ['Tapachula', 14.92, -92.27, 110.6], ['Tuxtla Gutiérrez', 16.78, -93.12, 70.3], ['Matías Romero', 17.09, -94.88, 79.6],
    ['Tuzandépetl', 18.03, -94.42, 43.0], ['Oaxaca', 17.07, -96.72, 58.1], ['Pinotepa Nacional', 16.39, -98.13, 19.6],
    ['Huajuapan', 17.83, -97.80, 10.7], ['Tlapa', 17.56, -98.57, 9.6], ['Laguna Verde', 19.73, -96.42, 3.4],
    ['Acapulco', 16.87, -99.89, 7.1], ['Mezcala', 17.92, -99.62, 6.8], ['Hidalgo', 20.30, -99.04, 2.1],
    ['Petatlán', 17.54, -101.26, 2.3], ['Zihuatanejo', 17.61, -101.46, 3.2],
  ];
  for (const [name, lat, lon, gal] of measured) {
    const ratio = Math.log10(gal / pgaAt(lat, lon));
    assert.ok(Math.abs(ratio) < 0.5, `${name}: medido ${gal} gal, simulado ${pgaAt(lat, lon).toFixed(1)} gal`);
  }

  // En la península de Yucatán se sintió Mercalli II
  assert.equal(SeismicDspEngine.pgaToMercalli(pgaAt(20.948, -89.640)), 2, 'Mérida');
  // El suelo firme del Valle de México (Ciudad Universitaria) amplifica 2.5 veces las ondas de un sismo lejano
  const cu = { code: 'CUIG', lat: 19.329, lon: -99.178 };
  const arrival = stationArrival(quake, cu);
  assert.ok(Math.abs(arrival.peakGal / (pgaAt(cu.lat, cu.lon) * siteFactor('CUIG')) - 2.51) < 0.01);
  assert.equal(SeismicDspEngine.pgaToMercalli(arrival.peakGal), 3, 'CU, débil (en la zona del lago se sintió moderado)');
  // Con el M 7.1 de Puebla, a 120 km, CU midió 57 gal: cerca la amplificación es menor
  const puebla = stationArrival({ latitude: 18.40, longitude: -98.72, depth: 57, magnitude: 7.1 }, cu);
  assert.ok(puebla.peakGal / siteFactor('CUIG') > 40 && puebla.peakGal / siteFactor('CUIG') < 90, `${puebla.peakGal} gal`);
  assert.equal(stationArrival(quake, { code: 'MYIG', lat: 20.948, lon: -89.640 }).siteAmp, siteFactor('MYIG'), 'fuera del valle, solo su suelo');
  // Frente a la costa sacude fuerte, pero sin aceleraciones imposibles
  const epicenter = pgaAt(quake.latitude, quake.longitude);
  assert.ok(epicenter < 1000 && SeismicDspEngine.pgaToMercalli(epicenter) >= 8, `epicentro ${epicenter.toFixed(0)} gal`);
});

test('un sismo más grande siempre sacude más y la magnitud se recupera de la aceleración', () => {
  for (const depth of [2, 10, 47, 150]) {
    for (const km of [0, 20, 100, 400, 1200]) {
      const hypo = Math.hypot(km, depth);
      let previous = 0;
      for (let m = 2; m <= 9.5; m += 0.05) {
        const pga = expectedPgaGal(m, hypo, depth);
        assert.ok(pga > previous, `M ${m.toFixed(2)} a ${km} km y ${depth} km de profundidad`);
        previous = pga;
        if (pga > 1e-4) assert.ok(Math.abs(magnitudeFromPga(pga, hypo, depth) - m) < 1e-6);
      }
    }
  }
});

test('la red detecta el sismo como uno real: primero un posible sismo, luego reportes que se corrigen', () => {
  const scenario = { id: 'sim-test-ab12', magnitude: 7.6, latitude: 16.5, longitude: -98.8, depth: 25, originMs: ORIGIN };
  const planner = new SimulationPlanner(scenario, ringStations(16.5, -98.8), 0.31);
  assert.ok(planner.picks.length >= 40, 'un M 7.6 lo registran todas las estaciones cercanas');
  assert.ok(planner.picks.every((pick, i) => i === 0 || pick.availableMs >= planner.picks[i - 1].availableMs));
  // Ninguna estación lo tiene antes de que la onda P le llegue, más su retraso de datos
  assert.ok(planner.picks.every((pick) => pick.availableMs > ORIGIN + pick.arrival.pSec * 1000));

  const messages = runPlanner(planner, ORIGIN - PAST_LEAD_MS, ORIGIN + 200_000);
  const reports = messages.filter((m) => m.type === 'report').map((m) => ({ t: m.t, ...m.event }));
  const candidates = messages.filter((m) => m.type === 'candidate');
  assert.ok(candidates.length >= 2, 'antes del primer reporte hay un posible sismo');
  assert.ok(candidates[0].t < reports[0].t);
  assert.equal(candidates.at(-1).candidate, null, 'el posible sismo se retira al declararse');

  const first = reports[0];
  const last = reports.at(-1);
  assert.equal(first.reportNumber, 1);
  assert.equal(first.status, 'PRELIMINARY');
  assert.ok(first.stationCount >= 4);
  assert.ok(first.t > ORIGIN + 3000, 'el primer reporte necesita varias estaciones');
  assert.ok(first.magnitude < scenario.magnitude - 0.8, `un sismo grande se subestima al principio (${first.magnitude})`);
  assert.deepEqual(reports.map((r) => r.reportNumber), reports.map((_, i) => i + 1));
  assert.ok(reports.some((r) => r.status === 'CONFIRMED' && r.isSWaveConfirmed));
  assert.ok(reports.every((r) => r.isSimulation && r.simulationId === scenario.id && r.source === 'Simulación'));
  assert.ok(reports.every((r) => r.stations.every((s) => s.tP <= r.t)), 'cada reporte solo usa llegadas que ya ocurrieron');

  // La magnitud crece conforme llega la onda S
  const confirmedMagnitudes = reports.filter((r) => !r.isLocked).map((r) => r.magnitude);
  assert.ok(Math.max(...confirmedMagnitudes) >= scenario.magnitude - 0.5);

  // El reporte final trae los datos exactos y ya no cambia
  assert.equal(last.isLocked, true);
  assert.equal(last.confirmationBasis, 'SSN');
  assert.deepEqual([last.latitude, last.longitude, last.depth, last.magnitude, last.timeEpoch], [16.5, -98.8, 25, 7.6, ORIGIN]);
  assert.ok(greatCircleKm(first.latitude, first.longitude, 16.5, -98.8) < 80);
  assert.equal(planner.done, true);
  assert.deepEqual(planner.advance(ORIGIN + 250_000), []);
});

test('un sismo muy pequeño y lejano de las estaciones no se detecta', () => {
  const scenario = { id: 'sim-test-cd34', magnitude: 2.2, latitude: 16.5, longitude: -98.8, depth: 10, originMs: ORIGIN };
  const planner = new SimulationPlanner(scenario, ringStations(16.5, -98.8, [220, 320, 450]), 0.5);
  assert.equal(planner.picks.length, 0);
  const messages = runPlanner(planner, ORIGIN, ORIGIN + 120_000, 1000);
  assert.deepEqual(messages, []);
  assert.equal(planner.undetected, true);
});

test('la misma simulación da los mismos reportes', () => {
  const scenario = { id: 'sim-test-ef56', magnitude: 6, latitude: 17, longitude: -100, depth: 30, originMs: ORIGIN };
  const run = () => runPlanner(new SimulationPlanner(scenario, ringStations(17, -100), 0.77), ORIGIN, ORIGIN + 130_000, 500)
    .filter((m) => m.type === 'report').map((m) => [m.t, m.event.magnitude, m.event.latitude, m.event.status]);
  assert.deepEqual(run(), run());
});

test('con fecha pasada los monitores reciben el historial de esa fecha y arrancan 15 s antes', async () => {
  let clock = NOW;
  const sent = [];
  const historyAsked = [];
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(structuredClone(message)),
    stations: () => ringStations(18.4, -98.72),
    historyBefore: async (beforeMs) => {
      historyAsked.push(beforeMs);
      return [{ id: 'old', timeEpoch: ORIGIN - 3_600_000, status: 'CONFIRMED' }];
    },
    now: () => clock,
    log: () => {},
  });

  const info = await simulation.start({ magnitude: 7.1, latitude: 18.4, longitude: -98.72, depth: 57, originMs: ORIGIN }, { autoRun: false, seed: 0.2 });
  assert.deepEqual(historyAsked, [ORIGIN - PAST_LEAD_MS]);
  assert.equal(info.past, true);
  assert.equal(info.startMs, ORIGIN - PAST_LEAD_MS);
  assert.equal(info.realStartMs, NOW);
  assert.match(info.id, /^sim-20170919181440-[a-z0-9]{1,4}$/);
  assert.equal(sent[0].type, 'simulation_start');
  assert.equal(sent[0].history[0].id, 'old');
  assert.deepEqual(info.stations, ringStations(18.4, -98.72).map((station) => station.code), 'los monitores mueven las mismas estaciones');
  assert.equal(simulation.virtualNow(), ORIGIN - PAST_LEAD_MS);

  // 15 s de calma antes del sismo
  clock += 14_000;
  simulation.tick();
  assert.equal(sent.length, 1);

  // Como el servidor: cada 250 ms
  for (let step = 0; step < 240; step++) {
    clock += 250;
    simulation.tick();
  }
  const report = sent.find((m) => m.type === 'earthquake_detected');
  assert.ok(report, 'al minuto ya salió el primer reporte');
  assert.equal(report.event.simulationId, info.id);
  // Los posibles sismos llevan la hora simulada, que es con la que el monitor mide su antigüedad
  const candidate = sent.find((m) => m.type === 'seismic_candidate');
  assert.equal(candidate.simulationId, info.id);
  assert.ok(candidate.serverTime > ORIGIN && candidate.serverTime < ORIGIN + 59_000);

  // Un monitor que se conecta a media simulación recibe lo necesario para entrar en ella
  const snapshot = simulation.snapshot();
  assert.equal(snapshot.simulation.id, info.id);
  assert.equal(snapshot.virtualTime, ORIGIN + 59_000);
  assert.equal(snapshot.event.id, info.id);
  assert.equal(snapshot.history.length, 1);

  assert.equal(simulation.stop(), true);
  assert.deepEqual(sent.at(-1), { type: 'simulation_end', id: info.id, reason: 'stopped', serverTime: clock });
  assert.equal(simulation.snapshot(), null);
  assert.equal(simulation.stop(), false);
});

test('sin fecha el sismo ocurre ahora y la simulación termina sola a los 5 minutos', async () => {
  let clock = NOW;
  const sent = [];
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => ringStations(16.85, -99.9),
    historyBefore: async () => assert.fail('sin fecha no se carga historial'),
    now: () => clock,
    log: () => {},
  });
  const info = await simulation.start({ magnitude: 5.5, latitude: 16.85, longitude: -99.9, depth: 15, originMs: null }, { autoRun: false });
  assert.equal(info.past, false);
  assert.equal(info.startMs, NOW);
  assert.equal(info.originMs, NOW + 2000);
  assert.equal(sent[0].history, null);

  for (let s = 0; s <= 310; s++) {
    clock = NOW + s * 1000;
    simulation.tick();
  }
  assert.equal(sent.at(-1).type, 'simulation_end');
  assert.equal(sent.at(-1).reason, 'finished');
  assert.equal(simulation.info, null);
});

test('una orden nueva reemplaza a la simulación en curso y a la que aún cargaba su historial', async () => {
  const sent = [];
  let release;
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => [],
    historyBefore: () => new Promise((resolve) => { release = resolve; }),
    now: () => NOW,
    log: () => {},
  });
  const slow = simulation.start({ magnitude: 7, latitude: 17, longitude: -99, depth: 20, originMs: ORIGIN }, { autoRun: false });
  const fast = await simulation.start({ magnitude: 5, latitude: 17, longitude: -99, depth: 20, originMs: null }, { autoRun: false });
  release([]);
  assert.equal(await slow, null);
  assert.equal(simulation.info.id, fast.id);
  assert.deepEqual(sent.map((m) => m.type), ['simulation_start']);
});

test('el historial de una fecha pasada junta el catálogo y lo que registró el monitor, sin repetir', async () => {
  const beforeMs = ORIGIN - PAST_LEAD_MS;
  const feature = (id, minutesBefore, mag, lat, lon) => ({
    id,
    properties: { mag, time: beforeMs - minutesBefore * 60_000, type: 'earthquake', magType: 'mww' },
    geometry: { coordinates: [lon, lat, 30] },
  });
  let askedUrl = '';
  const fetchImpl = async (url) => {
    askedUrl = url;
    return {
      ok: true,
      json: async () => ({
        features: [
          feature('us1', 30, 4.3, 16.2, -98.5),
          feature('us2', 120, 5.1, 15.5, -94.1),
          feature('us3', 400, 4.0, 17.0, -100.0),
          { ...feature('ex1', 60, 3.6, 19.0, -99.0), properties: { ...feature('ex1', 60, 3.6, 19.0, -99.0).properties, type: 'explosion' } },
        ],
      }),
    };
  };
  const monitor = [
    { id: 'mine', timeEpoch: beforeMs - 120 * 60_000 + 20_000, latitude: 15.6, longitude: -94.2, magnitude: 5.0, status: 'CONFIRMED' },
    { id: 'future', timeEpoch: beforeMs + 60_000, latitude: 17, longitude: -99, magnitude: 6, status: 'CONFIRMED' },
    { id: 'too-old', timeEpoch: beforeMs - 10 * 86_400_000, latitude: 17, longitude: -99, magnitude: 6, status: 'CONFIRMED' },
  ];

  const history = await loadHistoryBefore(beforeMs, monitor, fetchImpl);
  const url = new URL(askedUrl);
  assert.equal(url.hostname, 'earthquake.usgs.gov');
  assert.equal(url.searchParams.get('endtime'), new Date(beforeMs).toISOString());
  assert.deepEqual(history.map((e) => e.id), ['hist-us1', 'mine', 'hist-us3']);
  assert.equal(history[0].status, 'CONFIRMED');
  assert.equal(history[0].intensityKnown, false);
  assert.equal(history[0].magnitude, 4.3);
  assert.ok(history[0].location.length > 0);

  // Si el catálogo no responde, queda lo del monitor
  const offline = await loadHistoryBefore(beforeMs, monitor, async () => { throw new Error('sin red'); });
  assert.deepEqual(offline.map((e) => e.id), ['mine']);
});

test('la simulación usa todas las estaciones de México, aunque no transmitan; las de otros países solo si transmiten', () => {
  const service = Object.create(SeedLinkService.prototype);
  service.stationsInMexico = new Map();
  service.stationsCatalog = new Map([['PLIG', { alt: 1500 }]]);
  const state = (code, lat, lon, live, network = 'IG') => ({
    code, network, primaryChannel: 'BHZ', lat, lon, site: code, state: '', delaySec: live ? 3.2 : 0,
    packetCount: live ? 50 : 0, status: live ? 'Recibiendo' : 'Sin datos',
  });
  service.liveStates = new Map([
    ['PLIG', state('PLIG', 18.39, -99.50, true)], // Guerrero, transmite
    ['CMIG', state('CMIG', 17.09, -94.88, false)], // Oaxaca, sin datos
    ['TIIG', state('TIIG', 21.42, -97.39, false)], // Veracruz, sin datos
    ['GUAT', state('GUAT', 14.63, -90.51, false, 'GI')], // Guatemala, sin datos
    ['SANS', state('SANS', 13.70, -89.20, true, 'SV')], // El Salvador, transmite
  ]);

  const stations = service.simulationStations();
  assert.deepEqual(stations.map((station) => station.code), ['PLIG', 'CMIG', 'TIIG', 'SANS']);
  assert.equal(stations[0].delaySec, 3.2, 'la que transmite conserva su retraso real');
  assert.equal(stations[0].elevationM, 1500);
  assert.equal(stations[1].delaySec, undefined, 'la que no transmite usa un retraso típico');
});

test('cancelar una simulación avisa a los monitores que fue cancelada', async () => {
  const sent = [];
  const logs = [];
  const simulation = new QuakeSimulation({
    broadcast: (message) => sent.push(message),
    stations: () => ringStations(16.85, -99.9),
    historyBefore: async () => null,
    now: () => NOW,
    log: (line) => logs.push(line),
  });
  const info = await simulation.start({ magnitude: 6, latitude: 16.85, longitude: -99.9, depth: 15, originMs: null }, { autoRun: false });
  assert.equal(simulation.stop('cancelled'), true);
  assert.deepEqual(sent.at(-1), { type: 'simulation_end', id: info.id, reason: 'cancelled', serverTime: NOW });
  assert.match(logs.at(-1), /Cancelada/);
  assert.equal(simulation.stop('cancelled'), false, 'sin simulación no hay nada que cancelar');
});
