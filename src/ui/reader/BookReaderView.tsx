import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from '@app/ThemeProvider.js';
import type { BookRecord, BookStore, CanonHandoff } from '@core/books/bookStore.js';
import {
  extractTxtCanonExcerpt,
  getChapterText,
  parseTxtBook,
  type ParsedTxtBook,
} from '@core/books/txtParser.js';
import type { FoliateTocItem, FoliateViewElement } from 'foliate-js/view.js';

interface BookReaderViewProps {
  book: BookRecord;
  bookStore: BookStore;
  onBack: () => void;
  onStartTheaterFromBook: (handoff: CanonHandoff) => void;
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

  // TXT state
  const [txtBook, setTxtBook] = useState<ParsedTxtBook | null>(null);
  const [chapterIndex, setChapterIndex] = useState(book.progress.chapterIndex || 0);
  const txtScrollRef = useRef<HTMLDivElement | null>(null);

  // EPUB state (foliate-js)
  const epubHostRef = useRef<HTMLDivElement | null>(null);
  const foliateViewRef = useRef<FoliateViewElement | null>(null);
  const [epubFlow, setEpubFlow] = useState<'scrolled' | 'paginated'>('scrolled');
  const epubFlowRef = useRef<'scrolled' | 'paginated'>('scrolled');
  const [epubToc, setEpubToc] = useState<Array<{ label: string; href: string; depth: number }>>([]);
  const [currentTitle, setCurrentTitle] = useState(book.progress.chapterTitle || '正文');
  const [fraction, setFraction] = useState(book.progress.fraction || 0);

  useEffect(() => {
    epubFlowRef.current = epubFlow;
  }, [epubFlow]);

  const epubCss = useMemo(
    () => `
      html, body {
        background: ${tokens.bgCanvas} !important;
        color: ${tokens.textPrimary} !important;
        font-family: ${tokens.fontReading} !important;
        font-size: ${tokens.readingFontSizePx}px !important;
        line-height: ${tokens.readingLineHeight} !important;
        ${epubFlow === 'paginated' ? 'user-select: none !important; -webkit-user-select: none !important; cursor: grab;' : ''}
      }
      a { color: ${tokens.accentSecondary} !important; }
      p { margin-bottom: ${tokens.paragraphGapEm}em !important; }
    `,
    [epubFlow, tokens],
  );

  // Keyboard navigation for EPUB (ArrowLeft / ArrowRight / PageUp / PageDown)
  useEffect(() => {
    if (book.format !== 'epub') return;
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
  }, [book.format]);

  // Attach mouse drag, wheel, and tap-zone navigation inside each foliate-js chapter iframe
  const bindEpubDocGestures = useCallback((doc: Document, view: FoliateViewElement) => {
    if ((doc as unknown as Record<string, boolean>).__unboundGesturesBound) return;
    (doc as unknown as Record<string, boolean>).__unboundGesturesBound = true;

    let pointerStartX = 0;
    let pointerStartY = 0;
    let pointerDownAt = 0;
    let pointerActive = false;
    let lastWheelNavAt = 0;

    // 1. Desktop mouse drag & touch horizontal swipe in paginated mode
    doc.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      pointerActive = true;
      pointerStartX = e.screenX;
      pointerStartY = e.screenY;
      pointerDownAt = Date.now();
    });

    const finishPointer = (e: PointerEvent) => {
      if (!pointerActive) return;
      pointerActive = false;
      if (epubFlowRef.current !== 'paginated') return;

      const dx = e.screenX - pointerStartX;
      const dy = e.screenY - pointerStartY;
      const elapsed = Date.now() - pointerDownAt;

      // Drag / swipe turn page (mouse drag or touch swipe)
      if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        doc.getSelection?.()?.removeAllRanges();
        if (dx < 0) void view.next();
        else void view.prev();
        return;
      }

      const sel = doc.getSelection?.();
      if (sel && sel.toString().trim().length > 0) return;

