import test from 'node:test';
import assert from 'node:assert/strict';
import { liveStationsFromXml, readInfoPackets, stationsToSubscribe } from '../src/server/seedlink/stream-discovery.ts';

const NOW = Date.UTC(2026, 11, 13, 7, 12, 0);

test('de la lista INFO STREAMS salen las estaciones con datos recientes en su canal vertical', () => {
  const xml = `<?xml version="1.0"?><seedlink software="SeedLink v3.3">
    <station name="ACON" network="NU" description="Acoyapa"><stream location="" seedname="HHZ" type="D" begin_time="2026/12/01 00:00:00.0000" end_time="2026/12/13 07:11:40.1200"/></station>
    <station name="GCG4" network="GI"><stream seedname="BHN" end_time="2026/12/13 07:11:40.0000"/><stream seedname="BHZ" end_time="2026/12/12 20:00:00.0000"/></station>
    <station name="CCIG" network="MX"><stream location="" seedname="BHZ" type="D" begin_time="2026-12-02T22:40:46Z" end_time="2026-12-13T07:11:58.040000Z"/></station>
    <station name="SOLO" network="SV"><stream seedname="HHE" end_time="2026/12/13 07:11:59.0000"/></station>
  </seedlink>`;
  assert.deepEqual(liveStationsFromXml(xml, NOW), [{ net: 'NU', code: 'ACON' }, { net: 'MX', code: 'CCIG' }],
    'GCG4 dejó de mandar su vertical hace horas y SOLO no tiene vertical');
});

test('el XML llega repartido en paquetes SLINFO y el último se marca sin asterisco', () => {
  const packet = (text, last) => {
    const buffer = Buffer.alloc(520);
    buffer.write(last ? 'SLINFO  ' : 'SLINFO *', 0, 'ascii');
    const record = buffer.subarray(8);
    record.writeUInt16BE(text.length, 30); // número de "muestras": bytes de texto
    record.writeUInt16BE(64, 44); // inicio de los datos
    record.write(text, 64, 'latin1');
    return buffer;
  };
  const first = readInfoPackets(Buffer.concat([packet('<seedlink><station', false), packet(' name="A" network="X">', false).subarray(0, 300)]));
  assert.equal(first.text, '<seedlink><station');
  assert.equal(first.done, false);
  assert.equal(first.rest.length, 300, 'lo incompleto espera al siguiente pedazo');
  const rest = readInfoPackets(Buffer.concat([first.rest, packet(' name="A" network="X">', false).subarray(300), packet('</station></seedlink>', true)]));
  assert.equal(first.text + rest.text, '<seedlink><station name="A" network="X"></station></seedlink>');
  assert.equal(rest.done, true);
});

test('se suscribe a las del catálogo que el servidor transmite; si no respondió, a su lista fija', () => {
  const live = [{ net: 'NU', code: 'ACON' }, { net: 'XX', code: 'FUERA' }, { net: 'SV', code: 'TECD' }, { net: 'NU', code: 'ACON' }];
  const fixed = [{ net: 'GI', code: 'HUHU' }];
  const known = (net, code) => code !== 'FUERA';
  const excluded = (net, code) => code === 'TECD';
  assert.deepEqual(stationsToSubscribe(live, fixed, known, excluded), [{ net: 'NU', code: 'ACON' }], 'sin desconocidas, excluidas ni repetidas');
  assert.deepEqual(stationsToSubscribe(null, fixed, known, excluded), fixed, 'el servidor no permite preguntar');
  assert.deepEqual(stationsToSubscribe([{ net: 'XX', code: 'FUERA' }], fixed, known, excluded), fixed, 'no tiene ninguna del catálogo');
});
