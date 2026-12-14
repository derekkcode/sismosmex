/**
 * NOMBRE DE LA UBICACIÓN DE UN EPICENTRO: LOCALIDAD DE REFERENCIA MÁS CERCANA
 * La lista de localidades (México, Centroamérica, la frontera de EE. UU., el Caribe y el Pacífico) es la misma del
 * monitor: desing/scripts/place-names.js.
 */

import { describePlace, REFERENCE_PLACES } from '../../../desing/scripts/place-names.js';

export const REFERENCE_CITIES = REFERENCE_PLACES;

export function resolveLocationName(lat: number, lon: number): string {
  // Cobertura de regiones en Japón (Tohoku, Iwate, Morioka, Miyagi, Sendai, Kanto)
  if (lon > 120 && lon < 150 && lat > 28 && lat < 48) {
    if (lat >= 39.2 && lat <= 40.4 && lon >= 140.7 && lon <= 142.2) return 'Morioka, Prefectura de Iwate (Japón)';
    if (lat >= 37.8 && lat < 39.2 && lon >= 140.6 && lon <= 142.1) return 'Sendai / Costa de Miyagi (Japón)';
    if (lat >= 36.6 && lat < 37.8 && lon >= 139.8 && lon <= 141.5) return 'Fukushima (Japón)';
    if (lat >= 35.0 && lat < 36.6 && lon >= 138.8 && lon <= 140.8) return 'Tokyo / Región de Kanto (Japón)';
    return 'Costa Este de Tohoku (Japón)';
  }
  // En el resto, la distancia y el rumbo desde la localidad real más cercana, también fuera de México
  return describePlace(lat, lon);
}
