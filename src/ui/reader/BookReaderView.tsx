import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '@app/ThemeProvider.js';
import type { BookRecord, BookStore, CanonHandoff } from '@core/books/bookStore.js';
import {
  extractTxtCanonExcerpt,
  getChapterText,
  parseTxtBook,
  type ParsedTxtBook,
} from '@core/books/txtParser.js';
import type {
  FoliateBook,
  FoliateTocItem,
  FoliateViewElement,
} from 'foliate-js/view.js';

interface BookReaderViewProps {
  book: BookRecord;
  bookStore: BookStore;
  onBack: () => void;
  onStartTheaterFromBook: (handoff: CanonHandoff) => void;
}

interface LoadedEpubSection {
  index: number;
  title: string;
  html: string;
  plainText: string;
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

async function renderEpubSectionHtml(
  epubBook: FoliateBook,
  sectionIndex: number,
  blobUrlBucket: string[],
  fallbackTitle: string,
): Promise<LoadedEpubSection | null> {
  const section = epubBook.sections?.[sectionIndex];
  if (!section?.createDocument) return null;

  const doc = await section.createDocument();
  if (!doc?.body) return null;

  const clone = doc.body.cloneNode(true) as HTMLElement;

  // Strip executable tags & inline event handlers for safety
  clone.querySelectorAll('script, iframe, object, embed').forEach((el) => el.remove());
  clone.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith('on')) {
        el.removeAttribute(attr.name);
      }
    }
  });

  // Resolve embedded EPUB images into local blob URLs
  const imageEls = Array.from(clone.querySelectorAll('img, image'));
  await Promise.all(
    imageEls.map(async (el) => {
      const isSvgImage = el.tagName.toLowerCase() === 'image';
      const rawSrc = isSvgImage
        ? el.getAttribute('href') || el.getAttribute('xlink:href')
        : el.getAttribute('src');
      if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.startsWith('http')) return;
      try {
        const resolved = section.resolveHref ? section.resolveHref(rawSrc) : rawSrc;
        const blob = await epubBook.loadBlob?.(resolved);
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        blobUrlBucket.push(url);
        if (isSvgImage) {
          el.setAttribute('href', url);
          el.setAttribute('xlink:href', url);
        } else {
          el.setAttribute('src', url);
        }
      } catch {
        // Ignore broken optional image references
      }
    }),
  );

  const heading = clone.querySelector('h1, h2, h3')?.textContent?.trim();
  const plainText = (clone.textContent ?? '').replace(/\s+\n/g, '\n').trim();

  return {
    index: sectionIndex,
    title: heading || fallbackTitle,
    html: clone.innerHTML,
    plainText,
  };
}

