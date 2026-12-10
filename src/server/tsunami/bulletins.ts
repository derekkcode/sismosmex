/**
 * Boletines oficiales de tsunami.
 *  - CAT: Centro de Alerta de Tsunamis de la Secretaría de Marina (México).
 *  - PTWC: Pacific Tsunami Warning Center de la NOAA (Pacífico, Caribe y Atlántico).
 */
import fs from 'fs';
import path from 'path';

export type TsunamiCoast = 'pacific' | 'atlantic';
/** Peligro según la altura esperada, de menor a mayor. `unknown`: olas peligrosas sin altura calculada. */
export type TsunamiLevel = 'minor' | 'advisory' | 'unknown' | 'warning' | 'major';

export interface TsunamiQuake {
  time: string;
  lat: number;
  lon: number;
  depthKm: number;
  magnitude: number;
  place: string;
}

export interface TsunamiArea {
  country: string | null; // ISO 3166-1; null si el boletín usa un nombre que no es de un país
  name: string; // estado de México, o país como lo nombra el boletín
  level: TsunamiLevel;
  heightM: number | null;
  arrival: string | null;
  observedM: number | null;
  observedPlace: string | null;
}

export interface TsunamiBulletin {
  source: 'CAT' | 'PTWC';
  kind: 'alert' | 'update' | 'cancel' | 'info';
  number: number;
  issuedAt: string;
  url: string;
  quake: TsunamiQuake;
}

export interface TsunamiAlert {
  id: string;
  coast: TsunamiCoast;
  level: TsunamiLevel;
  affectsMexico: boolean;
  drill: boolean;
  /** Generada por el simulador (comando sim): se ve como real, pero nunca sale a WhatsApp */
  simulated?: boolean;
  quake: TsunamiQuake;
  areas: TsunamiArea[];
  bulletins: TsunamiBulletin[];
  evaluation: string | null;
  instruction: string | null;
}

export const CAT_URL = 'https://diredimoat.semar.gob.mx/cat/';

const HOUR_MS = 3600000;
const SAME_QUAKE_MS = 10 * 60000;
const CAT_VALID_MS = 24 * HOUR_MS;
const PTWC_VALID_MS = 6 * HOUR_MS;
export const CAT_HISTORY_MS = 48 * HOUR_MS;

const LEVELS: TsunamiLevel[] = ['minor', 'advisory', 'unknown', 'warning', 'major'];
const highestLevel = (levels: TsunamiLevel[]): TsunamiLevel =>
  LEVELS[Math.max(0, ...levels.map((level) => LEVELS.indexOf(level)))];

export function levelForHeight(heightM: number | null): TsunamiLevel {
  if (heightM === null) return 'unknown';
  if (heightM > 3) return 'major';
  if (heightM > 1) return 'warning';
  return heightM >= 0.3 ? 'advisory' : 'minor';
}

const STATES: Record<TsunamiCoast, string[]> = {
  pacific: ['Baja California', 'Baja California Sur', 'Sonora', 'Sinaloa', 'Nayarit', 'Jalisco', 'Colima', 'Michoacán', 'Guerrero', 'Oaxaca', 'Chiapas'],
  atlantic: ['Tamaulipas', 'Veracruz', 'Tabasco', 'Campeche', 'Yucatán', 'Quintana Roo'],
};

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z]+/g, ' ').trim().toUpperCase();
const STATE_BY_NAME = new Map([...STATES.pacific, ...STATES.atlantic].map((name) => [plain(name), name]));

const MONTHS: Record<string, number> = {
  JAN: 0, ENE: 0, FEB: 1, MAR: 2, APR: 3, ABR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, AGO: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11, DIC: 11,
};
const month = (name: string) => MONTHS[name.slice(0, 3).toUpperCase()] ?? 0;

// =============================================================================
// CAT-SEMAR (México)
// =============================================================================

interface CatRow {
  state: string;
  place: string;
  arrival: number;
  heightM: number;
  observed: boolean;
}

