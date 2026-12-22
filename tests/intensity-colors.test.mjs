import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.document = { documentElement: {}, getElementById: () => null };
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const scriptsUrl = pathToFileURL(path.resolve('desing', 'scripts') + path.sep).href;
const asModuleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const engineSource = (await readFile(path.resolve('desing', 'scripts', 'monitor-engine.js'), 'utf8'))
  .replaceAll("'/desing/scripts/", `'${scriptsUrl}`);
const { SeismicMonitorEngine, getIntensityTheme, pgaToMercalli, STATION_COLOR_STOPS } = await import(asModuleUrl(engineSource));
const { INTENSITY_COLORS, panelTheme, ZERO_INTENSITY_COLOR } = await import(`${scriptsUrl}quake-colors.js`);
const { intensitySoundId } = await import(`${scriptsUrl}audio-manager.js`);
const { legendRows } = await import(`${scriptsUrl}map-legend.js`);

const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
/** PGA (gal) que da exactamente esa intensidad continua (Wald et al., 1999: tramo bajo hasta ~66 gal y tramo alto) */
const pgaFor = (mmi) => (mmi <= 5 ? 10 ** ((mmi - 1) / 2.2) : 10 ** ((mmi + 1.66) / 3.66));

function createEngine() {
  const engine = Object.create(SeismicMonitorEngine.prototype);
  engine.state = { activeEvents: [], activeEvent: null, lastSavedEvent: null, simTime: 0, alertBoxes: [], highestIntensity: 0, realtimeMaxInt: 0, realtimeMaxPga: 0 };
  engine.stations = [];
  engine.stationPulses = [];
  engine.sectorAlertThreshold = { minInt: 3, minPga: 1.5 };
  engine.resetStationMotions();
  engine.sounds = [];
  engine.audioManager = new Proxy({}, { get: (_t, name) => (name === 'playStationIntensityPulseSound' ? (_tier, i) => engine.sounds.push(intensitySoundId(i)) : () => {}) });
  engine.onStateChange = () => {};
  engine.getStateSnapshot = () => engine.state;
  engine.resolveMexicanLocation = () => 'Lugar de prueba';
  engine.updateAlertSectorization = () => {};
  engine.smoothFlyTo = () => {};
  engine.setLastSavedEvent = () => {};
  return engine;
}

test('el mapa, el panel y los pulsos usan exactamente los colores de la leyenda', () => {
  const rows = legendRows('mercalli');
  assert.deepEqual(rows.map((row) => row.levels), [[10], [9], [8], [7], [6], [5], [4], [3], [2], [1], [0]], 'intensidades 10+ a 0 en la leyenda');
  assert.equal(rows[0].label, 'X+', 'el nivel 10 incluye XI y XII');
  // El 0 va en gris
  const zero = rows.pop();
  assert.deepEqual([zero.label, zero.colors, zero.textColor], ['0', [ZERO_INTENSITY_COLOR], '#ffffff']);
  assert.equal(panelTheme(0).bg, ZERO_INTENSITY_COLOR);
  for (const { levels: [level], colors: [color] } of rows) {
    assert.equal(INTENSITY_COLORS[level], color, `intensidad ${level}`);
    assert.equal(getIntensityTheme(level).bg, color, `insignias, hexágonos y pulsos: ${level}`);
    assert.equal(panelTheme(level).bg, color, `panel: ${level}`);
    assert.equal(STATION_COLOR_STOPS[level].hex, color, `estaciones: ${level}`);
  }
});

test('el contorno de cada insignia es su mismo color, más oscuro, como en la escala shindo', () => {
  const channels = (color) => color.match(/\d+/g).map(Number);
  assert.deepEqual(channels(getIntensityTheme(1).border), [0, 93, 194], 'I: #007aff más oscuro');
  assert.deepEqual(channels(getIntensityTheme(2).border), [0, 161, 141], 'II: #00d4ba más oscuro');
  for (let level = 1; level <= 10; level++) {
    const fill = [1, 3, 5].map((i) => parseInt(INTENSITY_COLORS[level].slice(i, i + 2), 16));
    const border = channels(getIntensityTheme(level).border);
    border.forEach((value, i) => assert.ok(value <= fill[i] && value >= fill[i] * 0.7, `intensidad ${level}`));
  }
});

