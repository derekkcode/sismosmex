import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { currentPing, PING_URL, signalBars, watchPing } from '../desing/scripts/ping-signal.js';

test('three bars with a good ping, fewer as it gets slower and none without an answer', () => {
  assert.deepEqual([5, 150, 300].map(signalBars), [3, 3, 3]);
  assert.deepEqual([301, 800].map(signalBars), [2, 2]);
  assert.deepEqual([801, 5000].map(signalBars), [1, 1]);
  assert.equal(signalBars(null), 0);
});

test('the ping comes from the version requests: only three slow answers in a row count and silence turns it off', (t) => {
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
    pings.length = 0;
    observer.callback({ getEntries: () => [{ name, requestStart: 1000, responseStart: 1000 + ms }] });
    return pings.at(-1);
  };

  assert.equal(answer(1000), undefined, 'while the page is still downloading nothing is shown');
  assert.equal(answer(150), 150, 'a good answer is shown at once');
  assert.equal(answer(2000), 150);
  assert.equal(answer(900), 150, 'two slow answers do not lower the bars');
  assert.equal(answer(1200), 900, 'three in a row do');
  assert.equal(currentPing(), 900);
  assert.equal(answer(160), 160);

  assert.equal(answer(20, 'https://monitor.example/api/stations'), undefined, 'other requests are not a ping');
  observer.callback({ getEntries: () => [{ name: `https://monitor.example${PING_URL}`, requestStart: 0, responseStart: 0 }] });
  assert.deepEqual(pings, [], 'neither is a failed one');

  t.mock.timers.tick(8999);
  assert.deepEqual(pings, []);
  t.mock.timers.tick(1);
  assert.deepEqual(pings, [null], 'two missing answers turn it off');
  assert.equal(currentPing(), null);
  assert.equal(answer(900), undefined, 'and then it starts from zero');
  assert.equal(answer(140), 140);
});

test('the signal has three bars and the monitor measures with the request it already makes', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const signal = html.match(/<svg class="ping-signal"[\s\S]*?<\/svg>/)[0];
  assert.equal(signal.match(/<rect /g).length, 3);
  assert.match(fs.readFileSync('desing/scripts/seedlink-ui.js', 'utf8'), /fetch\(PING_URL\)/);
});
