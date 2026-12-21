import React, { useRef, useState } from 'react';
import type { BookRecord, BookStore } from '@core/books/bookStore.js';
import { UnboundMark } from '@ui/components/UnboundMark.js';

interface BookshelfViewProps {
  books: BookRecord[];
  bookStore: BookStore;
  onBooksChanged: () => Promise<void>;
  onOpenBook: (book: BookRecord) => void;
  onOpenTheater: () => void;
  onOpenTavern: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function firstTitleGlyph(title: string): string {
  const clean = title.replace(/^[《「『【(\s]+/, '').trim();
  return clean.charAt(0) || '书';
}

export const BookshelfView: React.FC<BookshelfViewProps> = ({
  books,
  bookStore,
  onBooksChanged,
  onOpenBook,
  onOpenTheater,
  onOpenTavern,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleImportFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImporting(true);
    setNotice(null);
    let importedCount = 0;
    try {
      for (const file of Array.from(fileList)) {
        const buf = new Uint8Array(await file.arrayBuffer());
        await bookStore.importBookFile(file.name, buf);
        importedCount += 1;
      }
      await onBooksChanged();
      setNotice(`已收入 ${importedCount} 本本地藏书`);
    } catch (err) {
      setNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="ub-container">
      {/* Quiet Soft Editorial Header */}
      <header className="ub-editorial-hero">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <UnboundMark size={46} />
          <div>
            <h2 className="ub-editorial-heading">书架</h2>
            <p className="ub-muted" style={{ fontSize: 12.5 }}>
              每本原著，在你手里都未完待续 ·{' '}
              <span data-testid="bookshelf-count">{books.length} 本</span>
            </p>
          </div>
        </div>

        <div className="ub-row">
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.epub"
            multiple
            style={{ display: 'none' }}
            data-testid="input-import-book"
            onChange={(e) => void handleImportFiles(e.target.files)}
          />
          <button
            type="button"
            className="ub-btn ub-btn-primary ub-btn-pill"
            disabled={importing}
            data-testid="btn-import-book"
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? '导入中…' : '+ 导入书籍'}
          </button>
          <button type="button" className="ub-btn ub-btn-ghost" onClick={onOpenTheater}>
            直接进剧场
          </button>
        </div>
      </header>

      {notice && (
        <div className="ub-card" style={{ padding: '10px 14px' }}>
          <p className="ub-muted" style={{ color: 'var(--ub-accent-secondary)' }}>
            {notice}
          </p>
        </div>
      )}

      {books.length === 0 ? (
        <section className="ub-card" style={{ padding: 26, textAlign: 'center' }}>
          <p className="ub-prose" style={{ marginBottom: 10 }}>
            书架还空着，先放进一本想读的 TXT 或 EPUB 吧。
          </p>
          <p className="ub-muted" style={{ marginBottom: 18 }}>
            普通阅读纯离线独立可用，无需配置模型；也可以直接前往「工坊」导入酒馆角色卡开局。
          </p>
          <div className="ub-row" style={{ justifyContent: 'center' }}>
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              onClick={() => fileInputRef.current?.click()}
            >
              导入本地 TXT / EPUB
            </button>
            <button type="button" className="ub-btn" onClick={onOpenTavern}>
              前往酒馆工坊
            </button>
          </div>
        </section>
      ) : (
        <section className="ub-book-list" aria-label="藏书列表">
          {books.map((book) => (
            <article key={book.id} className="ub-book-row" data-testid="book-card">
              <div className="ub-book-spine" aria-hidden="true">
                <span>{firstTitleGlyph(book.title)}</span>
                <span className="ub-book-spine-tag">{book.format.toUpperCase()}</span>
              </div>

              <div className="ub-book-info">
                <h3 className="ub-book-title">{book.title}</h3>
                <p className="ub-book-meta">
                  {book.author} · {book.chapterCount} 章 · {formatBytes(book.fileSize)}
                </p>
                <p className="ub-book-meta" style={{ marginTop: 3 }}>
                  已读：{book.progress.chapterTitle}（{Math.round((book.progress.fraction || 0) * 100)}%）
                </p>
              </div>

              <div className="ub-row">
                <button
                  type="button"
                  className="ub-btn ub-btn-primary"
                  data-testid="btn-open-book"
                  onClick={() => onOpenBook(book)}
                >
                  阅读
                </button>
                <button
                  type="button"
                  className="ub-btn ub-btn-ghost"
                  onClick={async () => {
                    await bookStore.deleteBook(book.id);
                    await onBooksChanged();
                  }}
                >
                  移除
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
