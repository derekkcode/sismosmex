import test from 'node:test';
import assert from 'node:assert/strict';
import { SeismicDetectorEngine } from '../src/server/seedlink/detector.ts';
import { SeismicDspEngine } from '../src/server/seedlink/seismic-dsp.ts';
import { SeedLinkService } from '../src/server/seedlink/service.ts';

function detectorWithoutBackgroundServices() {
  return SeismicDetectorEngine.createDetached();
}

test('an increased PGA is persisted and broadcast even when magnitude does not rise', () => {
  const detector = detectorWithoutBackgroundServices();
  const station = { lat: 16.05, lon: -99, maxPga: 0.1, maxAmp: 1, woodAndersonAmpMm: 0 };
  const event = {
    id: 'event-1',
    stations: [station],
    latitude: 16,
    longitude: -99,
    depth: 10,
    magnitude: 4,
    maxPga: 0.1,
    maxIntensity: 1,
  };
  let saved = 0;
  const broadcasts = [];
  detector.scheduleSave = () => saved++;
  detector.onEventDetectedCallback = (value) => broadcasts.push(value);
  detector.estimateMagnitude = () => ({
    validStationCount: 1,
    magnitude: 4,
    maxPga: 10,
    maxIntensity: 3,
  });

  detector.updateEventPeaks(event, station, 10, 1, 0);

  assert.equal(event.maxPga, 10);
  assert.equal(station.maxPga, 10);
  assert.equal(event.maxIntensity, 3);
  assert.equal(saved, 1);
  assert.deepEqual(broadcasts, [event]);
});

test('the noise of a far station is not the intensity of the earthquake, nor does it change the SSN magnitude', () => {
  const quake = (confirmationBasis) => {
    const detector = detectorWithoutBackgroundServices();
    // M 4.1 en la costa de Chiapas, a 40 km de profundidad
    const near = { station: 'NEAR', network: 'MX', lat: 15.0, lon: -92.6, tP: 0, staLtaRatio: 20, maxPga: 0.1, maxAmp: 1, woodAndersonAmpMm: 0 };
    const honduras = { station: 'HON', network: 'HN', lat: 14.1, lon: -87.2, tP: 0, staLtaRatio: 20, maxPga: 0.1, maxAmp: 1, woodAndersonAmpMm: 0 };
    const event = {
      id: 'chiapas', stations: [near, honduras], latitude: 14.9, longitude: -92.5, depth: 40,
      magnitude: 4.1, maxPga: 0.1, maxIntensity: 1, confirmationBasis,
    };
    detector.scheduleSave = () => {};
    detector.onEventDetectedCallback = () => {};
    detector.updateEventPeaks(event, near, 2.5, 1, 0);
    // Honduras, a ~585 km, marca con su ruido el pico de una intensidad V
    detector.updateEventPeaks(event, honduras, 45, 1, 0);
    assert.equal(honduras.maxPga, 45, 'the station keeps its own reading');
    return event;
  };

  // Detectado por la red: la intensidad es la de la estación cercana
  const own = quake('NETWORK');
  assert.equal(own.maxIntensity, 2);
  assert.equal(own.maxPga, 2.5);

  // Confirmado por el SSN: su magnitud no cambia y la intensidad es la de la tabla (M 4.1 a 40 km)
  const ssn = quake('SSN');
  assert.equal(ssn.magnitude, 4.1);
  assert.equal(ssn.maxIntensity, 3);
  assert.equal(ssn.maxPga, 2.5);
});

test('a failed history write retries the latest snapshot and pending deletions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const detector = detectorWithoutBackgroundServices();
  const writes = [];
  const deletions = [];
  let attempts = 0;
  detector.historyReady = true;
  detector.persistChain = Promise.resolve();
  detector.persistRetryTimer = null;
  detector.pendingHistoryDeletes = new Set(['deleted']);
  detector.pendingHistoryClear = false;
  detector.clearedAtMs = 0;
  detector.earthquakes = [{ id: 'first' }];
  detector.dedupeHistory = (events) => events;
  detector.historyStore = {
    async saveAll(events) {
      writes.push(events.map((event) => event.id));
      if (++attempts === 1) throw new Error('temporary database failure');
    },
    async deleteIds(ids) {
      deletions.push(ids);
    },
  };

  detector.saveEarthquakesToDisk();
  await detector.persistChain;
  assert.deepEqual([...detector.pendingHistoryDeletes], ['deleted']);
  detector.earthquakes.push({ id: 'later' });

  t.mock.timers.tick(10000);
  await detector.persistChain;

  assert.deepEqual(writes, [['first'], ['first', 'later']]);
  assert.deepEqual(deletions, [['deleted']]);
  assert.equal(detector.persistRetryTimer, null);
});

