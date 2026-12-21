import React, { useRef, useState } from 'react';
import {
  parseCharacterCardBytes,
  type TavernCharacterCard,
} from '@core/tavern/characterCard.js';
import {
  DEFAULT_UNBOUND_PRESET,
  movePresetPromptOrder,
  parseTavernPresetJson,
  togglePresetPromptOrder,
  type TavernPreset,
} from '@core/tavern/preset.js';
import {
  parseQuickReplySetJson,
  type QuickReplySet,
} from '@core/tavern/quickReply.js';
import {
  parseRegexScriptsJson,
  type TavernRegexScript,
} from '@core/tavern/regexPipeline.js';
import {
  parseWorldBookJson,
  type TavernWorldBook,
} from '@core/tavern/worldBook.js';
import type { TavernWorkspaceStore } from '@core/theater/sessionStore.js';

interface TavernHubViewProps {
  workspace: TavernWorkspaceStore;
  presets: TavernPreset[];
  cards: TavernCharacterCard[];
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
  quickReplySets: QuickReplySet[];
  globalVars: Record<string, string>;
  onReload: () => Promise<void>;
  onStartSessionWithCard: (card: TavernCharacterCard, greetingIndex: number) => Promise<void>;
}

export const TavernHubView: React.FC<TavernHubViewProps> = ({
  workspace,
  presets,
  cards,
  worldBooks,
  regexScripts,
  quickReplySets,
  globalVars,
  onReload,
  onStartSessionWithCard,
}) => {
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedPresetId, setExpandedPresetId] = useState<string | null>(null);
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');
  const [qrLabel, setQrLabel] = useState('');
  const [qrMessage, setQrMessage] = useState('');

  const presetRef = useRef<HTMLInputElement | null>(null);
  const cardRef = useRef<HTMLInputElement | null>(null);
  const wbRef = useRef<HTMLInputElement | null>(null);
  const regexRef = useRef<HTMLInputElement | null>(null);
  const qrRef = useRef<HTMLInputElement | null>(null);

  const importPreset = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const preset = parseTavernPresetJson(await file.text(), file.name.replace(/\.json$/i, ''));
      await workspace.savePreset(preset);
      await onReload();
      setExpandedPresetId(preset.id);
      const stripNote =
        preset.strippedCredentialKeys.length > 0
          ? `（已自动剥离 ${preset.strippedCredentialKeys.length} 项内嵌凭据字段）`
          : '';
      setNotice(`已导入预设「${preset.name}」· ${preset.prompts.length} 条提示词块 ${stripNote}`);
    } catch (err) {
      setNotice(`预设导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (presetRef.current) presetRef.current.value = '';
    }
  };

  const importCard = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const card = parseCharacterCardBytes(file.name, bytes);
      await workspace.saveCharacterCard(card);
      await onReload();
      setNotice(
        `已导入角色卡「${card.name}」(${card.specVersion.toUpperCase()}) · ${card.alternateGreetings.length} 个备选开场白${card.embeddedWorldBook ? ` · 含 ${card.embeddedWorldBook.entries.length} 条内嵌世界书` : ''}`,
      );
    } catch (err) {
      setNotice(`角色卡导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (cardRef.current) cardRef.current.value = '';
    }
  };

  const importWorldBook = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const wb = parseWorldBookJson(await file.text(), file.name.replace(/\.json$/i, ''));
      await workspace.saveWorldBook(wb);
      await onReload();
      setNotice(`已导入世界书「${wb.name}」· 共 ${wb.entries.length} 条目`);
    } catch (err) {
      setNotice(`世界书导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (wbRef.current) wbRef.current.value = '';
    }
  };

  const importRegex = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const list = parseRegexScriptsJson(await file.text());
      for (const script of list) {
        await workspace.saveRegexScript(script);
      }
      await onReload();
      setNotice(`已导入 ${list.length} 条酒馆正则规则`);
    } catch (err) {
      setNotice(`正则导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (regexRef.current) regexRef.current.value = '';
    }
  };

  const importQuickReply = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const set = parseQuickReplySetJson(await file.text(), file.name.replace(/\.json$/i, ''));
      await workspace.saveQuickReplySet(set);
      await onReload();
      setNotice(`已导入快捷回复集「${set.name}」· ${set.items.length} 条指令`);
    } catch (err) {
      setNotice(`快捷回复导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (qrRef.current) qrRef.current.value = '';
    }
  };

  const addCustomQuickReply = async () => {
    const lbl = qrLabel.trim();
    const msg = qrMessage.trim();
    if (!lbl || !msg) return;
    const customSetId = 'qrset_unbound_custom';
    const existing = quickReplySets.find((s) => s.id === customSetId);
    const nextItem = {
      id: `qr_${Date.now()}`,
      label: lbl,
      message: msg,
      showLabel: true,
      raw: { label: lbl, message: msg },
    };
    const nextSet: QuickReplySet = existing
      ? { ...existing, items: [...existing.items, nextItem], updatedAt: Date.now() }
      : {
          id: customSetId,
          name: '我的常用快捷回复',
          enabled: true,
          items: [nextItem],
          raw: {},
          updatedAt: Date.now(),
        };
    await workspace.saveQuickReplySet(nextSet);
    setQrLabel('');
    setQrMessage('');
    await onReload();
    setNotice(`已添加快捷回复「${lbl}」，剧场输入框上方可直接点击追加`);
  };

  const addGlobalVar = async () => {
    const k = newVarKey.trim();
    if (!k) return;
    await workspace.saveGlobalVars({ ...globalVars, [k]: newVarVal });
    setNewVarKey('');
    setNewVarVal('');
    await onReload();
  };

  return (
    <div className="ub-container">
      <header className="ub-editorial-hero">
        <div>
          <h2 className="ub-editorial-heading">酒馆工坊</h2>
          <p className="ub-muted" style={{ fontSize: 12.5 }}>
            开放兼容 SillyTavern 角色卡、预设、世界书、正则与快捷回复 · 未知字段原样透传
          </p>
        </div>
      </header>

      {notice && (
        <div
          className="ub-card"
          style={{ borderColor: 'var(--ub-accent-primary)', padding: '12px 14px' }}
          data-testid="tavern-notice"
        >
          <p className="ub-muted" style={{ color: 'var(--ub-text-primary)' }}>
            {notice}
          </p>
        </div>
      )}

      {/* Character Cards */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h3 className="ub-card-title">角色卡（V1 / V2 / V3 JSON & PNG）</h3>
            <p className="ub-muted">自动读取内嵌世界书、备选开场白与正则脚本。</p>
          </div>
          <div>
            <input
              ref={cardRef}
              type="file"
              accept=".png,.json"
              style={{ display: 'none' }}
              data-testid="input-import-card"
              onChange={(e) => void importCard(e.target.files)}
            />
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              data-testid="btn-import-card"
              onClick={() => cardRef.current?.click()}
            >
              + 导入角色卡
            </button>
          </div>
        </div>

        {cards.length === 0 ? (
          <p className="ub-muted">尚未导入角色卡。</p>
        ) : (
          <div className="ub-book-grid">
            {cards.map((card) => (
              <article key={card.id} className="ub-book-card" data-testid="tavern-card-item">
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 10 }}>
                  {card.avatarDataUrl && (
                    <img
                      src={card.avatarDataUrl}
                      alt={card.name}
                      style={{ width: 46, height: 46, borderRadius: 10, objectFit: 'cover' }}
                    />
                  )}
                  <div>
                    <strong>{card.name}</strong>
                    <div className="ub-muted" style={{ fontSize: 12 }}>
                      {card.specVersion.toUpperCase()}
                      {card.embeddedWorldBook ? ` · 内嵌世界书 ${card.embeddedWorldBook.entries.length}` : ''}
                      {card.embeddedRegexScripts.length > 0 ? ` · 正则 ${card.embeddedRegexScripts.length}` : ''}
                    </div>
                  </div>
                </div>
                <div className="ub-row">
                  <button
                    type="button"
                    className="ub-btn ub-btn-primary"
                    data-testid="btn-start-card-session"
                    onClick={() => void onStartSessionWithCard(card, 0)}
                  >
                    以此开局
                  </button>
                  {card.alternateGreetings.length > 0 && (
                    <button
                      type="button"
                      className="ub-btn"
                      onClick={() => void onStartSessionWithCard(card, 1)}
                    >
                      备选开场
                    </button>
                  )}
                  <button
                    type="button"
                    className="ub-btn ub-btn-ghost"
                    onClick={async () => {
                      await workspace.deleteCharacterCard(card.id);
                      await onReload();
                    }}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Presets with Visual Prompt Order & Per-Entry Toggle */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h3 className="ub-card-title">酒馆预设与提示词条编排</h3>
            <p className="ub-muted">支持逐条开关提示词块与调整注入顺序，自动剥离内嵌连接凭据。</p>
          </div>
          <div>
            <input
              ref={presetRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              data-testid="input-import-preset"
              onChange={(e) => void importPreset(e.target.files)}
            />
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              onClick={() => presetRef.current?.click()}
            >
              + 导入预设
            </button>
          </div>
        </div>

        <div className="ub-list-stack">
          {presets.map((p) => {
            const isExpanded = expandedPresetId === p.id;
            const promptMap = new Map(p.prompts.map((item) => [item.identifier, item]));
            const enabledCount = p.order.filter((o) => o.enabled).length;

            return (
              <div
                key={p.id}
                className="ub-book-card"
                data-testid="tavern-preset-item"
              >
                <div className="ub-row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <strong>{p.name}</strong>
                    <div className="ub-muted" style={{ fontSize: 12 }}>
                      已启用 {enabledCount}/{p.order.length} 项 · temp={p.sampling.temperature ?? '默认'} · top_p={p.sampling.top_p ?? '默认'}
                    </div>
                  </div>
                  <div className="ub-row">
                    <button
                      type="button"
                      className="ub-btn"
                      data-testid={`btn-expand-preset-${p.id}`}
                      onClick={() => setExpandedPresetId(isExpanded ? null : p.id)}
                    >
                      {isExpanded ? '收起条目' : '编排条目'}
                    </button>
                    {p.id !== DEFAULT_UNBOUND_PRESET.id && (
                      <button
                        type="button"
                        className="ub-btn ub-btn-ghost"
                        onClick={async () => {
                          await workspace.deletePreset(p.id);
                          await onReload();
                        }}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="ub-prompt-order-list" data-testid="preset-prompt-order-list">
                    {p.order.map((entry, idx) => {
                      const promptMeta = promptMap.get(entry.identifier);
                      return (
                        <div
                          key={`${entry.identifier}-${idx}`}
                          className={`ub-prompt-order-row ${entry.enabled ? '' : 'is-disabled'}`}
                          data-testid="preset-prompt-row"
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong style={{ marginRight: 6 }}>
                              {promptMeta?.name || entry.identifier}
                            </strong>
                            <span className="ub-mono" style={{ color: 'var(--ub-text-muted)' }}>
                              {promptMeta?.marker ? '[槽位]' : `[${promptMeta?.role ?? 'system'}]`}
                            </span>
                          </div>
                          <div className="ub-row" style={{ gap: 5, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="ub-mini-btn"
                              disabled={idx === 0}
                              aria-label="上移"
                              onClick={async () => {
                                await workspace.savePreset(
                                  movePresetPromptOrder(p, entry.identifier, -1),
                                );
                                await onReload();
                              }}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="ub-mini-btn"
                              disabled={idx === p.order.length - 1}
                              aria-label="下移"
                              onClick={async () => {
                                await workspace.savePreset(
                                  movePresetPromptOrder(p, entry.identifier, 1),
                                );
                                await onReload();
                              }}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="ub-mini-btn"
                              data-testid={`btn-toggle-prompt-${entry.identifier}`}
                              onClick={async () => {
                                await workspace.savePreset(
                                  togglePresetPromptOrder(p, entry.identifier),
                                );
                                await onReload();
                              }}
                            >
                              {entry.enabled ? '开' : '关'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Quick Replies */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h3 className="ub-card-title">快捷回复（Quick Replies）</h3>
            <p className="ub-muted">启用后显示在剧场输入框上方，点按即安全填入/追加草稿。</p>
          </div>
          <div>
            <input
              ref={qrRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              data-testid="input-import-qr"
              onChange={(e) => void importQuickReply(e.target.files)}
            />
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              onClick={() => qrRef.current?.click()}
            >
              + 导入快捷回复 JSON
            </button>
          </div>
        </div>

        <div className="ub-row" style={{ marginBottom: 12 }}>
          <input
            className="ub-input"
            style={{ flex: '1 1 120px' }}
            data-testid="input-qr-label"
            placeholder="按钮短名（如：推进一幕）"
            value={qrLabel}
            onChange={(e) => setQrLabel(e.target.value)}
          />
          <input
            className="ub-input"
            style={{ flex: '2 1 200px' }}
            data-testid="input-qr-message"
            placeholder="填入草稿的指令正文"
            value={qrMessage}
            onChange={(e) => setQrMessage(e.target.value)}
          />
          <button
            type="button"
            className="ub-btn"
            data-testid="btn-add-qr"
            onClick={() => void addCustomQuickReply()}
          >
            添加
          </button>
        </div>

        {quickReplySets.length === 0 ? (
          <p className="ub-muted">尚未配置快捷回复集。</p>
        ) : (
          <div className="ub-list-stack">
            {quickReplySets.map((set) => (
              <div key={set.id} className="ub-list-row" data-testid="tavern-qr-set">
                <div>
                  <strong>{set.name}</strong>
                  <div className="ub-muted" style={{ fontSize: 12 }}>
                    {set.items.length} 条指令：{set.items.map((i) => i.label).slice(0, 4).join(' / ')}
                  </div>
                </div>
                <div className="ub-row">
                  <button
                    type="button"
                    className={`ub-btn ${set.enabled ? 'ub-btn-secondary' : 'ub-btn-ghost'}`}
                    onClick={async () => {
                      await workspace.saveQuickReplySet({ ...set, enabled: !set.enabled });
                      await onReload();
                    }}
                  >
                    {set.enabled ? '已启用' : '已停用'}
                  </button>
                  <button
                    type="button"
                    className="ub-btn ub-btn-ghost"
                    onClick={async () => {
                      await workspace.deleteQuickReplySet(set.id);
                      await onReload();
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* World Books */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h3 className="ub-card-title">世界书 / Lorebook</h3>
            <p className="ub-muted">支持常驻条目、主次关键词逻辑、正则触发与深度插入。</p>
          </div>
          <div>
            <input
              ref={wbRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              data-testid="input-import-worldbook"
              onChange={(e) => void importWorldBook(e.target.files)}
            />
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              onClick={() => wbRef.current?.click()}
            >
              + 导入世界书
            </button>
          </div>
        </div>
        {worldBooks.length === 0 ? (
          <p className="ub-muted">尚未导入全局世界书。</p>
        ) : (
          <div className="ub-list-stack">
            {worldBooks.map((wb) => (
              <div key={wb.id} className="ub-list-row" data-testid="tavern-wb-item">
                <div>
                  <strong>{wb.name}</strong>
                  <div className="ub-muted" style={{ fontSize: 12 }}>
                    {wb.entries.length} 条目 · 扫描深度 {wb.scanDepth}
                  </div>
                </div>
                <div className="ub-row">
                  <button
                    type="button"
                    className={`ub-btn ${wb.enabled ? 'ub-btn-secondary' : 'ub-btn-ghost'}`}
                    onClick={async () => {
                      await workspace.saveWorldBook({ ...wb, enabled: !wb.enabled });
                      await onReload();
                    }}
                  >
                    {wb.enabled ? '已启用' : '已停用'}
                  </button>
                  <button
                    type="button"
                    className="ub-btn ub-btn-ghost"
                    onClick={async () => {
                      await workspace.deleteWorldBook(wb.id);
                      await onReload();
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Regex Scripts & Global Vars */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h3 className="ub-card-title">酒馆正则脚本</h3>
            <p className="ub-muted">支持仅显示（markdownOnly）与仅提示词（promptOnly）双管线。</p>
          </div>
          <div>
            <input
              ref={regexRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              data-testid="input-import-regex"
              onChange={(e) => void importRegex(e.target.files)}
            />
            <button
              type="button"
              className="ub-btn ub-btn-primary ub-btn-pill"
              onClick={() => regexRef.current?.click()}
            >
              + 导入正则 JSON
            </button>
          </div>
        </div>
        {regexScripts.length === 0 ? (
          <p className="ub-muted">尚未导入全局正则规则。</p>
        ) : (
          <div className="ub-list-stack">
            {regexScripts.map((rx) => (
              <div key={rx.id} className="ub-list-row">
                <div>
                  <strong>{rx.scriptName}</strong>
                  <div className="ub-muted ub-mono" style={{ fontSize: 12 }}>
                    {rx.findRegex}
                  </div>
                </div>
                <div className="ub-row">
                  <button
                    type="button"
                    className={`ub-btn ${!rx.disabled ? 'ub-btn-secondary' : 'ub-btn-ghost'}`}
                    onClick={async () => {
                      await workspace.saveRegexScript({ ...rx, disabled: !rx.disabled });
                      await onReload();
                    }}
                  >
                    {rx.disabled ? '已停用' : '已启用'}
                  </button>
                  <button
                    type="button"
                    className="ub-btn ub-btn-ghost"
                    onClick={async () => {
                      await workspace.deleteRegexScript(rx.id);
                      await onReload();
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="ub-card">
        <h3 className="ub-card-title" style={{ marginBottom: 10 }}>
          全局变量（&#123;&#123;getglobalvar::key&#125;&#125;）
        </h3>
        <div className="ub-row" style={{ marginBottom: 10 }}>
          <input
            className="ub-input"
            style={{ flex: '1 1 140px' }}
            placeholder="变量名"
            value={newVarKey}
            onChange={(e) => setNewVarKey(e.target.value)}
          />
          <input
            className="ub-input"
            style={{ flex: '2 1 200px' }}
            placeholder="变量值"
            value={newVarVal}
            onChange={(e) => setNewVarVal(e.target.value)}
          />
          <button type="button" className="ub-btn ub-btn-primary" onClick={() => void addGlobalVar()}>
            写入
          </button>
        </div>
        <div className="ub-row">
          {Object.entries(globalVars).map(([k, v]) => (
            <span key={k} className="ub-badge ub-mono">
              {k}={v}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
};
