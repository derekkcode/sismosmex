import test from 'node:test';
import assert from 'node:assert/strict';
import { BestChannelTracker, channelQuality, CHANNEL_FRESH_MS } from '../src/server/seedlink/channel-choice.ts';

test('la calidad de un canal: banda ancha, periodo corto y al final el acelerómetro', () => {
  assert.deepEqual(['HHZ', 'BHZ', 'EHZ', 'SHZ', 'HNZ', 'ENZ'].map((ch) => channelQuality(ch)), [4, 3, 2, 2, 1, 1]);
  assert.equal(channelQuality('HLZ', 'ACCELERATION'), 1, 'un HLZ que es acelerómetro (EpiSensor) cuenta como tal');
});

test('el acelerómetro con su ruido no tapa al sismómetro de la misma estación', () => {
  const tracker = new BestChannelTracker();
  const t0 = 1_000_000;
  assert.equal(tracker.accept('HERN', 'EHZ', 2, 0.01, t0), true);
  assert.equal(tracker.accept('HERN', 'ENZ', 1, 0.7, t0 + 500), false, 'ruido del MEMS: no cuenta');
  assert.equal(tracker.accept('HERN', 'EHZ', 2, 0.02, t0 + 1000), true);
  // Una sacudida fuerte sí cuenta por el acelerómetro (el sismómetro puede saturarse)
  assert.equal(tracker.accept('HERN', 'ENZ', 1, 25, t0 + 1500), true);
  // Si el sismómetro deja de transmitir, el acelerómetro toma su lugar; cuando vuelve, el sismómetro manda
  assert.equal(tracker.accept('HERN', 'ENZ', 1, 0.7, t0 + 1000 + CHANNEL_FRESH_MS + 1), true);
  assert.equal(tracker.accept('HERN', 'EHZ', 2, 0.01, t0 + 1000 + CHANNEL_FRESH_MS + 2), true);
  assert.equal(tracker.accept('HERN', 'ENZ', 1, 0.7, t0 + 1000 + CHANNEL_FRESH_MS + 3), false);
  // Cada estación por separado
  assert.equal(tracker.accept('JICA', 'HNZ', 1, 0.3, t0), true, 'una estación solo con acelerómetro');
});

test('un sismómetro con datos planos no desplaza al acelerómetro que sí transmite', () => {
  const tracker = new BestChannelTracker();
  const t0 = 2_000_000;
  assert.equal(tracker.accept('QCIX', 'HNZ', 1, 0.05, t0), true);
  assert.equal(tracker.accept('QCIX', 'HHZ', 4, 0, t0 + 200, 5, false), false, 'HHZ plano: no cuenta');
  assert.equal(tracker.accept('QCIX', 'HNZ', 1, 0.05, t0 + 400), true, 'el acelerómetro sigue');
  // Cuando el HHZ se recupera, manda él
  assert.equal(tracker.accept('QCIX', 'HHZ', 4, 0.001, t0 + 600), true);
  assert.equal(tracker.accept('QCIX', 'HNZ', 1, 0.05, t0 + 800), false);
  // Si es el único canal, aunque esté bloqueado se sigue mostrando (con su estado de recepción)
  assert.equal(tracker.accept('SOLO', 'HHZ', 4, 0, t0, 5, false), true);
});
