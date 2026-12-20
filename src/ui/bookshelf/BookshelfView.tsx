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
      setNotice(`已成功导入 ${importedCount} 本本地书籍`);
    } catch (err) {
      setNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="ub-container">
      <section className="ub-card" style={{ padding: 22 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 14 }}>
          <UnboundMark size={52} />
          <div>
            <div className="ub-badge ub-badge-accent" style={{ marginBottom: 6 }}>
              纯离线本地书库 · M1 闭环已就绪
            </div>
            <h2 style={{ margin: 0, fontSize: 20, letterSpacing: '0.03em' }}>
              每本原著，在你手里都未完待续
            </h2>
          </div>
        </div>

        <p className="ub-muted" style={{ marginBottom: 16 }}>
          导入本地 TXT / EPUB 随手阅读；读到任意章节，一键把已读水位带进「未完剧场」，也可以直接用酒馆角色卡与世界书自由开局。
        </p>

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
            className="ub-btn ub-btn-primary"
            disabled={importing}
            data-testid="btn-import-book"
            onClick={() => fileInputRef.current?.click()}
          >
            {importing ? '正在导入...' : '+ 导入本地 TXT / EPUB'}
          </button>
          <button type="button" className="ub-btn" onClick={onOpenTheater}>
            进入未完剧场
          </button>
          <button type="button" className="ub-btn ub-btn-ghost" onClick={onOpenTavern}>
            酒馆工坊（预设 / 角色卡 / 世界书）
          </button>
        </div>

        {notice && (
          <p className="ub-muted" style={{ marginTop: 10, color: 'var(--ub-accent-secondary)' }}>
            {notice}
          </p>
        )}
      </section>

      <section className="ub-card">
        <div className="ub-card-header">
          <h3 className="ub-card-title">本地书架</h3>
          <span className="ub-badge" data-testid="bookshelf-count">
            {books.length} 本
          </span>
        </div>

        {books.length === 0 ? (
          <p className="ub-muted">
            书架还空着。点击上方「导入本地 TXT / EPUB」即可把原著存入本机私有存储（支持 UTF-8 / GB18030 自动断章与 foliate-js EPUB 排版）。
          </p>
        ) : (
          <div className="ub-book-grid">
            {books.map((book) => (
              <article key={book.id} className="ub-book-card" data-testid="book-card">
                <div className="ub-card-header" style={{ marginBottom: 6 }}>
                  <strong style={{ fontSize: 15 }}>{book.title}</strong>
                  <span className="ub-badge">{book.format.toUpperCase()}</span>
                </div>
                <p className="ub-muted" style={{ fontSize: 12.5, marginBottom: 8 }}>
                  {book.author} · {book.chapterCount} 章 · {formatBytes(book.fileSize)}
                  {book.encoding ? ` · ${book.encoding}` : ''}
                </p>
                <p className="ub-muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
                  进度：{book.progress.chapterTitle}（{Math.round((book.progress.fraction || 0) * 100)}%）
                </p>
                <div className="ub-row">
                  <button
                    type="button"
                    className="ub-btn ub-btn-primary"
                    data-testid="btn-open-book"
                    onClick={() => onOpenBook(book)}
                  >
                    阅读并可随时入戏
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
          </div>
        )}
      </section>
    </div>
  );
};
