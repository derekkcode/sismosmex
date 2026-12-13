/**
 * SIMULADOR DE TSUNAMIS
 * Para un sismo simulado en el mar, genera la alerta como la publicarían los centros oficiales: primero el PTWC
 * (países), luego el CAT-SEMAR (estados de México, con la altura y la hora de llegada en cada puerto), seguimientos
 * con las alturas medidas cuando llegan las olas y, al final, la cancelación.
 *
 * Alturas: Abe (1995), log H = M - log R - 5.8 (H en m, R en km), menor si el sismo es profundo o está en tierra.
 * Llegada: el tsunami viaja a ~720 km/h en mar profundo (raíz de g por la profundidad) y tarda más al subir a la
 * plataforma continental; a los puertos del Golfo de California llega rodeando Cabo San Lucas.
 */
import fs from 'fs';
import path from 'path';
import { hashUnit } from '../../../desing/scripts/quake-scenario.js';
import { greatCircleKm } from '../seedlink/gq-geo';
import { distanceToMexicoKm } from '../whatsapp/report-image';
import { CAT_URL, levelForHeight, type TsunamiAlert, type TsunamiArea, type TsunamiBulletin, type TsunamiCoast, type TsunamiLevel, type TsunamiQuake } from './bulletins';

export const TSUNAMI_MIN_MAGNITUDE = 7.0;
export const TSUNAMI_MAX_DEPTH_KM = 100;
const MINUTE_MS = 60000;
const DEEP_OCEAN_KM_S = 0.2; // ~720 km/h
const SHELF_DELAY_S = 360; // la ola se frena al llegar a aguas someras
const PATH_FACTOR = 1.1; // la ola no viaja en línea recta: rodea salientes y se refracta
const MIN_DISTANCE_KM = 40;
const PTWC_FIRST_MS = 6 * MINUTE_MS;
const PTWC_EVERY_MS = 60 * MINUTE_MS;
const CAT_FIRST_MS = 9 * MINUTE_MS;
const CAT_EVERY_MS = 30 * MINUTE_MS;
const OBSERVED_AFTER_MS = 15 * MINUTE_MS; // las alturas medidas salen en el seguimiento posterior a la llegada
const CANCEL_AFTER_MS = 90 * MINUTE_MS; // después de la última llegada peligrosa
const MAX_ALERT_MS = 8 * 60 * MINUTE_MS;
const MAX_FOREIGN_KM = 6000;
const MIN_LISTED_M = 0.03; // las zonas con olas menores no se incluyen en la alerta
// Las olas de menos de 30 cm solo se pronostican cerca: a más de 1500 km de recorrido (Sonora o Baja California en un
// sismo de Chiapas) no se incluyen. Las peligrosas, a cualquier distancia
const MAX_MINOR_KM = 1500;
const MINOR_CANCEL_AFTER_MS = 45 * MINUTE_MS;
const CABO: [number, number] = [22.85, -109.9];

interface Port {
  place: string;
  state: string;
  lat: number;
  lon: number;
  /** Dentro del Golfo de California: la ola llega rodeando Cabo San Lucas */
  gulf?: boolean;
}

