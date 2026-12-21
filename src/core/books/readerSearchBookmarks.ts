/**
 * Shared In-Book Literal Text Search & Deduplicated Text-Anchor Bookmark Store.
 *
 * Pure TypeScript (zero React/DOM/Capacitor imports).
 * Design invariants:
 * - Literal (non-regex), non-overlapping search across TXT or EPUB sections in reading order.
 * - Searching, previewing snippets, or closing search NEVER mutates reading progress.
 * - Bookmarks are stored independently from reading progress (`book_bookmarks` collection)
 *   and deduplicated strictly by `(bookId, chapterIndex, quoteAnchor)`.
 */

import type { ParsedTxtBook } from '@core/books/txtParser.js';
import type { StoragePort } from '@core/ports/index.js';

export interface SearchableBookSection {
  chapterIndex: number;
  chapterTitle: string;
  text: string;
}

export interface BookSearchHit {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  utf16Offset: number;
  before: string;
  match: string;
  after: string;
}

export interface BookSearchResult {
  query: string;
  hits: BookSearchHit[];
  hasMore: boolean;
}

export interface BookBookmark {
  id: string;
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  /** Short verbatim excerpt anchor from the visible text at this position. */
  quoteAnchor: string;
  scrollRatio: number;
  createdAt: number;
}

const BOOKMARKS_COL = 'book_bookmarks';

/**
 * Literal non-overlapping search across ordered sections with surrounding context snippets.
 * Only sets `hasMore = true` when a genuine `(maxHits + 1)`-th hit actually exists.
 */
export function searchBookSections(
  sections: SearchableBookSection[],
  rawQuery: string,
  maxHits = 100,
): BookSearchResult {
  const query = rawQuery.trim();
  if (!query) {
    return { query: '', hits: [], hasMore: false };
  }

  const needle = query.toLowerCase();
  const hits: BookSearchHit[] = [];
  let hasMore = false;

  for (const sec of sections) {
    const text = sec.text;
    if (!text) continue;
    const lower = text.toLowerCase();
    let cursor = 0;

    while (cursor <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, cursor);
      if (idx === -1) break;

      if (hits.length >= maxHits) {
        hasMore = true;
        return { query, hits, hasMore };
      }

      const snippetStart = Math.max(0, idx - 22);
      const snippetEnd = Math.min(text.length, idx + query.length + 28);
      const before =
        (snippetStart > 0 ? '…' : '') + text.slice(snippetStart, idx).replace(/\s+/g, ' ');
      const match = text.slice(idx, idx + query.length);
      const after =
        text.slice(idx + query.length, snippetEnd).replace(/\s+/g, ' ') +
        (snippetEnd < text.length ? '…' : '');

      hits.push({
        id: `hit_${sec.chapterIndex}_${idx}`,
        chapterIndex: sec.chapterIndex,
        chapterTitle: sec.chapterTitle,
        utf16Offset: idx,
        before,
        match,
        after,
      });

      // Advance past the full match for strictly non-overlapping hits
      cursor = idx + needle.length;
    }
  }

  return { query, hits, hasMore };
}

export function searchTxtBook(
  parsed: ParsedTxtBook,
  rawQuery: string,
  maxHits = 100,
): BookSearchResult {
  const sections: SearchableBookSection[] = parsed.chapters.map((ch) => ({
    chapterIndex: ch.index,
    chapterTitle: ch.title,
    text: parsed.text.slice(ch.startOffset, ch.endOffset),
  }));
  return searchBookSections(sections, rawQuery, maxHits);
}

export function normalizeBookmarkAnchor(rawText: string): string {
  return rawText.replace(/\s+/g, ' ').trim().slice(0, 64);
}

/**
 * Independent text-anchor bookmark store with strict deduplication per `(bookId, chapterIndex, quoteAnchor)`.
 */
export class BookBookmarkStore {
  constructor(private readonly storage: StoragePort) {}

  async listBookmarks(bookId: string): Promise<BookBookmark[]> {
    const rows = await this.storage.list(BOOKMARKS_COL);
    return rows
      .map((r) => r.payload as unknown as BookBookmark)
      .filter((b) => b.bookId === bookId)
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  }

  async addBookmark(input: {
    bookId: string;
    chapterIndex: number;
    chapterTitle: string;
    quoteAnchor: string;
    scrollRatio: number;
  }): Promise<{ added: boolean; bookmark: BookBookmark }> {
    const cleanAnchor = normalizeBookmarkAnchor(input.quoteAnchor) || input.chapterTitle;
    const existing = await this.listBookmarks(input.bookId);
    const duplicate = existing.find(
      (b) => b.chapterIndex === input.chapterIndex && b.quoteAnchor === cleanAnchor,
    );
    if (duplicate) {
      return { added: false, bookmark: duplicate };
    }

    const now = Date.now();
    const bookmark: BookBookmark = {
      id: `bm_${now}_${Math.random().toString(36).slice(2, 6)}`,
      bookId: input.bookId,
      chapterIndex: input.chapterIndex,
      chapterTitle: input.chapterTitle.trim() || `第 ${input.chapterIndex + 1} 章`,
      quoteAnchor: cleanAnchor,
      scrollRatio: Math.max(0, Math.min(1, input.scrollRatio)),
      createdAt: now,
    };

    await this.storage.put(
      BOOKMARKS_COL,
      bookmark.id,
      bookmark as unknown as Record<string, unknown>,
    );
    return { added: true, bookmark };
  }

  async deleteBookmark(id: string): Promise<void> {
    await this.storage.remove(BOOKMARKS_COL, id);
  }
}
