/**
 * CATÁLOGO DE SISMOS SEVEROS PARA SIMULAR
 * Los sismos de M 6.5 o más desde 2010 en México y Centroamérica, numerados en orden cronológico para elegirlos
 * fácil en el comando sim (sim lista, sim #12). Viene precargado (severe-quakes.json, del USGS) y se actualiza con
 * el USGS cada 12 horas: los sismos nuevos se suman al final y los números de los demás no cambian.
 */
import fs from 'fs';
import path from 'path';
import { resolveLocationName } from './location-names.js';
import { planTsunami } from '../tsunami/tsunami-scenario';
import type { SimulationRequest } from './quake-simulation';

const USGS_URL =
  'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2010-01-01&minmagnitude=6.5' +
  '&minlatitude=12&maxlatitude=33.5&minlongitude=-119&maxlongitude=-85.5&orderby=time-asc';
const REFRESH_MS = 12 * 3600_000;
const BUILT_IN = path.resolve('src/server/seedlink/severe-quakes.json');

export interface CatalogQuake {
  /** Número para elegirlo: 1 es el más antiguo */
  n: number;
  id: string;
  originMs: number;
  magnitude: number;
  latitude: number;
  longitude: number;
  depth: number;
  place: string;
  /** El simulador generaría un tsunami con este sismo */
  tsunami: boolean;
}

type RawQuake = Pick<CatalogQuake, 'id' | 'originMs' | 'magnitude' | 'latitude' | 'longitude' | 'depth'>;

function readBuiltIn(): RawQuake[] {
  try {
    return JSON.parse(fs.readFileSync(BUILT_IN, 'utf8')).quakes ?? [];
  } catch {
    return [];
  }
}

/** Sismos del USGS con el mismo criterio que la lista precargada */
export async function fetchSevereQuakes(fetchImpl: typeof fetch = fetch): Promise<RawQuake[]> {
  const response = await fetchImpl(USGS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`USGS respondió ${response.status}`);
  const data = await response.json() as { features?: { id: string; properties: { time: number; mag: number }; geometry: { coordinates: number[] } }[] };
  return (data.features ?? []).map((feature) => ({
    id: feature.id,
    originMs: feature.properties.time,
    magnitude: feature.properties.mag,
    latitude: Number(feature.geometry.coordinates[1].toFixed(3)),
    longitude: Number(feature.geometry.coordinates[0].toFixed(3)),
    depth: Number(feature.geometry.coordinates[2].toFixed(1)),
  }));
}

/** Une ambas listas (los datos nuevos corrigen a los viejos, nada se pierde) y numera en orden cronológico */
export function buildCatalog(...lists: RawQuake[][]): CatalogQuake[] {
  const byId = new Map<string, RawQuake>();
  for (const list of lists) for (const quake of list) byId.set(quake.id, quake);
  return [...byId.values()]
    .sort((a, b) => a.originMs - b.originMs)
    .map((quake, index) => ({
      ...quake,
      n: index + 1,
      place: resolveLocationName(quake.latitude, quake.longitude),
      tsunami: 'plan' in planTsunami({ ...quake, id: quake.id, place: '' }),
    }));
}

export class QuakeCatalog {
  private quakes: CatalogQuake[] | null = null;
  private fetchedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  /** Lista numerada; se actualiza con el USGS si pasaron 12 horas (si no responde, se usa la que hay) */
  async list(now = Date.now()): Promise<CatalogQuake[]> {
    this.quakes ??= buildCatalog(readBuiltIn());
    if (now - this.fetchedAt > REFRESH_MS) {
      this.refreshing ??= fetchSevereQuakes(this.fetchImpl)
        .then((fresh) => {
          this.quakes = buildCatalog(readBuiltIn(), fresh);
          this.fetchedAt = now;
        })
        .catch((err) => {
          this.fetchedAt = now - REFRESH_MS + 10 * 60_000; // se reintenta en 10 min
          console.warn(`[Catálogo] No se pudo actualizar con el USGS: ${(err as Error).message}`);
        })
        .finally(() => { this.refreshing = null; });
      await this.refreshing;
    }
    return this.quakes;
  }

  /** Sismo por su número (#12) */
  async get(n: number): Promise<CatalogQuake | null> {
    return (await this.list()).find((quake) => quake.n === n) ?? null;
  }
}

/** "#12" o "#12," → 12; cualquier otra cosa → null */
export function parseCatalogNumber(text: string | undefined): number | null {
  const match = /^#(\d{1,4})$/.exec(String(text ?? '').trim().replace(/[,;.]$/, ''));
  return match ? Number(match[1]) : null;
}

/** Filtra por año o por texto del lugar ("2017", "chiapas", "M7") */
export function filterCatalog(quakes: CatalogQuake[], filter: string): CatalogQuake[] {
  const words = filter.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return quakes;
  return quakes.filter((quake) => {
    const year = new Date(quake.originMs).getUTCFullYear().toString();
    const text = `${year} m${quake.magnitude.toFixed(1)} ${quake.place} ${quake.tsunami ? 'tsunami' : ''}`
      .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return words.every((word) => text.includes(word));
  });
}

/** Datos para simularlo: los del catálogo, a su fecha y hora */
export function catalogRequest(quake: CatalogQuake): SimulationRequest {
  return { magnitude: quake.magnitude, latitude: quake.latitude, longitude: quake.longitude, depth: quake.depth, originMs: quake.originMs };
}
