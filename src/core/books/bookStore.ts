import type { FilePort, StoragePort } from '@core/ports/index.js';
import { parseTxtBook } from './txtParser.js';

export type BookFormat = 'txt' | 'epub';

export interface BookReadingProgress {
  chapterIndex: number;
  chapterTitle: string;
  scrollRatio: number;
  cfi?: string;
  fraction: number;
  updatedAt: number;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  fileName: string;
  filePath: string;
  fileSize: number;
  encoding?: string;
  chapterCount: number;
  progress: BookReadingProgress;
  createdAt: number;
}

export interface CanonHandoff {
  bookId: string;
  bookTitle: string;
  author: string;
  chapterTitle: string;
  chapterIndex: number;
  fraction: number;
  excerpt: string;
}

const COLLECTION = 'books';

function stripExt(fileName: string): string {
  return fileName.replace(/\.(txt|epub)$/i, '').trim() || '未命名作品';
}

export class BookStore {
  constructor(
    private readonly storage: StoragePort,
    private readonly files: FilePort,
  ) {}

  async listBooks(): Promise<BookRecord[]> {
    const records = await this.storage.list(COLLECTION);
    return records.map((r) => r.payload as unknown as BookRecord);
  }

  async getBook(id: string): Promise<BookRecord | null> {
    const rec = await this.storage.get(COLLECTION, id);
    return rec ? (rec.payload as unknown as BookRecord) : null;
  }

  async importBookFile(
    fileName: string,
    bytes: Uint8Array,
    metadataOverride?: { title?: string; author?: string; chapterCount?: number },
  ): Promise<BookRecord> {
    const lower = fileName.toLowerCase();
    const format: BookFormat = lower.endsWith('.epub') ? 'epub' : 'txt';
    const id = `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const filePath = `books/${id}.${format}`;

    await this.files.writeBytes(
      filePath,
      bytes,
      format === 'epub' ? 'application/epub+zip' : 'text/plain; charset=utf-8',
    );

    let encoding: string | undefined;
    let chapterCount = metadataOverride?.chapterCount ?? 1;
    let firstChapterTitle = '开始阅读';

    if (format === 'txt') {
      const parsed = parseTxtBook(bytes);
      encoding = parsed.encoding;
      chapterCount = parsed.chapters.length;
      firstChapterTitle = parsed.chapters[0]?.title ?? '正文';
    }

    const record: BookRecord = {
      id,
      title: metadataOverride?.title?.trim() || stripExt(fileName),
      author: metadataOverride?.author?.trim() || '未知作者',
      format,
      fileName,
      filePath,
      fileSize: bytes.byteLength,
      encoding,
      chapterCount,
      progress: {
        chapterIndex: 0,
        chapterTitle: firstChapterTitle,
        scrollRatio: 0,
        fraction: 0,
        updatedAt: Date.now(),
      },
      createdAt: Date.now(),
    };

    await this.storage.put(COLLECTION, id, record as unknown as Record<string, unknown>);
    return record;
  }

  async readBookBytes(book: BookRecord): Promise<Uint8Array | null> {
    return this.files.readBytes(book.filePath);
  }

  async updateProgress(id: string, patch: Partial<BookReadingProgress>): Promise<BookRecord | null> {
    const existing = await this.getBook(id);
    if (!existing) return null;
    const updated: BookRecord = {
      ...existing,
      progress: {
        ...existing.progress,
        ...patch,
        updatedAt: Date.now(),
      },
    };
    await this.storage.put(COLLECTION, id, updated as unknown as Record<string, unknown>);
    return updated;
  }

  async updateMetadata(
    id: string,
    patch: Partial<Pick<BookRecord, 'title' | 'author' | 'chapterCount'>>,
  ): Promise<BookRecord | null> {
    const existing = await this.getBook(id);
    if (!existing) return null;
    const updated: BookRecord = {
      ...existing,
      ...patch,
    };
    await this.storage.put(COLLECTION, id, updated as unknown as Record<string, unknown>);
    return updated;
  }

  async deleteBook(id: string): Promise<void> {
    const existing = await this.getBook(id);
    if (existing) {
      await this.files.remove(existing.filePath);
    }
    await this.storage.remove(COLLECTION, id);
  }
}
