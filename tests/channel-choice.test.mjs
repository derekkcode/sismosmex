import test from 'node:test';
import assert from 'node:assert/strict';
import { BestChannelTracker, channelQuality, CHANNEL_FRESH_MS, isRealShaking } from '../src/server/seedlink/channel-choice.ts';

test('la calidad de un canal: banda ancha, periodo corto y al final el acelerómetro', () => {
  assert.deepEqual(['HHZ', 'BHZ', 'EHZ', 'SHZ', 'HNZ', 'ENZ'].map((ch) => channelQuality(ch)), [4, 3, 2, 2, 1.5, 1]);
  assert.equal(channelQuality('HLZ', 'ACCELERATION'), 1.5, 'un HLZ que es acelerómetro (EpiSensor) cuenta como tal');
  assert.equal(channelQuality('HLZ'), 1.5, 'sin datos del catálogo, un HLZ es de movimiento fuerte');
  // Canales lentos o que no son de un sismómetro: nunca representan a la estación
  assert.deepEqual(['LHZ', 'VHZ', 'UHZ', 'VFZ', 'HFZ', 'VMZ'].map((ch) => channelQuality(ch)), [0, 0, 0, 0, 0, 0]);
  assert.equal(channelQuality('BHZ', 'VELOCITY', 1), 0, 'un BHZ a una muestra por segundo');
  assert.equal(channelQuality('EHZ', 'VELOCITY', 100), 2);
});

test('un canal lento o que no es de un sismómetro no toma el lugar del acelerómetro', () => {
  const tracker = new BestChannelTracker();
  const t0 = 3_000_000;
  assert.equal(tracker.accept('LOLO', 'HNZ', 1, 0.05, t0), true);
  assert.equal(tracker.accept('LOLO', 'VFZ', channelQuality('VFZ', undefined, 1), 0, t0 + 100), false, 'su canal de estado no cuenta');
  assert.equal(tracker.accept('LOLO', 'HNZ', 1, 0.05, t0 + 200), true, 'y el acelerómetro sigue');
  assert.equal(tracker.accept('SOLO-LENTA', 'LHZ', 0, 0, t0), false, 'aunque sea el único canal');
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

test('una sacudida y no el ruido del canal: su disparo calibrado, o una aceleración muy por encima de su ruido', () => {
  const noisy = { minPgaGal: 1.2, strongMotionGal: 9, quarantined: false };
  assert.equal(isRealShaking({ ...noisy, pga: 2.1, triggered: false }), false, 'el acelerómetro que siempre vibra a 2 gal');
  assert.equal(isRealShaking({ ...noisy, pga: 2.1, triggered: true }), true, 'con su disparo STA/LTA calibrado');
  assert.equal(isRealShaking({ ...noisy, pga: 0.8, triggered: true }), false, 'un disparo bajo su piso de ruido');
  assert.equal(isRealShaking({ ...noisy, pga: 2.1, triggered: true, quarantined: true }), false, 'en cuarentena por disparar solo');
  assert.equal(isRealShaking({ ...noisy, pga: 12, triggered: false, quarantined: true }), true, 'una sacudida fuerte siempre cuenta');
  assert.equal(isRealShaking({ pga: 0.05, triggered: true, minPgaGal: 0.02, strongMotionGal: 2, quarantined: false }), true, 'un sismómetro silencioso');
});

test('entre dos canales iguales se queda el que ya estaba: la estación no brinca de uno a otro', () => {
  const tracker = new BestChannelTracker();
  const t0 = 4_000_000;
  assert.equal(tracker.accept('BOLA', '99.ENZ', channelQuality('ENZ'), 0.05, t0), true);
  assert.equal(tracker.accept('BOLA', '00.HNZ', channelQuality('HNZ'), 0.05, t0 + 100), true, 'el acelerómetro de banda H es mejor');
  assert.equal(tracker.accept('BOLA', '99.ENZ', channelQuality('ENZ'), 3, t0 + 200), false);
  // Dos sensores con el mismo canal en distinta ubicación (como las estaciones IU, con 00 y 10)
  assert.equal(tracker.accept('TEIG', '00.HHZ', 4, 0.001, t0), true);
  assert.equal(tracker.accept('TEIG', '10.HHZ', 4, 0.002, t0 + 100), false, 'el otro sensor igual no lo reemplaza');
  assert.equal(tracker.accept('TEIG', '00.HHZ', 4, 0.001, t0 + 200), true);
  assert.equal(tracker.accept('TEIG', '10.HHZ', 4, 0.002, t0 + 200 + CHANNEL_FRESH_MS + 1), true, 'si el primero deja de transmitir, sí');
});