// Puertos y localidades de las tablas del CAT
const PORTS: Record<TsunamiCoast, Port[]> = {
  pacific: [
    { place: 'Ensenada', state: 'Baja California', lat: 31.86, lon: -116.62 },
    { place: 'Rosarito', state: 'Baja California', lat: 32.36, lon: -117.06 },
    { place: 'Puerto San Carlos', state: 'Baja California Sur', lat: 24.79, lon: -112.11 },
    { place: 'Cabo San Lucas', state: 'Baja California Sur', lat: 22.88, lon: -109.91 },
    { place: 'La Paz', state: 'Baja California Sur', lat: 24.16, lon: -110.32, gulf: true },
    { place: 'Guaymas', state: 'Sonora', lat: 27.92, lon: -110.9, gulf: true },
    { place: 'Topolobampo', state: 'Sinaloa', lat: 25.6, lon: -109.05, gulf: true },
    { place: 'Mazatlán', state: 'Sinaloa', lat: 23.2, lon: -106.42 },
    { place: 'San Blas', state: 'Nayarit', lat: 21.54, lon: -105.29 },
    { place: 'Puerto Vallarta', state: 'Jalisco', lat: 20.62, lon: -105.25 },
    { place: 'Barra de Navidad', state: 'Jalisco', lat: 19.2, lon: -104.68 },
    { place: 'Manzanillo', state: 'Colima', lat: 19.05, lon: -104.32 },
    { place: 'Lázaro Cárdenas', state: 'Michoacán', lat: 17.94, lon: -102.18 },
    { place: 'Zihuatanejo', state: 'Guerrero', lat: 17.64, lon: -101.56 },
    { place: 'Acapulco', state: 'Guerrero', lat: 16.84, lon: -99.9 },
    { place: 'Puerto Escondido', state: 'Oaxaca', lat: 15.86, lon: -97.07 },
    { place: 'Huatulco', state: 'Oaxaca', lat: 15.76, lon: -96.13 },
    { place: 'Salina Cruz', state: 'Oaxaca', lat: 16.17, lon: -95.2 },
    { place: 'Paredón', state: 'Chiapas', lat: 16.05, lon: -93.87 },
    { place: 'Puerto Chiapas', state: 'Chiapas', lat: 14.7, lon: -92.4 },
  ],
  atlantic: [
    { place: 'Matamoros', state: 'Tamaulipas', lat: 25.95, lon: -97.15 },
    { place: 'Ciudad Madero', state: 'Tamaulipas', lat: 22.26, lon: -97.8 },
    { place: 'Tuxpan', state: 'Veracruz', lat: 20.97, lon: -97.31 },
    { place: 'Veracruz', state: 'Veracruz', lat: 19.2, lon: -96.13 },
    { place: 'Coatzacoalcos', state: 'Veracruz', lat: 18.15, lon: -94.42 },
    { place: 'Frontera', state: 'Tabasco', lat: 18.57, lon: -92.65 },
    { place: 'Ciudad del Carmen', state: 'Campeche', lat: 18.65, lon: -91.83 },
    { place: 'Campeche', state: 'Campeche', lat: 19.85, lon: -90.53 },
    { place: 'Progreso', state: 'Yucatán', lat: 21.28, lon: -89.66 },
    { place: 'Cancún', state: 'Quintana Roo', lat: 21.16, lon: -86.8 },
    { place: 'Cozumel', state: 'Quintana Roo', lat: 20.51, lon: -86.95 },
    { place: 'Chetumal', state: 'Quintana Roo', lat: 18.5, lon: -88.3 },
  ],
};

// Un punto de la costa de cada país vecino, como los que usa el PTWC
const COUNTRIES: Record<TsunamiCoast, { country: string; name: string; lat: number; lon: number }[]> = {
  pacific: [
    { country: 'US', name: 'United States', lat: 33.72, lon: -118.27 },
    { country: 'GT', name: 'Guatemala', lat: 13.92, lon: -90.79 },
    { country: 'SV', name: 'El Salvador', lat: 13.57, lon: -89.84 },
    { country: 'HN', name: 'Honduras', lat: 13.25, lon: -87.62 },
    { country: 'NI', name: 'Nicaragua', lat: 12.48, lon: -87.18 },
    { country: 'CR', name: 'Costa Rica', lat: 9.97, lon: -84.84 },
    { country: 'PA', name: 'Panama', lat: 8.95, lon: -79.57 },
    { country: 'CO', name: 'Colombia', lat: 3.88, lon: -77.07 },
    { country: 'EC', name: 'Ecuador', lat: -0.95, lon: -80.73 },
    { country: 'PE', name: 'Peru', lat: -12.05, lon: -77.15 },
    { country: 'CL', name: 'Chile', lat: -33.03, lon: -71.63 },
  ],
  atlantic: [
    { country: 'US', name: 'United States', lat: 29.3, lon: -94.8 },
    { country: 'CU', name: 'Cuba', lat: 23.14, lon: -82.36 },
    { country: 'BZ', name: 'Belize', lat: 17.5, lon: -88.19 },
    { country: 'GT', name: 'Guatemala', lat: 15.73, lon: -88.6 },
    { country: 'HN', name: 'Honduras', lat: 15.85, lon: -87.94 },
    { country: 'NI', name: 'Nicaragua', lat: 12.0, lon: -83.75 },
    { country: 'CR', name: 'Costa Rica', lat: 10.0, lon: -83.03 },
    { country: 'PA', name: 'Panama', lat: 9.36, lon: -79.9 },
    { country: 'CO', name: 'Colombia', lat: 10.4, lon: -75.55 },
    { country: 'JM', name: 'Jamaica', lat: 17.97, lon: -76.79 },
    { country: 'HT', name: 'Haiti', lat: 18.54, lon: -72.34 },
    { country: 'DO', name: 'Dominican Republic', lat: 18.47, lon: -69.9 },
    { country: 'PR', name: 'Puerto Rico', lat: 18.47, lon: -66.1 },
    { country: 'VE', name: 'Venezuela', lat: 10.6, lon: -66.9 },
  ],
};

