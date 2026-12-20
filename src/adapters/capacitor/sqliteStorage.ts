import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import type { StoragePort, StorageRecord } from '@core/ports/index.js';

const DB_NAME = 'unbound_story_db';

export class CapacitorSqliteStorageAdapter implements StoragePort {
  readonly backendKind = 'capacitor-sqlite' as const;
  private readonly sqlite = new SQLiteConnection(CapacitorSQLite);
  private db: SQLiteDBConnection | null = null;

  async init(): Promise<void> {
    if (this.db) return;
    const ret = await this.sqlite.checkConnectionsConsistency();
    const isConn = (await this.sqlite.isConnection(DB_NAME, false)).result;
    if (ret.result && isConn) {
      this.db = await this.sqlite.retrieveConnection(DB_NAME, false);
    } else {
      this.db = await this.sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
    }
    await this.db.open();
    await this.db.execute(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS ub_records (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS idx_ub_records_collection
        ON ub_records(collection, updated_at DESC);
    `);
  }

  private async ensureDb(): Promise<SQLiteDBConnection> {
    if (!this.db) await this.init();
    if (!this.db) throw new Error('SQLite database not initialized');
    return this.db;
  }

  async put(
    collection: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<StorageRecord> {
    const db = await this.ensureDb();
    const updatedAt = Date.now();
    await db.run(
      `INSERT INTO ub_records (collection, id, payload, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(collection, id) DO UPDATE SET
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
      [collection, id, JSON.stringify(payload), updatedAt],
    );
    return { id, collection, payload, updatedAt };
  }

  async get(collection: string, id: string): Promise<StorageRecord | null> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT id, collection, payload, updated_at FROM ub_records WHERE collection = ? AND id = ?',
      [collection, id],
    );
    const row = res.values?.[0] as
      | { id: string; collection: string; payload: string; updated_at: number }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      collection: row.collection,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
      updatedAt: Number(row.updated_at),
    };
  }

  async list(collection: string): Promise<StorageRecord[]> {
    const db = await this.ensureDb();
    const res = await db.query(
      'SELECT id, collection, payload, updated_at FROM ub_records WHERE collection = ? ORDER BY updated_at DESC',
      [collection],
    );
    const rows = (res.values ?? []) as Array<{
      id: string;
      collection: string;
      payload: string;
      updated_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      collection: row.collection,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
      updatedAt: Number(row.updated_at),
    }));
  }

  async remove(collection: string, id: string): Promise<void> {
    const db = await this.ensureDb();
    await db.run('DELETE FROM ub_records WHERE collection = ? AND id = ?', [collection, id]);
  }

  async count(collection: string): Promise<number> {
    const db = await this.ensureDb();
    const res = await db.query('SELECT COUNT(*) AS cnt FROM ub_records WHERE collection = ?', [
      collection,
    ]);
    const row = res.values?.[0] as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }
}
