// Recordings kept in the browser as they are made (D73), so a reload or a power cut loses at most the last few
// seconds. A recording is a header (columns, devices, camera files, start and end) plus chunks of what was added
// since the last save (samples, events, notes, changes). The current recording and the one before it are kept;
// starting a new recording deletes older ones (the same rule as camera files, D58).

import type { DeviceEvent } from './device';
import type { ChangeRecord } from './types';
import type { Column, MediaItem, Note, Row, Run } from './app';

export interface RunHeader {
  startedAt: number;
  endedAt?: number;
  downloaded?: boolean;
  columns: Column[];
  devices: Run['devices'];
  media: MediaItem[];
}

export interface RunChunk {
  startedAt: number;
  seq: number;
  rows: Row[];
  events: DeviceEvent[];
  notes: Note[];
  changes: ChangeRecord[];
}

/** Where recordings are kept. IndexedDB in the browser; a Map in tests. */
export interface RunStore {
  putHeader(h: RunHeader): Promise<void>;
  putChunk(c: RunChunk): Promise<void>;
  headers(): Promise<RunHeader[]>;
  chunks(startedAt: number): Promise<RunChunk[]>;
  remove(startedAt: number): Promise<void>;
}

/** A whole recording from its header and chunks. */
export async function loadRun(store: RunStore, h: RunHeader): Promise<Run> {
  const run: Run = { startedAt: h.startedAt, endedAt: h.endedAt, downloaded: h.downloaded, columns: h.columns, devices: h.devices, media: h.media, rows: [], events: [], notes: [], changes: [] };
  const chunks = (await store.chunks(h.startedAt)).sort((a, b) => a.seq - b.seq);
  for (const c of chunks) {
    run.rows.push(...c.rows);
    run.events.push(...c.events);
    run.notes.push(...c.notes);
    run.changes.push(...c.changes);
  }
  return run;
}

export function memoryRunStore(): RunStore {
  const headers = new Map<number, RunHeader>();
  const chunks = new Map<string, RunChunk>();
  const clone = <T>(x: T): T => structuredClone(x);
  return {
    async putHeader(h) { headers.set(h.startedAt, clone(h)); },
    async putChunk(c) { chunks.set(`${c.startedAt}:${c.seq}`, clone(c)); },
    async headers() { return [...headers.values()].map(clone); },
    async chunks(startedAt) { return [...chunks.values()].filter((c) => c.startedAt === startedAt).map(clone); },
    async remove(startedAt) {
      headers.delete(startedAt);
      for (const k of [...chunks.keys()]) if (k.startsWith(`${startedAt}:`)) chunks.delete(k);
    },
  };
}

const DB = 'reactor-control-runs';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('headers', { keyPath: 'startedAt' });
      const c = req.result.createObjectStore('chunks', { keyPath: ['startedAt', 'seq'] });
      c.createIndex('run', 'startedAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbp: Promise<IDBDatabase> | undefined;
const db = () => (dbp ??= open());

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const idbRunStore: RunStore = {
  putHeader: (h) => tx(['headers'], 'readwrite', (t) => { t.objectStore('headers').put(h); }),
  putChunk: (c) => tx(['chunks'], 'readwrite', (t) => { t.objectStore('chunks').put(c); }),
  headers: () => tx<RunHeader[]>(['headers'], 'readonly', (t) => t.objectStore('headers').getAll()),
  chunks: (startedAt) => tx<RunChunk[]>(['chunks'], 'readonly', (t) => t.objectStore('chunks').index('run').getAll(startedAt)),
  remove: (startedAt) =>
    tx(['headers', 'chunks'], 'readwrite', (t) => {
      t.objectStore('headers').delete(startedAt);
      t.objectStore('chunks').delete(IDBKeyRange.bound([startedAt, -Infinity], [startedAt, Infinity]));
    }),
};

/** IndexedDB in a browser, else (tests, a browser with storage blocked) memory only. */
export function defaultRunStore(): RunStore {
  return typeof indexedDB === 'undefined' ? memoryRunStore() : idbRunStore;
}
