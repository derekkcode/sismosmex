/**
 * ALMACÉN DE LAS GRABACIONES DE SISMOS
 * Cada grabación se comprime (gzip) y se guarda en la colección `recordings` de la misma base de MongoDB que el
 * historial (MONGODB_URI / MONGODB_DB). Sin base configurada, se guarda en data/recordings. Se conservan las
 * RECORDINGS_KEEP más recientes (40 si no se indica) y todas las de M 5.5 o más.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { Binary, MongoClient, type Collection } from 'mongodb';
import type { EventRecording, RecordingSummary } from './event-recorder';

const COLLECTION = 'recordings';
const DEFAULT_DB = 'sismosmex';
const KEEP_STRONG_MAGNITUDE = 5.5;

const summaryOf = (recording: EventRecording, sizeBytes: number): RecordingSummary => ({ ...recording.summary, sizeBytes });
const fileName = (id: string) => `${id.replace(/[^\w.-]/g, '_')}.json.gz`;

export class RecordingStore {
  private collectionPromise: Promise<Collection | null> | null = null;

  constructor(
    private readonly dir = path.resolve('data', 'recordings'),
    private readonly keep = Number(process.env.RECORDINGS_KEEP) || 40,
    private readonly uri: string | undefined = process.env.MONGODB_URI,
  ) {}

  /** La colección de MongoDB, o null si no hay base (se usan archivos) */
  private collection(): Promise<Collection | null> {
    this.collectionPromise ??= (async () => {
      if (!this.uri) return null;
      try {
        const client = new MongoClient(this.uri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000 });
        await client.connect();
        const collection = client.db(process.env.MONGODB_DB || DEFAULT_DB).collection(COLLECTION);
        await collection.createIndex({ originMs: -1 }).catch(() => undefined);
        return collection;
      } catch (err) {
        console.warn(`[Grabación] MongoDB no disponible, las grabaciones se guardan en ${this.dir}: ${(err as Error).message}`);
        return null;
      }
    })();
    return this.collectionPromise;
  }

  async save(recording: EventRecording): Promise<RecordingSummary> {
    const gz = zlib.gzipSync(JSON.stringify(recording), { level: 9 });
    const summary = summaryOf(recording, gz.length);
    const collection = await this.collection();
    if (collection) {
      await collection.replaceOne({ _id: summary.id as any }, { ...summary, _id: summary.id, gz: new Binary(gz) } as any, { upsert: true });
    } else {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(path.join(this.dir, fileName(summary.id)), gz);
      const index = this.readIndex().filter((item) => item.id !== summary.id);
      this.writeIndex([summary, ...index]);
    }
    console.log(`[Grabación] Guardada ${summary.displayId ?? summary.id} (${(gz.length / 1024).toFixed(0)} KB) en ${collection ? 'MongoDB' : this.dir}.`);
    await this.prune();
    return summary;
  }

  /** Grabaciones guardadas, la más reciente primero */
  async list(): Promise<RecordingSummary[]> {
    const collection = await this.collection();
    if (collection) {
      const docs = await collection.find({}, { projection: { gz: 0 } }).sort({ originMs: -1 }).toArray();
      return docs.map(({ _id, ...rest }: any) => ({ ...rest, id: rest.id ?? String(_id) }));
    }
    return this.readIndex().sort((a, b) => b.originMs - a.originMs);
  }

  /** Una grabación por su número en la lista (1 = la más reciente), su id o su displayId */
  async find(key: string): Promise<RecordingSummary | null> {
    const list = await this.list();
    const number = /^#?\d{1,3}$/.test(key.trim()) ? Number(key.trim().replace('#', '')) : null;
    if (number !== null && number >= 1 && number <= list.length) return list[number - 1];
    const wanted = key.trim().toLowerCase();
    return list.find((item) => item.id.toLowerCase() === wanted || item.displayId?.toLowerCase() === wanted) ?? null;
  }

  async load(id: string): Promise<EventRecording | null> {
    const collection = await this.collection();
    let gz: Buffer | null = null;
    if (collection) {
      const doc: any = await collection.findOne({ _id: id as any });
      gz = doc?.gz ? Buffer.from(doc.gz.buffer ?? doc.gz) : null;
    } else {
      const file = path.join(this.dir, fileName(id));
      gz = fs.existsSync(file) ? fs.readFileSync(file) : null;
    }
    return gz ? JSON.parse(zlib.gunzipSync(gz).toString('utf8')) : null;
  }

  async delete(id: string): Promise<void> {
    const collection = await this.collection();
    if (collection) {
      await collection.deleteOne({ _id: id as any });
      return;
    }
    fs.rmSync(path.join(this.dir, fileName(id)), { force: true });
    this.writeIndex(this.readIndex().filter((item) => item.id !== id));
  }

  /** Se quedan las más recientes y las fuertes */
  private async prune(): Promise<void> {
    const list = await this.list();
    const recent = new Set(list.slice(0, this.keep).map((item) => item.id));
    for (const item of list) {
      if (!recent.has(item.id) && item.magnitude < KEEP_STRONG_MAGNITUDE) await this.delete(item.id);
    }
  }

  private readIndex(): RecordingSummary[] {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8'));
    } catch {
      return [];
    }
  }

  private writeIndex(list: RecordingSummary[]): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'index.json'), JSON.stringify(list, null, 1));
  }
}
