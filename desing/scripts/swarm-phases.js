/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Llegada de las ondas P y S de un sismo a una estación.
 * La P es la que midió la estación si detectó el sismo; si no, la que corresponde a su distancia al epicentro.
 */

import { calculateTravelTime1D } from '../../src/server/seedlink/travel-time.ts';
import { greatCircleKm } from '../../src/server/seedlink/gq-geo.ts';

// Más lejos el modelo regional de tiempos de viaje ya no es válido
const MAX_DISTANCE_KM = 1500;

/**
 * @param station { code, network, lat, lon }
 * @param quake { lat, lon, depth, originMs, arrivals }, con `arrivals` las estaciones que detectaron el sismo
 */
export function stationPhases(station, quake) {
  const distanceKm = greatCircleKm(quake.lat, quake.lon, Number(station.lat), Number(station.lon));
  if (!(distanceKm <= MAX_DISTANCE_KM)) return [];

  const arrival = quake.arrivals?.find((record) => record.station === station.code && record.network === station.network);
  const pDetected = Number.isFinite(arrival?.tP);
  const pSec = calculateTravelTime1D(distanceKm, quake.depth, 'P');
  const sSec = calculateTravelTime1D(distanceKm, quake.depth, 'S');
  const pMs = pDetected ? arrival.tP : quake.originMs + pSec * 1000;
  return [
    { name: 'P', timeMs: pMs, detected: pDetected },
    { name: 'S', timeMs: pMs + (sSec - pSec) * 1000, detected: Boolean(arrival?.sWaveArrived) },
  ];
}
