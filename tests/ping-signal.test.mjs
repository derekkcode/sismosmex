import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PING_URL, signalBars, watchPing } from '../desing/scripts/ping-signal.js';

test('three bars with a good ping, fewer as it gets slower and none without an answer', () => {
  assert.deepEqual([5, 150, 300].map(signalBars), [3, 3, 3]);
  assert.deepEqual([301, 800].map(signalBars), [2, 2]);
  assert.deepEqual([801, 5000].map(signalBars), [1, 1]);
  assert.equal(signalBars(null), 0);
});

test('the ping comes from the version requests: one slow answer is ignored and silence turns it off', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let observer;
  globalThis.PerformanceObserver = class {
    constructor(callback) { observer = this; this.callback = callback; }
    observe(options) { this.options = options; }
  };
  t.after(() => { delete globalThis.PerformanceObserver; });

  const pings = [];
  watchPing((ms) => pings.push(ms));
  assert.deepEqual(observer.options, { entryTypes: ['resource'] });
  const answer = (ms, name = `https://monitor.example${PING_URL}`) => {
    observer.callback({ getEntries: () => [{ name, requestStart: 1000, responseStart: 1000 + ms }] });
    return pings.at(-1);
  };

  assert.equal(answer(150), 150);
  assert.equal(answer(2000), 150, 'a single slow answer does not lower the bars');
  assert.equal(answer(160), 160);
  assert.equal(answer(900), 900, 'two slow answers in the last three do');

  const { length } = pings;
  answer(20, 'https://monitor.example/api/stations');
  observer.callback({ getEntries: () => [{ name: `https://monitor.example${PING_URL}`, requestStart: 0, responseStart: 0 }] });
  assert.equal(pings.length, length, 'other requests and failed ones are not a ping');

  t.mock.timers.tick(8000);
  assert.equal(pings.at(-1), 900, 'one missing answer is not enough');
  t.mock.timers.tick(1000);
  assert.equal(pings.at(-1), null);
  assert.equal(answer(140), 140, 'when it answers again it starts from zero');
});

test('the clock has the three bars and the monitor measures with the request it already makes', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const pill = html.match(/id="liveClockPill">[\s\S]*?<\/div>/)[0];
  assert.equal(pill.match(/<rect /g).length, 3);
  assert.match(fs.readFileSync('desing/scripts/seedlink-ui.js', 'utf8'), /fetch\(PING_URL\)/);
});