export const BookReaderView: React.FC<BookReaderViewProps> = ({
  book,
  bookStore,
  onBack,
  onStartTheaterFromBook,
}) => {
  const { tokens, updateOverrides } = useTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showToc, setShowToc] = useState(false);

  // Shared reader header state
  const [currentTitle, setCurrentTitle] = useState(book.progress.chapterTitle || '正文');
  const [activeIndex, setActiveIndex] = useState(book.progress.chapterIndex || 0);
  const [fraction, setFraction] = useState(book.progress.fraction || 0);

  // TXT continuous receipt state (window of loaded chapter indices [start..end])
  const [txtBook, setTxtBook] = useState<ParsedTxtBook | null>(null);
  const [txtRange, setTxtRange] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const receiptScrollRef = useRef<HTMLDivElement | null>(null);

  // EPUB state: "scrolled" = continuous receipt scroll across all sections, "paginated" = foliate-js paged
  const [epubMode, setEpubMode] = useState<'scrolled' | 'paginated'>('scrolled');
  const [epubBytes, setEpubBytes] = useState<Uint8Array | null>(null);
  const epubBookRef = useRef<FoliateBook | null>(null);
  const blobUrlsRef = useRef<string[]>([]);
  const [epubSectionCount, setEpubSectionCount] = useState(0);
  const [epubSections, setEpubSections] = useState<LoadedEpubSection[]>([]);
  const loadingNextSecRef = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [epubToc, setEpubToc] = useState<Array<{ label: string; href: string; depth: number }>>([]);
  const tocTitleBySectionRef = useRef<Map<number, string>>(new Map());

  // EPUB paginated foliate-view refs
  const epubPaginatedHostRef = useRef<HTMLDivElement | null>(null);
  const foliateViewRef = useRef<FoliateViewElement | null>(null);

  const epubPaginatedCss = useMemo(
    () => `
      html, body {
        background: ${tokens.bgCanvas} !important;
        color: ${tokens.textPrimary} !important;
        font-family: ${tokens.fontReading} !important;
        font-size: ${tokens.readingFontSizePx}px !important;
        line-height: ${tokens.readingLineHeight} !important;
        user-select: none !important;
        -webkit-user-select: none !important;
        cursor: grab;
      }
      a { color: ${tokens.accentSecondary} !important; }
      p { margin-bottom: ${tokens.paragraphGapEm}em !important; }
    `,
    [tokens],
  );

  // Load initial book bytes (TXT or EPUB continuous receipt)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const bytes = await bookStore.readBookBytes(book);
        if (!bytes) {
          throw new Error('找不到本地书文件，可能已被移除。');
        }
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

        // EPUB: parse with foliate-js makeBook for continuous receipt scroll + metadata/TOC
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

        const startSec = Math.max(0, Math.min(book.progress.chapterIndex || 0, Math.max(0, totalSecs - 1)));
        const initialLoaded: LoadedEpubSection[] = [];
        // Load startSec + next section immediately so short cover pages flow right into chapter 1
        for (let idx = startSec; idx < Math.min(totalSecs, startSec + 2); idx += 1) {
          const rendered = await renderEpubSectionHtml(
            parsedBook,
            idx,
            blobUrlsRef.current,
            titleMap.get(idx) ?? `第 ${idx + 1} 节`,
          );
          if (rendered) initialLoaded.push(rendered);
        }

        if (!cancelled) {
          setEpubSections(initialLoaded);
          setActiveIndex(startSec);
          setCurrentTitle(
            initialLoaded[0]?.title || titleMap.get(startSec) || book.title,
          );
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
      for (const u of blobUrlsRef.current) URL.revokeObjectURL(u);
      blobUrlsRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Append next EPUB section seamlessly for continuous receipt scroll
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
      const rendered = await renderEpubSectionHtml(
        parsedBook,
        nextIdx,
        blobUrlsRef.current,
        tocTitleBySectionRef.current.get(nextIdx) ?? `第 ${nextIdx + 1} 节`,
      );
      if (rendered) {
        setEpubSections((prev) =>
          prev.some((s) => s.index === rendered.index) ? prev : [...prev, rendered],
        );
      }
    } finally {
      loadingNextSecRef.current = false;
      setLoadingMore(false);
    }
  }, [epubSections]);

  // Ensure enough content fills viewport so user can scroll seamlessly right away
  useEffect(() => {
    if (book.format !== 'epub' || epubMode !== 'scrolled' || loading) return;
    const el = receiptScrollRef.current;
    if (!el) return;
    const lastIdx = epubSections[epubSections.length - 1]?.index ?? -1;
    if (lastIdx + 1 < epubSectionCount && el.scrollHeight <= el.clientHeight + 400) {
      void appendNextEpubSection();
    }
  }, [appendNextEpubSection, book.format, epubMode, epubSectionCount, epubSections, loading]);

  // Handle continuous receipt scroll for BOTH TXT and EPUB
  const handleReceiptScroll = useCallback(() => {
    const el = receiptScrollRef.current;
    if (!el) return;

    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;

    // 1. Lazy-append next chapter seamlessly before reaching bottom (unbroken receipt!)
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

    // 2. Detect which chapter is currently at the top third of the viewport and persist progress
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

  // Mount foliate-js paginated view ONLY when EPUB is switched to paginated mode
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

  // Keyboard navigation in paginated mode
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

  // Jump to chapter from TOC
  const jumpToTxtChapter = useCallback(
    (idx: number) => {
      if (!txtBook) return;
      const clamped = Math.max(0, Math.min(idx, txtBook.chapters.length - 1));
      setShowToc(false);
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

  const jumpToEpubToc = useCallback(
    async (href: string, label: string) => {
      setShowToc(false);
      if (epubMode === 'paginated') {
        await foliateViewRef.current?.goTo(href);
        return;
      }

      const parsedBook = epubBookRef.current;
      if (!parsedBook) return;
      const resolved = parsedBook.resolveHref?.(href);
      const targetIdx = resolved?.index ?? 0;

      // If already mounted in current continuous receipt, scroll smoothly to it
      const existingNode = receiptScrollRef.current?.querySelector<HTMLElement>(
        `[data-section-index="${targetIdx}"]`,
      );
      if (existingNode) {
        existingNode.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setActiveIndex(targetIdx);
        setCurrentTitle(label);
        return;
      }

      // Otherwise rebuild receipt starting at targetIdx + next section
      const total = parsedBook.sections?.length ?? 0;
      const loaded: LoadedEpubSection[] = [];
      for (let idx = targetIdx; idx < Math.min(total, targetIdx + 2); idx += 1) {
        const rendered = await renderEpubSectionHtml(
          parsedBook,
          idx,
          blobUrlsRef.current,
          tocTitleBySectionRef.current.get(idx) ?? `第 ${idx + 1} 节`,
        );
        if (rendered) loaded.push(rendered);
      }
      setEpubSections(loaded);
      setActiveIndex(targetIdx);
      setCurrentTitle(label || loaded[0]?.title || book.title);
      if (receiptScrollRef.current) receiptScrollRef.current.scrollTop = 0;
      void bookStore.updateProgress(book.id, {
        chapterIndex: targetIdx,
        chapterTitle: label,
        fraction: total > 0 ? (targetIdx + 1) / total : 1,
      });
    },
    [book.id, book.title, bookStore, epubMode],
  );

  const loadPreviousChapter = useCallback(async () => {
    if (book.format === 'txt' && txtBook && txtRange.start > 0) {
      setTxtRange((prev) => ({ start: Math.max(0, prev.start - 1), end: prev.end }));
      return;
    }
    if (book.format === 'epub' && epubBookRef.current && epubSections.length > 0) {
      const firstIdx = epubSections[0].index;
      if (firstIdx <= 0) return;
      const prevIdx = firstIdx - 1;
      const rendered = await renderEpubSectionHtml(
        epubBookRef.current,
        prevIdx,
        blobUrlsRef.current,
        tocTitleBySectionRef.current.get(prevIdx) ?? `第 ${prevIdx + 1} 节`,
      );
      if (rendered) {
        setEpubSections((prev) => [rendered, ...prev]);
      }
    }
  }, [book.format, epubSections, txtBook, txtRange.start]);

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
      const upToCurrent = epubSections
        .filter((s) => s.index <= activeIndex)
        .map((s) => s.plainText)
        .join('\n\n');
      excerpt = upToCurrent.slice(-3600).trim();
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
      <div className="ub-reader-toolbar">
        <div className="ub-row">
          <button type="button" className="ub-btn ub-btn-ghost" onClick={onBack}>
            ← 书架
          </button>
          <button
            type="button"
            className="ub-btn"
            data-testid="btn-toggle-toc"
            onClick={() => setShowToc((v) => !v)}
          >
            目录
          </button>
          <span
            className="ub-muted"
            style={{
              maxWidth: 200,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {book.title} · {currentTitle}
          </span>
        </div>

        <div className="ub-row">
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            onClick={() =>
              updateOverrides({ readingFontSizePx: Math.max(14, tokens.readingFontSizePx - 1) })
            }
          >
            A-
          </button>
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            onClick={() =>
              updateOverrides({ readingFontSizePx: Math.min(28, tokens.readingFontSizePx + 1) })
            }
          >
            A+
          </button>
          {book.format === 'epub' && (
            <button
              type="button"
              className="ub-btn ub-btn-ghost"
              data-testid="btn-toggle-epub-flow"
              onClick={() => setEpubMode((m) => (m === 'scrolled' ? 'paginated' : 'scrolled'))}
            >
              {epubMode === 'scrolled' ? '连续长卷 → 切翻页' : '翻页模式 → 切长卷'}
            </button>
          )}
          <button
            type="button"
            className="ub-btn ub-btn-primary"
            data-testid="btn-enter-theater-from-reader"
            onClick={handleLaunchTheater}
          >
            从此处开启未完剧场
          </button>
        </div>
      </div>

      <div className="ub-reader-body">
        {showToc && (
          <aside className="ub-toc-drawer" data-testid="reader-toc">
            <div className="ub-card-header">
              <strong style={{ fontSize: 14 }}>目录</strong>
              <button
                type="button"
                className="ub-btn ub-btn-ghost"
                onClick={() => setShowToc(false)}
              >
                收起
              </button>
            </div>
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
          >
            {loading ? (
              <p className="ub-muted" style={{ textAlign: 'center', paddingTop: 32 }}>
                正在展开书卷...
              </p>
            ) : (
              <article className="ub-txt-article ub-prose">
                {hasPrevious && (
                  <div style={{ textAlign: 'center', marginBottom: 20 }}>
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
                      <section
                        key={sec.index}
                        className="ub-receipt-chapter ub-epub-rich"
                        data-section-index={sec.index}
                        dangerouslySetInnerHTML={{ __html: sec.html }}
                      />
                    ))}

                <div
                  style={{
                    textAlign: 'center',
                    padding: '18px 0 36px',
                    color: 'var(--ub-text-muted)',
                    fontSize: 13,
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
            <div className="ub-epub-pager">
              <button
                type="button"
                className="ub-btn"
                onClick={() => void foliateViewRef.current?.prev()}
              >
                上一页
              </button>
              <span className="ub-muted ub-mono">
                {Math.round(fraction * 100)}% · 拖拽 / 滚轮 / 左右点或方向键翻页
              </span>
              <button
                type="button"
                className="ub-btn"
                onClick={() => void foliateViewRef.current?.next()}
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