test('a burst that starts and ends within one packet is still reported by the DSP trigger', () => {
  const observations = [];
  const noise = {
    getThresholds: () => ({
      ratioThreshold: 4.8,
      minPgaGal: 0.1,
      strongMotionGal: 2,
      quarantined: false,
      noiseClass: 'NORMAL',
      ready: true,
      penalty: 0,
      medianPga: 0,
      highPga: 0,
    }),
    observe: (_key, _context, observation) => observations.push(observation),
    reportStuckTrigger: () => {},
  };
  const dsp = new SeismicDspEngine({ noiseCalibrator: noise });
  const sampleRate = 100;
  const baseTime = Date.UTC(2026, 0, 1);
  let sampleIndex = 0;
  function process(seconds, burst = false) {
    const start = sampleIndex;
    const samples = Int32Array.from({ length: seconds * sampleRate }, (_, i) => {
      const amplitude = burst && i >= 500 && i < 700 ? 6000 : 80;
      return Math.round(amplitude * Math.sin(2 * Math.PI * 5 * (start + i) / sampleRate));
    });
    sampleIndex += samples.length;
    return dsp.processSamples(
      'GI', 'TEST', 'HNZ', sampleRate,
      new Date(baseTime + start * 1000 / sampleRate).toISOString(),
      samples, { sensitivity: 400000, inputType: 'ACCELERATION' }
    );
  }

  for (let i = 0; i < 35; i++) process(1);
  const packet = process(25, true);

  assert.equal(packet.staLta.triggered, false);
  assert.equal(packet.staLta.triggeredInPacket, true);
  const onset = Date.parse(packet.staLta.triggerTimeIso);
  assert.ok(onset >= baseTime + 40000 && onset < baseTime + 42000);
  assert.equal(observations.at(-1).duringTrigger, true);
});

test('SeedLink forwards each packet with its samples to the detector, and withdraws unhealthy streams', () => {
  const startTime = new Date(Date.now() - 2000).toISOString();
  const packet = {
    startTime,
    endTime: new Date(Date.now() - 1000).toISOString(),
    pga: 0.3,
    amplitudePhysical: 1,
    staLta: {
      triggered: false,
      triggeredInPacket: true,
      triggerTimeIso: startTime,
      peakRatio: 7,
      ratio: 1,
      minPgaGal: 0.1,
    },
    noise: { noiseClass: 'NORMAL' },
  };
  const received = [];
  const cleared = [];
  let gate = 'OK';
  const service = Object.create(SeedLinkService.prototype);
  service.stationsCatalog = new Map([['TEST', { lat: 16, lon: -99, alt: 1250, network: 'GI' }]]);
  service.liveStates = new Map();
  service.streamLastPacketTime = new Map();
  service.receptionQc = { observe: () => ({ gate, transition: false }) };
  service.dsp = { processSamples: () => packet };
  service.detector = {
    processStationTelemetry: (telemetry) => received.push(telemetry),
    clearStationTrigger: (...args) => cleared.push(args),
  };
  service.publishWaveform = () => {};
  service.broadcastWebSocket = () => {};
  service.queueStationPacket = service.broadcastWebSocket;
  const record = {
    station: 'TEST',
    network: 'GI',
    channel: 'HNZ',
    sampleRate: 100,
    startTime: { isoTime: startTime },
    samples: Int32Array.from([1, 2, 3]),
  };

  service.handleIncomingMiniSeedRecord('test', record);
  assert.equal(received.length, 1);
  assert.equal(received[0].samples, record.samples);
  assert.equal(received[0].alt, 1250);
  assert.equal(received[0].pga, 0.3);
  assert.equal(received[0].packetStartTime, startTime);
  assert.equal('triggered' in received[0], false);

  gate = 'BLOCKED';
  service.streamLastPacketTime.clear();
  service.handleIncomingMiniSeedRecord('test', record);
  assert.equal(received.length, 1);
  assert.deepEqual(cleared, [['TEST', 'GI', 'HNZ']]);
});
