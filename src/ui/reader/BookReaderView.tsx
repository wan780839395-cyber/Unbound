import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '@app/ThemeProvider.js';
import type { BookRecord, BookStore, CanonHandoff } from '@core/books/bookStore.js';
import {
  extractTxtCanonExcerpt,
  getChapterText,
  parseTxtBook,
  type ParsedTxtBook,
} from '@core/books/txtParser.js';
import {
  searchBookSections,
  searchTxtBook,
  type BookBookmark,
  type BookBookmarkStore,
  type BookSearchHit,
  type BookSearchResult,
  type SearchableBookSection,
} from '@core/books/readerSearchBookmarks.js';
import type { ThemeTokens } from '@core/theme/tokens.js';
import type {
  FoliateBook,
  FoliateTocItem,
  FoliateViewElement,
} from 'foliate-js/view.js';

interface BookReaderViewProps {
  book: BookRecord;
  bookStore: BookStore;
  bookmarkStore: BookBookmarkStore;
  onBack: () => void;
  onStartTheaterFromBook: (handoff: CanonHandoff) => void;
}

interface LoadedEpubSection {
  index: number;
  title: string;
  srcUrl: string;
}

function flattenToc(
  items: FoliateTocItem[] | undefined,
  depth = 0,
): Array<{ label: string; href: string; depth: number }> {
  if (!items) return [];
  const out: Array<{ label: string; href: string; depth: number }> = [];
  for (const item of items) {
    out.push({ label: item.label || '未命名章节', href: item.href, depth });
    if (item.subitems?.length) {
      out.push(...flattenToc(item.subitems, depth + 1));
    }
  }
  return out;
}

function extractEpubMetaString(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    const first = Object.values(raw as Record<string, unknown>).find(
      (v) => typeof v === 'string' && v.trim(),
    );
    if (typeof first === 'string') return first.trim();
  }
  return undefined;
}

function buildAuthorPreservingThemeCss(tokens: ThemeTokens): string {
  const isDark = tokens.colorScheme === 'dark';
  return `
    html {
      background: transparent !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      -webkit-text-size-adjust: 100%;
    }
    body {
      background: transparent !important;
      color: ${tokens.textPrimary} !important;
      font-family: ${tokens.fontReading};
      font-size: ${tokens.readingFontSizePx}px;
      line-height: ${tokens.readingLineHeight};
      margin: 0 !important;
      padding: 8px 2px 24px !important;
      max-width: 100% !important;
      box-sizing: border-box !important;
      overflow-wrap: break-word;
      word-break: break-word;
    }
    ${
      isDark
        ? `body, p, div, span, li, blockquote, td, th, h1, h2, h3, h4, h5, h6 {
      color: ${tokens.textPrimary} !important;
      background-color: transparent !important;
    }`
        : `body {
      color: ${tokens.textPrimary};
    }`
    }
    img, svg {
      max-width: 100% !important;
      height: auto !important;
    }
    a {
      color: ${tokens.accentSecondary} !important;
    }
  `;
}

/**
 * Seamless auto-height iframe for a single EPUB spine section.
 * Uses `foliate-js`'s `section.load()` Blob URL so 100% of EPUB author CSS stylesheets,
 * text-align (centering/right), indents, embedded fonts, and images are faithfully preserved
 * without leaking styles to the host UI — while stacking vertically inside ONE continuous receipt.
 */
const EpubReceiptSectionFrame: React.FC<{
  section: LoadedEpubSection;
  themeCss: string;
  onTapContent: () => void;
  onNavigateHref: (href: string) => void;
  onPlainTextReady: (index: number, plainText: string, detectedTitle?: string) => void;
}> = React.memo(({ section, themeCss, onTapContent, onNavigateHref, onPlainTextReady }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(240);
  const themeCssRef = useRef(themeCss);
  themeCssRef.current = themeCss;

  const measureHeight = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.body || !doc.documentElement) return;
    const bodyRectH = Math.ceil(doc.body.getBoundingClientRect().height);
    const nextH = Math.max(
      48,
      doc.documentElement.scrollHeight,
      doc.body.scrollHeight,
      bodyRectH + 28,
    );
    setHeight((prev) => (Math.abs(prev - nextH) >= 2 ? nextH : prev));
  }, []);

  // Live update reader theme CSS without reloading the EPUB chapter
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.head) return;
    let styleEl = doc.getElementById('unbound-reader-theme') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.id = 'unbound-reader-theme';
      doc.head.appendChild(styleEl);
    }
    styleEl.textContent = themeCss;
    requestAnimationFrame(measureHeight);
  }, [measureHeight, themeCss]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    let resizeObserver: ResizeObserver | null = null;
    const handleLoad = () => {
      const doc = iframe.contentDocument;
      if (!doc?.body) return;

      // Inject reader theme stylesheet while keeping author CSS rules intact
      if (doc.head) {
        let styleEl = doc.getElementById('unbound-reader-theme') as HTMLStyleElement | null;
        if (!styleEl) {
          styleEl = doc.createElement('style');
          styleEl.id = 'unbound-reader-theme';
          doc.head.appendChild(styleEl);
        }
        styleEl.textContent = themeCssRef.current;
      }

      const detectedTitle = doc.body.querySelector('h1, h2, h3')?.textContent?.trim();
      const plain = (doc.body.innerText || doc.body.textContent || '').trim();
      onPlainTextReady(section.index, plain, detectedTitle);

      // Click handler: links navigate internally; plain tap toggles reader HUD
      doc.addEventListener('click', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        const link = target?.closest('a[href]') as HTMLAnchorElement | null;
        if (link) {
          const href = link.getAttribute('href') || '';
          if (href && !href.startsWith('http://') && !href.startsWith('https://')) {
            e.preventDefault();
            onNavigateHref(href);
          }
          return;
        }
        const sel = doc.getSelection?.();
        if (sel && sel.toString().trim().length > 0) return;
        onTapContent();
      });

      // Re-measure when images or web fonts finish loading
      doc.querySelectorAll('img').forEach((img) => {
        if (!img.complete) {
          img.addEventListener('load', measureHeight, { once: true });
          img.addEventListener('error', measureHeight, { once: true });
        }
      });
      void doc.fonts?.ready?.then(measureHeight);

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver?.disconnect();
        resizeObserver = new ResizeObserver(measureHeight);
        resizeObserver.observe(doc.body);
      }

      measureHeight();
      setTimeout(measureHeight, 120);
    };

    iframe.addEventListener('load', handleLoad);
    return () => {
      iframe.removeEventListener('load', handleLoad);
      resizeObserver?.disconnect();
    };
  }, [measureHeight, onNavigateHref, onPlainTextReady, onTapContent, section.index, section.srcUrl]);

  return (
    <section className="ub-receipt-chapter" data-section-index={section.index}>
      <iframe
        ref={iframeRef}
        src={section.srcUrl}
        title={section.title}
        sandbox="allow-same-origin allow-scripts"
        scrolling="no"
        className="ub-epub-section-frame"
        data-testid={`epub-section-frame-${section.index}`}
        style={{ height: `${height}px` }}
      />
    </section>
  );
});