export interface TsunamiSource {
  id: string;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  originMs: number;
  place: string;
}

interface PlannedPort {
  place: string;
  heightM: number;
  arrivalMs: number;
  observedM: number;
}

interface PlannedArea {
  country: string;
  name: string;
  heightM: number;
  arrivalMs: number;
  ports: PlannedPort[];
}

export interface TsunamiPlan {
  id: string;
  coast: TsunamiCoast;
  quake: TsunamiQuake;
  mexico: PlannedArea[];
  abroad: PlannedArea[];
  /** Hora (simulada) de cada boletín y de la cancelación */
  ptwcFirstMs: number;
  catFirstMs: number;
  endMs: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const iso = (ms: number) => new Date(ms).toISOString();

/** Distancia que recorre la ola hasta un punto de la costa */
function pathKm(source: TsunamiSource, lat: number, lon: number, gulf = false): number {
  const direct = greatCircleKm(source.latitude, source.longitude, lat, lon);
  if (!gulf || source.latitude > CABO[0] + 1) return direct * PATH_FACTOR;
  return (greatCircleKm(source.latitude, source.longitude, CABO[0], CABO[1]) + greatCircleKm(CABO[0], CABO[1], lat, lon)) * PATH_FACTOR;
}

let coastPoints: { lat: number; lon: number; pacific: boolean }[] | null = null;
/** Punto más cercano de la costa (de México y Centroamérica, del mapa) y si da al Pacífico o al Atlántico */
function nearestCoast(lat: number, lon: number): { distanceKm: number; pacific: boolean } {
  coastPoints ??= (JSON.parse(fs.readFileSync(path.resolve('desing/map/coastal-zones.json'), 'utf8')) as { sea: string; coordinates: [number, number][] }[])
    .flatMap((zone) => zone.coordinates.map(([pointLon, pointLat]) => ({ lat: pointLat, lon: pointLon, pacific: /Pac|California|Fonseca/i.test(zone.sea) })));
  let best = { distanceKm: Infinity, pacific: true };
  for (const point of coastPoints) {
    const distanceKm = greatCircleKm(lat, lon, point.lat, point.lon);
    if (distanceKm < best.distanceKm) best = { distanceKm, pacific: point.pacific };
  }
  return best;
}

/** Cuánto tsunami genera el sismo: 1 en el mar y somero; menos si es profundo o está en tierra (nada lejos de la costa) */
function sourceFactor(source: TsunamiSource): number {
  const nearestCoastKm = nearestCoast(source.latitude, source.longitude).distanceKm;
  const depth = source.depth <= 30 ? 1 : source.depth <= 70 ? 1 - ((source.depth - 30) / 40) * 0.5 : 0.5 - ((source.depth - 70) / 30) * 0.3;
  const onLand = distanceToMexicoKm(source.latitude, source.longitude) === 0;
  return Math.max(0, depth) * (onLand ? Math.max(0, 1 - nearestCoastKm / 60) * 0.5 : 1);
}

const heightAt = (magnitude: number, distanceKm: number, factor: number) =>
  10 ** (magnitude - Math.log10(Math.max(MIN_DISTANCE_KM, distanceKm)) - 5.8) * factor;
const arrivalAfter = (distanceKm: number) => (distanceKm / DEEP_OCEAN_KM_S + SHELF_DELAY_S) * 1000;

/**
 * Plan del tsunami de un sismo, o el motivo por el que no lo generaría (magnitud, profundidad o sismo en tierra).
 */
export function planTsunami(source: TsunamiSource): { plan: TsunamiPlan } | { reason: string } {
  if (source.magnitude < TSUNAMI_MIN_MAGNITUDE) return { reason: `la magnitud es menor a ${TSUNAMI_MIN_MAGNITUDE.toFixed(1)}` };
  if (source.depth > TSUNAMI_MAX_DEPTH_KM) return { reason: `es muy profundo (más de ${TSUNAMI_MAX_DEPTH_KM} km)` };

  // El mar de la costa más cercana (Pacífico, Golfo de California, Golfo de México o Caribe)
  const coast: TsunamiCoast = nearestCoast(source.latitude, source.longitude).pacific ? 'pacific' : 'atlantic';
  const ports = PORTS[coast];
  const factor = sourceFactor(source);
  if (factor <= 0) return { reason: 'el epicentro está en tierra, lejos del mar' };

  // Cada puerto: su altura esperada (con su respuesta propia a las olas) y la que se mide al llegar
  const states = new Map<string, PlannedArea>();
  const nearestKm = new Map<string, number>();
  for (const port of ports) {
    const distanceKm = pathKm(source, port.lat, port.lon, port.gulf);
    nearestKm.set(port.state, Math.min(nearestKm.get(port.state) ?? Infinity, distanceKm));
    const site = 0.6 + 0.8 * hashUnit(`${source.id}:${port.place}`);
    const heightM = round2(heightAt(source.magnitude, distanceKm, factor) * site);
    const planned: PlannedPort = {
      place: port.place,
      heightM,
      arrivalMs: source.originMs + arrivalAfter(distanceKm),
      observedM: round2(heightM * (0.45 + 0.7 * hashUnit(`${source.id}:${port.place}:medido`))),
    };
    const state = states.get(port.state) ?? { country: 'MX', name: port.state, heightM: 0, arrivalMs: Infinity, ports: [] };
    state.ports.push(planned);
    state.heightM = Math.max(state.heightM, heightM);
    state.arrivalMs = Math.min(state.arrivalMs, planned.arrivalMs);
    states.set(port.state, state);
  }
  const listed = (heightM: number, distanceKm: number) => heightM >= 0.3 || (heightM >= MIN_LISTED_M && distanceKm <= MAX_MINOR_KM);
  const mexico = [...states.values()].filter((area) => listed(area.heightM, nearestKm.get(area.name) ?? Infinity));
  if (mexico.length === 0 || Math.max(...mexico.map((area) => area.heightM)) < 0.05) return { reason: 'las olas serían de menos de 5 cm' };

  const abroad = COUNTRIES[coast]
    .map(({ country, name, lat, lon }) => {
      const distanceKm = pathKm(source, lat, lon);
      return { country, name, distanceKm, heightM: round2(heightAt(source.magnitude, distanceKm, factor)), arrivalMs: source.originMs + arrivalAfter(distanceKm), ports: [] };
    })
    .filter((area) => area.distanceKm <= MAX_FOREIGN_KM && area.heightM >= 0.05 && listed(area.heightM, area.distanceKm))
    .map(({ distanceKm, ...area }) => area);

  // La alerta se cancela cuando pasaron las olas peligrosas (o, si no hay, todas las de México)
  const dangerous = mexico.filter((area) => area.heightM >= 0.3);
  const lastArrivalMs = Math.max(...(dangerous.length > 0 ? dangerous : mexico).map((area) => area.arrivalMs));
  const cancelAfterMs = dangerous.length > 0 ? CANCEL_AFTER_MS : MINOR_CANCEL_AFTER_MS;
  const endMs = Math.min(source.originMs + MAX_ALERT_MS, Math.max(lastArrivalMs + cancelAfterMs, source.originMs + CAT_FIRST_MS + CAT_EVERY_MS * 2));

  return {
    plan: {
      id: `tsunami-sim-${source.id}`,
      coast,
      quake: {
        time: iso(source.originMs),
        lat: source.latitude,
        lon: source.longitude,
        depthKm: source.depth,
        magnitude: source.magnitude,
        place: source.place,
      },
      mexico,
      abroad,
      ptwcFirstMs: source.originMs + PTWC_FIRST_MS,
      catFirstMs: source.originMs + CAT_FIRST_MS,
      endMs,
    },
  };
}

const levelOf = (heightM: number): TsunamiLevel => levelForHeight(heightM);
const LEVELS: TsunamiLevel[] = ['minor', 'advisory', 'unknown', 'warning', 'major'];
const highest = (levels: TsunamiLevel[]) => LEVELS[Math.max(0, ...levels.map((level) => LEVELS.indexOf(level)))];

function bulletin(source: 'CAT' | 'PTWC', kind: TsunamiBulletin['kind'], number: number, issuedMs: number, quake: TsunamiQuake): TsunamiBulletin {
  return {
    source,
    kind,
    number,
    issuedAt: iso(issuedMs),
    url: source === 'CAT' ? `${CAT_URL}centroAlertasTsunamis.html` : 'https://www.tsunami.gov/',
    quake,
  };
}

function instructionFor(level: TsunamiLevel): string {
  if (level === 'major' || level === 'warning') {
    return 'Evacuar de inmediato las zonas costeras bajas. Alejarse de playas, puertos, esteros y desembocaduras de ríos y dirigirse a zonas altas. Seguir las indicaciones de Protección Civil y no regresar hasta que se cancele la alerta.';
  }
  if (level === 'advisory') {
    return 'Salir del agua y alejarse de playas, puertos y marinas. Pueden presentarse corrientes fuertes y cambios súbitos del nivel del mar. Seguir las indicaciones de Protección Civil.';
  }
  return 'Pueden presentarse ligeros cambios en el nivel del mar. No se esperan daños; evitar actividades en el agua mientras dure la alerta.';
}

/**
 * La alerta como se ve a cierta hora (simulada): nada antes del primer boletín ni después de la cancelación.
 */
export function tsunamiAlertAt(plan: TsunamiPlan, nowMs: number): TsunamiAlert | null {
  if (nowMs < plan.ptwcFirstMs || nowMs >= plan.endMs) return null;
  const ptwcNumber = 1 + Math.floor((nowMs - plan.ptwcFirstMs) / PTWC_EVERY_MS);
  const ptwc = bulletin('PTWC', 'alert', ptwcNumber, plan.ptwcFirstMs + (ptwcNumber - 1) * PTWC_EVERY_MS, plan.quake);
  const abroad: TsunamiArea[] = plan.abroad.map((area) => ({
    country: area.country,
    name: area.name,
    level: levelOf(area.heightM),
    heightM: null, // el PTWC da rangos, no alturas
    arrival: iso(area.arrivalMs),
    observedM: null,
    observedPlace: null,
  }));

  let mexico: TsunamiArea[];
  const bulletins: TsunamiBulletin[] = [];
  let evaluation: string | null = null;
  let instruction: string | null = null;
  if (nowMs < plan.catFirstMs) {
    // Solo el PTWC: rangos de altura con la hora de llegada, sin alturas exactas. Cada estado lleva el rango que le
    // toca (no el mayor de todo México: Sonora no tiene olas de 1 a 3 m por un sismo de Chiapas)
    mexico = plan.mexico.map((area) => ({ country: 'MX', name: area.name, level: levelOf(area.heightM), heightM: null, arrival: iso(area.arrivalMs), observedM: null, observedPlace: null }));
  } else {
    const catNumber = 1 + Math.floor((nowMs - plan.catFirstMs) / CAT_EVERY_MS);
    bulletins.push(bulletin('CAT', catNumber === 1 ? 'alert' : 'update', catNumber, plan.catFirstMs + (catNumber - 1) * CAT_EVERY_MS, plan.quake));
    mexico = plan.mexico.map((area) => {
      const measured = area.ports.filter((port) => nowMs >= port.arrivalMs + OBSERVED_AFTER_MS);
      const top = measured.reduce<PlannedPort | null>((best, port) => (!best || port.observedM > best.observedM ? port : best), null);
      return {
        country: 'MX',
        name: area.name,
        level: levelOf(Math.max(area.heightM, top?.observedM ?? 0)),
        heightM: area.heightM,
        arrival: iso(area.arrivalMs),
        observedM: top?.observedM ?? null,
        observedPlace: top?.place ?? null,
      };
    });
    const worst = [...plan.mexico].sort((a, b) => b.heightM - a.heightM);
    const names = worst.filter((area) => area.heightM >= worst[0].heightM * 0.5).slice(0, 3).map((area) => area.name);
    const where = /^\d/.test(plan.quake.place) ? `localizado a ${plan.quake.place}` : `en ${plan.quake.place}`;
    evaluation = `Sismo de magnitud ${plan.quake.magnitude.toFixed(1)} ${where}. Se pronostican olas de tsunami de hasta ${worst[0].heightM.toFixed(2)} m en las costas de ${new Intl.ListFormat('es', { type: 'conjunction' }).format(names)}.`;
    instruction = instructionFor(levelOf(worst[0].heightM));
  }
  bulletins.push(ptwc);

  const areas = [...mexico, ...abroad].sort((a, b) =>
    Number(b.country === 'MX') - Number(a.country === 'MX') || Date.parse(a.arrival ?? '9999') - Date.parse(b.arrival ?? '9999'));
  return {
    id: plan.id,
    coast: plan.coast,
    level: highest(areas.map((area) => area.level)),
    affectsMexico: mexico.some((area) => area.level !== 'minor') || nowMs >= plan.catFirstMs,
    drill: false,
    simulated: true,
    quake: plan.quake,
    areas,
    bulletins,
    evaluation,
    instruction,
  };
}
