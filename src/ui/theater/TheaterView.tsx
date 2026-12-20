import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  streamWithFallbackRouting,
  type ActiveGenerationHandle,
  type RouteAttemptEntry,
} from '@core/ai/client.js';
import type { ModelProfile, ModelProfileStore } from '@core/ai/modelProfiles.js';
import { createSseParser, extractOpenAISseDelta } from '@core/ai/sseParser.js';
import type { AppRuntimePorts, StreamHttpHandle } from '@core/ports/index.js';
import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import {
  parseChatJsonl,
  serializeChatJsonl,
  type ChatTurnMessage,
} from '@core/tavern/chatJsonl.js';
import { expandTavernMacros } from '@core/tavern/macros.js';
import { DEFAULT_UNBOUND_PRESET, type TavernPreset } from '@core/tavern/preset.js';
import {
  applyRegexPipeline,
  REGEX_PLACEMENT,
  type TavernRegexScript,
} from '@core/tavern/regexPipeline.js';
import type { TavernWorldBook } from '@core/tavern/worldBook.js';
import {
  extractTurnSegments,
  splitInlineThinkTags,
} from '@core/theater/frontendCardDetector.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';
import type { TavernWorkspaceStore, TheaterSession } from '@core/theater/sessionStore.js';
import { SandboxedHtmlCard } from '@ui/sandbox/SandboxedHtmlCard.js';

interface TheaterViewProps {
  runtime: AppRuntimePorts;
  workspace: TavernWorkspaceStore;
  profileStore: ModelProfileStore;
  sessions: TheaterSession[];
  activeSessionId: string | null;
  presets: TavernPreset[];
  cards: TavernCharacterCard[];
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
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
  profileStore,
  sessions,
  activeSessionId,
  presets,
  cards,
  worldBooks,
  regexScripts,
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

  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [statusLine, setStatusLine] = useState('单滚动源锚点已启用 · 随时可写下你的行动');
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [showContextPanel, setShowContextPanel] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const activeGenRef = useRef<ActiveGenerationHandle | StreamHttpHandle | null>(null);
  const jsonlInputRef = useRef<HTMLInputElement | null>(null);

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
      if (streaming) return;

      const enabledProfiles = profiles.filter((p) => p.enabled);
      if (enabledProfiles.length === 0) {
        setStatusLine('尚未配置可用模型路线，请点击右侧「配置模型」或先使用「演示流」验证。');
        return;
      }

      const routes: RouteAttemptEntry[] = await Promise.all(
        enabledProfiles.map(async (profile) => ({
          profile,
          apiKey: await profileStore.getProfileApiKey(profile.id),
        })),
      );

      // Build history excluding the placeholder turn being generated
      const promptHistory = targetAssistantMsgId
        ? baseSession.messages.filter((m) => m.id !== targetAssistantMsgId)
        : baseSession.messages;

      const assembled = assembleTheaterPrompt({
        preset: activePreset,
        characterCard: activeCard,
        canon: baseSession.canon,
        worldBooks: activeWorldBooks,
        regexScripts,
        history: promptHistory,
        userName: baseSession.userName,
        characterName: baseSession.characterName,
        persona: baseSession.persona,
        localVars: baseSession.localVars,
        globalVars,
      });

      const assistantId = targetAssistantMsgId ?? `msg_${Date.now()}_ai`;
      const existingTarget = targetAssistantMsgId
        ? baseSession.messages.find((m) => m.id === targetAssistantMsgId)
        : null;

