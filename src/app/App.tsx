import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getRuntimePorts } from '@adapters/runtime.js';
import { ModelProfileStore, type ModelProfile } from '@core/ai/modelProfiles.js';
import { BookStore, type BookRecord, type CanonHandoff } from '@core/books/bookStore.js';
import { BookBookmarkStore } from '@core/books/readerSearchBookmarks.js';
import type { AppRuntimePorts } from '@core/ports/index.js';
import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import { expandTavernMacros } from '@core/tavern/macros.js';
import { DEFAULT_UNBOUND_PRESET, type TavernPreset } from '@core/tavern/preset.js';
import type { QuickReplySet } from '@core/tavern/quickReply.js';
import type { TavernRegexScript } from '@core/tavern/regexPipeline.js';
import type { TavernWorldBook } from '@core/tavern/worldBook.js';
import { TavernWorkspaceStore, type TheaterSession } from '@core/theater/sessionStore.js';
import { CinemaGalleryStore } from '@core/theater/cinemaDirector.js';
import { BookshelfView } from '@ui/bookshelf/BookshelfView.js';
import { UnboundMark } from '@ui/components/UnboundMark.js';
import { BookReaderView } from '@ui/reader/BookReaderView.js';
import { SettingsView } from '@ui/settings/SettingsView.js';
import { TavernHubView } from '@ui/tavern/TavernHubView.js';
import { TheaterView } from '@ui/theater/TheaterView.js';
import { ThemeProvider, useTheme } from './ThemeProvider.js';

type TabId = 'bookshelf' | 'theater' | 'tavern' | 'settings';

