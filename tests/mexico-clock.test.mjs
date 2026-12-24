import test from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Asia/Tokyo'; // el equipo de quien lo ve puede estar en cualquier lugar

const saved = new Map();
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
};
globalThis.document = { hidden: false, documentElement: {}, getElementById: () => null, querySelectorAll: () => [] };
globalThis.window = { matchMedia: () => ({ matches: false }), dispatchEvent() {}, localStorage };
globalThis.CustomEvent ??= class {};
globalThis.WebSocket = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };

const { SeedLinkUIManager } = await import('../desing/scripts/seedlink-ui.js');
const { clockNow, mexicoTime } = await import('../desing/scripts/mexico-clock.js');
const { clearSimulationClock, setSimulationClock } = await import('../desing/scripts/sim-clock.js');
const { getLatencyVisible, setLatencyVisible } = await import('../desing/scripts/display-settings.js');

const REAL_NOW = Date.UTC(2026, 11, 24, 23, 4, 22);

/** Página conectada, sin DOM ni servidor */
function connectedManager() {
  const manager = Object.create(SeedLinkUIManager.prototype);
  const socket = { readyState: WebSocket.OPEN, closed: 0, onclose: () => {}, close() { this.closed += 1; this.readyState = WebSocket.CLOSING; } };
  const states = [];
  Object.assign(manager, {
    ws: socket, socketCreatedAt: Date.now(), lastMessageAt: Date.now(), lastAnswerAt: Date.now(), lastMessageClock: 0, connectionState: 'disconnected',
    engine: { setCandidateEstimate() {} }, reopened: 0, initWebSocket() { this.reopened += 1; }, asked: 0, askServerVersion() { this.asked += 1; }, onConnectionStatusChange: (state) => states.push(state),
  });
  return { manager, socket, states };
}

test('the clock shows central Mexico time wherever the monitor is opened', () => {
  assert.equal(new Date(REAL_NOW).getHours(), 8, 'this computer is in Tokyo');
  assert.equal(mexicoTime(REAL_NOW), '2026/12/24 17:04:22');
  assert.equal(mexicoTime(Date.UTC(2026, 11, 25, 6)), '2026/12/25 00:00:00');
  assert.equal(mexicoTime(Date.UTC(2017, 8, 19, 18, 14, 40)), '2017/09/19 13:14:40', 'with the summer time of 2017');
  assert.equal(mexicoTime(Date.UTC(2027, 6, 1, 18)), '2027/07/01 12:00:00', 'there is no summer time any more');
});

test('the clock stops at the last message and goes back to the exact time, even if the clock of the device is wrong', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: REAL_NOW + 300_000 }); // va 5 minutos adelantado
  const { manager, socket, states } = connectedManager();
  assert.equal(clockNow(), REAL_NOW + 300_000, 'before connecting there is only the clock of the device');

  manager.noteMessage({ type: 'initial_state', serverTime: REAL_NOW - 400 }); // es grande: tardó en llegar
  assert.equal(clockNow(), REAL_NOW - 400);
  manager.noteMessage({ type: 'server_heartbeat', timestamp: REAL_NOW - 20 });
  assert.equal(clockNow(), REAL_NOW - 20, 'the message that took the least time wins');
  assert.equal(manager.connectionState, 'connected');
  manager.noteMessage({ type: 'seismic_batch', items: [] });

  // Se va la red sin que el navegador cierre la conexión
  t.mock.timers.tick(6000);
  manager.checkConnection();
  assert.equal(manager.connectionState, 'connected');
  t.mock.timers.tick(1000);
  manager.checkConnection();
  assert.equal(manager.connectionState, 'disconnected');
  assert.equal(mexicoTime(manager.lastMessageClock), '2026/12/24 17:04:21', 'the clock stays at the last message');
  assert.equal(socket.closed, 0, 'the socket still has a chance');

  // Sigue muda: se cambia por otra, una sola vez
  t.mock.timers.tick(9000);
  manager.checkConnection();
  manager.checkConnection();
  assert.equal(socket.closed, 1);
  t.mock.timers.tick(4000);
  assert.equal(manager.reopened, 1);

  // Vuelve la red, 20 s después
  manager.noteMessage({ type: 'initial_state', serverTime: REAL_NOW + 20_000 - 300 });
  assert.equal(manager.connectionState, 'connected');
  assert.equal(clockNow(), REAL_NOW + 20_000 - 20);
  assert.deepEqual(states, ['connected', 'disconnected', 'connected']);
  assert.equal(manager.asked, 2, 'it measures the ping as soon as it connects, only once');
});

test('a quiet network is not a lost one', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: REAL_NOW });
  const { manager, socket } = connectedManager();
  manager.noteMessage({ type: 'server_heartbeat', timestamp: REAL_NOW });

  for (let s = 0; s < 14; s++) {
    t.mock.timers.tick(1000);
    if (s % 4 === 3) manager.lastAnswerAt = Date.now(); // solo contesta la consulta de versión
    manager.checkConnection();
  }
  assert.equal(manager.connectionState, 'connected', 'the stations may have nothing to send');
  t.mock.timers.tick(2000);
  manager.lastAnswerAt = Date.now();
  manager.checkConnection();
  assert.equal(manager.connectionState, 'disconnected', 'but the server sends a heartbeat every 10 s');
  assert.equal(socket.closed, 1);

  const hidden = connectedManager();
  hidden.manager.noteMessage({ type: 'server_heartbeat', timestamp: Date.now() });
  document.hidden = true;
  t.after(() => { document.hidden = false; });
  t.mock.timers.tick(9000);
  hidden.manager.checkConnection();
  assert.equal(hidden.manager.connectionState, 'connected', 'in the background everything arrives less often');
});

test('in a simulation the clock shows the simulated time', (t) => {
  t.after(clearSimulationClock);
  setSimulationClock({ id: 'sim' }, Date.UTC(2017, 8, 19, 18, 14, 25));
  assert.equal(mexicoTime(clockNow()), '2017/09/19 13:14:25');
});

test('the latency is written only if it is chosen in Settings', () => {
  assert.equal(getLatencyVisible(), false);
  setLatencyVisible(true);
  assert.equal(getLatencyVisible(), true);
  setLatencyVisible(false);
  assert.equal(getLatencyVisible(), false);
});
