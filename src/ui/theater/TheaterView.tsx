import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  streamWithFallbackRouting,
  type ActiveGenerationHandle,
  type RouteAttemptEntry,
} from '@core/ai/client.js';
import type { ModelProfile, ModelProfileStore } from '@core/ai/modelProfiles.js';
import { createSseParser, extractOpenAISseDelta } from '@core/ai/sseParser.js';
import type { BookRecord, BookStore } from '@core/books/bookStore.js';
import { parseTxtBook } from '@core/books/txtParser.js';
import type { AppRuntimePorts, StreamHttpHandle } from '@core/ports/index.js';
import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import {
  parseChatJsonl,
  serializeChatJsonl,
  type ChatTurnMessage,
} from '@core/tavern/chatJsonl.js';
import { expandTavernMacros } from '@core/tavern/macros.js';
import { DEFAULT_UNBOUND_PRESET, type TavernPreset } from '@core/tavern/preset.js';
import type { QuickReplySet } from '@core/tavern/quickReply.js';
import {
  applyRegexPipeline,
  REGEX_PLACEMENT,
  type TavernRegexScript,
} from '@core/tavern/regexPipeline.js';
import type { TavernWorldBook } from '@core/tavern/worldBook.js';
import {
  buildBranchFamilyTree,
  compareBranches,
  forkSessionAtTurn,
} from '@core/theater/branchGraph.js';
import {
  buildSpoilerSafeTxtChunks,
  type CanonPassageChunk,
  type DualHopRecallResult,
} from '@core/theater/canonRecall.js';
import {
  addCastRelationship,
  createCastDossier,
  describeAppearanceCompact,
  INTERACTION_MODE_META,
  PRESENCE_LABELS,
  updateCastAppearance,
  type CastDossier,
  type StoryInteractionMode,
} from '@core/theater/castDossier.js';
import {
  buildZeroOocDirectorBrief,
  CINEMA_SCOPE_META,
  DEFAULT_CINEMA_CONFIG,
  generateDirectorImageBytes,
  type CinemaGalleryStore,
  type CinemaScope,
  type CinemaShotRecord,
} from '@core/theater/cinemaDirector.js';
import {
  buildLocalActionSuggestions,
  decideDraftChoiceEdit,
} from '@core/theater/draftChoiceEdit.js';
import {
  advanceFateMomentum,
  createInitialFateMomentum,
  DEFAULT_FATE_DICE_CONFIG,
  FATE_INTENSITY_META,
  rollInlineFateOutcome,
  type FateIntensity,
  type FateRollOutcome,
} from '@core/theater/fateDice.js';
import {
  extractTurnSegments,
  splitInlineThinkTags,
} from '@core/theater/frontendCardDetector.js';
import {
  buildMemoryRepairPreview,
  evaluateTurnMemory,
  projectBranchMemoryState,
  recoverPendingTurnsLocally,
  stripStreamingProtocolTail,
  upsertTurnMemoryRecord,
  validateModelMemoryPayload,
  type MemoryRepairPreview,
} from '@core/theater/memoryLedger.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';
import type { TavernWorkspaceStore, TheaterSession } from '@core/theater/sessionStore.js';
import { SandboxedHtmlCard } from '@ui/sandbox/SandboxedHtmlCard.js';
import { bytesToDataUrl, compressImageBytesForGallery } from '@ui/utils/imageCompress.js';

interface TheaterViewProps {
  runtime: AppRuntimePorts;
  bookStore: BookStore;
  books: BookRecord[];
  cinemaStore: CinemaGalleryStore;
  workspace: TavernWorkspaceStore;
  profileStore: ModelProfileStore;
  sessions: TheaterSession[];
  activeSessionId: string | null;
  presets: TavernPreset[];
  cards: TavernCharacterCard[];
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
  quickReplySets: QuickReplySet[];
  globalVars: Record<string, string>;
  profiles: ModelProfile[];
  onSelectSession: (id: string) => void;
  onSaveSession: (session: TheaterSession) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  onCreateFreeSession: () => Promise<TheaterSession>;
  onSaveGlobalVars: (vars: Record<string, string>) => Promise<void>;
  onGoSettings: () => void;
}

