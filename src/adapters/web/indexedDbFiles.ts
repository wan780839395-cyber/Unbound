import type { FileEntryMeta, FilePort } from '@core/ports/index.js';

const DB_NAME = 'unbound_files_db';
const DB_VERSION = 1;
const STORE_NAME = 'files';

interface StoredFile {
  path: string;
  data: Uint8Array;
  size: number;
  updatedAt: number;
  mimeType?: string;
}

function normalizePath(raw: string): string {
  const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Invalid relative file path: ${raw}`);
  }
  return clean;
}

function openFileDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'path' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open file IndexedDB'));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB file request failed'));
  });
}

export class IndexedDbFileAdapter implements FilePort {
  readonly backendKind = 'web-indexeddb' as const;
  private db: IDBDatabase | null = null;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder('utf-8');

  async init(): Promise<void> {
    if (!this.db) {
      this.db = await openFileDb();
    }
  }

  private async ensureDb(): Promise<IDBDatabase> {
    if (!this.db) await this.init();
    if (!this.db) throw new Error('File IndexedDB not initialized');
    return this.db;
  }

  async writeBytes(path: string, data: Uint8Array, mimeType?: string): Promise<FileEntryMeta> {
    const db = await this.ensureDb();
    const norm = normalizePath(path);
    const entry: StoredFile = {
      path: norm,
      data: new Uint8Array(data),
      size: data.byteLength,
      updatedAt: Date.now(),
      mimeType,
    };
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await idbRequest(tx.objectStore(STORE_NAME).put(entry));
    return {
      path: entry.path,
      size: entry.size,
      updatedAt: entry.updatedAt,
      mimeType: entry.mimeType,
    };
  }

  async readBytes(path: string): Promise<Uint8Array | null> {
    const db = await this.ensureDb();
    const norm = normalizePath(path);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const row = (await idbRequest(tx.objectStore(STORE_NAME).get(norm))) as StoredFile | undefined;
    return row ? new Uint8Array(row.data) : null;
  }

  async writeText(path: string, text: string, mimeType = 'text/plain; charset=utf-8'): Promise<FileEntryMeta> {
    return this.writeBytes(path, this.encoder.encode(text), mimeType);
  }

  async readText(path: string): Promise<string | null> {
    const bytes = await this.readBytes(path);
    return bytes ? this.decoder.decode(bytes) : null;
  }

  async exists(path: string): Promise<boolean> {
    const db = await this.ensureDb();
    const norm = normalizePath(path);
    const tx = db.transaction(STORE_NAME, 'readonly');
    const key = await idbRequest(tx.objectStore(STORE_NAME).getKey(norm));
    return key !== undefined;
  }

  async remove(path: string): Promise<void> {
    const db = await this.ensureDb();
    const norm = normalizePath(path);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    await idbRequest(tx.objectStore(STORE_NAME).delete(norm));
  }

  async list(prefix = ''): Promise<FileEntryMeta[]> {
    const db = await this.ensureDb();
    const normPrefix = prefix.replace(/\\/g, '/').replace(/^\/+/, '');
    const tx = db.transaction(STORE_NAME, 'readonly');
    const rows = (await idbRequest(tx.objectStore(STORE_NAME).getAll())) as StoredFile[];
    return rows
      .filter((row) => !normPrefix || row.path.startsWith(normPrefix))
      .map((row) => ({
        path: row.path,
        size: row.size,
        updatedAt: row.updatedAt,
        mimeType: row.mimeType,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }
}