export interface CatBulletin extends TsunamiBulletin {
  id: string;
  issuedMs: number;
  originMs: number;
  drill: boolean;
  evaluation: string;
  instruction: string;
  dismisses: boolean;
  dismissedStates: string[];
  rows: CatRow[];
}

const CAT_KINDS: Record<string, TsunamiBulletin['kind']> = { ALERTA: 'alert', SEGUIMIENTO: 'update', CANCELACION: 'cancel', INFORMATIVO: 'info' };

const decodeXml = (text: string) =>
  text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name as string] ?? '').replace(/\s+/g, ' ').trim();

/** "13 km al SURESTE de  FRONTERA COMALAPA, CHIS" -> "13 km al Sureste de Frontera Comalapa, Chis" */
const tidyPlace = (place: string) =>
  place
    .replace(/\p{Lu}{2,}/gu, (word) => (/^(AL|DE|DEL|LA)$/.test(word) ? word.toLowerCase() : word[0] + word.slice(1).toLowerCase()))
    .replace(/\bal al\b/, 'al');

/** Tabla de localidades: hora de llegada (del centro de México) y altura esperada u observada */
function parseCatTable(text: string): CatRow[] {
  const rows: CatRow[] = [];
  let state: string | null = null;
  let observed = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/ALTURAS?\s+(ESPERADA|OBSERVADA|REGISTRADA)/i);
    if (heading) observed = heading[1].toUpperCase() !== 'ESPERADA';

    const row = line.match(/^\s*(?:\d{3}\s+)?(\S.*?)[\s-]+(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})\s+(\d{1,2}):(\d{2})(?::\d{2})?\s+(\d+(?:\.\d+)?)/);
    if (row && state) {
      const [, place, day, monthName, year, hour, minute, height] = row;
      rows.push({
        state,
        place,
        arrival: Date.UTC(Number(year), month(monthName), Number(day), Number(hour) + 6, Number(minute)),
        heightM: Number(height),
        observed,
      });
    } else {
      state = STATE_BY_NAME.get(plain(line)) ?? state;
    }
  }
  return rows;
}

/** `xml` es el boletín en formato CAP y `text` su versión en texto, la única que trae la tabla de alturas */
export function parseCatBulletin(xml: string, text = ''): CatBulletin | null {
  const tag = (name: string) => decodeXml(xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '');
  const param = (name: string) => decodeXml(xml.match(new RegExp(`<valueName>\\s*${name}\\s*</valueName>\\s*<value>([\\s\\S]*?)</value>`))?.[1] ?? '');

  const id = tag('identifier');
  const kind = CAT_KINDS[id.match(/ALERTA|SEGUIMIENTO|CANCELACION|INFORMATIVO/)?.[0] ?? ''];
  const issuedMs = Date.parse(tag('sent'));
  const originMs = Date.parse(`${param('TIEMPO DE ORIGEN DEL SISMO')}-06:00`);
  const [lat, lon] = param('LOCALIZACION').split(',').map(Number);
  if (!kind || ![issuedMs, originMs, lat, lon].every(Number.isFinite)) return null;

  const evaluation = tag('description');
  const dismissed = evaluation.match(/se descarta la alerta[^.:]*estados? de:?\s*([^.]+)/i)?.[1] ?? '';
  return {
    id,
    source: 'CAT',
    kind,
    number: Number(id.match(/_(\d{3})_/)?.[1] ?? 1),
    issuedMs,
    issuedAt: new Date(issuedMs).toISOString(),
    url: `${CAT_URL}Boletines/${encodeURIComponent(id)}.txt`,
    originMs,
    quake: {
      time: new Date(originMs).toISOString(),
      lat,
      lon,
      depthKm: parseFloat(param('PROFUNDIDAD')) || 0,
      magnitude: parseFloat(param('MAGNITUD')) || 0,
      place: tidyPlace(tag('areaDesc')),
    },
    drill: tag('status') !== 'Actual' || /simulacro|ejercicio/i.test(evaluation + text),
    evaluation,
    instruction: tag('instruction'),
    dismisses: kind === 'cancel' || /cancelada la alerta/i.test(evaluation) || (kind === 'info' && /no representa amenaza|no se esperan/i.test(evaluation)),
    dismissedStates: dismissed.split(/,|\sy\s/).map((name) => STATE_BY_NAME.get(plain(name))).filter((name) => name !== undefined),
    rows: parseCatTable(text),
  };
}