export const TheaterView: React.FC<TheaterViewProps> = ({
  runtime,
  bookStore,
  books,
  cinemaStore,
  profileStore,
  sessions,
  activeSessionId,
  presets,
  cards,
  worldBooks,
  regexScripts,
  quickReplySets,
  globalVars,
  profiles,
  onSelectSession,
  onSaveSession,
  onDeleteSession,
  onCreateFreeSession,
  onSaveGlobalVars,
  onGoSettings,
}) => {
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [activeSessionId, sessions],
  );
  const activeSessionRef = useRef<TheaterSession | null>(activeSession);
  activeSessionRef.current = activeSession;

  const [draft, setDraft] = useState('');
  const [pendingAppendChoice, setPendingAppendChoice] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [statusLine, setStatusLine] = useState('单滚动源锚点已启用');
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Slice 2: dual-hop recall inspection, branch tree diff, and explicit memory repair preview
  const [lastRecallResult, setLastRecallResult] = useState<DualHopRecallResult | null>(null);
  const [repairPreview, setRepairPreview] = useState<MemoryRepairPreview | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);
  const [showBranchDiff, setShowBranchDiff] = useState(false);
  const canonChunksCacheRef = useRef<Map<string, CanonPassageChunk[]>>(new Map());
  const repairHandleRef = useRef<ActiveGenerationHandle | null>(null);

  // Slice 3: Cast Dossier quick-add inputs
  const [newCastName, setNewCastName] = useState('');
  const [newCastHair, setNewCastHair] = useState('');
  const [newCastOutfit, setNewCastOutfit] = useState('');
  const [newCastLocked, setNewCastLocked] = useState(true);
  const [newRelTarget, setNewRelTarget] = useState('');
  const [newRelLabel, setNewRelLabel] = useState('');

  // Slice 4: Zero-OOC Film Director gallery state
  const [cinemaShots, setCinemaShots] = useState<CinemaShotRecord[]>([]);
  const [shotUrlMap, setShotUrlMap] = useState<Record<string, string>>({});
  const [directingShot, setDirectingShot] = useState(false);
  const [cinemaNotice, setCinemaNotice] = useState<string | null>(null);

  const reloadCinemaShots = useCallback(
    async (sessionId: string | undefined) => {
      if (!sessionId) {
        setCinemaShots([]);
        return;
      }
      const list = await cinemaStore.listShots(sessionId);
      setCinemaShots(list);
      const nextUrls: Record<string, string> = {};
      for (const shot of list) {
        const bytes = await cinemaStore.readShotBytes(shot);
        if (bytes) {
          nextUrls[shot.id] = bytesToDataUrl(bytes, shot.mimeType);
        }
      }
      setShotUrlMap(nextUrls);
    },
    [cinemaStore],
  );

  useEffect(() => {
    void reloadCinemaShots(activeSession?.id);
  }, [activeSession?.id, reloadCinemaShots]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const pinnedRef = useRef(true);
  const activeGenRef = useRef<ActiveGenerationHandle | StreamHttpHandle | null>(null);
  const jsonlInputRef = useRef<HTMLInputElement | null>(null);

  const projectedMemory = useMemo(
    () => projectBranchMemoryState(activeSession?.memoryLedger),
    [activeSession?.memoryLedger],
  );

  const branchTree = useMemo(
    () => (activeSession ? buildBranchFamilyTree(sessions, activeSession.id) : []),
    [activeSession, sessions],
  );

  const parentBranchDiff = useMemo(() => {
    if (!activeSession?.parentSessionId) return null;
    const parent = sessions.find((s) => s.id === activeSession.parentSessionId);
    if (!parent) return null;
    return compareBranches(parent, activeSession);
  }, [activeSession, sessions]);

  // Reset transient repair preview / branch diff when switching branches
  useEffect(() => {
    setRepairPreview(null);
    setRepairNotice(null);
    setShowBranchDiff(false);
  }, [activeSession?.id]);

  const loadSpoilerSafeCanonChunks = useCallback(
    async (session: TheaterSession): Promise<CanonPassageChunk[] | undefined> => {
      if (!session.canon || session.pureTavernMode || session.enableCanonRecall === false) {
        return undefined;
      }
      const cacheKey = `${session.canon.bookId}:${session.canon.chapterIndex}`;
      const cached = canonChunksCacheRef.current.get(cacheKey);
      if (cached) return cached;

      const book = books.find((b) => b.id === session.canon?.bookId);
      if (!book || book.format !== 'txt') return undefined;

      const bytes = await bookStore.readBookBytes(book);
      if (!bytes) return undefined;
      const parsed = parseTxtBook(bytes);
      const chunks = buildSpoilerSafeTxtChunks(parsed, session.canon.chapterIndex);
      canonChunksCacheRef.current.set(cacheKey, chunks);
      return chunks;
    },
    [bookStore, books],
  );

  const activePreset = useMemo(
    () => presets.find((p) => p.id === activeSession?.presetId) ?? DEFAULT_UNBOUND_PRESET,
    [activeSession?.presetId, presets],
  );

  const activeCard = useMemo(
    () => cards.find((c) => c.id === activeSession?.characterCardId) ?? null,
    [activeSession?.characterCardId, cards],
  );

  const activeWorldBooks = useMemo(() => {
    if (!activeSession) return [];
    const allowed = new Set(activeSession.enabledWorldBookIds);
    return worldBooks.filter((wb) => wb.enabled && (allowed.size === 0 || allowed.has(wb.id)));
  }, [activeSession, worldBooks]);

  const effectiveRegexScripts = useMemo(
    () => [...regexScripts, ...(activeCard?.embeddedRegexScripts ?? [])],
    [activeCard?.embeddedRegexScripts, regexScripts],
  );

  const localSuggestions = useMemo(
    () =>
      buildLocalActionSuggestions({
        canon: activeSession?.canon,
        characterName: activeCard?.name || activeSession?.characterName || '叙事者',
        messages: activeSession?.messages ?? [],
      }),
    [activeCard?.name, activeSession?.canon, activeSession?.characterName, activeSession?.messages],
  );

  const enabledQuickReplies = useMemo(
    () =>
      quickReplySets
        .filter((s) => s.enabled)
        .flatMap((s) =>
          s.items
            .filter((item) => item.showLabel !== false && item.message.trim().length > 0)
            .map((item) => ({ setName: s.name, ...item })),
        ),
    [quickReplySets],
  );

  // Clear pending append prompt if switching sessions or turn count changes
  useEffect(() => {
    setPendingAppendChoice(null);
  }, [activeSession?.id, activeSession?.messages.length]);

  const handleScroll = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 36;
    pinnedRef.current = nearBottom;
    setPinnedToBottom(nearBottom);
  }, []);

  useEffect(() => {
    if (!pinnedRef.current) return;
    const el = stageRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeSession?.messages]);

  // Shared draft choice handler: strictly local editing, never overwrites silently, never opens model config
  const handleSelectDraftChoice = useCallback(
    (choice: string, appendConfirmed = false) => {
      if (streaming) return;
      const decision = decideDraftChoiceEdit(draft, choice, appendConfirmed);
      switch (decision.kind) {
        case 'fill':
          setDraft(decision.nextDraft);
          setPendingAppendChoice(null);
          composerRef.current?.focus();
          break;
        case 'focus':
          setPendingAppendChoice(null);
          composerRef.current?.focus();
          break;
        case 'offerAppend':
          setPendingAppendChoice(decision.choice);
          break;
        case 'ignore':
          break;
      }
    },
    [draft, streaming],
  );

  const abortGeneration = useCallback(async () => {
    if (activeGenRef.current) {
      await activeGenRef.current.abort();
      activeGenRef.current = null;
    }
    setStreaming(false);
    setStatusLine('已手动中止流式生成');
  }, []);

  const triggerModelGeneration = useCallback(
    async (baseSession: TheaterSession, targetAssistantMsgId?: string) => {
      if (streaming || repairing) return;

      const enabledProfiles = profiles.filter((p) => p.enabled);
      if (enabledProfiles.length === 0) {
        setStatusLine('未配置可用模型路线（草稿与建议仍可正常编辑，点右下「去配置」可接入模型）');
        return;
      }

      const routes: RouteAttemptEntry[] = await Promise.all(
        enabledProfiles.map(async (profile) => ({
          profile,
          apiKey: await profileStore.getProfileApiKey(profile.id),
        })),
      );

      const promptHistory = targetAssistantMsgId
        ? baseSession.messages.filter((m) => m.id !== targetAssistantMsgId)
        : baseSession.messages;

      const canonChunks = await loadSpoilerSafeCanonChunks(baseSession);

      // Slice 3: Single-request inline Fate Dice roll (0 extra API calls; bypassed in pureTavernMode)
      const fateConfig = baseSession.fateDiceConfig ?? DEFAULT_FATE_DICE_CONFIG;
      const fateMomentum = baseSession.fateMomentum ?? createInitialFateMomentum();
      const latestUserAction =
        [...promptHistory].reverse().find((m) => m.role === 'user')?.content ?? '';
      let turnFateOutcome: FateRollOutcome | null = null;
      if (!baseSession.pureTavernMode && fateConfig.enabled) {
        turnFateOutcome = rollInlineFateOutcome({
          config: fateConfig,
          momentum: fateMomentum,
          actionText: latestUserAction,
        });
      }

      const assembled = assembleTheaterPrompt({
        preset: activePreset,
        characterCard: activeCard,
        canon: baseSession.canon,
        canonChunks,
        pureTavernMode: baseSession.pureTavernMode === true,
        enableCanonRecall: baseSession.enableCanonRecall,
        enableMemoryLedger: baseSession.enableMemoryLedger,
        memoryLedger: baseSession.memoryLedger,
        interactionMode: baseSession.interactionMode ?? 'roleplay',
        castDossiers: baseSession.castDossiers ?? [],
        fateOutcome: turnFateOutcome,
        worldBooks: activeWorldBooks,
        regexScripts,
        history: promptHistory,
        userName: baseSession.userName,
        characterName: baseSession.characterName,
        persona: baseSession.persona,
        localVars: baseSession.localVars,
        globalVars,
      });

      setLastRecallResult(assembled.recallResult);

      const assistantId = targetAssistantMsgId ?? `msg_${Date.now()}_ai`;
      const existingTarget = targetAssistantMsgId
        ? baseSession.messages.find((m) => m.id === targetAssistantMsgId)
        : null;

      let workingSession: TheaterSession;
      let turnSequence: number;
      if (existingTarget) {
        const nextSwipes = [...existingTarget.swipes, ''];
        const nextSwipeIdx = nextSwipes.length - 1;
        turnSequence = baseSession.messages.findIndex((m) => m.id === assistantId) + 1;
        workingSession = {
          ...baseSession,
          localVars: assembled.localVars,
          messages: baseSession.messages.map((m) =>
            m.id === assistantId
              ? { ...m, content: '', reasoning: '', swipes: nextSwipes, swipeIndex: nextSwipeIdx }
              : m,
          ),
        };
      } else {
        const placeholder: ChatTurnMessage = {
          id: assistantId,
          role: 'assistant',
          name: activeCard?.name || baseSession.characterName,
          content: '',
          reasoning: '',
          swipes: [''],
          swipeIndex: 0,
          createdAt: Date.now(),
        };
        turnSequence = baseSession.messages.length + 1;
        workingSession = {
          ...baseSession,
          localVars: assembled.localVars,
          messages: [...baseSession.messages, placeholder],
        };
      }

      await onSaveSession(workingSession);
      if (JSON.stringify(assembled.globalVars) !== JSON.stringify(globalVars)) {
        await onSaveGlobalVars(assembled.globalVars);
      }

      setStreaming(true);
      const recallTotal =
        assembled.recallResult.canonHits.length + assembled.recallResult.reunionHits.length;
      setStatusLine(
        `已装配 ${assembled.messages.length} 条上下文（世界书 ${assembled.activatedLore.length} · 召回 ${recallTotal} · 记忆 ${assembled.memoryFactCount}）`,
      );

      let latestSession = workingSession;
      let rawAcc = '';
      let reasoningAcc = '';
      let manuallyAborted = false;

      const handle = streamWithFallbackRouting(
        runtime.http,
        routes,
        assembled.messages,
        activePreset.sampling,
        activePreset.customIncludeBody,
        {
          onRouteStart: (profile) => {
            setStatusLine(`正在流式生成 · ${profile.label} (${profile.model})`);
          },
          onRouteFallback: (from, to, reason) => {
            setStatusLine(`主路线「${from.label}」失败（${reason}），已切换「${to.label}」`);
          },
          onDelta: (delta) => {
            rawAcc += delta.content;
            reasoningAcc += delta.reasoning;
            const split = splitInlineThinkTags(rawAcc);
            const combinedReasoning = [reasoningAcc, split.reasoning].filter(Boolean).join('\n\n');
            // Never flash raw <UB_MEMORY_V1> / <YJ_MEMORY_V1> tail markers during live streaming
            const displayContent = stripStreamingProtocolTail(split.content);

            latestSession = {
              ...latestSession,
              messages: latestSession.messages.map((m) => {
                if (m.id !== assistantId) return m;
                const swipes = [...m.swipes];
                swipes[m.swipeIndex] = displayContent;
                return {
                  ...m,
                  content: displayContent,
                  reasoning: combinedReasoning || undefined,
                  swipes,
                };
              }),
            };
            void onSaveSession(latestSession);
          },
          onComplete: (summary) => {
            activeGenRef.current = null;
            setStreaming(false);

            const split = splitInlineThinkTags(rawAcc);
            const combinedReasoning = [reasoningAcc, split.reasoning].filter(Boolean).join('\n\n');
            const memoryEnabled =
              !baseSession.pureTavernMode && baseSession.enableMemoryLedger !== false;

            const evaluated = evaluateTurnMemory({
              rawResponse: split.content,
              turnId: assistantId,
              turnSequence,
            });

            // Transaction 1: Commit visible story prose FIRST (source of truth; never lost if memory fails)
            const proseCommittedSession: TheaterSession = {
              ...latestSession,
              messages: latestSession.messages.map((m) => {
                if (m.id !== assistantId) return m;
                const swipes = [...m.swipes];
                swipes[m.swipeIndex] = evaluated.visibleProse;
                return {
                  ...m,
                  content: evaluated.visibleProse,
                  reasoning: combinedReasoning || undefined,
                  swipes,
                };
              }),
            };

            void (async () => {
              await onSaveSession(proseCommittedSession);
              if (manuallyAborted || !memoryEnabled) {
                setStatusLine(
                  `完成 · ${summary.profile.label}（${summary.chunkCount} 分片 · 命中 ${assembled.activatedLore.length} 条世界书）`,
                );
                return;
              }
              // Transaction 2: Commit derived branch memory ledger & fate momentum separately
              const nextLedger = upsertTurnMemoryRecord(
                proseCommittedSession.memoryLedger,
                evaluated.record,
              );
              const nextMomentum = turnFateOutcome
                ? advanceFateMomentum(
                    fateMomentum,
                    turnFateOutcome.quadrant,
                    turnFateOutcome.wonderOffered,
                  )
                : proseCommittedSession.fateMomentum;
              await onSaveSession({
                ...proseCommittedSession,
                memoryLedger: nextLedger,
                fateMomentum: nextMomentum,
                lastFateOutcome: turnFateOutcome ?? proseCommittedSession.lastFateOutcome,
              });
              const memNote =
                evaluated.record.status === 'pending'
                  ? '正文已保 · 本幕记忆待补记'
                  : evaluated.record.facts.length > 0
                    ? `已核实 ${evaluated.record.facts.length} 条记忆`
                    : '记忆已同步';
              setStatusLine(
                `完成 · ${summary.profile.label}（${summary.chunkCount} 分片 · 召回 ${recallTotal} · ${memNote}）`,
              );
            })();
          },
          onError: (err) => {
            activeGenRef.current = null;
            setStreaming(false);
            setStatusLine(`生成失败：${err.message}`);
          },
        },
      );

      activeGenRef.current = {
        abort: async () => {
          manuallyAborted = true;
          await handle.abort();
        },
        completed: handle.completed,
      };
      await handle.completed;
    },
    [
      activeCard,
      activePreset,
      activeWorldBooks,
      globalVars,
      loadSpoilerSafeCanonChunks,
      onSaveGlobalVars,
      onSaveSession,
      profileStore,
      profiles,
      regexScripts,
      repairing,
      runtime.http,
      streaming,
    ],
  );

  const handleSendAction = useCallback(async () => {
    if (streaming) return;
    const enabledCount = profiles.filter((p) => p.enabled).length;
    if (enabledCount === 0) {
      setStatusLine('尚未启用模型路线，草稿已保留；点击「去配置」即可接入模型。');
      return;
    }

    let session = activeSession;
    if (!session) {
      session = await onCreateFreeSession();
    }

    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setPendingAppendChoice(null);

    const userMsg: ChatTurnMessage = {
      id: `msg_${Date.now()}_user`,
      role: 'user',
      name: session.userName,
      content: text,
      swipes: [text],
      swipeIndex: 0,
      createdAt: Date.now(),
    };

    const nextSession: TheaterSession = {
      ...session,
      messages: [...session.messages, userMsg],
    };
    await onSaveSession(nextSession);
    await triggerModelGeneration(nextSession);
  }, [
    activeSession,
    draft,
    onCreateFreeSession,
    onSaveSession,
    profiles,
    streaming,
    triggerModelGeneration,
  ]);

  const runOfflineDemoStream = useCallback(async () => {
    if (streaming) return;
    let session = activeSession;
    if (!session) {
      session = await onCreateFreeSession();
    }

    const turnId = `msg_${Date.now()}_demo`;
    const placeholder: ChatTurnMessage = {
      id: turnId,
      role: 'assistant',
      name: activeCard?.name || session.characterName,
      content: '',
      swipes: [''],
      swipeIndex: 0,
      createdAt: Date.now(),
    };
    let latestSession: TheaterSession = {
      ...session,
      messages: [...session.messages, placeholder],
    };
    await onSaveSession(latestSession);

    setStreaming(true);

    const parser = createSseParser();
    let chunks = 0;
    let acc = '';

    const applyChunk = (rawChunk: string) => {
      chunks += 1;
      for (const ev of parser.feed(rawChunk)) {
        const delta = extractOpenAISseDelta(ev);
        if (delta?.content) {
          acc += delta.content;
          latestSession = {
            ...latestSession,
            messages: latestSession.messages.map((m) =>
              m.id === turnId ? { ...m, content: acc, swipes: [acc] } : m,
            ),
          };
          void onSaveSession(latestSession);
        }
      }
    };

    if (Capacitor.isNativePlatform()) {
      setStatusLine('正在运行本地离线流式演示...');
      let aborted = false;
      const demoSegments = [
        '纸页微微卷起，',
        '装订线悄然松开。',
        '「未完」剧场流式解析与零跳屏舞台已在真机就绪——',
        '在底部「设置」填入你的云端或局域网模型端点后，',
        '即可通过原生流式通道开启真正的无限续写。',
      ];

      const completed = (async () => {
        for (const seg of demoSegments) {
          if (aborted) break;
          await new Promise((r) => setTimeout(r, 75));
          if (aborted) break;
          applyChunk(
            `data: ${JSON.stringify({ choices: [{ delta: { content: seg }, finish_reason: null }] })}\n\n`,
          );
        }
        if (!aborted) applyChunk('data: [DONE]\n\n');
        activeGenRef.current = null;
        setStreaming(false);
        setStatusLine(aborted ? '已中止离线演示流' : `离线演示完成 · ${chunks} 块 SSE 分片`);
      })();

      activeGenRef.current = {
        completed,
        abort: async () => {
          aborted = true;
        },
      };
      return;
    }

    setStatusLine('正在通过流式通道接收演示分片...');
    const handle = await runtime.http.startStream(
      {
        url: '/__dev_mock_sse?delayMs=35',
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
      },
      {
        onChunk: applyChunk,
        onDone: () => {
          for (const ev of parser.flush()) {
            const delta = extractOpenAISseDelta(ev);
            if (delta?.content) acc += delta.content;
          }
          latestSession = {
            ...latestSession,
            messages: latestSession.messages.map((m) =>
              m.id === turnId ? { ...m, content: acc, swipes: [acc] } : m,
            ),
          };
          void onSaveSession(latestSession);
          activeGenRef.current = null;
          setStreaming(false);
          setStatusLine(`流式演示完成 · 共收到 ${chunks} 块原始流分片`);
        },
        onError: (err) => {
          activeGenRef.current = null;
          setStreaming(false);
          setStatusLine(`流式演示失败：${err.message}`);
        },
      },
    );
    activeGenRef.current = handle;
  }, [activeCard?.name, activeSession, onCreateFreeSession, onSaveSession, runtime.http, streaming]);

  const handleSwipe = useCallback(
    async (msgId: string, delta: number) => {
      if (!activeSession) return;
      const updated: TheaterSession = {
        ...activeSession,
        messages: activeSession.messages.map((m) => {
          if (m.id !== msgId || m.swipes.length <= 1) return m;
          const nextIdx = (m.swipeIndex + delta + m.swipes.length) % m.swipes.length;
          return { ...m, swipeIndex: nextIdx, content: m.swipes[nextIdx] };
        }),
      };
      await onSaveSession(updated);
    },
    [activeSession, onSaveSession],
  );

  const handleSaveEdit = useCallback(async () => {
    if (!activeSession || !editingMsgId) return;
    const updated: TheaterSession = {
      ...activeSession,
      messages: activeSession.messages.map((m) => {
        if (m.id !== editingMsgId) return m;
        const nextSwipes = [...m.swipes];
        nextSwipes[m.swipeIndex] = editingText;
        return { ...m, content: editingText, swipes: nextSwipes };
      }),
    };
    setEditingMsgId(null);
    setEditingText('');
    await onSaveSession(updated);
  }, [activeSession, editingMsgId, editingText, onSaveSession]);

  const handleDeleteTurn = useCallback(
    async (msgId: string) => {
      if (!activeSession) return;
      const nextTurns = activeSession.memoryLedger
        ? { ...activeSession.memoryLedger.turns }
        : undefined;
      if (nextTurns) delete nextTurns[msgId];
      const updated: TheaterSession = {
        ...activeSession,
        messages: activeSession.messages.filter((m) => m.id !== msgId),
        memoryLedger:
          activeSession.memoryLedger && nextTurns
            ? { revision: activeSession.memoryLedger.revision + 1, turns: nextTurns }
            : activeSession.memoryLedger,
      };
      await onSaveSession(updated);
    },
    [activeSession, onSaveSession],
  );

  // Non-destructive local branch fork at any turn (ZERO model calls, parent branch stays intact)
  const handleForkAtTurn = useCallback(
    async (turnIndex: number) => {
      if (!activeSession || streaming || repairing) return;
      const forked = forkSessionAtTurn(activeSession, turnIndex);
      await onSaveSession(forked);
      onSelectSession(forked.id);
      setStatusLine(`已从第 ${turnIndex + 1} 幕分叉新路线「${forked.forkLabel}」（原路线完好保留）`);
    },
    [activeSession, onSaveSession, onSelectSession, repairing, streaming],
  );

  // Free local-only recovery for pending memory turns
  const handleLocalMemoryRecover = useCallback(async () => {
    if (!activeSession) return;
    const { ledger, recoveredCount } = recoverPendingTurnsLocally(
      activeSession.memoryLedger,
      activeSession.messages,
    );
    if (recoveredCount > 0) {
      await onSaveSession({ ...activeSession, memoryLedger: ledger });
      setRepairNotice(`本地无损恢复成功：已补齐 ${recoveredCount} 幕记忆（零网络请求）。`);
    } else {
      setRepairNotice('当前待补记幕次含混合语境或非定式表达，无法纯本地结案，可预览后由模型补记。');
    }
  }, [activeSession, onSaveSession]);

  // Step 1 of remote repair: build transparent preview (NEVER sends network request automatically)
  const handlePreviewMemoryRepair = useCallback(
    (turnId: string, turnSequence: number) => {
      if (!activeSession || streaming || repairing) return;
      const enabled = profiles.filter((p) => p.enabled);
      if (enabled.length === 0) {
        setRepairNotice('尚未配置可用模型路线，请先在「设置」中添加并启用模型。');
        return;
      }
      const turn = activeSession.messages.find((m) => m.id === turnId);
      if (!turn) return;
      const preview = buildMemoryRepairPreview({
        sessionId: activeSession.id,
        turn,
        turnSequence,
        ledgerRevision: activeSession.memoryLedger?.revision ?? 0,
        profile: enabled[0],
      });
      setRepairPreview(preview);
      setRepairNotice(null);
    },
    [activeSession, profiles, repairing, streaming],
  );

  // Step 2 of remote repair: only runs after explicit user confirmation on preview
  const handleConfirmMemoryRepair = useCallback(async () => {
    if (!repairPreview || !activeSession || streaming || repairing) return;
    const targetProfile = profiles.find(
      (p) => p.enabled && p.model === repairPreview.model && p.provider === repairPreview.provider,
    );
    if (!targetProfile) {
      setRepairNotice('所选补记模型路线已变更或停用，请重新生成预览。');
      return;
    }

    const apiKey = await profileStore.getProfileApiKey(targetProfile.id);
    setRepairing(true);
    setRepairNotice(`正在向 ${repairPreview.model} 请求第 ${repairPreview.turnSequence} 幕补记…`);

    let rawAcc = '';
    let cancelled = false;
    const previewSnapshot = repairPreview;

    const handle = streamWithFallbackRouting(
      runtime.http,
      [{ profile: targetProfile, apiKey }],
      previewSnapshot.messages,
      { temperature: 0.1 },
      undefined,
      {
        onDelta: (delta) => {
          rawAcc += delta.content;
        },
        onComplete: () => {
          repairHandleRef.current = null;
          setRepairing(false);
          if (cancelled) return;

          // Guard against branch switch or stale ledger revision while request was in flight
          const live = activeSessionRef.current;
          if (
            !live ||
            live.id !== previewSnapshot.sessionId ||
            (live.memoryLedger?.revision ?? 0) !== previewSnapshot.ledgerRevision
          ) {
            setRepairPreview(null);
            setRepairNotice('补记期间分支或记忆已变动，为防串写已丢弃旧补记结果。');
            return;
          }

          const validated = validateModelMemoryPayload({
            rawJson: rawAcc,
            visibleProse: previewSnapshot.sourceProse,
            turnId: previewSnapshot.turnId,
            turnSequence: previewSnapshot.turnSequence,
            source: 'remote-repair',
          });
          if (!validated.ok) {
            setRepairNotice(`补记未通过原文证据校验（已保留待办与正文）：${validated.reason}`);
            return;
          }

          const existingRec = live.memoryLedger?.turns[previewSnapshot.turnId];
          const nextLedger = upsertTurnMemoryRecord(live.memoryLedger, {
            turnId: previewSnapshot.turnId,
            turnSequence: previewSnapshot.turnSequence,
            status: 'done',
            facts: validated.facts,
            recallClips: existingRec?.recallClips ?? [],
            updatedAt: Date.now(),
          });
          void onSaveSession({ ...live, memoryLedger: nextLedger });
          setRepairPreview(null);
          setRepairNotice(
            `第 ${previewSnapshot.turnSequence} 幕补记完成：已核实 ${validated.facts.length} 条记忆。`,
          );
        },
        onError: (err) => {
          repairHandleRef.current = null;
          setRepairing(false);
          setRepairNotice(`模型补记失败（已保留正文与待办，不自动重试）：${err.message}`);
        },
      },
    );

    repairHandleRef.current = {
      abort: async () => {
        cancelled = true;
        await handle.abort();
      },
      completed: handle.completed,
    };
    await handle.completed;
  }, [activeSession, onSaveSession, profileStore, profiles, repairPreview, repairing, runtime.http, streaming]);

  // Slice 3: Add Cast Dossier with Anti-OOC Appearance Lock
  const handleAddCastDossier = useCallback(async () => {
    if (!activeSession || !newCastName.trim()) return;
    const dossier = createCastDossier({
      name: newCastName,
      appearance: {
        hair: newCastHair,
        outfit: newCastOutfit,
        locked: newCastLocked,
      },
    });
    const nextCast = [...(activeSession.castDossiers ?? []), dossier];
    await onSaveSession({ ...activeSession, castDossiers: nextCast });
    setNewCastName('');
    setNewCastHair('');
    setNewCastOutfit('');
  }, [activeSession, newCastHair, newCastLocked, newCastName, newCastOutfit, onSaveSession]);

  // Slice 4: Zero-OOC Film Director Shot or Character Portrait (fault-isolated: never touches prose)
  const handleDirectCinemaImage = useCallback(
    async (options: {
      turnId: string | null;
      turnSequence: number | null;
      prose: string;
      portraitForCastId?: string | null;
    }) => {
      if (!activeSession || directingShot) return;
      const cinemaCfg = activeSession.cinemaConfig ?? DEFAULT_CINEMA_CONFIG;
      const enabledProfiles = profiles.filter((p) => p.enabled);
      const targetProfile =
        enabledProfiles.find((p) => p.id === cinemaCfg.imageProfileId) ?? enabledProfiles[0];
      if (!targetProfile) {
        setCinemaNotice('请先在「设置」中添加并启用支持 /images/generations 的模型路线。');
        setStatusLine('导演生图需先配置可用模型路线（正文已完好保存）');
        return;
      }

      const brief = buildZeroOocDirectorBrief({
        prose: options.prose,
        scope: cinemaCfg.scope,
        cast: activeSession.castDossiers ?? [],
        stylePreference: cinemaCfg.stylePreference,
        worldTitle: activeSession.canon?.bookTitle ?? activeSession.title,
        portraitForCastId: options.portraitForCastId,
      });

      setDirectingShot(true);
      setCinemaNotice(
        brief.origin === 'cast-portrait'
          ? '正在按锁定外貌与穿搭绘制角色定妆照…'
          : `正在以「${CINEMA_SCOPE_META[cinemaCfg.scope].title}」范围绘制零 OOC 分镜…`,
      );

      try {
        const apiKey = await profileStore.getProfileApiKey(targetProfile.id);
        const generated = await generateDirectorImageBytes({
          http: runtime.http,
          profile: targetProfile,
          apiKey,
          prompt: brief.prompt,
          size: cinemaCfg.imageSize,
        });
        const compressed = await compressImageBytesForGallery(
          generated.bytes,
          generated.mimeType,
        );
        const saved = await cinemaStore.saveShot({
          sessionId: activeSession.id,
          turnId: options.turnId,
          turnSequence: options.turnSequence,
          origin: brief.origin,
          scope: brief.scope,
          targetCastIds: brief.includedCast.map((c) => c.id),
          targetCastNames: brief.includedCast.map((c) => c.name),
          prompt: brief.prompt,
          bytes: compressed.bytes,
          mimeType: compressed.mimeType,
        });

        // If this was a character portrait, bind portraitFilePath onto that cast dossier
        if (options.portraitForCastId) {
          const nextCast = (activeSession.castDossiers ?? []).map((c) =>
            c.id === options.portraitForCastId
              ? { ...c, portraitFilePath: saved.filePath, updatedAt: Date.now() }
              : c,
          );
          await onSaveSession({ ...activeSession, castDossiers: nextCast });
        }

        await reloadCinemaShots(activeSession.id);
        setCinemaNotice(
          brief.origin === 'cast-portrait'
            ? `定妆照已压缩存入本机私有目录（${Math.round(saved.byteSize / 1024)} KB）`
            : `第 ${options.turnSequence ?? '-'} 幕导演分镜已存入本机画廊（${Math.round(saved.byteSize / 1024)} KB）`,
        );
      } catch (err) {
        setCinemaNotice(
          `导演生图失败（已保存正文不受任何影响）：${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setDirectingShot(false);
      }
    },
    [
      activeSession,
      cinemaStore,
      directingShot,
      onSaveSession,
      profileStore,
      profiles,
      reloadCinemaShots,
      runtime.http,
    ],
  );

  const handleImportJsonl = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseChatJsonl(text);
      const newSession: TheaterSession = {
        id: `session_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title: `${imported.characterName}（导入 .jsonl）`,
        userName: imported.userName,
        characterName: imported.characterName,
        persona: '',
        presetId: DEFAULT_UNBOUND_PRESET.id,
        characterCardId: null,
        enabledWorldBookIds: [],
        canon: null,
        messages: imported.messages,
        localVars: imported.variables,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await onSaveSession(newSession);
      onSelectSession(newSession.id);
      setDrawerOpen(false);
      setStatusLine(`已导入酒馆 .jsonl 对话（${imported.messages.length} 条消息）`);
    } catch (err) {
      setStatusLine(`导入 JSONL 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (jsonlInputRef.current) jsonlInputRef.current.value = '';
    }
  };

  const handleExportJsonl = () => {
    if (!activeSession) return;
    const content = serializeChatJsonl({
      userName: activeSession.userName,
      characterName: activeSession.characterName,
      messages: activeSession.messages,
      variables: activeSession.localVars,
    });
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSession.title || 'unbound-chat'}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderTurnContent = (turn: ChatTurnMessage, depth: number) => {
    const expand = (s: string) =>
      expandTavernMacros(s, {
        charName: activeCard?.name || activeSession?.characterName || '叙事者',
        userName: activeSession?.userName || '你',
        persona: activeSession?.persona,
        scenario: activeCard?.scenario,
        localVars: { ...(activeSession?.localVars ?? {}) },
        globalVars: { ...globalVars },
      });

    const processed = applyRegexPipeline(turn.content, effectiveRegexScripts, {
      placement: turn.role === 'user' ? REGEX_PLACEMENT.USER_INPUT : REGEX_PLACEMENT.AI_OUTPUT,
      mode: 'display',
      depth,
      expandMacros: expand,
    });

    const segments = extractTurnSegments(processed);
    return segments.map((seg, idx) => {
      if (seg.kind === 'html-card') {
        return (
          <SandboxedHtmlCard
            key={idx}
            html={seg.html}
            label={seg.label}
            sessionVars={activeSession?.localVars ?? {}}
            onSuggestDraft={(suggested) => handleSelectDraftChoice(suggested, false)}
            onSetSessionVar={(key, val) => {
              if (!activeSession) return;
              void onSaveSession({
                ...activeSession,
                localVars: { ...activeSession.localVars, [key]: val },
              });
            }}
          />
        );
      }
      return (
        <div key={idx} className="ub-prose">
          {seg.text
            .split(/\n{2,}/)
            .filter((p) => p.trim().length > 0)
            .map((para, pIdx) => (
              <p key={pIdx} style={{ whiteSpace: 'pre-wrap' }}>
                {para}
              </p>
            ))}
        </div>
      );
    });
  };

  const enabledProfileCount = profiles.filter((p) => p.enabled).length;

  return (
    <div className="ub-theater-page">
      {/* Compact Editorial Top Bar (85%+ viewport belongs to story prose) */}
      <div className="ub-theater-header">
        <div className="ub-theater-title-block">
          <div className="ub-theater-title">
            {activeSession?.title || '未完剧场'}
            {activeSession?.pureTavernMode && (
              <span className="ub-badge" style={{ marginLeft: 8 }}>
                纯酒馆
              </span>
            )}
          </div>
          <div className="ub-theater-sub" data-testid="theater-status">
            {statusLine} · {pinnedToBottom ? '跟随底部' : '回看保护中'}
          </div>
          {activeSession?.lastFateOutcome && !activeSession.pureTavernMode && (
            <div style={{ marginTop: 4 }}>
              <span className="ub-badge" data-testid="fate-outcome-badge">
                {activeSession.lastFateOutcome.badgeText}
              </span>
            </div>
          )}
        </div>

        <div className="ub-row">
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            data-testid="btn-trigger-offline-sse"
            disabled={streaming}
            onClick={() => void runOfflineDemoStream()}
          >
            演示流
          </button>
          <button
            type="button"
            className="ub-btn"
            data-testid="btn-open-theater-drawer"
            onClick={() => setDrawerOpen(true)}
          >
            剧场台
          </button>
        </div>
      </div>

      {/* Single-scroll-container non-jumping stage */}
      <div
        ref={stageRef}
        className="ub-theater-scroll"
        data-testid="theater-stage"
        onScroll={handleScroll}
      >
        <div className="ub-container">
          {!activeSession || activeSession.messages.length === 0 ? (
            <div className="ub-card" style={{ textAlign: 'center', padding: 28 }}>
              <p className="ub-prose" style={{ marginBottom: 10 }}>
                这一幕尚未落笔。
              </p>
              <p className="ub-muted" style={{ marginBottom: 14 }}>
                可以在下方自由写下行动草稿、点选灵感建议，或点右上「剧场台」导入酒馆 .jsonl / 绑定角色卡。
              </p>
            </div>
          ) : (
            activeSession.messages.map((turn, idx) => {
              const depth = activeSession.messages.length - 1 - idx;
              const isEditing = editingMsgId === turn.id;
              return (
                <article
                  key={turn.id}
                  className={`ub-turn ${turn.role === 'user' ? 'ub-turn-user' : 'ub-turn-narrator'}`}
                  data-testid="theater-turn"
                >
                  <div className="ub-turn-meta">
                    <strong style={{ color: 'var(--ub-text-primary)' }}>{turn.name}</strong>
                    <div className="ub-row" style={{ gap: 5 }}>
                      {turn.swipes.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="ub-mini-btn"
                            onClick={() => void handleSwipe(turn.id, -1)}
                          >
                            ◀
                          </button>
                          <span className="ub-mono">
                            {turn.swipeIndex + 1}/{turn.swipes.length}
                          </span>
                          <button
                            type="button"
                            className="ub-mini-btn"
                            onClick={() => void handleSwipe(turn.id, 1)}
                          >
                            ▶
                          </button>
                        </>
                      )}
                      {turn.role === 'assistant' && !streaming && !directingShot && turn.content && (
                        <button
                          type="button"
                          className="ub-mini-btn"
                          data-testid="btn-direct-shot"
                          onClick={() =>
                            void handleDirectCinemaImage({
                              turnId: turn.id,
                              turnSequence: idx + 1,
                              prose: turn.content,
                            })
                          }
                        >
                          生图
                        </button>
                      )}
                      {turn.role === 'assistant' && !streaming && (
                        <button
                          type="button"
                          className="ub-mini-btn"
                          onClick={() => void triggerModelGeneration(activeSession, turn.id)}
                        >
                          重生成
                        </button>
                      )}
                      {!streaming && !repairing && (
                        <button
                          type="button"
                          className="ub-mini-btn"
                          data-testid="btn-fork-turn"
                          onClick={() => void handleForkAtTurn(idx)}
                        >
                          分叉
                        </button>
                      )}
                      <button
                        type="button"
                        className="ub-mini-btn"
                        onClick={() => {
                          setEditingMsgId(turn.id);
                          setEditingText(turn.content);
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="ub-mini-btn"
                        onClick={() => void handleDeleteTurn(turn.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  {turn.reasoning && (
                    <details className="ub-reasoning-box">
                      <summary>思考过程（{turn.reasoning.length} 字）</summary>
                      <pre className="ub-reasoning-pre">{turn.reasoning}</pre>
                    </details>
                  )}

                  {isEditing ? (
                    <div>
                      <textarea
                        className="ub-textarea"
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                      />
                      <div className="ub-row" style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className="ub-btn ub-btn-primary"
                          onClick={() => void handleSaveEdit()}
                        >
                          保存修改
                        </button>
                        <button
                          type="button"
                          className="ub-btn ub-btn-ghost"
                          onClick={() => setEditingMsgId(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : turn.content ? (
                    renderTurnContent(turn, depth)
                  ) : (
                    <p className="ub-muted">正在落笔…</p>
                  )}

                  {/* Inline Zero-OOC Film Director Illustrations for this turn */}
                  {cinemaShots
                    .filter((s) => s.turnId === turn.id && shotUrlMap[s.id])
                    .map((shot) => (
                      <figure
                        key={shot.id}
                        className="ub-cinema-figure"
                        data-testid="turn-cinema-shot"
                      >
                        <img src={shotUrlMap[shot.id]} alt={`第 ${idx + 1} 幕分镜`} />
                        <figcaption className="ub-muted" style={{ fontSize: 11.5 }}>
                          导演分镜（{CINEMA_SCOPE_META[shot.scope].title}
                          {shot.targetCastNames.length > 0
                            ? ` · 锁定人物：${shot.targetCastNames.join('、')}`
                            : ''}
                          ）
                        </figcaption>
                      </figure>
                    ))}
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Action Suggestions + Quick Replies Strip (strictly local editing, never auto-configures) */}
      <div className="ub-suggestions-bar">
        {pendingAppendChoice && (
          <div className="ub-append-banner" data-testid="draft-append-banner">
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              已有草稿，是否追加「{pendingAppendChoice}」？
            </span>
            <div className="ub-row" style={{ flexShrink: 0 }}>
              <button
                type="button"
                className="ub-mini-btn"
                style={{
                  background: 'var(--ub-accent-primary)',
                  color: '#fff',
                  borderColor: 'transparent',
                }}
                data-testid="btn-confirm-append-draft"
                onClick={() => handleSelectDraftChoice(pendingAppendChoice, true)}
              >
                追加到末尾
              </button>
              <button
                type="button"
                className="ub-mini-btn"
                data-testid="btn-cancel-append-draft"
                onClick={() => setPendingAppendChoice(null)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        <div className="ub-chip-scroll" data-testid="action-suggestions-strip">
          {enabledQuickReplies.map((qr) => {
            const alreadyAdded = decideDraftChoiceEdit(draft, qr.message, false).kind === 'focus';
            return (
              <button
                key={qr.id}
                type="button"
                className={`ub-chip ub-chip-qr ${alreadyAdded ? 'is-selected' : ''}`}
                data-testid="quick-reply-chip"
                title={qr.title || qr.message}
                aria-label={alreadyAdded ? `${qr.label}（已加入行动草稿）` : qr.label}
                onClick={() => handleSelectDraftChoice(qr.message, false)}
              >
                {alreadyAdded ? '✓ ' : '⚡ '}
                {qr.label}
              </button>
            );
          })}

          {localSuggestions.map((choice) => {
            const alreadyAdded = decideDraftChoiceEdit(draft, choice, false).kind === 'focus';
            return (
              <button
                key={choice}
                type="button"
                className={`ub-chip ${alreadyAdded ? 'is-selected' : ''}`}
                data-testid="action-suggestion-chip"
                aria-label={alreadyAdded ? `${choice}（已加入行动草稿）` : choice}
                onClick={() => handleSelectDraftChoice(choice, false)}
              >
                {alreadyAdded ? '✓ ' : ''}
                {choice}
              </button>
            );
          })}
        </div>
      </div>

      {/* Always-Editable Uncapped Action Composer (Model config only governs the right action button) */}
      <div className="ub-composer">
        <textarea
          ref={composerRef}
          className="ub-composer-input"
          data-testid="input-theater-action"
          placeholder="写下你的行动或台词…（未配模型也可先写草稿，不设字数上限）"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSendAction();
            }
          }}
        />
        <div className="ub-composer-actions">
          {streaming ? (
            <button
              type="button"
              className="ub-btn ub-btn-secondary"
              data-testid="btn-abort-stream"
              onClick={() => void abortGeneration()}
            >
              中止
            </button>
          ) : enabledProfileCount > 0 ? (
            <button
              type="button"
              className="ub-btn ub-btn-primary"
              data-testid="btn-send-action"
              disabled={!draft.trim()}
              onClick={() => void handleSendAction()}
            >
              发送
            </button>
          ) : (
            <button
              type="button"
              className="ub-btn ub-btn-secondary"
              data-testid="btn-configure-model-inline"
              onClick={onGoSettings}
            >
              去配置
            </button>
          )}
        </div>
      </div>

      {/* Slide-over Theater Control Drawer */}
      {drawerOpen && (
        <div
          className="ub-drawer-backdrop"
          data-testid="theater-drawer"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <aside className="ub-drawer-panel">
            <div className="ub-card-header" style={{ marginBottom: 0 }}>
              <h3 className="ub-card-title">剧场控制台</h3>
              <button
                type="button"
                className="ub-btn ub-btn-ghost"
                onClick={() => setDrawerOpen(false)}
              >
                关闭
              </button>
            </div>

            <div>
              <p className="ub-section-label">会话存档</p>
              <div className="ub-row">
                <select
                  className="ub-select"
                  style={{ flex: 1, minWidth: 0 }}
                  data-testid="select-session"
                  value={activeSession?.id ?? ''}
                  onChange={(e) => onSelectSession(e.target.value)}
                >
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}（{s.messages.length}）
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ub-btn ub-btn-primary"
                  data-testid="btn-new-session"
                  onClick={() => {
                    void onCreateFreeSession();
                    setDrawerOpen(false);
                  }}
                >
                  + 新建
                </button>
              </div>
            </div>

            {activeSession && (
              <>
                <div>
                  <p className="ub-section-label">酒馆配置与模式</p>
                  <div className="ub-list-stack">
                    <label className="ub-muted">
                      当前预设
                      <select
                        className="ub-select"
                        style={{ width: '100%', marginTop: 4 }}
                        value={activeSession.presetId}
                        onChange={(e) =>
                          void onSaveSession({ ...activeSession, presetId: e.target.value })
                        }
                      >
                        {presets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="ub-muted">
                      绑定角色卡
                      <select
                        className="ub-select"
                        style={{ width: '100%', marginTop: 4 }}
                        value={activeSession.characterCardId ?? ''}
                        onChange={(e) => {
                          const card = cards.find((c) => c.id === e.target.value) ?? null;
                          void onSaveSession({
                            ...activeSession,
                            characterCardId: card?.id ?? null,
                            characterName: card?.name ?? activeSession.characterName,
                          });
                        }}
                      >
                        <option value="">（无 / 纯原著或自由剧场）</option>
                        {cards.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.specVersion.toUpperCase()})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label
                      className="ub-list-row"
                      style={{ cursor: 'pointer', marginTop: 4 }}
                      data-testid="toggle-pure-tavern"
                    >
                      <div>
                        <strong style={{ fontSize: 13 }}>纯酒馆模式</strong>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          开启后 100% 尊重原版预设与角色卡，不额外注入原著召回与连续记忆提示
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={activeSession.pureTavernMode === true}
                        onChange={(e) =>
                          void onSaveSession({
                            ...activeSession,
                            pureTavernMode: e.target.checked,
                          })
                        }
                      />
                    </label>

                    <label
                      className="ub-list-row"
                      style={{
                        cursor: 'pointer',
                        opacity: activeSession.pureTavernMode ? 0.55 : 1,
                      }}
                      data-testid="toggle-canon-recall"
                    >
                      <div>
                        <strong style={{ fontSize: 13 }}>原著防剧透双跳召回</strong>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          仅检索已读水位之前的原著与本分支旧引文（离线零费用）
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={activeSession.pureTavernMode === true}
                        checked={activeSession.enableCanonRecall !== false}
                        onChange={(e) =>
                          void onSaveSession({
                            ...activeSession,
                            enableCanonRecall: e.target.checked,
                          })
                        }
                      />
                    </label>

                    <label
                      className="ub-list-row"
                      style={{
                        cursor: 'pointer',
                        opacity: activeSession.pureTavernMode ? 0.55 : 1,
                      }}
                      data-testid="toggle-memory-ledger"
                    >
                      <div>
                        <strong style={{ fontSize: 13 }}>分支连续记忆账本</strong>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          按原幕次独立记账，分支间零串味；正文先落盘，失败可无损补记
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={activeSession.pureTavernMode === true}
                        checked={activeSession.enableMemoryLedger !== false}
                        onChange={(e) =>
                          void onSaveSession({
                            ...activeSession,
                            enableMemoryLedger: e.target.checked,
                          })
                        }
                      />
                    </label>
                  </div>
                </div>

                {/* Branch Lineage Tree & Parent Diff */}
                <div data-testid="branch-tree-section">
                  <div className="ub-card-header" style={{ marginBottom: 6 }}>
                    <p className="ub-section-label" style={{ margin: 0 }}>
                      分支树（{branchTree.length} 条路线）
                    </p>
                    {parentBranchDiff && (
                      <button
                        type="button"
                        className="ub-mini-btn"
                        data-testid="btn-toggle-branch-diff"
                        onClick={() => setShowBranchDiff((v) => !v)}
                      >
                        {showBranchDiff ? '收起对比' : '对比父分支'}
                      </button>
                    )}
                  </div>
                  <div className="ub-branch-tree">
                    {branchTree.map((node) => (
                      <button
                        key={node.session.id}
                        type="button"
                        className={`ub-branch-node ${node.isCurrent ? 'is-current' : ''}`}
                        style={{ paddingLeft: `${10 + Math.min(node.depth, 4) * 14}px` }}
                        data-testid="branch-tree-node"
                        onClick={() => {
                          onSelectSession(node.session.id);
                          setDrawerOpen(false);
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: node.isCurrent ? 650 : 500,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {node.depth > 0 ? '↳ ' : ''}
                            {node.session.title}
                          </div>
                          <div className="ub-muted" style={{ fontSize: 11 }}>
                            {node.turnCount} 幕
                            {node.forkFromTurnIndex !== null
                              ? ` · 自第 ${node.forkFromTurnIndex + 1} 幕分叉`
                              : ' · 主干起点'}
                          </div>
                        </div>
                        {node.isCurrent && <span className="ub-badge">当前</span>}
                      </button>
                    ))}
                  </div>

                  {showBranchDiff && parentBranchDiff && (
                    <div className="ub-memory-card" style={{ marginTop: 8 }} data-testid="branch-diff-panel">
                      <strong>
                        与父分支分歧：前 {parentBranchDiff.matchingThroughCount} 幕一致
                        {parentBranchDiff.firstDifferenceTurn
                          ? `，第 ${parentBranchDiff.firstDifferenceTurn} 幕起走向不同`
                          : '（尚未产生新幕）'}
                      </strong>
                      <div className="ub-muted" style={{ fontSize: 11.5 }}>
                        父分支独有事实：{parentBranchDiff.onlyInParentFacts.length} 条 · 本分支独有事实：
                        {parentBranchDiff.onlyInChildFacts.length} 条
                      </div>
                      {parentBranchDiff.onlyInParentFacts.map((f, i) => (
                        <div key={`p-${i}`} className="ub-memory-quote">
                          父分支：[{f.kind}] {f.subject} → {f.value}
                        </div>
                      ))}
                      {parentBranchDiff.onlyInChildFacts.map((f, i) => (
                        <div key={`c-${i}`} className="ub-memory-quote">
                          本分支：[{f.kind}] {f.subject} → {f.value}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Branch Continuity Memory Ledger & Explicit Repair */}
                <div data-testid="memory-ledger-section">
                  <div className="ub-card-header" style={{ marginBottom: 6 }}>
                    <p className="ub-section-label" style={{ margin: 0 }}>
                      本局记忆（{projectedMemory.currentFacts.length} 条现状 ·{' '}
                      {projectedMemory.pendingRecords.length} 待补记）
                    </p>
                    {projectedMemory.pendingRecords.length > 0 && (
                      <button
                        type="button"
                        className="ub-mini-btn"
                        data-testid="btn-local-memory-recover"
                        disabled={repairing}
                        onClick={() => void handleLocalMemoryRecover()}
                      >
                        本地恢复
                      </button>
                    )}
                  </div>

                  {repairNotice && (
                    <p
                      className="ub-muted"
                      style={{ fontSize: 12, marginBottom: 6, color: 'var(--ub-accent-secondary)' }}
                      data-testid="memory-repair-notice"
                    >
                      {repairNotice}
                    </p>
                  )}

                  {projectedMemory.currentFacts.length === 0 ? (
                    <p className="ub-muted" style={{ fontSize: 12 }}>
                      尚无已核实事实（续写产生明确物品交接、约定或知情变化后自动入账）。
                    </p>
                  ) : (
                    <div className="ub-list-stack">
                      {projectedMemory.currentFacts.map(({ slotKey, fact }) => (
                        <div
                          key={slotKey}
                          className="ub-memory-card"
                          data-testid="memory-fact-item"
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong>
                              {fact.subject} → {fact.value}
                            </strong>
                            <span className="ub-badge ub-mono">
                              {fact.kind} · 第{fact.turnSequence}幕
                            </span>
                          </div>
                          <div className="ub-memory-quote">「{fact.evidence}」</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {projectedMemory.pendingRecords.length > 0 && (
                    <div className="ub-list-stack" style={{ marginTop: 8 }}>
                      {projectedMemory.pendingRecords.map((rec) => (
                        <div
                          key={rec.turnId}
                          className="ub-memory-card is-pending"
                          data-testid="memory-pending-item"
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong>第 {rec.turnSequence} 幕待补记（正文完好）</strong>
                            <button
                              type="button"
                              className="ub-mini-btn"
                              data-testid="btn-preview-memory-repair"
                              disabled={streaming || repairing}
                              onClick={() => handlePreviewMemoryRepair(rec.turnId, rec.turnSequence)}
                            >
                              预览模型补记
                            </button>
                          </div>
                          {rec.failureReason && (
                            <div className="ub-muted" style={{ fontSize: 11.5 }}>
                              原因：{rec.failureReason}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {repairPreview && (
                    <div className="ub-repair-preview" data-testid="memory-repair-preview">
                      <strong>第 {repairPreview.turnSequence} 幕模型补记预览（确认前不会发送）</strong>
                      <div className="ub-mono" style={{ fontSize: 11.5 }}>
                        端点：{repairPreview.endpointUrl}
                        <br />
                        模型：{repairPreview.model}（单次请求，可能产生费用，不追加新幕）
                      </div>
                      {repairPreview.isCleartextHttp && (
                        <div style={{ color: 'var(--ub-accent-primary)', fontSize: 11.5 }}>
                          提示：当前路线为局域网明文 HTTP 端点。
                        </div>
                      )}
                      <pre>{repairPreview.messages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n')}</pre>
                      <div className="ub-row">
                        <button
                          type="button"
                          className="ub-btn ub-btn-primary"
                          data-testid="btn-confirm-memory-repair"
                          disabled={repairing}
                          onClick={() => void handleConfirmMemoryRepair()}
                        >
                          {repairing ? '补记中…' : '确认发送补记'}
                        </button>
                        <button
                          type="button"
                          className="ub-btn ub-btn-ghost"
                          onClick={() => {
                            if (repairHandleRef.current) {
                              void repairHandleRef.current.abort();
                            }
                            setRepairPreview(null);
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Latest Dual-Hop Recall Hits */}
                {lastRecallResult &&
                  (lastRecallResult.canonHits.length > 0 ||
                    lastRecallResult.reunionHits.length > 0) && (
                    <div data-testid="recall-hits-section">
                      <p className="ub-section-label">
                        最近召回（原著 {lastRecallResult.canonHits.length} · 旧引文{' '}
                        {lastRecallResult.reunionHits.length}）
                      </p>
                      <div className="ub-list-stack">
                        {lastRecallResult.canonHits.map((hit) => (
                          <div key={hit.chunk.id} className="ub-memory-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                              <strong>{hit.chunk.chapterTitle}</strong>
                              <span className="ub-badge">
                                {hit.hop === 1 ? '一跳直达' : '二跳关联'}
                              </span>
                            </div>
                            <div className="ub-memory-quote">
                              {hit.chunk.text.slice(0, 120)}
                              {hit.chunk.text.length > 120 ? '…' : ''}
                            </div>
                          </div>
                        ))}
                        {lastRecallResult.reunionHits.map((r, i) => (
                          <div key={`rq-${i}`} className="ub-memory-card">
                            <strong>
                              旧引文 · 第{r.turnSequence}幕 · {r.entity}（{r.reason}）
                            </strong>
                            <div className="ub-memory-quote">「{r.quote}」</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {/* Slice 3: Interaction Mode & Inline Fate Dice */}
                <div data-testid="fate-dice-section">
                  <p className="ub-section-label">互动模式与命运因果骰子</p>
                  <div className="ub-list-stack">
                    <div className="ub-row">
                      {(['roleplay', 'dialogue', 'observe'] as StoryInteractionMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className={`ub-mini-btn ${(activeSession.interactionMode ?? 'roleplay') === mode ? 'is-active' : ''}`}
                          data-testid={`btn-mode-${mode}`}
                          disabled={activeSession.pureTavernMode === true}
                          onClick={() =>
                            void onSaveSession({ ...activeSession, interactionMode: mode })
                          }
                        >
                          {INTERACTION_MODE_META[mode].title}
                        </button>
                      ))}
                    </div>

                    <label
                      className="ub-list-row"
                      style={{
                        cursor: 'pointer',
                        opacity: activeSession.pureTavernMode ? 0.55 : 1,
                      }}
                      data-testid="toggle-fate-dice"
                    >
                      <div>
                        <strong style={{ fontSize: 13 }}>命运因果骰子（0 额外请求）</strong>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          单次合并因果偏折，弹性动量防无脑连顺与连崩
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={activeSession.pureTavernMode === true}
                        checked={activeSession.fateDiceConfig?.enabled === true}
                        onChange={(e) => {
                          const prev = activeSession.fateDiceConfig ?? DEFAULT_FATE_DICE_CONFIG;
                          void onSaveSession({
                            ...activeSession,
                            fateDiceConfig: { ...prev, enabled: e.target.checked },
                          });
                        }}
                      />
                    </label>

                    {activeSession.fateDiceConfig?.enabled && !activeSession.pureTavernMode && (
                      <div className="ub-memory-card">
                        <div className="ub-row">
                          {(['restrained', 'balanced', 'turbulent'] as FateIntensity[]).map((lvl) => (
                            <button
                              key={lvl}
                              type="button"
                              className={`ub-mini-btn ${activeSession.fateDiceConfig?.intensity === lvl ? 'is-active' : ''}`}
                              onClick={() =>
                                void onSaveSession({
                                  ...activeSession,
                                  fateDiceConfig: {
                                    ...(activeSession.fateDiceConfig ?? DEFAULT_FATE_DICE_CONFIG),
                                    intensity: lvl,
                                  },
                                })
                              }
                            >
                              {FATE_INTENSITY_META[lvl].title}
                            </button>
                          ))}
                        </div>
                        <div className="ub-muted" style={{ fontSize: 11.5 }}>
                          当前气运：{activeSession.fateDiceConfig.fortune} / 10（
                          {FATE_INTENSITY_META[activeSession.fateDiceConfig.intensity].detail}）
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Slice 3: Universal-Worldview Cast Dossier & Anti-OOC Appearance Lock */}
                <div data-testid="cast-dossier-section">
                  <p className="ub-section-label">
                    角色档案与防 OOC 外貌锁定（{(activeSession.castDossiers ?? []).length} 人）
                  </p>
                  <div className="ub-memory-card" style={{ marginBottom: 8 }}>
                    <input
                      className="ub-input"
                      data-testid="input-cast-name"
                      placeholder="角色名（如：沈青崖）"
                      value={newCastName}
                      onChange={(e) => setNewCastName(e.target.value)}
                    />
                    <input
                      className="ub-input"
                      data-testid="input-cast-hair"
                      placeholder="发色/外貌特征（如：黑发高马尾，左眉淡疤）"
                      value={newCastHair}
                      onChange={(e) => setNewCastHair(e.target.value)}
                    />
                    <input
                      className="ub-input"
                      data-testid="input-cast-outfit"
                      placeholder="当前穿搭（如：藏青粗布长衫）"
                      value={newCastOutfit}
                      onChange={(e) => setNewCastOutfit(e.target.value)}
                    />
                    <div className="ub-row" style={{ justifyContent: 'space-between' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={newCastLocked}
                          onChange={(e) => setNewCastLocked(e.target.checked)}
                        />
                        锁定外貌穿搭（防 OOC）
                      </label>
                      <button
                        type="button"
                        className="ub-btn ub-btn-primary"
                        data-testid="btn-add-cast"
                        disabled={!newCastName.trim()}
                        onClick={() => void handleAddCastDossier()}
                      >
                        + 添加角色
                      </button>
                    </div>
                  </div>

                  <div className="ub-list-stack">
                    {(activeSession.castDossiers ?? []).map((person: CastDossier) => {
                      const portraitShot = cinemaShots.find(
                        (s) => s.origin === 'cast-portrait' && s.targetCastIds.includes(person.id),
                      );
                      return (
                        <div
                          key={person.id}
                          className="ub-memory-card"
                          data-testid="cast-dossier-item"
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong>
                              {person.name} · {PRESENCE_LABELS[person.presence]}
                            </strong>
                            <div className="ub-row" style={{ gap: 4 }}>
                              <button
                                type="button"
                                className="ub-mini-btn"
                                data-testid="btn-toggle-cast-lock"
                                onClick={() => {
                                  const nextCast = (activeSession.castDossiers ?? []).map((c) =>
                                    c.id === person.id
                                      ? updateCastAppearance(
                                          c,
                                          { locked: !c.appearance.locked },
                                          true,
                                        )
                                      : c,
                                  );
                                  void onSaveSession({ ...activeSession, castDossiers: nextCast });
                                }}
                              >
                                {person.appearance.locked ? '已锁外貌' : '未锁定'}
                              </button>
                              <button
                                type="button"
                                className="ub-mini-btn"
                                data-testid="btn-cast-portrait"
                                disabled={directingShot}
                                onClick={() =>
                                  void handleDirectCinemaImage({
                                    turnId: null,
                                    turnSequence: null,
                                    prose: '',
                                    portraitForCastId: person.id,
                                  })
                                }
                              >
                                定妆照
                              </button>
                            </div>
                          </div>
                          {describeAppearanceCompact(person.appearance) && (
                            <div className="ub-muted" style={{ fontSize: 11.5 }}>
                              {describeAppearanceCompact(person.appearance)}
                            </div>
                          )}
                          {portraitShot && shotUrlMap[portraitShot.id] && (
                            <img
                              src={shotUrlMap[portraitShot.id]}
                              alt={`${person.name} 定妆照`}
                              style={{
                                width: 88,
                                height: 88,
                                objectFit: 'cover',
                                borderRadius: 8,
                                marginTop: 4,
                              }}
                              data-testid="cast-portrait-img"
                            />
                          )}
                          {person.relationships.length > 0 && (
                            <div className="ub-memory-quote">
                              {person.relationships
                                .map((r) => `对${r.targetName}：${r.label}`)
                                .join(' · ')}
                            </div>
                          )}
                          <div className="ub-row" style={{ marginTop: 4 }}>
                            <input
                              className="ub-input"
                              style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
                              placeholder="关系对象"
                              value={newRelTarget}
                              onChange={(e) => setNewRelTarget(e.target.value)}
                            />
                            <input
                              className="ub-input"
                              style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
                              placeholder="关系标签"
                              value={newRelLabel}
                              onChange={(e) => setNewRelLabel(e.target.value)}
                            />
                            <button
                              type="button"
                              className="ub-mini-btn"
                              disabled={!newRelTarget.trim() || !newRelLabel.trim()}
                              onClick={() => {
                                const nextCast = (activeSession.castDossiers ?? []).map((c) =>
                                  c.id === person.id
                                    ? addCastRelationship(c, {
                                        targetName: newRelTarget,
                                        label: newRelLabel,
                                        note: '',
                                      })
                                    : c,
                                );
                                void onSaveSession({ ...activeSession, castDossiers: nextCast });
                                setNewRelTarget('');
                                setNewRelLabel('');
                              }}
                            >
                              +关系
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Slice 4: Zero-OOC Film Director Settings & Local Gallery */}
                <div data-testid="cinema-gallery-section">
                  <p className="ub-section-label">
                    零 OOC 电影导演与本机画廊（{cinemaShots.length} 张）
                  </p>
                  <div className="ub-memory-card">
                    <div className="ub-row">
                      {(['fragment', 'scene', 'throughMoment'] as CinemaScope[]).map((sc) => (
                        <button
                          key={sc}
                          type="button"
                          className={`ub-mini-btn ${(activeSession.cinemaConfig?.scope ?? 'scene') === sc ? 'is-active' : ''}`}
                          onClick={() =>
                            void onSaveSession({
                              ...activeSession,
                              cinemaConfig: {
                                ...(activeSession.cinemaConfig ?? DEFAULT_CINEMA_CONFIG),
                                scope: sc,
                              },
                            })
                          }
                        >
                          {CINEMA_SCOPE_META[sc].title}
                        </button>
                      ))}
                    </div>
                    <input
                      className="ub-input"
                      style={{ marginTop: 4, fontSize: 12 }}
                      placeholder="画面质感偏好（服从原文与外貌锁定）"
                      value={
                        activeSession.cinemaConfig?.stylePreference ??
                        DEFAULT_CINEMA_CONFIG.stylePreference
                      }
                      onChange={(e) =>
                        void onSaveSession({
                          ...activeSession,
                          cinemaConfig: {
                            ...(activeSession.cinemaConfig ?? DEFAULT_CINEMA_CONFIG),
                            stylePreference: e.target.value,
                          },
                        })
                      }
                    />
                    {cinemaNotice && (
                      <div
                        className="ub-muted"
                        style={{ fontSize: 11.5, color: 'var(--ub-accent-secondary)' }}
                        data-testid="cinema-notice"
                      >
                        {cinemaNotice}
                      </div>
                    )}
                  </div>
                </div>

                {activeSession.canon && (
                  <div className="ub-stat-box">
                    <div className="ub-stat-label">
                      原著锚点：《{activeSession.canon.bookTitle}》 ·{' '}
                      {activeSession.canon.chapterTitle}
                    </div>
                    <div className="ub-muted" style={{ fontSize: 12 }}>
                      已截取 {activeSession.canon.excerpt.length} 字截至已读水位的原著上下文。
                    </div>
                  </div>
                )}

                <div>
                  <p className="ub-section-label">本局变量</p>
                  <div className="ub-row">
                    {Object.keys(activeSession.localVars).length === 0 ? (
                      <span className="ub-muted">暂无</span>
                    ) : (
                      Object.entries(activeSession.localVars).map(([k, v]) => (
                        <span key={k} className="ub-badge ub-mono" data-testid="session-var-pill">
                          {k}={v}
                        </span>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            <div>
              <p className="ub-section-label">聊天记录互通（.jsonl）</p>
              <div className="ub-row">
                <input
                  ref={jsonlInputRef}
                  type="file"
                  accept=".jsonl"
                  style={{ display: 'none' }}
                  data-testid="input-import-jsonl"
                  onChange={(e) => void handleImportJsonl(e.target.files)}
                />
                <button
                  type="button"
                  className="ub-btn"
                  onClick={() => jsonlInputRef.current?.click()}
                >
                  导入 .jsonl
                </button>
                <button
                  type="button"
                  className="ub-btn"
                  disabled={!activeSession}
                  onClick={handleExportJsonl}
                >
                  导出 .jsonl
                </button>
              </div>
            </div>

            {activeSession && (
              <div style={{ marginTop: 'auto', paddingTop: 10 }}>
                <button
                  type="button"
                  className="ub-btn ub-btn-ghost"
                  style={{ color: 'var(--ub-danger)', width: '100%' }}
                  onClick={() => {
                    void onDeleteSession(activeSession.id);
                    setDrawerOpen(false);
                  }}
                >
                  删除当前存档
                </button>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};