      // Quick tap on left/right 24% edge turns page (ignoring links)
      const targetEl = e.target as HTMLElement | null;
      if (elapsed < 320 && Math.abs(dx) < 10 && Math.abs(dy) < 10 && !targetEl?.closest('a,button')) {
        const hostRect = epubHostRef.current?.getBoundingClientRect();
        const relX = hostRect ? e.clientX - hostRect.left : e.clientX;
        const width = hostRect?.width || window.innerWidth;
        if (relX >= width * 0.74) {
          void view.next();
        } else if (relX <= width * 0.26) {
          void view.prev();
        }
      }
    };

    doc.addEventListener('pointerup', finishPointer);
    window.addEventListener('pointerup', finishPointer);

    // 2. Mouse wheel navigation:
    //    - In paginated mode: turn page
    //    - In scrolled mode: forward wheel delta directly into foliate-js view.next(dist)/prev(dist)
    //      so mouse wheel works reliably inside foliate-js closed Shadow DOM + iframe and crosses chapters cleanly!
    doc.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        const now = Date.now();
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (Math.abs(delta) < 4) return;

        e.preventDefault();
        if (epubFlowRef.current === 'paginated') {
          if (now - lastWheelNavAt < 220) return;
          lastWheelNavAt = now;
          if (delta > 0) void view.next();
          else void view.prev();
          return;
        }

        // Scrolled mode: smooth pixel-step scrolling via foliate-js native scroll API
        if (now - lastWheelNavAt < 90) return;
        lastWheelNavAt = now;
        const step = Math.max(120, Math.min(520, Math.round(Math.abs(delta))));
        if (delta > 0) void view.next(step);
        else void view.prev(step);
      },
      { passive: false },
    );

    // 3. Forward Arrow/PageUp/PageDown keys when focus is inside iframe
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

  // Load TXT or EPUB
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
          const safeIdx = Math.max(
            0,
            Math.min(book.progress.chapterIndex, parsed.chapters.length - 1),
          );
          setChapterIndex(safeIdx);
          setCurrentTitle(parsed.chapters[safeIdx]?.title ?? '正文');
          setFraction(parsed.chapters.length > 0 ? (safeIdx + 1) / parsed.chapters.length : 1);
          setLoading(false);
          return;
        }

        // EPUB via foliate-js
        await import('foliate-js/view.js');
        if (cancelled || !epubHostRef.current) return;

        epubHostRef.current.innerHTML = '';
        const view = document.createElement('foliate-view') as FoliateViewElement;
        view.style.position = 'absolute';
        view.style.inset = '0';
        view.style.width = '100%';
        view.style.height = '100%';
        view.style.display = 'block';
        epubHostRef.current.appendChild(view);
        foliateViewRef.current = view;

        const file = new File([new Uint8Array(bytes)], book.fileName, {
          type: 'application/epub+zip',
        });
        await view.open(file);
        if (cancelled) {
          view.close();
          return;
        }

        const tocList = flattenToc(view.book?.toc);
        setEpubToc(tocList);

        const metaTitle = extractEpubMetaString(view.book?.metadata?.title);
        const rawAuthor = view.book?.metadata?.author;
        const metaAuthor = Array.isArray(rawAuthor)
          ? rawAuthor
              .map((a) => (typeof a === 'string' ? a : a?.name ?? ''))
              .filter(Boolean)
              .join(' / ')
          : extractEpubMetaString(rawAuthor);
        const sectionCount = view.book?.sections?.length ?? tocList.length;

        if (metaTitle || metaAuthor || sectionCount > 0) {
          void bookStore.updateMetadata(book.id, {
            ...(metaTitle ? { title: metaTitle } : {}),
            ...(metaAuthor ? { author: metaAuthor } : {}),
            ...(sectionCount > 0 ? { chapterCount: sectionCount } : {}),
          });
        }

        view.renderer?.setAttribute('flow', epubFlowRef.current);
        view.renderer?.setStyles?.(epubCss);

        view.addEventListener('load', (ev) => {
          const detail = (ev as CustomEvent).detail as { doc?: Document };
          if (detail?.doc) {
            bindEpubDocGestures(detail.doc, view);
          }
        });

        view.addEventListener('relocate', (ev) => {
          const detail = (ev as CustomEvent).detail as {
            cfi?: string;
            fraction?: number;
            index?: number;
            tocItem?: { label?: string };
          };
          const nextFrac = typeof detail.fraction === 'number' ? detail.fraction : 0;
          const nextLabel = detail.tocItem?.label || book.title;
          setFraction(nextFrac);
          setCurrentTitle(nextLabel);
          void bookStore.updateProgress(book.id, {
            cfi: detail.cfi,
            fraction: nextFrac,
            chapterIndex: detail.index ?? 0,
            chapterTitle: nextLabel,
          });
        });

        await view.init({
          lastLocation: book.progress.cfi,
          showTextStart: !book.progress.cfi,
        });
        // Bind gestures for already-loaded initial contents too
        for (const item of view.renderer?.getContents?.() ?? []) {
          if (item.doc) bindEpubDocGestures(item.doc, view);
        }
        setLoading(false);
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Live sync EPUB theme & flow changes
  useEffect(() => {
    const view = foliateViewRef.current;
    if (!view?.renderer) return;
    view.renderer.setAttribute('flow', epubFlow);
    view.renderer.setStyles?.(epubCss);
  }, [epubCss, epubFlow]);

  // Persist TXT chapter change & restore scroll top
  const selectTxtChapter = useCallback(
    (nextIdx: number) => {
      if (!txtBook) return;
      const clamped = Math.max(0, Math.min(nextIdx, txtBook.chapters.length - 1));
      setChapterIndex(clamped);
      const ch = txtBook.chapters[clamped];
      setCurrentTitle(ch?.title ?? '正文');
      const nextFrac = txtBook.chapters.length > 0 ? (clamped + 1) / txtBook.chapters.length : 1;
      setFraction(nextFrac);
      setShowToc(false);
      if (txtScrollRef.current) {
        txtScrollRef.current.scrollTop = 0;
      }
      void bookStore.updateProgress(book.id, {
        chapterIndex: clamped,
        chapterTitle: ch?.title ?? '正文',
        scrollRatio: 0,
        fraction: nextFrac,
      });
    },
    [book.id, bookStore, txtBook],
  );

  const handleTxtScroll = useCallback(() => {
    const el = txtScrollRef.current;
    if (!el || !txtBook) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const ratio = Math.max(0, Math.min(1, el.scrollTop / maxScroll));
    const ch = txtBook.chapters[chapterIndex];
    void bookStore.updateProgress(book.id, {
      chapterIndex,
      chapterTitle: ch?.title ?? '正文',
      scrollRatio: ratio,
      fraction:
        txtBook.chapters.length > 0 ? (chapterIndex + ratio) / txtBook.chapters.length : ratio,
    });
  }, [book.id, bookStore, chapterIndex, txtBook]);

  const handleLaunchTheater = useCallback(() => {
    if (book.format === 'txt' && txtBook) {
      const el = txtScrollRef.current;
      const maxScroll = el ? Math.max(1, el.scrollHeight - el.clientHeight) : 1;
      const scrollRatio = el
        ? Math.max(0.15, Math.min(1, (el.scrollTop + el.clientHeight) / (el.scrollHeight || 1)))
        : 1;
      const excerpt = extractTxtCanonExcerpt(
        txtBook.text,
        txtBook.chapters,
        chapterIndex,
        Math.max(scrollRatio, el ? el.scrollTop / maxScroll : 1),
        3400,
      );
      onStartTheaterFromBook({
        bookId: book.id,
        bookTitle: book.title,
        author: book.author,
        chapterTitle: txtBook.chapters[chapterIndex]?.title ?? '正文',
        chapterIndex,
        fraction,
        excerpt,
      });
      return;
    }

    // EPUB: collect text from currently loaded foliate-js document(s)
    let excerpt = '';
    const view = foliateViewRef.current;
    const contents = view?.renderer?.getContents?.() ?? [];
    for (const item of contents) {
      const text = item.doc?.body?.innerText?.trim();
      if (text) excerpt += `${text}\n\n`;
    }
    if (!excerpt.trim()) {
      excerpt = `当前正在阅读《${book.title}》的「${currentTitle}」。`;
    } else if (excerpt.length > 3600) {
      excerpt = excerpt.slice(-3600);
    }

    onStartTheaterFromBook({
      bookId: book.id,
      bookTitle: book.title,
      author: book.author,
      chapterTitle: currentTitle,
      chapterIndex: view?.lastLocation?.index ?? 0,
      fraction,
      excerpt: excerpt.trim(),
    });
  }, [book, chapterIndex, currentTitle, fraction, onStartTheaterFromBook, txtBook]);

  const activeChapterParagraphs = useMemo(() => {
    if (!txtBook) return [];
    const ch = txtBook.chapters[chapterIndex];
    if (!ch) return [];
    return getChapterText(txtBook.text, ch)
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
  }, [chapterIndex, txtBook]);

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
              maxWidth: 220,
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
              onClick={() => setEpubFlow((f) => (f === 'scrolled' ? 'paginated' : 'scrolled'))}
            >
              {epubFlow === 'scrolled' ? '滚动中 → 切翻页' : '翻页中 → 切滚动'}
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
                      className={`ub-toc-item ${ch.index === chapterIndex ? 'is-active' : ''}`}
                      onClick={() => selectTxtChapter(ch.index)}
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
                      onClick={() => {
                        void foliateViewRef.current?.goTo(item.href);
                        setShowToc(false);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
            </div>
          </aside>
        )}

        {error ? (
          <div style={{ padding: 24, color: 'var(--ub-danger)' }}>打开失败：{error}</div>
        ) : book.format === 'txt' ? (
          <div
            ref={txtScrollRef}
            className="ub-txt-reader-scroll"
            data-testid="txt-reader-content"
            onScroll={handleTxtScroll}
          >
            {loading ? (
              <p className="ub-muted">正在解析本地文本...</p>
            ) : (
              <article className="ub-txt-article ub-prose">
                {activeChapterParagraphs.map((para, idx) => (
                  <p key={idx}>{para}</p>
                ))}
                <div className="ub-row" style={{ marginTop: 28, justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="ub-btn"
                    disabled={chapterIndex <= 0}
                    onClick={() => selectTxtChapter(chapterIndex - 1)}
                  >
                    上一章
                  </button>
                  <span className="ub-muted ub-mono">
                    {chapterIndex + 1} / {txtBook?.chapters.length ?? 1}
                  </span>
                  <button
                    type="button"
                    className="ub-btn ub-btn-primary"
                    disabled={!txtBook || chapterIndex >= txtBook.chapters.length - 1}
                    onClick={() => selectTxtChapter(chapterIndex + 1)}
                  >
                    下一章
                  </button>
                </div>
              </article>
            )}
          </div>
        ) : (
          <div className="ub-epub-reader-wrap">
            {loading && <div className="ub-epub-loading">正在以 foliate-js 载入 EPUB...</div>}
            <div ref={epubHostRef} className="ub-epub-host" data-testid="epub-reader-host" />
            <div className="ub-epub-pager">
              <button
                type="button"
                className="ub-btn"
                onClick={() => void foliateViewRef.current?.prev()}
              >
                {epubFlow === 'scrolled' ? '上一节' : '上一页'}
              </button>
              <span className="ub-muted ub-mono">
                {Math.round(fraction * 100)}% ·{' '}
                {epubFlow === 'scrolled' ? '滚轮/上下滑阅读' : '拖拽/滚轮/左右点或方向键翻页'}
              </span>
              <button
                type="button"
                className="ub-btn"
                onClick={() => void foliateViewRef.current?.next()}
              >
                {epubFlow === 'scrolled' ? '下一节' : '下一页'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