interface StateForecast {
  expected: Map<string, CatRow>;
  observed: CatRow | null;
}

export interface CatEvent {
  last: CatBulletin;
  alert: CatBulletin; // último boletín que describe el peligro
  active: boolean;
  hasTable: boolean;
  coast: TsunamiCoast;
  textHeightM: number | null;
  states: Map<string, StateForecast>;
}

function heightFromText(text: string): number | null {
  const metres = [...text.matchAll(/(\d+(?:\.\d+)?)\s*metros?/gi)].map((m) => Number(m[1]));
  const centimetres = [...text.matchAll(/(\d+(?:\.\d+)?)\s*cent[ií]metros?/gi)].map((m) => Number(m[1]) / 100);
  const heights = [...metres, ...centimetres];
  return heights.length > 0 ? Math.max(...heights) : null;
}

function applyCatBulletin(event: CatEvent, bulletin: CatBulletin) {
  event.last = bulletin;
  if (bulletin.dismisses) {
    event.active = false;
    event.states.clear();
    return;
  }
  if (bulletin.kind === 'info') return;

  event.active = true;
  event.alert = bulletin;
  if (/caribe|golfo de mexico/i.test(bulletin.evaluation) && !/pacifico/i.test(bulletin.evaluation)) event.coast = 'atlantic';
  event.textHeightM = heightFromText(bulletin.evaluation) ?? event.textHeightM;
  for (const row of bulletin.rows) {
    const known = event.states.get(row.state);
    if (row.observed && event.hasTable && !known) continue; // estado ya descartado
    const forecast = known ?? { expected: new Map(), observed: null };
    event.states.set(row.state, forecast);
    if (!row.observed) forecast.expected.set(row.place, row);
    else if (!forecast.observed || row.heightM >= forecast.observed.heightM) forecast.observed = row;
  }
  if (bulletin.rows.some((row) => !row.observed)) event.hasTable = true;
  for (const state of bulletin.dismissedStates) event.states.delete(state);
}

/** Reúne los boletines de cada sismo y los aplica en orden */
export function catEvents(bulletins: CatBulletin[]): CatEvent[] {
  const events: CatEvent[] = [];
  for (const bulletin of bulletins.filter((b) => !b.drill).sort((a, b) => a.issuedMs - b.issuedMs)) {
    let event = events.find((e) => Math.abs(e.last.originMs - bulletin.originMs) <= SAME_QUAKE_MS);
    if (!event) {
      event = { last: bulletin, alert: bulletin, active: false, hasTable: false, coast: 'pacific', textHeightM: null, states: new Map() };
      events.push(event);
    }
    applyCatBulletin(event, bulletin);
  }
  return events;
}

const iso = (ms: number) => new Date(ms).toISOString();

const mexicanArea = (name: string, level: TsunamiLevel, details: Partial<TsunamiArea> = {}): TsunamiArea => ({
  country: 'MX', name, level, heightM: null, arrival: null, observedM: null, observedPlace: null, ...details,
});

function catAreas(event: CatEvent): TsunamiArea[] {
  if (!event.hasTable && event.states.size === 0) {
    return STATES[event.coast].map((name) => mexicanArea(name, levelForHeight(event.textHeightM), { heightM: event.textHeightM }));
  }
  return [...event.states].map(([name, { expected, observed }]) => {
    const rows = [...expected.values()];
    const highest = rows.length > 0 ? Math.max(...rows.map((row) => row.heightM)) : null;
    return mexicanArea(name, levelForHeight(Math.max(highest ?? 0, observed?.heightM ?? 0)), {
      heightM: highest,
      arrival: rows.length > 0 ? iso(Math.min(...rows.map((row) => row.arrival))) : null,
      observedM: observed?.heightM ?? null,
      observedPlace: observed?.place ?? null,
    });
  });
}

