import type { StoragePort, StorageRecord } from '@core/ports/index.js';

const DB_NAME = 'unbound_core_db';
const DB_VERSION = 1;
const STORE_NAME = 'records';

interface StoredRow extends StorageRecord {
  pk: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'pk' });
        store.createIndex('by_collection', 'collection', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export class IndexedDbStorageAdapter implements StoragePort {
  readonly backendKind = 'web-indexeddb' as const;
  private db: IDBDatabase | null = null;

  async init(): Promise<void> {
    if (!this.db) {
      this.db = await openDb();
    }
  }

  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) await this.init();
    if (!this.db) throw new Error('IndexedDB not initialized');
    return this.db;
  }

  async put(
    collection: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<StorageRecord> {
    const db = await this.ensureDb();
    const record: StorageRecord = {
      id,
      collection,
      payload,
      updatedAt: Date.now(),
    };
    const row: StoredRow = { ...record, pk: `${collection}::${id}` };
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await idbRequest(tx.objectStore(STORE_NAME).put(row));
    return record;
  }

  async get(collection: string, id: string): Promise<StorageRecord | null> {
    const db = await this.ensureDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const row = (await idbRequest(
      tx.objectStore(STORE_NAME).get(`${collection}::${id}`),
    )) as StoredRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      collection: row.collection,
      payload: row.payload,
      updatedAt: row.updatedAt,
    };
  }

  async list(collection: string): Promise<StorageRecord[]> {
    const db = await this.ensureDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const idx = tx.objectStore(STORE_NAME).index('by_collection');
    const rows = (await idbRequest(idx.getAll(IDBKeyRange.only(collection)))) as StoredRow[];
    return rows
      .map((row) => ({
        id: row.id,
        collection: row.collection,
        payload: row.payload,
        updatedAt: row.updatedAt,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async remove(collection: string, id: string): Promise<void> {
    const db = await this.ensureDb();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await idbRequest(tx.objectStore(STORE_NAME).delete(`${collection}::${id}`));
  }

  async count(collection: string): Promise<number> {
    const db = await this.ensureDb();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const idx = tx.objectStore(STORE_NAME).index('by_collection');
    return idbRequest(idx.count(IDBKeyRange.only(collection)));
  }
}
