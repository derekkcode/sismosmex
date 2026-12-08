import test from 'node:test';
import assert from 'node:assert/strict';
import { PickAssociator } from '../src/server/seedlink/gq-associator.ts';
import { greatCircleKm, moveOnGlobe } from '../src/server/seedlink/gq-geo.ts';
import { aicOnsetIndex } from '../src/server/seedlink/p-picker.ts';
import { teleseismicFront } from '../src/server/seedlink/gq-wavefront.ts';
import { calculateTravelTime1D } from '../src/server/seedlink/travel-time.ts';
import { createRng, gaussian } from './helpers/synthetic-seismograms.mjs';

const ORIGIN_MS = Date.UTC(2026, 10, 7, 10, 0, 0);
const QUAKE = { lat: 16.5, lon: -98.5, depthKm: 20, originMs: ORIGIN_MS };

/** Red regular alrededor del sismo: [distancia km, acimut] */
function network(layout) {
  return layout.map(([km, azimuth], i) => {
    const [lat, lon] = moveOnGlobe(QUAKE.lat, QUAKE.lon, km, azimuth);
    return {
      key: `XX.S${i}`, siteId: i, lat, lon, elevationM: 0,
      activeSinceMs: ORIGIN_MS - 600_000, dataUntilMs: ORIGIN_MS + 120_000, silenceWeight: 1, isBusyAt: () => false,
    };
  });
}

function pick(station, pWaveMs, weight = 1) {
  return { key: station.key, siteId: station.siteId, lat: station.lat, lon: station.lon, elevationM: 0, pWaveMs, weight };
}

function arrival(station, rng = null) {
  const km = greatCircleKm(QUAKE.lat, QUAKE.lon, station.lat, station.lon);
  return ORIGIN_MS + calculateTravelTime1D(km, QUAKE.depthKm, 'P') * 1000 + (rng ? gaussian(rng) * 150 : 0);
}

const RING = [[30, 20], [45, 110], [60, 200], [75, 290], [95, 60], [110, 160], [130, 250], [150, 330]];

test('the P onset is found where the signal starts, even when it emerges from the noise', () => {
  const rng = createRng(3);
  const onset = 420;
  const x = Float64Array.from({ length: 600 }, (_, i) => gaussian(rng) * (i < onset ? 1 : 1 + Math.min(6, (i - onset) / 8)));
  assert.ok(Math.abs(aicOnsetIndex(x, 20) - onset) < 25);
  assert.equal(aicOnsetIndex(x.subarray(0, 30), 20), -1);
});

test('an earthquake is found among unrelated noise picks and keeps only its own arrivals', () => {
  const rng = createRng(9);
  const stations = network(RING);
  const real = stations.slice(0, 6).map((s) => pick(s, arrival(s, rng)));
  const noise = [pick(stations[6], ORIGIN_MS - 9000), pick(stations[7], ORIGIN_MS + 71_000), pick(stations[0], ORIGIN_MS - 40_000)];
  const found = new PickAssociator().search([...noise, ...real], stations);
  assert.ok(found);
  assert.ok(greatCircleKm(QUAKE.lat, QUAKE.lon, found.lat, found.lon) < 15);
  assert.deepEqual(new Set(found.picks), new Set(real));
});

test('nearby stations that stayed silent are evidence against an earthquake', () => {
  const stations = network(RING);
  const picks = stations.slice(4).map((s) => pick(s, arrival(s)));
  const associator = new PickAssociator();
  const deaf = stations.map((s) => ({ ...s, dataUntilMs: ORIGIN_MS - 1000 }));
  const unopposed = associator.evaluate(QUAKE, picks, deaf);
  const contradicted = associator.evaluate(QUAKE, picks, stations);
  assert.equal(unopposed.silent.length, 0);
  assert.equal(contradicted.silent.length, 4);
  assert.ok(contradicted.score < unopposed.score - 1.5);
  // Una estación ocupada con otra señal no pudo oírlo: su silencio no cuenta
  const busy = associator.evaluate(QUAKE, picks, stations.map((s) => ({ ...s, isBusyAt: () => true })));
  assert.equal(busy.silent.length, 0);
});

test('a far coincidence does not weaken a small earthquake recorded only nearby', () => {
  const stations = network([...RING.slice(0, 4), [170, 10], [180, 80], [190, 150], [200, 220], [210, 300], [260, 45]]);
  const picks = [...stations.slice(0, 4).map((s) => pick(s, arrival(s))), pick(stations[9], arrival(stations[9]), 0.3)];
  const associator = new PickAssociator();
  const found = associator.evaluate(QUAKE, picks, stations);
  assert.equal(found.picks.length, 5);
  assert.ok(associator.evidence(found, stations) > found.score + 0.5);
});

test('several sensors at the same site count as one piece of evidence', () => {
  const stations = network(RING.slice(0, 4)).map((s) => ({ ...s, siteId: 0 }));
  const picks = stations.map((s) => pick(s, arrival(s)));
  assert.equal(new PickAssociator().search(picks, stations), null);
});

test('limiting the search to new arrivals finds the same earthquake and skips what was already examined', () => {
  const stations = network(RING);
  const picks = stations.slice(0, 5).map((s) => pick(s, arrival(s)));
  const associator = new PickAssociator();
  const full = associator.search(picks, stations);
  const incremental = associator.search(picks, stations, { news: new Set([picks[4]]), minScore: 2.4 });
  assert.ok(full && incremental);
  assert.ok(greatCircleKm(full.lat, full.lon, incremental.lat, incremental.lon) < 10);
  assert.equal(associator.search(picks, stations, { news: new Set() }), null);
});

test('a fast plane wavefront is a distant earthquake; a regional or deep local source is not', () => {
  const rng = createRng(17);
  const stations = network(RING);
  const front = stations.map((s) => {
    const north = (s.lat - QUAKE.lat) * 111.19;
    return pick(s, ORIGIN_MS + (north / 15) * 1000 + gaussian(rng) * 100);
  });
  const wave = teleseismicFront(front, 1);
  assert.ok(wave);
  assert.ok(Math.abs(wave.speedKmS - 15) < 2);

  assert.equal(teleseismicFront(stations.map((s) => pick(s, arrival(s, rng))), 0.2), null);
  const deep = stations.map((s) => {
    const km = greatCircleKm(QUAKE.lat, QUAKE.lon, s.lat, s.lon);
    return pick(s, ORIGIN_MS + calculateTravelTime1D(km, 180, 'P') * 1000 + gaussian(rng) * 100);
  });
  assert.equal(teleseismicFront(deep, 0.15), null);
});

test('four arrivals are too few to tell a plane wavefront', () => {
  const stations = network(RING.slice(0, 4));
  assert.equal(teleseismicFront(stations.map((s) => pick(s, ORIGIN_MS)), 5), null);
});