// =============================================================================
// PTWC (Pacífico, Caribe y Atlántico)
// =============================================================================

interface PtwcPoint {
  place: string;
  country: string | null;
  lat: number;
  lon: number;
}

export interface PtwcMessage extends TsunamiBulletin {
  coast: TsunamiCoast;
  issuedMs: number;
  originMs: number;
  threats: { name: string; country: string | null; level: TsunamiLevel }[];
  arrivals: (PtwcPoint & { time: number })[];
  observations: (PtwcPoint & { heightM: number })[];
}

// Nombres con los que el PTWC se refiere a los países y territorios
const COUNTRY_CODES: Record<string, string> = Object.fromEntries(
  `AMERICAN SAMOA=AS,ANGUILLA=AI,ANTIGUA=AG,ANTIGUA AND BARBUDA=AG,ARUBA=AW,AUSTRALIA=AU,BAHAMAS=BS,BARBADOS=BB,BELIZE=BZ,
  BERMUDA=BM,BONAIRE=BQ,BRAZIL=BR,BRITISH VIRGIN ISLANDS=VG,BR VIRGIN IS=VG,BRUNEI=BN,CAMBODIA=KH,CAYMAN ISLANDS=KY,CHILE=CL,
  CHINA=CN,CHUUK=FM,COLOMBIA=CO,COOK ISLANDS=CK,COSTA RICA=CR,CUBA=CU,CURACAO=CW,DOMINICA=DM,DOMINICAN REPUBLIC=DO,
  DOMINICAN REP=DO,ECUADOR=EC,EL SALVADOR=SV,FIJI=FJ,FRENCH GUIANA=GF,FRENCH POLYNESIA=PF,GRENADA=GD,GUADELOUPE=GP,GUAM=GU,
  GUATEMALA=GT,GUYANA=GY,HAITI=HT,HONDURAS=HN,INDONESIA=ID,JAMAICA=JM,JAPAN=JP,KIRIBATI=KI,KOSRAE=FM,MALAYSIA=MY,
  MARSHALL ISLANDS=MH,MARTINIQUE=MQ,MEXICO=MX,MONTSERRAT=MS,NAURU=NR,NEW CALEDONIA=NC,NEW ZEALAND=NZ,NICARAGUA=NI,NIUE=NU,
  NORTH KOREA=KP,NORTHERN MARIANAS=MP,NORTHERN MARIANA ISLANDS=MP,PALAU=PW,PANAMA=PA,PAPUA NEW GUINEA=PG,PERU=PE,
  PHILIPPINES=PH,PITCAIRN ISLANDS=PN,POHNPEI=FM,PUERTO RICO=PR,REPUBLIC OF KOREA=KR,RUSSIA=RU,SABA=BQ,SAINT BARTHELEMY=BL,
  SAINT KITTS=KN,SAINT KITTS AND NEVIS=KN,SAINT LUCIA=LC,SAINT MARTIN=MF,SAINT VINCENT=VC,SAINT VINCENT AND THE GRENADINES=VC,
  SAMOA=WS,SINGAPORE=SG,SINT EUSTATIUS=BQ,SINT MAARTEN=SX,SOLOMON ISLANDS=SB,SOUTH KOREA=KR,SURINAME=SR,TAIWAN=TW,
  THAILAND=TH,TOKELAU=TK,TONGA=TO,TRINIDAD TOBAGO=TT,TRINIDAD AND TOBAGO=TT,TURKS N CAICOS=TC,TURKS AND CAICOS ISLANDS=TC,
  TUVALU=TV,US VIRGIN ISLANDS=VI,U.S. VIRGIN ISLANDS=VI,VANUATU=VU,VENEZUELA=VE,VIETNAM=VN,WALLIS AND FUTUNA=WF,YAP=FM`
    .split(',').map((entry) => entry.trim().split('=')),
);
const NAMES_WITH_AND = [...Object.keys(COUNTRY_CODES).filter((name) => name.includes(' AND ')), 'HOWLAND AND BAKER'];