test('la leyenda en Shindo usa los mismos colores con su equivalencia, y cada renglón tiene su texto', async () => {
  const rows = legendRows('shindo');
  assert.deepEqual(rows.map((row) => row.label), ['6+', '6-', '5+', '5-', '4', '3', '2', '1', '0']);
  // Shindo 0 (Mercalli 0, I y II): un solo renglón en gris, y en gris también en el panel
  assert.deepEqual(rows.at(-1).levels, [2, 1, 0]);
  assert.deepEqual(rows.at(-1).colors, [ZERO_INTENSITY_COLOR]);
  assert.deepEqual([panelTheme(1, 'shindo').bg, panelTheme(2, 'shindo').bg, panelTheme(3, 'shindo').bg], [ZERO_INTENSITY_COLOR, ZERO_INTENSITY_COLOR, INTENSITY_COLORS[3]]);
  assert.deepEqual(rows.slice(0, -1).map((row) => row.colors[0]), [10, 9, 8, 7, 6, 5, 4, 3].map((level) => INTENSITY_COLORS[level]));

  const dictionaries = await readFile(path.resolve('desing', 'scripts', 'i18n.js'), 'utf8');
  for (const { descriptionKey } of [...legendRows('mercalli'), ...rows]) {
    assert.equal(dictionaries.split(`'${descriptionKey}':`).length - 1, 3, `${descriptionKey} en español, inglés y japonés`);
  }
});

test('cada estación toma el color de su nivel de intensidad, no uno intermedio entre dos niveles', () => {
  const engine = createEngine();
  const station = (pga) => ({ code: 'X', network: 'IG', lat: 18, lon: -99, pga, int: 0 });
  for (const mmi of [1.0, 2.45, 2.6, 3.45, 3.6, 4.4, 5.3, 6.49]) {
    const st = station(pgaFor(mmi));
    const level = pgaToMercalli(st.pga);
    assert.equal(level, Math.round(mmi));
    assert.equal(engine.getStationColor(st), rgb(INTENSITY_COLORS[level]), `${mmi.toFixed(2)} se ve como ${level}`);
  }
  assert.equal(engine.getStationColor(station(0.01)), rgb(INTENSITY_COLORS[0]), 'en reposo');
  // La transición animada termina en el color exacto de la leyenda
  const st = station(pgaFor(3.45));
  engine.stations = [st];
  for (let i = 0; i < 120; i++) engine.updateStationColors(0.05);
  assert.equal(st.displayColor, rgb(INTENSITY_COLORS[3]));
});

test('cada intensidad suena con su archivo: VIII o más con mm_9_10', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(intensitySoundId),
    [null, 'mm1', 'mm2', 'mm_3_4', 'mm_3_4', 'mm_5_6', 'mm_5_6', 'mm_7_8', 'mm_9_10', 'mm_9_10', 'mm_9_10']);
  assert.equal(intensitySoundId(2.4), 'mm2', 'se redondea igual que la intensidad que se muestra');

  const engine = createEngine();
  engine.setCandidateEstimate({ lat: 16.9, lon: -99.6, elapsedMs: 20_000 }); // el posible sismo que ya ubicó el servidor
  let now = performance.now(); // siempre adelante del reloj real, aunque la prueba arranque lento
  const shake = (code, lat, intensity) => {
    engine.checkAndTriggerStationIntensityPulse({ code, fullCode: `IG.${code}`, network: 'IG', lat, lon: -99.6, staLtaRatio: 8, triggered: true }, intensity, 30);
    engine.firePendingPulses(now += 1500);
  };
  shake('A', 16.8, 3);
  shake('A', 16.8, 4);
  shake('B', 16.9, 5);
  shake('B', 16.9, 6);
  shake('C', 17.0, 7);
  assert.equal(engine.stationPulses.length, 5, 'un pulso por cada intensidad nueva');
  assert.deepEqual(engine.sounds, ['mm_3_4', 'mm_3_4', 'mm_5_6', 'mm_5_6', 'mm_7_8'], 'y cada una suena');
  // VIII es el sonido de catástrofe: sin sismo confirmado espera a que se confirme
  shake('D', 17.1, 8);
  assert.equal(engine.sounds.length, 5);
  engine.triggerEvent({ id: 'real-8', status: 'CONFIRMED', latitude: 16.8, longitude: -99.6, depth: 10, magnitude: 8.2, timeEpoch: Date.now() - 20_000, isAlert: false }, 20_000);
  engine.firePendingPulses(now += 1500);
  assert.equal(engine.sounds.at(-1), 'mm_9_10', 'VIII suena con mm_9_10 al confirmarse');
});

