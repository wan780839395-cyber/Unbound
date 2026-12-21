import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BookBookmarkStore,
  searchBookSections,
  searchTxtBook,
} from '@core/books/readerSearchBookmarks.js';
import { parseTxtBook } from '@core/books/txtParser.js';
import type { StoragePort, StorageRecord } from '@core/ports/index.js';
import {
  exportUnboundThemeJson,
  parseThemeImportJson,
} from '@core/theme/stThemeImport.js';
import { BUILTIN_THEMES } from '@core/theme/tokens.js';

function createMemoryStorage(): StoragePort {
  const map = new Map<string, StorageRecord>();
  return {
    backendKind: 'memory',
    async init() {},
    async put(collection, id, payload) {
      const rec = { id, collection, payload, updatedAt: Date.now() };
      map.set(`${collection}::${id}`, rec);
      return rec;
    },
    async get(collection, id) {
      return map.get(`${collection}::${id}`) ?? null;
    },
    async list(collection) {
      return [...map.values()].filter((r) => r.collection === collection);
    },
    async remove(collection, id) {
      map.delete(`${collection}::${id}`);
    },
    async count(collection) {
      return [...map.values()].filter((r) => r.collection === collection).length;
    },
  };
}

describe('M3: In-Book Text Search, Deduplicated Bookmarks, ST Theme Import & AltStore Source', () => {
  it('performs literal non-overlapping in-book search with accurate hasMore boundary (100 vs 101)', () => {
    const parsed = parseTxtBook(
      new TextEncoder().encode(
        '第一章 雾夜\n\n灯火映照着青石阶，青石阶上留着脚印。\n\n第二章 古井\n\n他在古井边拾起青石碎片。',
      ),
    );
    const res = searchTxtBook(parsed, '青石');
    expect(res.hasMore).toBe(false);
    expect(res.hits.length).toBe(3);
    expect(res.hits[0].chapterIndex).toBe(0);
    expect(res.hits[2].chapterIndex).toBe(1);

    // Non-overlapping repeat check (`aaaa` searching `aa` -> exactly 2 hits, not 3)
    const repeat = searchBookSections([{ chapterIndex: 0, chapterTitle: '测试', text: 'aaaa' }], 'aa');
    expect(repeat.hits.length).toBe(2);

    // Exact 100 vs 101 hasMore check
    const exact100 = searchBookSections(
      [{ chapterIndex: 0, chapterTitle: '测试', text: '星'.repeat(100) }],
      '星',
      100,
    );
    expect(exact100.hits.length).toBe(100);
    expect(exact100.hasMore).toBe(false);

    const has101 = searchBookSections(
      [{ chapterIndex: 0, chapterTitle: '测试', text: '星'.repeat(101) }],
      '星',
      100,
    );
    expect(has101.hits.length).toBe(100);
    expect(has101.hasMore).toBe(true);
  });

  it('deduplicates text-anchor bookmarks per book/chapter/quote and isolates books', async () => {
    const store = new BookBookmarkStore(createMemoryStorage());
    const first = await store.addBookmark({
      bookId: 'book_a',
      chapterIndex: 2,
      chapterTitle: '第三章',
      quoteAnchor: '月色洒在青石台阶上',
      scrollRatio: 0.4,
    });
    expect(first.added).toBe(true);

    // Same book, chapter, quote with different scroll ratio -> deduplicated!
    const dup = await store.addBookmark({
      bookId: 'book_a',
      chapterIndex: 2,
      chapterTitle: '第三章',
      quoteAnchor: '月色洒在青石台阶上',
      scrollRatio: 0.7,
    });
    expect(dup.added).toBe(false);
    expect((await store.listBookmarks('book_a')).length).toBe(1);

    // Different book -> isolated
    const other = await store.addBookmark({
      bookId: 'book_b',
      chapterIndex: 2,
      chapterTitle: '第三章',
      quoteAnchor: '月色洒在青石台阶上',
      scrollRatio: 0.1,
    });
    expect(other.added).toBe(true);
    expect((await store.listBookmarks('book_a')).length).toBe(1);
    expect((await store.listBookmarks('book_b')).length).toBe(1);

    await store.deleteBookmark(first.bookmark.id);
    expect((await store.listBookmarks('book_a')).length).toBe(0);
  });

  it('imports SillyTavern theme JSONs and round-trips Unbound theme packs', () => {
    const stTheme = JSON.stringify({
      name: '酒馆暗夜松墨',
      main_text_color: '#E8E3D8',
      quote_text_color: '#D67B5A',
      chat_tint_color: '#17191C',
      bot_mes_blur_tint_color: '#20242A',
      custom_css: '.ub-turn { letter-spacing: 0.02em; }',
      unknown_st_extension_flag: true,
    });

    const parsedSt = parseThemeImportJson(stTheme);
    expect(parsedSt.source).toBe('sillytavern-theme');
    expect(parsedSt.presetId).toBe('ink-night');
    expect(parsedSt.overrides.accentPrimary).toBe('#D67B5A');
    expect(parsedSt.overrides.customCss).toContain('letter-spacing');

    const exported = exportUnboundThemeJson('我的素笺', 'paper', BUILTIN_THEMES.paper);
    const parsedUb = parseThemeImportJson(exported);
    expect(parsedUb.source).toBe('unbound-theme');
    expect(parsedUb.presetId).toBe('paper');
    expect(parsedUb.overrides.accentPrimary).toBe(BUILTIN_THEMES.paper.accentPrimary);
  });

  it('ships a valid AltStore / SideStore v2 subscription source JSON for app.unbound.story', () => {
    const raw = fs.readFileSync(path.resolve('docs/altstore-source.json'), 'utf8');
    const source = JSON.parse(raw) as {
      identifier: string;
      apps: Array<{
        bundleIdentifier: string;
        versions: Array<{ version: string; downloadURL: string; minOSVersion: string }>;
      }>;
    };
    expect(source.identifier).toBe('app.unbound.story.source');
    expect(source.apps[0].bundleIdentifier).toBe('app.unbound.story');
    expect(source.apps[0].versions[0].minOSVersion).toBe('16.6');
    expect(source.apps[0].versions[0].downloadURL).toContain('Unbound-unsigned.ipa');
  });
});