      let workingSession: TheaterSession;
      if (existingTarget) {
        const nextSwipes = [...existingTarget.swipes, ''];
        const nextSwipeIdx = nextSwipes.length - 1;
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
      setStatusLine(
        `已装配 ${assembled.messages.length} 条上下文（命中 ${assembled.activatedLore.length} 条世界书），准备流式输出...`,
      );

      let latestSession = workingSession;
      let rawAcc = '';
      let reasoningAcc = '';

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
            setStatusLine(`主路线「${from.label}」失败（${reason}），已自动切换备用路线「${to.label}」...`);
          },
          onDelta: (delta) => {
            rawAcc += delta.content;
            reasoningAcc += delta.reasoning;
            const split = splitInlineThinkTags(rawAcc);
            const combinedReasoning = [reasoningAcc, split.reasoning].filter(Boolean).join('\n\n');
            const displayContent = split.content;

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
            setStatusLine(
              `生成完成 · ${summary.profile.label}（${summary.chunkCount} 分片 · 命中 ${assembled.activatedLore.length} 条世界书）`,
            );
            void onSaveSession(latestSession);
          },
          onError: (err) => {
            activeGenRef.current = null;
            setStreaming(false);
            setStatusLine(`生成失败：${err.message}`);
          },
        },
      );

      activeGenRef.current = handle;
      await handle.completed;
    },
    [
      activeCard,
      activePreset,
      activeWorldBooks,
      globalVars,
      onSaveGlobalVars,
      onSaveSession,
      profileStore,
      profiles,
      regexScripts,
      runtime.http,
      streaming,
    ],
  );

  const handleSendAction = useCallback(async () => {
    if (streaming) return;
    let session = activeSession;
    if (!session) {
      session = await onCreateFreeSession();
    }

    const text = draft.trim();
    if (!text) return;
    setDraft('');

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
  }, [activeSession, draft, onCreateFreeSession, onSaveSession, streaming, triggerModelGeneration]);

  // Built-in local streaming demo (works offline on Android/iOS without Vite dev server,
  // and hits real Vite `/__dev_mock_sse` HTTP chunked stream on Windows Web preview)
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
      setStatusLine('正在运行本地离线流式演示（真实对话请在「设置」配置模型路线）...');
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
        if (!aborted) {
          applyChunk('data: [DONE]\n\n');
        }
        activeGenRef.current = null;
        setStreaming(false);
        setStatusLine(
          aborted
            ? '已中止离线演示流'
            : `离线演示完成 · 共解析 ${chunks} 块 SSE 分片（可在「设置」接入真实模型）`,
        );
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
      const updated: TheaterSession = {
        ...activeSession,
        messages: activeSession.messages.filter((m) => m.id !== msgId),
      };
      await onSaveSession(updated);
    },
    [activeSession, onSaveSession],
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
            onSuggestDraft={(suggested) =>
              setDraft((prev) => (prev.trim() ? `${prev}\n${suggested}` : suggested))
            }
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
      {/* Top Theater Control Bar */}
      <div className="ub-theater-header">
        <div className="ub-row">
          <select
            className="ub-select"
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
            className="ub-btn"
            data-testid="btn-new-session"
            onClick={() => void onCreateFreeSession()}
          >
            + 新会话
          </button>
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            onClick={() => setShowContextPanel((v) => !v)}
          >
            {showContextPanel ? '收起设定' : '预设 / 世界书 / 变量'}
          </button>
        </div>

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
            className="ub-btn ub-btn-ghost"
            onClick={() => jsonlInputRef.current?.click()}
          >
            导入 .jsonl
          </button>
          <button
            type="button"
            className="ub-btn ub-btn-ghost"
            disabled={!activeSession}
            onClick={handleExportJsonl}
          >
            导出 .jsonl
          </button>
          {enabledProfileCount === 0 && (
            <button type="button" className="ub-btn ub-btn-secondary" onClick={onGoSettings}>
              配置模型路线
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Session Context & Tavern Bindings Drawer */}
      {showContextPanel && activeSession && (
        <div className="ub-card" style={{ margin: '0 14px 10px', padding: 14 }}>
          <div className="ub-row" style={{ marginBottom: 10 }}>
            <label className="ub-muted">
              当前预设：
              <select
                className="ub-select"
                style={{ marginLeft: 6 }}
                value={activeSession.presetId}
                onChange={(e) => void onSaveSession({ ...activeSession, presetId: e.target.value })}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ub-muted">
              绑定角色卡：
              <select
                className="ub-select"
                style={{ marginLeft: 6 }}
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
            <button
              type="button"
              className="ub-btn ub-btn-ghost"
              style={{ color: 'var(--ub-danger)' }}
              onClick={() => void onDeleteSession(activeSession.id)}
            >
              删除本局存档
            </button>
          </div>

          {activeSession.canon && (
            <div className="ub-stat-box" style={{ marginBottom: 10 }}>
              <div className="ub-stat-label">
                已绑定原著锚点：《{activeSession.canon.bookTitle}》 · {activeSession.canon.chapterTitle}
              </div>
              <div className="ub-muted" style={{ fontSize: 12 }}>
                已截取 {activeSession.canon.excerpt.length} 字截至当前已读水位的原著上下文（不剧透后续章节）。
              </div>
            </div>
          )}

          <div className="ub-row">
            <span className="ub-muted">本局变量：</span>
            {Object.keys(activeSession.localVars).length === 0 ? (
              <span className="ub-muted">暂无（可通过酒馆宏或沙盒卡片写入）</span>
            ) : (
              Object.entries(activeSession.localVars).map(([k, v]) => (
                <span key={k} className="ub-badge ub-mono" data-testid="session-var-pill">
                  {k}={v}
                </span>
              ))
            )}
          </div>
        </div>
      )}

      {/* Status bar */}
      <div className="ub-theater-statusbar" data-testid="theater-status">
        <span>{statusLine}</span>
        <span className="ub-mono">
          {pinnedToBottom ? '底部跟随' : '回看保护中'} · 路线 {enabledProfileCount}
        </span>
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
              <p className="ub-muted" style={{ marginBottom: 12 }}>
                这一幕尚未落笔。可以在下方写下你的行动，或者先点「离线演示流」体验实时流式输出。
              </p>
              <button
                type="button"
                className="ub-btn"
                data-testid="btn-demo-stream"
                onClick={() => void runOfflineDemoStream()}
              >
                触发离线演示流
              </button>
            </div>
          ) : (
            activeSession.messages.map((turn, idx) => {
              const depth = activeSession.messages.length - 1 - idx;
              const isEditing = editingMsgId === turn.id;
              return (
                <article
                  key={turn.id}
                  className={`ub-turn ${turn.role === 'user' ? 'ub-turn-user' : ''}`}
                  data-testid="theater-turn"
                >
                  <div className="ub-turn-meta">
                    <strong>{turn.name}</strong>
                    <div className="ub-row" style={{ gap: 6 }}>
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
                      {turn.role === 'assistant' && !streaming && (
                        <button
                          type="button"
                          className="ub-mini-btn"
                          onClick={() => void triggerModelGeneration(activeSession, turn.id)}
                        >
                          重生成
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
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Uncapped Action Composer */}
      <div className="ub-composer">
        <textarea
          className="ub-composer-input"
          data-testid="input-theater-action"
          placeholder="写下你的行动、对话或命运转折…（不设字数上限，Shift+Enter 换行）"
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
          {!streaming ? (
            <>
              <button
                type="button"
                className="ub-btn ub-btn-primary"
                data-testid="btn-send-action"
                disabled={!draft.trim()}
                onClick={() => void handleSendAction()}
              >
                发送推进
              </button>
              <button
                type="button"
                className="ub-btn ub-btn-ghost"
                data-testid="btn-trigger-offline-sse"
                onClick={() => void runOfflineDemoStream()}
              >
                演示流
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ub-btn ub-btn-secondary"
              data-testid="btn-abort-stream"
              onClick={() => void abortGeneration()}
            >
              中止
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