const AppShell: React.FC<{ runtime: AppRuntimePorts }> = ({ runtime }) => {
  const [tab, setTab] = useState<TabId>('bookshelf');
  const [readingBook, setReadingBook] = useState<BookRecord | null>(null);
  const { presetId, setPresetId, tokens } = useTheme();

  const bookStore = useMemo(
    () => new BookStore(runtime.storage, runtime.files),
    [runtime.files, runtime.storage],
  );
  const bookmarkStore = useMemo(
    () => new BookBookmarkStore(runtime.storage),
    [runtime.storage],
  );
  const workspace = useMemo(
    () => new TavernWorkspaceStore(runtime.storage),
    [runtime.storage],
  );
  const profileStore = useMemo(
    () => new ModelProfileStore(runtime.storage, runtime.vault),
    [runtime.storage, runtime.vault],
  );
  const cinemaStore = useMemo(
    () => new CinemaGalleryStore(runtime.storage, runtime.files),
    [runtime.files, runtime.storage],
  );

  const [books, setBooks] = useState<BookRecord[]>([]);
  const [sessions, setSessions] = useState<TheaterSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [presets, setPresets] = useState<TavernPreset[]>([DEFAULT_UNBOUND_PRESET]);
  const [cards, setCards] = useState<TavernCharacterCard[]>([]);
  const [worldBooks, setWorldBooks] = useState<TavernWorldBook[]>([]);
  const [regexScripts, setRegexScripts] = useState<TavernRegexScript[]>([]);
  const [quickReplySets, setQuickReplySets] = useState<QuickReplySet[]>([]);
  const [globalVars, setGlobalVars] = useState<Record<string, string>>({});
  const [profiles, setProfiles] = useState<ModelProfile[]>([]);

  const reloadBooks = useCallback(async () => {
    setBooks(await bookStore.listBooks());
  }, [bookStore]);

  const reloadProfiles = useCallback(async () => {
    setProfiles(await profileStore.listProfiles());
  }, [profileStore]);

  const reloadWorkspace = useCallback(async () => {
    const [sList, pList, cList, wbList, rxList, qrList, gVars] = await Promise.all([
      workspace.listSessions(),
      workspace.listPresets(),
      workspace.listCharacterCards(),
      workspace.listWorldBooks(),
      workspace.listRegexScripts(),
      workspace.listQuickReplySets(),
      workspace.getGlobalVars(),
    ]);
    setSessions(sList);
    setPresets(pList);
    setCards(cList);
    setWorldBooks(wbList);
    setRegexScripts(rxList);
    setQuickReplySets(qrList);
    setGlobalVars(gVars);
    setActiveSessionId((prev) =>
      prev && sList.some((s) => s.id === prev) ? prev : (sList[0]?.id ?? null),
    );
  }, [workspace]);

  useEffect(() => {
    void Promise.all([reloadBooks(), reloadWorkspace(), reloadProfiles()]);
  }, [reloadBooks, reloadProfiles, reloadWorkspace]);

  const handleSaveSession = useCallback(
    async (session: TheaterSession) => {
      const saved = await workspace.saveSession(session);
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.id === saved.id);
        if (idx === -1) return [saved, ...prev];
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      });
    },
    [workspace],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await workspace.deleteSession(id);
      await reloadWorkspace();
    },
    [reloadWorkspace, workspace],
  );

  const handleCreateFreeSession = useCallback(async (): Promise<TheaterSession> => {
    const now = Date.now();
    const session: TheaterSession = {
      id: `session_${now}_${Math.random().toString(36).slice(2, 6)}`,
      title: `未完剧场 · ${new Date(now).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
      userName: '你',
      characterName: '叙事者',
      persona: '',
      presetId: presets[0]?.id ?? DEFAULT_UNBOUND_PRESET.id,
      characterCardId: null,
      enabledWorldBookIds: worldBooks.filter((w) => w.enabled).map((w) => w.id),
      canon: null,
      messages: [],
      localVars: {},
      createdAt: now,
      updatedAt: now,
    };
    await handleSaveSession(session);
    setActiveSessionId(session.id);
    return session;
  }, [handleSaveSession, presets, worldBooks]);

  const handleStartTheaterFromBook = useCallback(
    async (handoff: CanonHandoff) => {
      const now = Date.now();
      const openingText = [
        `【原著切入 · 《${handoff.bookTitle}》 · ${handoff.chapterTitle}】`,
        handoff.excerpt.length > 420 ? `……${handoff.excerpt.slice(-420)}` : handoff.excerpt,
        '命运的书页在此停顿。你可以直接写下接下来的行动、插话或改写这一刻。',
      ].join('\n\n');

      const session: TheaterSession = {
        id: `session_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: `《${handoff.bookTitle}》· ${handoff.chapterTitle}`,
        userName: '你',
        characterName: `《${handoff.bookTitle}》叙事者`,
        persona: '',
        presetId: presets[0]?.id ?? DEFAULT_UNBOUND_PRESET.id,
        characterCardId: null,
        enabledWorldBookIds: worldBooks.filter((w) => w.enabled).map((w) => w.id),
        canon: handoff,
        messages: [
          {
            id: `msg_${now}_opening`,
            role: 'assistant',
            name: `《${handoff.bookTitle}》`,
            content: openingText,
            swipes: [openingText],
            swipeIndex: 0,
            createdAt: now,
          },
        ],
        localVars: {},
        createdAt: now,
        updatedAt: now,
      };
      await handleSaveSession(session);
      setActiveSessionId(session.id);
      setReadingBook(null);
      setTab('theater');
    },
    [handleSaveSession, presets, worldBooks],
  );

  const handleStartSessionWithCard = useCallback(
    async (card: TavernCharacterCard, greetingIndex: number) => {
      const now = Date.now();
      const allGreetings = [card.firstMes, ...card.alternateGreetings].filter((g) => g.trim());
      const rawGreeting = allGreetings[greetingIndex] ?? allGreetings[0] ?? '';
      const expandedGreeting = expandTavernMacros(rawGreeting, {
        charName: card.name,
        userName: '你',
        scenario: card.scenario,
        localVars: {},
        globalVars: { ...globalVars },
      });

      const session: TheaterSession = {
        id: `session_${now}_${Math.random().toString(36).slice(2, 6)}`,
        title: `${card.name} · 剧场`,
        userName: '你',
        characterName: card.name,
        persona: '',
        presetId: presets[0]?.id ?? DEFAULT_UNBOUND_PRESET.id,
        characterCardId: card.id,
        enabledWorldBookIds: worldBooks.filter((w) => w.enabled).map((w) => w.id),
        canon: null,
        messages: expandedGreeting
          ? [
              {
                id: `msg_${now}_greeting`,
                role: 'assistant',
                name: card.name,
                content: expandedGreeting,
                swipes: allGreetings.length > 0 ? allGreetings : [expandedGreeting],
                swipeIndex: Math.min(greetingIndex, Math.max(0, allGreetings.length - 1)),
                createdAt: now,
              },
            ]
          : [],
        localVars: {},
        createdAt: now,
        updatedAt: now,
      };

      await handleSaveSession(session);
      setActiveSessionId(session.id);
      setTab('theater');
    },
    [globalVars, handleSaveSession, presets, worldBooks],
  );

  if (readingBook) {
    return (
      <div className="ub-reader-shell">
        <BookReaderView
          book={readingBook}
          bookStore={bookStore}
          bookmarkStore={bookmarkStore}
          onBack={() => {
            setReadingBook(null);
            void reloadBooks();
          }}
          onStartTheaterFromBook={(handoff) => void handleStartTheaterFromBook(handoff)}
        />
      </div>
    );
  }

  return (
    <div className="ub-shell">
      <header className="ub-topbar">
        <div className="ub-brand">
          <UnboundMark size={30} />
          <h1 className="ub-brand-title">
            未完 <span className="ub-brand-en">Unbound</span>
          </h1>
        </div>
        <div className="ub-row">
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            data-testid="btn-quick-theme-toggle"
            onClick={() => setPresetId(presetId === 'paper' ? 'ink-night' : 'paper')}
          >
            {tokens.name}
          </button>
        </div>
      </header>

      <main className={tab === 'theater' ? 'ub-main-theater' : 'ub-main'}>
        {tab === 'bookshelf' && (
          <BookshelfView
            books={books}
            bookStore={bookStore}
            onBooksChanged={reloadBooks}
            onOpenBook={(book) => setReadingBook(book)}
            onOpenTheater={() => setTab('theater')}
            onOpenTavern={() => setTab('tavern')}
          />
        )}
        {tab === 'theater' && (
          <TheaterView
            runtime={runtime}
            bookStore={bookStore}
            books={books}
            cinemaStore={cinemaStore}
            workspace={workspace}
            profileStore={profileStore}
            sessions={sessions}
            activeSessionId={activeSessionId}
            presets={presets}
            cards={cards}
            worldBooks={worldBooks}
            regexScripts={regexScripts}
            quickReplySets={quickReplySets}
            globalVars={globalVars}
            profiles={profiles}
            onSelectSession={setActiveSessionId}
            onSaveSession={handleSaveSession}
            onDeleteSession={handleDeleteSession}
            onCreateFreeSession={handleCreateFreeSession}
            onSaveGlobalVars={async (vars) => {
              await workspace.saveGlobalVars(vars);
              setGlobalVars(vars);
            }}
            onGoSettings={() => setTab('settings')}
          />
        )}
        {tab === 'tavern' && (
          <TavernHubView
            workspace={workspace}
            presets={presets}
            cards={cards}
            worldBooks={worldBooks}
            regexScripts={regexScripts}
            quickReplySets={quickReplySets}
            globalVars={globalVars}
            onReload={reloadWorkspace}
            onStartSessionWithCard={handleStartSessionWithCard}
          />
        )}
        {tab === 'settings' && (
          <SettingsView
            runtime={runtime}
            profileStore={profileStore}
            workspace={workspace}
            cinemaStore={cinemaStore}
            profiles={profiles}
            onProfilesChanged={reloadProfiles}
            onWorkspaceReload={reloadWorkspace}
          />
        )}
      </main>

      <nav className="ub-tabbar ub-tabbar-4" role="tablist" aria-label="主导航">
        <button
          type="button"
          role="tab"
          className="ub-tab"
          aria-selected={tab === 'bookshelf'}
          data-testid="tab-bookshelf"
          onClick={() => setTab('bookshelf')}
        >
          <span>书架</span>
        </button>
        <button
          type="button"
          role="tab"
          className="ub-tab"
          aria-selected={tab === 'theater'}
          data-testid="tab-theater"
          onClick={() => setTab('theater')}
        >
          <span>剧场</span>
        </button>
        <button
          type="button"
          role="tab"
          className="ub-tab"
          aria-selected={tab === 'tavern'}
          data-testid="tab-tavern"
          onClick={() => setTab('tavern')}
        >
          <span>工坊</span>
        </button>
        <button
          type="button"
          role="tab"
          className="ub-tab"
          aria-selected={tab === 'settings'}
          data-testid="tab-settings"
          onClick={() => setTab('settings')}
        >
          <span>设置</span>
        </button>
      </nav>
    </div>
  );
};

export const App: React.FC = () => {
  const [runtime, setRuntime] = useState<AppRuntimePorts | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void getRuntimePorts()
      .then((ports) => {
        if (mounted) setRuntime(ports);
      })
      .catch((err) => {
        if (mounted) setBootError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <ThemeProvider storage={runtime?.storage ?? null}>
      {bootError ? (
        <div
          style={{
            padding: 'calc(24px + env(safe-area-inset-top, 0px)) 20px 24px',
            minHeight: '100dvh',
            background: 'var(--ub-bg-canvas)',
            color: 'var(--ub-text-primary)',
          }}
        >
          初始化失败：{bootError}
        </div>
      ) : runtime ? (
        <AppShell runtime={runtime} />
      ) : (
        <div
          style={{
            padding: 'calc(24px + env(safe-area-inset-top, 0px)) 20px 24px',
            minHeight: '100dvh',
            background: 'var(--ub-bg-canvas)',
            color: 'var(--ub-text-primary)',
          }}
        >
          正在唤醒未完底座...
        </div>
      )}
    </ThemeProvider>
  );
};
