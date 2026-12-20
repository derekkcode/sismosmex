/**
 * Vigilancia de tsunamis: consulta los boletines oficiales y mantiene las alertas vigentes.
 */
import fs from 'fs';
import path from 'path';
import {
  buildAlerts, CAT_HISTORY_MS, CAT_URL, catEvents, parseCatBulletin, parsePtwcMessage,
  type CatBulletin, type PtwcMessage, type TsunamiAlert, type TsunamiBulletin, type TsunamiCoast,
} from './bulletins';

export interface TsunamiState {
  alerts: TsunamiAlert[];
  sources: { id: 'CAT' | 'PTWC'; ok: boolean; url: string; bulletin: TsunamiBulletin | null }[];
}

const CAT_POLL_MS = 30000;
const PTWC_POLL_MS = 60000;
const SOURCE_TIMEOUT_MS = 5 * 60000; // sin respuesta durante este tiempo, la fuente se muestra sin conexión
const DRILL_MS = 10 * 60000;

const PTWC_URL = 'https://tgftp.nws.noaa.gov/data/raw/we/';
const PTWC_PRODUCTS: [file: string, coast: TsunamiCoast][] = [
  ['wepa40.pheb.tsu.pac.txt', 'pacific'], // amenaza de tsunami
  ['weca41.pheb.tsu.cax.txt', 'atlantic'],
  ['wepa42.pheb.tib.pac.txt', 'pacific'], // informativos
  ['weca43.pheb.tib.cax.txt', 'atlantic'],
];

const samplesDir = path.resolve('src/server/tsunami/samples');
const sample = (name: string) => fs.readFileSync(path.join(samplesDir, name), 'utf8');

/** Simulacro con los boletines reales del sismo M 7.4 de Chiapas (17 de julio de 2026), como si acabara de ocurrir */
export function buildDrill(now = Date.now()): TsunamiAlert {
  const name = 'BOLETIN_ALERTA_001_20260717_090502';
  const bulletin = parseCatBulletin(sample(`${name}.xml`), sample(`${name}.txt`))!;
  const message = parsePtwcMessage(sample('PTWC_WEPA40_002.txt'), 'pacific')!;
  const [alert] = buildAlerts(catEvents([bulletin]), [message], message.issuedMs);
  const shift = now - bulletin.issuedMs;
  const move = (time: string) => new Date(Date.parse(time) + shift).toISOString();
  return {
    ...alert,
    id: `${alert.id}-drill-${now}`,
    drill: true,
    quake: { ...alert.quake, time: move(alert.quake.time) },
    areas: alert.areas.map((area) => ({ ...area, arrival: area.arrival && move(area.arrival) })),
    bulletins: alert.bulletins.map((b) => ({ ...b, issuedAt: new Date(now).toISOString() })),
  };
}

export class TsunamiService {
  private readonly cache = new Map<string, { text: string; headers: Record<string, string> }>();
  private readonly catBulletins = new Map<string, CatBulletin>();
  private readonly withoutTable = new Set<string>();
  private ptwcMessages: PtwcMessage[] = [];
  private readonly lastAnswer = { CAT: 0, PTWC: 0 };
  private drill: TsunamiAlert | null = null;
  private drillTimer: NodeJS.Timeout | null = null;
  /** Alertas de las simulaciones de tsunami en curso, una por simulación */
  private readonly simulations = new Map<string, TsunamiAlert>();
  private started = false;
  private published = '';