test('en un sismo real, el pulso de una estación lejana no pasa de lo que muestra su insignia', () => {
  const engine = createEngine();
  let now = performance.now(); // siempre adelante del reloj real, aunque la prueba arranque lento
  const realNow = Date.now();
  engine.triggerEvent({ id: 'real-c', status: 'CONFIRMED', latitude: 16.8, longitude: -99.6, depth: 15, magnitude: 4.1, timeEpoch: realNow - 20_000, isAlert: false }, 20_000);
  const far = { code: 'LEJ', fullCode: 'IG.LEJ', network: 'IG', lat: 19.4, lon: -99.1, staLtaRatio: 9, triggered: true };
  const capped = engine.eventCappedIntensity(far, 6);
  assert.ok(capped < 6 && capped >= 1, `a ~290 km un M 4.1 no da intensidad VI (queda en ${capped})`);
  engine.stations = [far];
  engine.updateStationFromSeedLink({ station: 'LEJ', pga: 60, intensity: 6, endTime: new Date(realNow).toISOString(), staLta: { ratio: 12, triggered: true } });
  engine.firePendingPulses(now += 5000);
  assert.ok(engine.stationPulses.every((pulse) => pulse.color !== getIntensityTheme(6).bg), 'no pulsa con el color de VI');
});

test('si una estación llega a VIII o más antes de confirmarse el sismo, mm_9_10 suena en cuanto se confirma', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const near = { code: 'CERCA', fullCode: 'IG.CERCA', network: 'IG', lat: 16.85, lon: -99.6, staLtaRatio: 20, triggered: true };
  engine.setCandidateEstimate({ lat: 16.8, lon: -99.6, elapsedMs: 15_000 }); // el posible sismo que ya ubicó el servidor
  const shake = (intensity) => {
    engine.checkAndTriggerStationIntensityPulse(near, intensity, 300);
    engine.firePendingPulses(now += 1500);
  };
  shake(7);
  shake(10); // el máximo llega antes de que se confirme el sismo
  shake(8);
  assert.deepEqual(engine.sounds, ['mm_7_8'], 'sin sismo confirmado, VIII, IX y X no suenan todavía');

  engine.triggerEvent({ id: 'real-grande', status: 'CONFIRMED', latitude: 16.8, longitude: -99.6, depth: 15, magnitude: 8.2, timeEpoch: Date.now() - 30_000, isAlert: false }, 30_000);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(engine.sounds, ['mm_7_8', 'mm_9_10'], 'al confirmarse suena mm_9_10');
  assert.equal(engine.stationPulses.at(-1).color, getIntensityTheme(9).bg, 'con el pulso de IX (el tope por distancia de un M 8.2)');
});

test('en una simulación, mm_9_10 suena al declararse el sismo; sin sismo, una estación con ruido nunca lo hace sonar', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(console, 'log', () => {});
  const engine = createEngine();
  const st = { code: 'PICO', fullCode: 'IG.PICO', network: 'IG', lat: 20, lon: -100, staLtaRatio: 20, triggered: true };
  engine.checkAndTriggerStationIntensityPulse(st, 10, 900);
  engine.firePendingPulses(now += 1500);
  now += 3 * 60_000; // nunca se confirmó un sismo: el pulso guardado caduca
  engine.triggerEvent({ id: 'otro', status: 'CONFIRMED', latitude: 20, longitude: -100, depth: 10, magnitude: 8.3, timeEpoch: Date.now() - 10_000, isAlert: false }, 10_000);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(engine.sounds, [], 'un pico de hace minutos no suena con otro sismo');
  engine.clearActiveEvent();

  // Simulación: el escenario sacude la estación cercana hasta X antes del primer reporte
  engine.state.simulationMode = false;
  engine.resetStationMotions();
  engine.checkAndTriggerStationIntensityPulse(st, 10, 900);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(engine.sounds, []);
  engine.triggerEvent({ id: 'sim-x', simulationId: 'sim-x', isSimulation: true, source: 'Simulación', status: 'PRELIMINARY', reportNumber: 1, latitude: 20, longitude: -100, depth: 10, magnitude: 8.6, timeEpoch: Date.now() - 20_000, isAlert: false }, 20_000);
  engine.firePendingPulses(now += 1500);
  assert.deepEqual(engine.sounds, ['mm_9_10'], 'al declararse la simulación');
});
