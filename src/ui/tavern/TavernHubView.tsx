import React, { useRef, useState } from 'react';
import {
  parseCharacterCardBytes,
  type TavernCharacterCard,
} from '@core/tavern/characterCard.js';
import {
  DEFAULT_UNBOUND_PRESET,
  parseTavernPresetJson,
  type TavernPreset,
} from '@core/tavern/preset.js';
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
  globalVars,
  onReload,
  onStartSessionWithCard,
}) => {
  const [notice, setNotice] = useState<string | null>(null);
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');

  const presetRef = useRef<HTMLInputElement | null>(null);
  const cardRef = useRef<HTMLInputElement | null>(null);
  const wbRef = useRef<HTMLInputElement | null>(null);
  const regexRef = useRef<HTMLInputElement | null>(null);

  const importPreset = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const preset = parseTavernPresetJson(await file.text(), file.name.replace(/\.json$/i, ''));
      await workspace.savePreset(preset);
      await onReload();
      const stripNote =
        preset.strippedCredentialKeys.length > 0
          ? `（已自动安全剥离 ${preset.strippedCredentialKeys.length} 项内嵌凭据/连接字段）`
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
      setNotice(`已导入世界书「${wb.name}」· 共 ${wb.entries.length} 条目（无条数与字数上限）`);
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
      {notice && (
        <div className="ub-card" style={{ borderColor: 'var(--ub-accent-primary)' }} data-testid="tavern-notice">
          <p className="ub-muted" style={{ color: 'var(--ub-text-primary)' }}>
            {notice}
          </p>
        </div>
      )}

      {/* Character Cards */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h2 className="ub-card-title">酒馆角色卡（V1 / V2 / V3 JSON & PNG）</h2>
            <p className="ub-muted">自动读取内嵌世界书、备选开场白与正则脚本，未知扩展字段原样保留。</p>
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
              className="ub-btn ub-btn-primary"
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
                <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 8 }}>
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
                      {card.embeddedWorldBook ? ` · 内嵌世界书 ${card.embeddedWorldBook.entries.length} 条` : ''}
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
                    以此角色开局
                  </button>
                  {card.alternateGreetings.length > 0 && (
                    <button
                      type="button"
                      className="ub-btn"
                      onClick={() => void onStartSessionWithCard(card, 1)}
                    >
                      备选开场 #1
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

      {/* Presets */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h2 className="ub-card-title">酒馆预设（OpenAI / Chat Completion JSON）</h2>
            <p className="ub-muted">宽容解析全部采样参数与提示词排序，自动剥离内嵌 API Key / 反代地址。</p>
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
              className="ub-btn ub-btn-primary"
              onClick={() => presetRef.current?.click()}
            >
              + 导入预设
            </button>
          </div>
        </div>
        <div className="ub-list-stack">
          {presets.map((p) => (
            <div key={p.id} className="ub-list-row" data-testid="tavern-preset-item">
              <div>
                <strong>{p.name}</strong>
                <div className="ub-muted" style={{ fontSize: 12 }}>
                  {p.prompts.length} 条提示词 · temp={p.sampling.temperature ?? '默认'} · top_p=
                  {p.sampling.top_p ?? '默认'}
                </div>
              </div>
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
          ))}
        </div>
      </section>

      {/* World Books */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h2 className="ub-card-title">世界书 / Lorebook</h2>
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
              className="ub-btn ub-btn-primary"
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
            <h2 className="ub-card-title">酒馆正则脚本</h2>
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
              className="ub-btn ub-btn-primary"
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
        <h2 className="ub-card-title" style={{ marginBottom: 10 }}>
          全局变量（&#123;&#123;getglobalvar::key&#125;&#125;）
        </h2>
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