const titleCase = (text: string) =>
  text.toLowerCase().replace(/(^|[\s(-])(?!(?:of|the|and|de|la|del)\s)(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()).replace(/^./, (c) => c.toUpperCase());

function splitCountries(list: string) {
  const protectedList = NAMES_WITH_AND.reduce((text, name) => text.replaceAll(name, name.replaceAll(' AND ', ' & ')), list);
  return protectedList
    .split(/\.{2,}|,|\bAND\b/)
    .map((name) => name.replaceAll(' & ', ' AND ').replace(/^[\s.]+|[\s.]+$/g, ''))
    .filter(Boolean);
}

function parseThreats(text: string): PtwcMessage['threats'] {
  const section = text.match(/\nTSUNAMI THREAT FORECAST[^\n]*\n([\s\S]*?)\n[A-Z ]+\n-{5,}/)?.[1] ?? '';
  return section.split(/\n\s*\*\s/).flatMap((bullet) => {
    const [, forecast, countries] = bullet.replace(/\s+/g, ' ').match(/^(.*?WAVES.*?)\bCOASTS OF (.+)$/) ?? [];
    if (!forecast) return [];
    let level: TsunamiLevel = 'unknown';
    if (/LESS THAN 0\.3/.test(forecast)) level = 'minor';
    else if (/0\.3 TO 1\b/.test(forecast)) level = 'advisory';
    else if (/\b1 TO 3\b/.test(forecast)) level = 'warning';
    else if (/(MORE|GREATER) THAN 3\b/.test(forecast)) level = 'major';
    return splitCountries(countries).map((name) => ({ name, country: COUNTRY_CODES[name] ?? null, level }));
  });
}

const POINT = String.raw`^\s*(\S.*?)\s{2,}(?:(\S.*?)\s+)?(\d+\.\d)([NS])\s+(\d+\.\d)([EW])\s+`;
const toPoint = (place: string, country: string | null, [lat, ns, lon, ew]: string[]): PtwcPoint => ({
  place: titleCase(place),
  country,
  lat: Number(lat) * (ns === 'S' ? -1 : 1),
  lon: Number(lon) * (ew === 'W' ? -1 : 1),
});

/** Devuelve null si el mensaje es una prueba, un ejercicio o no se refiere a un sismo */
export function parsePtwcMessage(text: string, coast: TsunamiCoast): PtwcMessage | null {
  const message = text.replace(/\r/g, '');
  const header = message.split(/\nEVALUATION\b/)[0];
  if (/\b(TEST|DUMMY|EXERCISE|DRILL)\b/.test(header)) return null;

  const issued = message.match(/^(\d{2})(\d{2}) UTC \w{3} (\w{3}) (\d{1,2}) (\d{4})/m);
  const origin = message.match(/ORIGIN TIME\s+(\d{2})(\d{2}) UTC (\w{3}) (\d{1,2}) (\d{4})/);
  const coordinates = message.match(/COORDINATES\s+([\d.]+) (N)?\w*\s+([\d.]+) (E)?/);
  if (!issued || !origin || !coordinates) return null;

  const toMs = ([, hour, minute, monthName, day, year]: RegExpMatchArray) => Date.UTC(Number(year), month(monthName), Number(day), Number(hour), Number(minute));
  const issuedMs = toMs(issued);
  const originMs = toMs(origin);
  const isThreat = /\.\.\.PTWC[^.]*TSUNAMI THREAT MESSAGE/.test(message);
  const hasEnded = /FINAL TSUNAMI THREAT MESSAGE|NO LONGER A TSUNAMI THREAT|THREAT[^.]*HAS NOW PASSED/.test(message.replace(/\s+/g, ' '));

  const arrivals: PtwcMessage['arrivals'] = [];
  const observations: PtwcMessage['observations'] = [];
  for (const line of message.split('\n')) {
    const eta = line.match(new RegExp(`${POINT}(\\d{2})(\\d{2}) (\\d{2})/(\\d{2})\\s*$`));
    if (eta) {
      const [, place, region, lat, ns, lon, ew, hour, minute, monthNumber, day] = eta;
      let time = Date.UTC(new Date(originMs).getUTCFullYear(), Number(monthNumber) - 1, Number(day), Number(hour), Number(minute));
      if (time < originMs - 24 * HOUR_MS) time = Date.UTC(new Date(originMs).getUTCFullYear() + 1, Number(monthNumber) - 1, Number(day), Number(hour), Number(minute));
      arrivals.push({ ...toPoint(place, COUNTRY_CODES[region] ?? null, [lat, ns, lon, ew]), time });
      continue;
    }
    const observed = line.match(new RegExp(`${POINT}\\d{4}\\s+(\\d+\\.\\d+)M/`));
    if (observed && !observed[1].startsWith('DART')) {
      const [, gauge, , lat, ns, lon, ew, height] = observed;
      const [, place, country] = gauge.match(/^(.*?)(?:\s+([A-Z]{2}))?$/) ?? [];
      observations.push({ ...toPoint(place, country ?? null, [lat, ns, lon, ew]), heightM: Number(height) });
    }
  }

  return {
    source: 'PTWC',
    kind: !isThreat ? 'info' : hasEnded ? 'cancel' : 'alert',
    number: Number(message.match(/(?:MESSAGE|STATEMENT) NUMBER\s+(\d+)/)?.[1] ?? 1),
    coast,
    issuedMs,
    issuedAt: iso(issuedMs),
    url: 'https://www.tsunami.gov/',
    originMs,
    quake: {
      time: iso(originMs),
      lat: Number(coordinates[1]) * (coordinates[2] ? 1 : -1),
      lon: Number(coordinates[3]) * (coordinates[4] ? 1 : -1),
      depthKm: Number(message.match(/DEPTH\s+(\d+) KM/)?.[1] ?? 0),
      magnitude: Number(message.match(/MAGNITUDE\s+([\d.]+)/)?.[1] ?? 0),
      place: titleCase((message.match(/LOCATION\s+(\S.*)/)?.[1] ?? '').trim().replace(/\s{2,}/g, ', ')),
    },
    threats: isThreat && !hasEnded ? parseThreats(message) : [],
    arrivals,
    observations,
  };
}

const ZONE_STATES: Record<string, string> = { bcs: 'Baja California Sur', bc: 'Baja California', michoacan: 'Michoacán', yucatan: 'Yucatán', quintana: 'Quintana Roo' };
let coastPoints: { state: string; lat: number; lon: number }[] | null = null;

/** Estado de México cuya costa está más cerca de un punto */
function nearestMexicanState(lat: number, lon: number): string | null {
  if (!coastPoints) {
    const zones: { id: string; coordinates: [number, number][] }[] = JSON.parse(fs.readFileSync(path.resolve('desing/map/coastal-zones.json'), 'utf8'));
    coastPoints = zones.flatMap((zone) => {
      const prefix = zone.id.split('_')[0];
      const state = ZONE_STATES[prefix] ?? STATE_BY_NAME.get(plain(prefix));
      return state ? zone.coordinates.map(([zoneLon, zoneLat]) => ({ state, lat: zoneLat, lon: zoneLon })) : [];
    });
  }
  const distance = (p: { lat: number; lon: number }) => Math.hypot(p.lat - lat, (p.lon - lon) * Math.cos((lat * Math.PI) / 180));
  return coastPoints.reduce<{ state: string; lat: number; lon: number } | null>((best, p) => (!best || distance(p) < distance(best) ? p : best), null)?.state ?? null;
}

function ptwcAreas(message: PtwcMessage): TsunamiArea[] {
  const areas = new Map<string, TsunamiArea>();
  const areaKey = (point: PtwcPoint) => (point.country === 'MX' ? `MX-${nearestMexicanState(point.lat, point.lon)}` : point.country ?? '');
  const add = (key: string, area: TsunamiArea) => {
    const known = areas.get(key);
    if (known) known.level = highestLevel([known.level, area.level]);
    else areas.set(key, area);
  };

  const firstArrivals = new Map<string, PtwcMessage['arrivals'][number]>();
  for (const arrival of [...message.arrivals].sort((a, b) => b.time - a.time)) firstArrivals.set(areaKey(arrival), arrival);

  for (const { name, country, level } of message.threats) {
    if (country === 'MX') {
      // El PTWC solo dice "algunas costas de México": se toman los estados con hora de llegada
      const states = [...firstArrivals.keys()].filter((key) => key.startsWith('MX-')).map((key) => key.slice(3));
      for (const state of states.length > 0 ? states : STATES[message.coast]) add(`MX-${state}`, mexicanArea(state, level));
    } else {
      add(country ?? name, { ...mexicanArea(titleCase(name), level), country });
    }
  }
  for (const [key, area] of areas) {
    const arrival = firstArrivals.get(key);
    if (arrival) area.arrival = iso(arrival.time);
  }
  for (const observation of message.observations) {
    const area = areas.get(areaKey(observation));
    if (area && observation.heightM >= (area.observedM ?? 0)) Object.assign(area, { observedM: observation.heightM, observedPlace: observation.place });
  }
  return [...areas.values()];
}

// =============================================================================
// ALERTAS VIGENTES
// =============================================================================

const byCountryAndArrival = (a: TsunamiArea, b: TsunamiArea) =>
  Number(b.country === 'MX') - Number(a.country === 'MX') || Date.parse(a.arrival ?? '9999') - Date.parse(b.arrival ?? '9999');

const summary = ({ source, kind, number, issuedAt, url, quake }: TsunamiBulletin): TsunamiBulletin => ({ source, kind, number, issuedAt, url, quake });

/** Une los boletines vigentes de ambas fuentes. Para las costas de México manda el CAT. */
export function buildAlerts(events: CatEvent[], messages: PtwcMessage[], now = Date.now()): TsunamiAlert[] {
  const pending = messages.filter((m) => m.kind === 'alert' && m.threats.length > 0 && now - m.issuedMs < PTWC_VALID_MS);
  const alerts: TsunamiAlert[] = [];
  const push = (cat: CatEvent | null, ptwc: PtwcMessage | null, areas: TsunamiArea[]) => {
    const quake = cat?.alert.quake ?? ptwc!.quake;
    alerts.push({
      id: `tsunami-${Math.round(Date.parse(quake.time) / 60000)}`,
      coast: cat?.coast ?? ptwc!.coast,
      level: areas.length > 0 ? highestLevel(areas.map((area) => area.level)) : 'minor',
      affectsMexico: cat !== null || areas.some((area) => area.country === 'MX' && area.level !== 'minor'),
      drill: false,
      quake,
      areas: areas.sort(byCountryAndArrival),
      bulletins: [cat?.last, ptwc].filter((b) => b != null).map(summary),
      evaluation: cat?.alert.evaluation || null,
      instruction: cat?.alert.instruction || null,
    });
  };

  for (const event of events) {
    const index = pending.findIndex((m) => Math.abs(m.originMs - event.last.originMs) <= SAME_QUAKE_MS);
    const message = index >= 0 ? pending.splice(index, 1)[0] : null;
    const abroad = message ? ptwcAreas(message).filter((area) => area.country !== 'MX') : [];
    if (event.active && now - event.last.issuedMs < CAT_VALID_MS) push(event, message, [...catAreas(event), ...abroad]);
    else if (message && abroad.length > 0) push(null, message, abroad);
  }
  for (const message of pending) push(null, message, ptwcAreas(message));

  return alerts.sort((a, b) => Number(b.affectsMexico) - Number(a.affectsMexico) || b.quake.time.localeCompare(a.quake.time));
}