  constructor(private readonly onChange: (state: TsunamiState) => void) {}

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.keepPolling('CAT', () => this.pollCat(), CAT_POLL_MS);
    this.keepPolling('PTWC', () => this.pollPtwc(), PTWC_POLL_MS);
  }

  public getState(now = Date.now()): TsunamiState {
    const newest = <T extends { issuedMs: number }>(bulletins: T[]) => bulletins.reduce<T | null>((best, b) => (!best || b.issuedMs > best.issuedMs ? b : best), null);
    const summary = (b: CatBulletin | PtwcMessage | null): TsunamiBulletin | null =>
      b && { source: b.source, kind: b.kind, number: b.number, issuedAt: b.issuedAt, url: b.url, quake: b.quake };
    const isAnswering = (id: 'CAT' | 'PTWC') => now - this.lastAnswer[id] < SOURCE_TIMEOUT_MS;
    const cat = [...this.catBulletins.values()];
    const recent = cat.filter((b) => now - b.issuedMs < CAT_HISTORY_MS);
    const alerts = buildAlerts(catEvents(recent), this.ptwcMessages, now);
    return {
      alerts: [...this.simulations.values(), this.drill, ...alerts].filter((alert): alert is TsunamiAlert => alert !== null),
      sources: [
        { id: 'CAT', ok: isAnswering('CAT'), url: `${CAT_URL}centroAlertasTsunamis.html`, bulletin: summary(newest(cat.filter((b) => !b.drill))) },
        { id: 'PTWC', ok: isAnswering('PTWC'), url: 'https://www.tsunami.gov/', bulletin: summary(newest(this.ptwcMessages)) },
      ],
    };
  }

  public startDrill(): TsunamiAlert {
    this.drill = buildDrill();
    if (this.drillTimer) clearTimeout(this.drillTimer);
    this.drillTimer = setTimeout(() => this.stopDrill(), DRILL_MS);
    this.publish();
    return this.drill;
  }

  /** Alerta de una simulación de tsunami (null para quitarla); solo se difunde si cambió */
  public setSimulation(alert: TsunamiAlert | null, simulationId = 'simulación'): void {
    if (JSON.stringify(alert) === JSON.stringify(this.simulations.get(simulationId) ?? null)) return;
    if (alert) this.simulations.set(simulationId, alert);
    else this.simulations.delete(simulationId);
    this.publish();
  }

  public stopDrill(): void {
    this.drill = null;
    if (this.drillTimer) clearTimeout(this.drillTimer);
    this.drillTimer = null;
    this.publish();
  }

  private keepPolling(id: 'CAT' | 'PTWC', poll: () => Promise<void>, everyMs: number): void {
    const run = async () => {
      try {
        await poll();
        this.lastAnswer[id] = Date.now();
      } catch (err) {
        console.warn(`[Tsunami] ${id} no respondió: ${(err as Error).message}`);
      }
      try {
        this.publish();
      } finally {
        setTimeout(run, everyMs);
      }
    };
    void run();
  }

  private publish(): void {
    const state = this.getState();
    const text = JSON.stringify(state);
    if (text === this.published) return;
    this.published = text;
    for (const alert of state.alerts) console.log(`[Tsunami] Alerta vigente${alert.drill ? ' (simulacro)' : alert.simulated ? ' (simulación)' : ''}: M ${alert.quake.magnitude}, ${alert.quake.place} (${alert.areas.length} zonas)`);
    this.onChange(state);
  }

  /** Descarga un texto solo si cambió desde la última vez */
  private async fetchText(url: string): Promise<string> {
    const known = this.cache.get(url);
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; tsunami-monitor/1.0)', ...known?.headers },
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 304 && known) return known.text;
    if (!response.ok) throw new Error(`HTTP ${response.status} en ${url}`);

    const text = await response.text();
    const headers: Record<string, string> = {};
    const etag = response.headers.get('etag');
    const lastModified = response.headers.get('last-modified');
    if (etag) headers['If-None-Match'] = etag;
    if (lastModified) headers['If-Modified-Since'] = lastModified;
    this.cache.set(url, { text, headers });
    return text;
  }

  private async pollCat(): Promise<void> {
    const now = Date.now();
    let failure: unknown = null;
    const add = async (url: string) => {
      try {
        await this.addCatBulletin(await this.fetchText(url));
      } catch (err) {
        failure ??= err;
      }
    };
    await add(`${CAT_URL}rss/ultimo_boletin.xml`);

    // Los boletines anteriores del mismo sismo completan la alerta, por ejemplo al arrancar a mitad de ella
    const names: string[] = JSON.parse(await this.fetchText(`${CAT_URL}rss/listado_xml.json`));
    for (const name of names) {
      const id = name.replace(/\.xml$/, '');
      const [, y, mo, d, h, mi, s] = id.match(/_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/) ?? [];
      const issuedMs = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}-06:00`);
      if (!/^[\w-]+$/.test(id) || !(now - issuedMs < CAT_HISTORY_MS)) continue;
      if (!this.catBulletins.has(id) || this.withoutTable.has(id)) await add(`${CAT_URL}rss/${id}.xml`);
    }
    if (failure) throw failure;

    const newestMs = Math.max(...[...this.catBulletins.values()].map((b) => b.issuedMs));
    for (const [id, bulletin] of this.catBulletins) {
      if (now - bulletin.issuedMs > CAT_HISTORY_MS && bulletin.issuedMs < newestMs) this.catBulletins.delete(id);
    }
  }

  private async addCatBulletin(xml: string): Promise<void> {
    const bulletin = parseCatBulletin(xml);
    if (!bulletin) throw new Error('boletín del CAT con un formato desconocido');
    const { id, kind } = bulletin;
    if (this.catBulletins.has(id) && !this.withoutTable.has(id)) return;
    this.catBulletins.set(id, bulletin);
    if (kind !== 'alert' && kind !== 'update') return;

    // La tabla de alturas solo viene en el texto, que puede publicarse un poco después
    try {
      this.catBulletins.set(id, parseCatBulletin(xml, await this.fetchText(bulletin.url)) ?? bulletin);
      this.withoutTable.delete(id);
    } catch {
      this.withoutTable.add(id);
    }
  }

  private async pollPtwc(): Promise<void> {
    const texts = await Promise.all(PTWC_PRODUCTS.map(([file]) => this.fetchText(PTWC_URL + file)));
    this.ptwcMessages = texts.map((text, i) => parsePtwcMessage(text, PTWC_PRODUCTS[i][1])).filter((m) => m !== null);
  }
}