export const BookReaderView: React.FC<BookReaderViewProps> = ({
  book,
  bookStore,
  bookmarkStore,
  onBack,
  onStartTheaterFromBook,
}) => {
  const { tokens, updateOverrides } = useTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showToc, setShowToc] = useState(false);
  const [tocPanelTab, setTocPanelTab] = useState<'toc' | 'bookmarks' | 'search'>('toc');
  // Start in clean distraction-free reading mode (zero bars covering text); tap reading area or footer "菜单" to reveal solid HUD
  const [hudVisible, setHudVisible] = useState(false);

  // M3: Independent Text-Anchor Bookmarks & In-Book Search + Return-from-Search origin
  const [bookmarks, setBookmarks] = useState<BookBookmark[]>([]);
  const [bookmarkNotice, setBookmarkNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResult, setSearchResult] = useState<BookSearchResult | null>(null);
  const [returnFromSearchAnchor, setReturnFromSearchAnchor] = useState<{
    chapterIndex: number;
    chapterTitle: string;
    scrollTop: number;
  } | null>(null);

  const [currentTitle, setCurrentTitle] = useState(book.progress.chapterTitle || '正文');
  const [activeIndex, setActiveIndex] = useState(book.progress.chapterIndex || 0);
  const [fraction, setFraction] = useState(book.progress.fraction || 0);

  // TXT continuous receipt state
  const [txtBook, setTxtBook] = useState<ParsedTxtBook | null>(null);
  const [txtRange, setTxtRange] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const receiptScrollRef = useRef<HTMLDivElement | null>(null);

  // EPUB continuous receipt state (full author CSS via section.load())
  const [epubMode, setEpubMode] = useState<'scrolled' | 'paginated'>('scrolled');
  const [epubBytes, setEpubBytes] = useState<Uint8Array | null>(null);
  const epubBookRef = useRef<FoliateBook | null>(null);
  const [epubSectionCount, setEpubSectionCount] = useState(0);
  const [epubSections, setEpubSections] = useState<LoadedEpubSection[]>([]);
  const epubPlainTextMapRef = useRef<Map<number, string>>(new Map());
  const loadingNextSecRef = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [epubToc, setEpubToc] = useState<Array<{ label: string; href: string; depth: number }>>([]);
  const tocTitleBySectionRef = useRef<Map<number, string>>(new Map());

  // EPUB paginated foliate-view refs
  const epubPaginatedHostRef = useRef<HTMLDivElement | null>(null);
  const foliateViewRef = useRef<FoliateViewElement | null>(null);

  const authorPreservingCss = useMemo(() => buildAuthorPreservingThemeCss(tokens), [tokens]);

  const epubPaginatedCss = useMemo(
    () => `
      ${buildAuthorPreservingThemeCss(tokens)}
      html, body {
        user-select: none !important;
        -webkit-user-select: none !important;
        cursor: grab;
      }
    `,
    [tokens],
  );

  const loadSingleEpubSection = useCallback(
    async (parsedBook: FoliateBook, idx: number): Promise<LoadedEpubSection | null> => {
      const sec = parsedBook.sections?.[idx];
      if (!sec?.load) return null;
      const srcUrl = await sec.load();
      if (!srcUrl) return null;
      return {
        index: idx,
        title: tocTitleBySectionRef.current.get(idx) ?? `第 ${idx + 1} 节`,
        srcUrl,
      };
    },
    [],
  );

  // Load initial book (TXT or EPUB)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const bytes = await bookStore.readBookBytes(book);
        if (!bytes) throw new Error('找不到本地书文件，可能已被移除。');
        if (cancelled) return;

        if (book.format === 'txt') {
          const parsed = parseTxtBook(bytes);
          setTxtBook(parsed);
          const safeStart = Math.max(
            0,
            Math.min(book.progress.chapterIndex || 0, parsed.chapters.length - 1),
          );
          const safeEnd = Math.min(parsed.chapters.length - 1, safeStart + 1);
          setTxtRange({ start: safeStart, end: safeEnd });
          setActiveIndex(safeStart);
          setCurrentTitle(parsed.chapters[safeStart]?.title ?? '正文');
          setFraction(parsed.chapters.length > 0 ? (safeStart + 1) / parsed.chapters.length : 1);
          setLoading(false);
          return;
        }

        setEpubBytes(bytes);
        const { makeBook } = await import('foliate-js/view.js');
        const file = new File([new Uint8Array(bytes)], book.fileName, {
          type: 'application/epub+zip',
        });
        const parsedBook = await makeBook(file);
        if (cancelled) {
          parsedBook.destroy?.();
          return;
        }
        epubBookRef.current = parsedBook;

        const tocList = flattenToc(parsedBook.toc);
        setEpubToc(tocList);

        const titleMap = new Map<number, string>();
        for (const item of tocList) {
          const resolved = parsedBook.resolveHref?.(item.href);
          if (resolved && !titleMap.has(resolved.index)) {
            titleMap.set(resolved.index, item.label);
          }
        }
        tocTitleBySectionRef.current = titleMap;

        const totalSecs = parsedBook.sections?.length ?? 0;
        setEpubSectionCount(totalSecs);

        const metaTitle = extractEpubMetaString(parsedBook.metadata?.title);
        const rawAuthor = parsedBook.metadata?.author;
        const metaAuthor = Array.isArray(rawAuthor)
          ? rawAuthor
              .map((a) => (typeof a === 'string' ? a : a?.name ?? ''))
              .filter(Boolean)
              .join(' / ')
          : extractEpubMetaString(rawAuthor);
        if (metaTitle || metaAuthor || totalSecs > 0) {
          void bookStore.updateMetadata(book.id, {
            ...(metaTitle ? { title: metaTitle } : {}),
            ...(metaAuthor ? { author: metaAuthor } : {}),
            ...(totalSecs > 0 ? { chapterCount: totalSecs } : {}),
          });
        }

        const startSec = Math.max(
          0,
          Math.min(book.progress.chapterIndex || 0, Math.max(0, totalSecs - 1)),
        );
        const initialLoaded: LoadedEpubSection[] = [];
        for (let idx = startSec; idx < Math.min(totalSecs, startSec + 2); idx += 1) {
          const item = await loadSingleEpubSection(parsedBook, idx);
          if (item) initialLoaded.push(item);
        }

        if (!cancelled) {
          setEpubSections(initialLoaded);
          setActiveIndex(startSec);
          setCurrentTitle(initialLoaded[0]?.title || titleMap.get(startSec) || book.title);
          setFraction(totalSecs > 0 ? (startSec + 1) / totalSecs : 1);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      foliateViewRef.current?.close();
      foliateViewRef.current = null;
      epubBookRef.current?.destroy?.();
      epubBookRef.current = null;
      epubPlainTextMapRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Append next EPUB section seamlessly for unbroken continuous receipt scroll
  const appendNextEpubSection = useCallback(async () => {
    const parsedBook = epubBookRef.current;
    if (!parsedBook || loadingNextSecRef.current) return;

    const total = parsedBook.sections?.length ?? 0;
    const lastIdx = epubSections[epubSections.length - 1]?.index ?? -1;
    const nextIdx = lastIdx + 1;
    if (nextIdx >= total) return;

    loadingNextSecRef.current = true;
    setLoadingMore(true);
    try {
      const rendered = await loadSingleEpubSection(parsedBook, nextIdx);
      if (rendered) {
        setEpubSections((prev) =>
          prev.some((s) => s.index === rendered.index) ? prev : [...prev, rendered],
        );
      }
    } finally {
      loadingNextSecRef.current = false;
      setLoadingMore(false);
    }
  }, [epubSections, loadSingleEpubSection]);

  useEffect(() => {
    if (book.format !== 'epub' || epubMode !== 'scrolled' || loading) return;
    const el = receiptScrollRef.current;
    if (!el) return;
    const lastIdx = epubSections[epubSections.length - 1]?.index ?? -1;
    if (lastIdx + 1 < epubSectionCount && el.scrollHeight <= el.clientHeight + 400) {
      void appendNextEpubSection();
    }
  }, [appendNextEpubSection, book.format, epubMode, epubSectionCount, epubSections, loading]);

  const handleReceiptScroll = useCallback(() => {
    const el = receiptScrollRef.current;
    if (!el) return;

    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;

    if (book.format === 'txt' && txtBook) {
      if (distanceToBottom < 1400 && txtRange.end < txtBook.chapters.length - 1) {
        setTxtRange((prev) => ({
          start: prev.start,
          end: Math.min(txtBook.chapters.length - 1, prev.end + 1),
        }));
      }
    } else if (book.format === 'epub' && epubMode === 'scrolled') {
      if (distanceToBottom < 1400) {
        void appendNextEpubSection();
      }
    }

    const sectionNodes = Array.from(el.querySelectorAll<HTMLElement>('[data-section-index]'));
    const containerTop = el.getBoundingClientRect().top + 80;
    let visibleIdx = activeIndex;
    for (const node of sectionNodes) {
      const rect = node.getBoundingClientRect();
      if (rect.top <= containerTop) {
        visibleIdx = Number(node.dataset.sectionIndex ?? visibleIdx);
      }
    }

    if (book.format === 'txt' && txtBook) {
      const ch = txtBook.chapters[visibleIdx];
      const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
      const localRatio = Math.max(0, Math.min(1, el.scrollTop / maxScroll));
      const overallFrac =
        txtBook.chapters.length > 0
          ? Math.min(1, (visibleIdx + 0.5) / txtBook.chapters.length)
          : localRatio;
      setActiveIndex(visibleIdx);
      if (ch) setCurrentTitle(ch.title);
      setFraction(overallFrac);
      void bookStore.updateProgress(book.id, {
        chapterIndex: visibleIdx,
        chapterTitle: ch?.title ?? '正文',
        scrollRatio: localRatio,
        fraction: overallFrac,
      });
    } else if (book.format === 'epub' && epubMode === 'scrolled') {
      const sec = epubSections.find((s) => s.index === visibleIdx);
      const overallFrac =
        epubSectionCount > 0 ? Math.min(1, (visibleIdx + 0.5) / epubSectionCount) : 0;
      setActiveIndex(visibleIdx);
      if (sec) setCurrentTitle(sec.title);
      setFraction(overallFrac);
      void bookStore.updateProgress(book.id, {
        chapterIndex: visibleIdx,
        chapterTitle: sec?.title ?? currentTitle,
        fraction: overallFrac,
      });
    }
  }, [
    activeIndex,
    appendNextEpubSection,
    book.format,
    book.id,
    bookStore,
    currentTitle,
    epubMode,
    epubSectionCount,
    epubSections,
    txtBook,
    txtRange.end,
  ]);

  const bindPaginatedGestures = useCallback((doc: Document, view: FoliateViewElement) => {
    if ((doc as unknown as Record<string, boolean>).__unboundPaginatedBound) return;
    (doc as unknown as Record<string, boolean>).__unboundPaginatedBound = true;

    let startX = 0;
    let startY = 0;
    let downAt = 0;
    let active = false;
    let lastWheel = 0;

    doc.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      active = true;
      startX = e.screenX;
      startY = e.screenY;
      downAt = Date.now();
    });

    const finish = (e: PointerEvent) => {
      if (!active) return;
      active = false;
      const dx = e.screenX - startX;
      const dy = e.screenY - startY;
      const elapsed = Date.now() - downAt;

      if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        doc.getSelection?.()?.removeAllRanges();
        if (dx < 0) void view.next();
        else void view.prev();
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      if (elapsed < 320 && Math.abs(dx) < 10 && Math.abs(dy) < 10 && !targetEl?.closest('a,button')) {
        const hostRect = epubPaginatedHostRef.current?.getBoundingClientRect();
        const relX = hostRect ? e.clientX - hostRect.left : e.clientX;
        const width = hostRect?.width || window.innerWidth;
        if (relX >= width * 0.74) void view.next();
        else if (relX <= width * 0.26) void view.prev();
        else setHudVisible((v) => !v);
      }
    };

    doc.addEventListener('pointerup', finish);
    window.addEventListener('pointerup', finish);

    doc.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const now = Date.now();
        if (now - lastWheel < 220) return;
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (Math.abs(delta) < 8) return;
        lastWheel = now;
        if (delta > 0) void view.next();
        else void view.prev();
      },
      { passive: false },
    );

    doc.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        void view.next();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        void view.prev();
      }
    });
  }, []);

  useEffect(() => {
    if (book.format !== 'epub' || epubMode !== 'paginated' || !epubBytes) return;
    let cancelled = false;

    void (async () => {
      await import('foliate-js/view.js');
      if (cancelled || !epubPaginatedHostRef.current) return;

      epubPaginatedHostRef.current.innerHTML = '';
      const view = document.createElement('foliate-view') as FoliateViewElement;
      view.style.position = 'absolute';
      view.style.inset = '0';
      view.style.width = '100%';
      view.style.height = '100%';
      view.style.display = 'block';
      epubPaginatedHostRef.current.appendChild(view);
      foliateViewRef.current = view;

      const file = new File([new Uint8Array(epubBytes)], book.fileName, {
        type: 'application/epub+zip',
      });
      await view.open(file);
      if (cancelled) {
        view.close();
        return;
      }

      view.renderer?.setAttribute('flow', 'paginated');
      view.renderer?.setStyles?.(epubPaginatedCss);

      view.addEventListener('load', (ev) => {
        const detail = (ev as CustomEvent).detail as { doc?: Document };
        if (detail?.doc) bindPaginatedGestures(detail.doc, view);
      });

      view.addEventListener('relocate', (ev) => {
        const detail = (ev as CustomEvent).detail as {
          cfi?: string;
          fraction?: number;
          index?: number;
          tocItem?: { label?: string };
        };
        const nextFrac = typeof detail.fraction === 'number' ? detail.fraction : 0;
        const nextIdx = detail.index ?? activeIndex;
        const nextLabel =
          detail.tocItem?.label || tocTitleBySectionRef.current.get(nextIdx) || book.title;
        setFraction(nextFrac);
        setActiveIndex(nextIdx);
        setCurrentTitle(nextLabel);
        void bookStore.updateProgress(book.id, {
          cfi: detail.cfi,
          fraction: nextFrac,
          chapterIndex: nextIdx,
          chapterTitle: nextLabel,
        });
      });

      await view.goTo(activeIndex);
      for (const item of view.renderer?.getContents?.() ?? []) {
        if (item.doc) bindPaginatedGestures(item.doc, view);
      }
    })();

    return () => {
      cancelled = true;
      foliateViewRef.current?.close();
      foliateViewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.format, epubMode, epubBytes]);

  useEffect(() => {
    if (epubMode === 'paginated' && foliateViewRef.current?.renderer) {
      foliateViewRef.current.renderer.setStyles?.(epubPaginatedCss);
    }
  }, [epubMode, epubPaginatedCss]);

  useEffect(() => {
    if (book.format !== 'epub' || epubMode !== 'paginated') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const view = foliateViewRef.current;
      if (!view) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        void view.next();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        void view.prev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [book.format, epubMode]);

  const jumpToTxtChapter = useCallback(
    (idx: number) => {
      if (!txtBook) return;
      const clamped = Math.max(0, Math.min(idx, txtBook.chapters.length - 1));
      setShowToc(false);
      setHudVisible(false);
      setTxtRange({
        start: clamped,
        end: Math.min(txtBook.chapters.length - 1, clamped + 1),
      });
      setActiveIndex(clamped);
      const ch = txtBook.chapters[clamped];
      setCurrentTitle(ch?.title ?? '正文');
      const nextFrac = txtBook.chapters.length > 0 ? (clamped + 1) / txtBook.chapters.length : 1;
      setFraction(nextFrac);
      if (receiptScrollRef.current) receiptScrollRef.current.scrollTop = 0;
      void bookStore.updateProgress(book.id, {
        chapterIndex: clamped,
        chapterTitle: ch?.title ?? '正文',
        scrollRatio: 0,
        fraction: nextFrac,
      });
    },
    [book.id, bookStore, txtBook],
  );

  // Load book-specific bookmarks independently from progress
  const reloadBookmarks = useCallback(async () => {
    setBookmarks(await bookmarkStore.listBookmarks(book.id));
  }, [book.id, bookmarkStore]);

  useEffect(() => {
    void reloadBookmarks();
  }, [reloadBookmarks]);

  const jumpToChapterByIndex = useCallback(
    async (targetIndex: number, restoreScrollTop?: number) => {
      if (book.format === 'txt' && txtBook) {
        jumpToTxtChapter(targetIndex);
        if (typeof restoreScrollTop === 'number' && receiptScrollRef.current) {
          requestAnimationFrame(() => {
            if (receiptScrollRef.current) receiptScrollRef.current.scrollTop = restoreScrollTop;
          });
        }
        return;
      }
      const parsedBook = epubBookRef.current;
      if (!parsedBook) return;
      const total = parsedBook.sections?.length ?? 0;
      const clamped = Math.max(0, Math.min(targetIndex, Math.max(0, total - 1)));
      const loaded: LoadedEpubSection[] = [];
      for (let idx = clamped; idx < Math.min(total, clamped + 2); idx += 1) {
        const rendered = await loadSingleEpubSection(parsedBook, idx);
        if (rendered) loaded.push(rendered);
      }
      setShowToc(false);
      setHudVisible(false);
      setEpubSections(loaded);
      setActiveIndex(clamped);
      const label = loaded[0]?.title || tocTitleBySectionRef.current.get(clamped) || book.title;
      setCurrentTitle(label);
      if (receiptScrollRef.current) {
        receiptScrollRef.current.scrollTop = restoreScrollTop ?? 0;
      }
    },
    [book.format, book.title, jumpToTxtChapter, loadSingleEpubSection, txtBook],
  );

  const handleAddBookmarkHere = useCallback(async () => {
    let quoteAnchor = currentTitle;
    if (book.format === 'txt' && txtBook) {
      const ch = txtBook.chapters[activeIndex];
      if (ch) {
        quoteAnchor = getChapterText(txtBook.text, ch).trim().slice(0, 48) || ch.title;
      }
    } else {
      const secText = epubPlainTextMapRef.current.get(activeIndex);
      if (secText) quoteAnchor = secText.trim().slice(0, 48);
    }

    const scrollEl = receiptScrollRef.current;
    const scrollRatio =
      scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight
        ? scrollEl.scrollTop / (scrollEl.scrollHeight - scrollEl.clientHeight)
        : 0;

    const { added } = await bookmarkStore.addBookmark({
      bookId: book.id,
      chapterIndex: activeIndex,
      chapterTitle: currentTitle,
      quoteAnchor,
      scrollRatio,
    });
    await reloadBookmarks();
    setBookmarkNotice(added ? '已添加文字锚点书签（独立于阅读进度）' : '该位置已有书签，未重复添加');
  }, [activeIndex, book.format, book.id, bookmarkStore, currentTitle, reloadBookmarks, txtBook]);

  const handleSubmitInBookSearch = useCallback(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResult(null);
      return;
    }
    if (book.format === 'txt' && txtBook) {
      setSearchResult(searchTxtBook(txtBook, q, 100));
      return;
    }
    const sections: SearchableBookSection[] = [];
    for (const sec of epubSections) {
      const text = epubPlainTextMapRef.current.get(sec.index) ?? '';
      if (text) {
        sections.push({ chapterIndex: sec.index, chapterTitle: sec.title, text });
      }
    }
    setSearchResult(searchBookSections(sections, q, 100));
  }, [book.format, epubSections, searchQuery, txtBook]);

  const handleSelectSearchHit = useCallback(
    async (hit: BookSearchHit) => {
      // Capture origin strictly before FIRST search jump; subsequent jumps preserve first origin
      if (!returnFromSearchAnchor) {
        setReturnFromSearchAnchor({
          chapterIndex: activeIndex,
          chapterTitle: currentTitle,
          scrollTop: receiptScrollRef.current?.scrollTop ?? 0,
        });
      }
      await jumpToChapterByIndex(hit.chapterIndex);
    },
    [activeIndex, currentTitle, jumpToChapterByIndex, returnFromSearchAnchor],
  );

  const handleReturnFromSearch = useCallback(async () => {
    if (!returnFromSearchAnchor) return;
    const target = returnFromSearchAnchor;
    await jumpToChapterByIndex(target.chapterIndex, target.scrollTop);
    setReturnFromSearchAnchor(null);
  }, [jumpToChapterByIndex, returnFromSearchAnchor]);

  const jumpToEpubToc = useCallback(
    async (href: string, label?: string) => {
      setShowToc(false);
      setHudVisible(false);
      if (epubMode === 'paginated') {
        await foliateViewRef.current?.goTo(href);
        return;
      }

      const parsedBook = epubBookRef.current;
      if (!parsedBook) return;
      const resolved = parsedBook.resolveHref?.(href);
      const targetIdx = resolved?.index ?? 0;

      const existingNode = receiptScrollRef.current?.querySelector<HTMLElement>(
        `[data-section-index="${targetIdx}"]`,
      );
      if (existingNode) {
        existingNode.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setActiveIndex(targetIdx);
        if (label) setCurrentTitle(label);
        return;
      }

      const total = parsedBook.sections?.length ?? 0;
      const loaded: LoadedEpubSection[] = [];
      for (let idx = targetIdx; idx < Math.min(total, targetIdx + 2); idx += 1) {
        const rendered = await loadSingleEpubSection(parsedBook, idx);
        if (rendered) loaded.push(rendered);
      }
      setEpubSections(loaded);
      setActiveIndex(targetIdx);
      setCurrentTitle(label || loaded[0]?.title || book.title);
      if (receiptScrollRef.current) receiptScrollRef.current.scrollTop = 0;
      void bookStore.updateProgress(book.id, {
        chapterIndex: targetIdx,
        chapterTitle: label || loaded[0]?.title || book.title,
        fraction: total > 0 ? (targetIdx + 1) / total : 1,
      });
    },
    [book.id, book.title, bookStore, epubMode, loadSingleEpubSection],
  );

  const loadPreviousChapter = useCallback(async () => {
    if (book.format === 'txt' && txtBook && txtRange.start > 0) {
      setTxtRange((prev) => ({ start: Math.max(0, prev.start - 1), end: prev.end }));
      return;
    }
    if (book.format === 'epub' && epubBookRef.current && epubSections.length > 0) {
      const firstIdx = epubSections[0].index;
      if (firstIdx <= 0) return;
      const rendered = await loadSingleEpubSection(epubBookRef.current, firstIdx - 1);
      if (rendered) {
        setEpubSections((prev) => [rendered, ...prev]);
      }
    }
  }, [book.format, epubSections, loadSingleEpubSection, txtBook, txtRange.start]);

  const handleLaunchTheater = useCallback(() => {
    if (book.format === 'txt' && txtBook) {
      const excerpt = extractTxtCanonExcerpt(txtBook.text, txtBook.chapters, activeIndex, 1, 3400);
      onStartTheaterFromBook({
        bookId: book.id,
        bookTitle: book.title,
        author: book.author,
        chapterTitle: txtBook.chapters[activeIndex]?.title ?? '正文',
        chapterIndex: activeIndex,
        fraction,
        excerpt,
      });
      return;
    }

    let excerpt = '';
    if (epubMode === 'scrolled') {
      const collected: string[] = [];
      for (const sec of epubSections) {
        if (sec.index <= activeIndex) {
          const t = epubPlainTextMapRef.current.get(sec.index);
          if (t) collected.push(t);
        }
      }
      excerpt = collected.join('\n\n').slice(-3600).trim();
    } else {
      const contents = foliateViewRef.current?.renderer?.getContents?.() ?? [];
      for (const item of contents) {
        const text = item.doc?.body?.innerText?.trim();
        if (text) excerpt += `${text}\n\n`;
      }
      excerpt = excerpt.slice(-3600).trim();
    }

    if (!excerpt) {
      excerpt = `当前正在阅读《${book.title}》的「${currentTitle}」。`;
    }

    onStartTheaterFromBook({
      bookId: book.id,
      bookTitle: book.title,
      author: book.author,
      chapterTitle: currentTitle,
      chapterIndex: activeIndex,
      fraction,
      excerpt,
    });
  }, [
    activeIndex,
    book,
    currentTitle,
    epubMode,
    epubSections,
    fraction,
    onStartTheaterFromBook,
    txtBook,
  ]);

  const handleToggleHud = useCallback(() => {
    setHudVisible((v) => !v);
  }, []);

  const handlePlainTextReady = useCallback((idx: number, plain: string, detectedTitle?: string) => {
    epubPlainTextMapRef.current.set(idx, plain);
    if (detectedTitle && !tocTitleBySectionRef.current.has(idx)) {
      tocTitleBySectionRef.current.set(idx, detectedTitle);
    }
  }, []);

  const handleReceiptTap = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('a,button,input')) return;
    const sel = window.getSelection?.();
    if (sel && sel.toString().trim().length > 0) return;
    setHudVisible((v) => !v);
  }, []);

  const visibleTxtChapters = useMemo(() => {
    if (!txtBook) return [];
    const list: Array<{ index: number; title: string; paragraphs: string[] }> = [];
    for (let i = txtRange.start; i <= Math.min(txtRange.end, txtBook.chapters.length - 1); i += 1) {
      const ch = txtBook.chapters[i];
      const paragraphs = getChapterText(txtBook.text, ch)
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
      list.push({ index: ch.index, title: ch.title, paragraphs });
    }
    return list;
  }, [txtBook, txtRange]);

  const hasPrevious =
    (book.format === 'txt' && txtRange.start > 0) ||
    (book.format === 'epub' && epubMode === 'scrolled' && (epubSections[0]?.index ?? 0) > 0);

  return (
    <div className="ub-reader-root" data-testid="book-reader-view">
      {/* Solid Opaque Top Overlay HUD (hidden by default so zero pixels overlap book text) */}
      <div
        className={`ub-reader-hud-top ${hudVisible ? '' : 'is-hidden'}`}
        data-testid="reader-hud-top"
      >
        <div className="ub-row">
          <button type="button" className="ub-btn ub-btn-ghost" onClick={onBack}>
            ← 书架
          </button>
          <span
            style={{
              maxWidth: 185,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 14,
              fontWeight: 650,
            }}
          >
            {book.title}
          </span>
        </div>

        <div className="ub-row">
          {returnFromSearchAnchor && (
            <button
              type="button"
              className="ub-btn"
              data-testid="btn-return-from-search"
              onClick={() => void handleReturnFromSearch()}
            >
              回到搜索前
            </button>
          )}
          <button
            type="button"
            className="ub-btn ub-btn-primary ub-btn-pill"
            data-testid="btn-enter-theater-from-reader"
            onClick={handleLaunchTheater}
          >
            从此处入戏
          </button>
        </div>
      </div>

      {/* Main Unobstructed Reading Body */}
      <div className="ub-reader-body">
        {showToc && (
          <aside className="ub-toc-drawer" data-testid="reader-toc">
            <div className="ub-card-header" style={{ marginBottom: 8 }}>
              <div className="ub-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className={`ub-mini-btn ${tocPanelTab === 'toc' ? 'is-active' : ''}`}
                  data-testid="reader-tab-toc"
                  onClick={() => setTocPanelTab('toc')}
                >
                  目录
                </button>
                <button
                  type="button"
                  className={`ub-mini-btn ${tocPanelTab === 'bookmarks' ? 'is-active' : ''}`}
                  data-testid="reader-tab-bookmarks"
                  onClick={() => setTocPanelTab('bookmarks')}
                >
                  书签 ({bookmarks.length})
                </button>
                <button
                  type="button"
                  className={`ub-mini-btn ${tocPanelTab === 'search' ? 'is-active' : ''}`}
                  data-testid="reader-tab-search"
                  onClick={() => setTocPanelTab('search')}
                >
                  搜正文
                </button>
              </div>
              <button
                type="button"
                className="ub-btn ub-btn-ghost"
                onClick={() => setShowToc(false)}
              >
                收起
              </button>
            </div>

            {tocPanelTab === 'toc' && (
              <div className="ub-toc-list">
                {book.format === 'txt' && txtBook
                  ? txtBook.chapters.map((ch) => (
                      <button
                        key={ch.index}
                        type="button"
                        className={`ub-toc-item ${ch.index === activeIndex ? 'is-active' : ''}`}
                        onClick={() => jumpToTxtChapter(ch.index)}
                      >
                        {ch.title}
                      </button>
                    ))
                  : epubToc.map((item, i) => (
                      <button
                        key={`${item.href}-${i}`}
                        type="button"
                        className="ub-toc-item"
                        style={{ paddingLeft: 12 + item.depth * 14 }}
                        onClick={() => void jumpToEpubToc(item.href, item.label)}
                      >
                        {item.label}
                      </button>
                    ))}
              </div>
            )}

            {tocPanelTab === 'bookmarks' && (
              <div className="ub-toc-list" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="ub-btn ub-btn-primary"
                  data-testid="btn-add-bookmark"
                  onClick={() => void handleAddBookmarkHere()}
                >
                  + 在当前位置加书签
                </button>
                {bookmarkNotice && (
                  <p className="ub-muted" style={{ fontSize: 12 }} data-testid="bookmark-notice">
                    {bookmarkNotice}
                  </p>
                )}
                {bookmarks.length === 0 ? (
                  <p className="ub-muted" style={{ fontSize: 12 }}>
                    暂无书签，点击上方即可收藏当前文字锚点。
                  </p>
                ) : (
                  bookmarks.map((bm) => (
                    <div key={bm.id} className="ub-memory-card" data-testid="bookmark-item">
                      <button
                        type="button"
                        className="ub-toc-item"
                        style={{ padding: 0 }}
                        onClick={() => void jumpToChapterByIndex(bm.chapterIndex)}
                      >
                        <strong>{bm.chapterTitle}</strong>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          「{bm.quoteAnchor}」
                        </div>
                      </button>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="ub-mini-btn"
                          data-testid="btn-delete-bookmark"
                          onClick={async () => {
                            await bookmarkStore.deleteBookmark(bm.id);
                            await reloadBookmarks();
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {tocPanelTab === 'search' && (
              <div className="ub-toc-list" style={{ gap: 8 }}>
                <div className="ub-row">
                  <input
                    className="ub-input"
                    style={{ flex: 1 }}
                    data-testid="input-book-search"
                    placeholder="输入正文关键词（搜索不改阅读进度）"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSubmitInBookSearch();
                    }}
                  />
                  <button
                    type="button"
                    className="ub-btn ub-btn-primary"
                    data-testid="btn-submit-book-search"
                    onClick={handleSubmitInBookSearch}
                  >
                    搜索
                  </button>
                </div>
                {searchResult && (
                  <p className="ub-muted" style={{ fontSize: 12 }} data-testid="book-search-summary">
                    共找到 {searchResult.hits.length} 条命中
                    {searchResult.hasMore ? '（仅显示前 100 条）' : ''}
                  </p>
                )}
                {searchResult?.hits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    className="ub-memory-card"
                    style={{ textAlign: 'left', cursor: 'pointer' }}
                    data-testid="book-search-hit"
                    onClick={() => void handleSelectSearchHit(hit)}
                  >
                    <strong style={{ fontSize: 12 }}>{hit.chapterTitle}</strong>
                    <div className="ub-muted" style={{ fontSize: 11.5 }}>
                      {hit.before}
                      <mark style={{ background: 'var(--ub-accent-primary-soft)', color: 'var(--ub-accent-primary)' }}>
                        {hit.match}
                      </mark>
                      {hit.after}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        {error ? (
          <div style={{ padding: 24, color: 'var(--ub-danger)' }}>打开失败：{error}</div>
        ) : book.format === 'txt' || epubMode === 'scrolled' ? (
          <div
            ref={receiptScrollRef}
            className="ub-txt-reader-scroll"
            data-testid={book.format === 'txt' ? 'txt-reader-content' : 'epub-receipt-scroll'}
            onScroll={handleReceiptScroll}
            onClick={handleReceiptTap}
          >
            {loading ? (
              <p className="ub-muted" style={{ textAlign: 'center', paddingTop: 32 }}>
                正在展开书卷...
              </p>
            ) : (
              <article className="ub-txt-article ub-prose">
                {hasPrevious && (
                  <div style={{ textAlign: 'center', marginBottom: 16 }}>
                    <button
                      type="button"
                      className="ub-btn ub-btn-ghost"
                      onClick={() => void loadPreviousChapter()}
                    >
                      ↑ 载入上一章
                    </button>
                  </div>
                )}

                {book.format === 'txt'
                  ? visibleTxtChapters.map((ch) => (
                      <section
                        key={ch.index}
                        className="ub-receipt-chapter"
                        data-section-index={ch.index}
                      >
                        <h2 className="ub-receipt-chapter-title">{ch.title}</h2>
                        {ch.paragraphs.map((para, pIdx) => (
                          <p key={pIdx}>{para}</p>
                        ))}
                      </section>
                    ))
                  : epubSections.map((sec) => (
                      <EpubReceiptSectionFrame
                        key={sec.index}
                        section={sec}
                        themeCss={authorPreservingCss}
                        onTapContent={handleToggleHud}
                        onNavigateHref={(href) => void jumpToEpubToc(href)}
                        onPlainTextReady={handlePlainTextReady}
                      />
                    ))}

                <div
                  style={{
                    textAlign: 'center',
                    padding: '16px 0 32px',
                    color: 'var(--ub-text-muted)',
                    fontSize: 12.5,
                  }}
                >
                  {loadingMore
                    ? '正在无缝续接下一章…'
                    : (book.format === 'txt' &&
                        txtBook &&
                        txtRange.end >= txtBook.chapters.length - 1) ||
                      (book.format === 'epub' &&
                        (epubSections[epubSections.length - 1]?.index ?? -1) >=
                          epubSectionCount - 1)
                      ? '— 已至全书末尾 —'
                      : '继续向下滑动自动续接下一章'}
                </div>
              </article>
            )}
          </div>
        ) : (
          <div className="ub-epub-reader-wrap">
            <div
              ref={epubPaginatedHostRef}
              className="ub-epub-host"
              data-testid="epub-reader-host"
            />
          </div>
        )}
      </div>

      {/* Slim Non-Overlapping Dedicated Status Footer (lives outside scroll area, zero overlap!) */}
      <footer className="ub-reader-footer-bar" data-testid="reader-footer-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <button
            type="button"
            className="ub-reader-footer-btn"
            onClick={onBack}
            aria-label="返回书架"
          >
            ←
          </button>
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {currentTitle}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <span className="ub-mono ub-epub-pager">{Math.round(fraction * 100)}%</span>
          <button
            type="button"
            className="ub-reader-footer-btn"
            data-testid="btn-toggle-reader-hud"
            onClick={() => setHudVisible((v) => !v)}
          >
            {hudVisible ? '收起' : '菜单'}
          </button>
        </div>
      </footer>

      {/* Solid Opaque Bottom Control Sheet (shown only when user taps reading area or "菜单") */}
      <div
        className={`ub-reader-hud-bottom ${hudVisible ? '' : 'is-hidden'}`}
        data-testid="reader-hud-bottom"
      >
        <div className="ub-row" style={{ justifyContent: 'space-between' }}>
          <div className="ub-row">
            <button
              type="button"
              className="ub-btn"
              data-testid="btn-toggle-toc"
              onClick={() => setShowToc((v) => !v)}
            >
              目录
            </button>
            <button
              type="button"
              className="ub-btn"
              onClick={() =>
                updateOverrides({ readingFontSizePx: Math.max(14, tokens.readingFontSizePx - 1) })
              }
            >
              A-
            </button>
            <button
              type="button"
              className="ub-btn"
              onClick={() =>
                updateOverrides({ readingFontSizePx: Math.min(28, tokens.readingFontSizePx + 1) })
              }
            >
              A+
            </button>
          </div>

          <div className="ub-row">
            {book.format === 'epub' && epubMode === 'paginated' && (
              <>
                <button
                  type="button"
                  className="ub-mini-btn"
                  onClick={() => void foliateViewRef.current?.prev()}
                >
                  上页
                </button>
                <button
                  type="button"
                  className="ub-mini-btn"
                  onClick={() => void foliateViewRef.current?.next()}
                >
                  下页
                </button>
              </>
            )}
            {book.format === 'epub' && (
              <button
                type="button"
                className="ub-btn"
                data-testid="btn-toggle-epub-flow"
                onClick={() => setEpubMode((m) => (m === 'scrolled' ? 'paginated' : 'scrolled'))}
              >
                {epubMode === 'scrolled' ? '切翻页' : '切长卷'}
              </button>
            )}
            <button
              type="button"
              className="ub-btn ub-btn-ghost"
              data-testid="btn-close-reader-hud"
              onClick={() => setHudVisible(false)}
            >
              收起
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
