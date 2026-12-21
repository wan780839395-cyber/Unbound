import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTheme } from '@app/ThemeProvider.js';
import { fetchProviderModels } from '@core/ai/client.js';
import type {
  AiProviderKind,
  ModelProfile,
  ModelProfileStore,
} from '@core/ai/modelProfiles.js';
import {
  deriveOpenAIChatUrl,
  isCleartextApproved,
  normalizeEndpointUrl,
} from '@core/net/endpointPolicy.js';
import type { AppRuntimePorts, SecretVaultInfo } from '@core/ports/index.js';
import {
  exportUnboundArchiveJson,
  exportUnboundArchiveZip,
  parseOpenArchiveBytes,
} from '@core/archive/openArchive.js';
import type { CinemaGalleryStore } from '@core/theater/cinemaDirector.js';
import type { TavernWorkspaceStore } from '@core/theater/sessionStore.js';
import {
  exportUnboundThemeJson,
  parseThemeImportJson,
} from '@core/theme/stThemeImport.js';

const ACCENT_SWATCHES = [
  { name: '陶朱', color: '#A64B3A', soft: 'rgba(166, 75, 58, 0.14)' },
  { name: '朱砂', color: '#B8432E', soft: 'rgba(184, 67, 46, 0.14)' },
  { name: '青黛', color: '#2F5266', soft: 'rgba(47, 82, 102, 0.14)' },
  { name: '松绿', color: '#2E6B4E', soft: 'rgba(46, 107, 78, 0.14)' },
];

interface SettingsViewProps {
  runtime: AppRuntimePorts;
  profileStore: ModelProfileStore;
  workspace: TavernWorkspaceStore;
  cinemaStore: CinemaGalleryStore;
  profiles: ModelProfile[];
  onProfilesChanged: () => Promise<void>;
  onWorkspaceReload: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  runtime,
  profileStore,
  workspace,
  cinemaStore,
  profiles,
  onProfilesChanged,
  onWorkspaceReload,
}) => {
  const { presetId, tokens, setPresetId, updateOverrides, resetOverrides } = useTheme();

  // New / edit model route form
  const [label, setLabel] = useState('主路线');
  const [provider, setProvider] = useState<AiProviderKind>('openai');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [approvedCleartextBase, setApprovedCleartextBase] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  // Storage & vault self-test
  const [vaultInfo, setVaultInfo] = useState<SecretVaultInfo | null>(null);
  const [diagLog, setDiagLog] = useState('尚未运行读写自检');
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [themeImportNotice, setThemeImportNotice] = useState<string | null>(null);

  useEffect(() => {
    void runtime.vault.getInfo().then(setVaultInfo);
  }, [runtime.vault]);

  const endpointCheck = useMemo(() => normalizeEndpointUrl(baseUrl), [baseUrl]);
  const cleartextReady =
    endpointCheck.ok && isCleartextApproved(endpointCheck.endpoint, approvedCleartextBase);

  const handleBaseUrlChange = (val: string) => {
    setBaseUrl(val);
    setApprovedCleartextBase(null);
    setFetchedModels([]);
  };

  const handleFetchModels = async () => {
    if (!endpointCheck.ok) {
      setRouteNotice(endpointCheck.message);
      return;
    }
    if (!cleartextReady) {
      setRouteNotice('请先确认当前明文 HTTP 地址的风险提示后再拉取模型列表。');
      return;
    }
    setFetchingModels(true);
    setRouteNotice('正在拉取远端模型列表...');
    try {
      const draftProfile: ModelProfile = {
        id: 'draft',
        label,
        provider,
        baseUrl: endpointCheck.endpoint.baseUrl,
        model,
        approvedCleartextBaseUrl: approvedCleartextBase,
        enabled: true,
        priority: profiles.length,
        updatedAt: Date.now(),
      };
      const ids = await fetchProviderModels(runtime.http, draftProfile, apiKey || null);
      setFetchedModels(ids);
      if (ids.length > 0 && !model) setModel(ids[0]);
      setRouteNotice(ids.length > 0 ? `成功拉取 ${ids.length} 个模型` : '接口返回空列表，可手动填写模型名');
    } catch (err) {
      setRouteNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveRoute = async () => {
    if (!endpointCheck.ok) {
      setRouteNotice(endpointCheck.message);
      return;
    }
    if (!cleartextReady) {
      setRouteNotice('明文 HTTP 地址需先勾选确认。');
      return;
    }
    if (!model.trim()) {
      setRouteNotice('请填写或选择模型名称。');
      return;
    }
    try {
      const id = `route_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await profileStore.saveProfile({
        id,
        label: label.trim() || `${provider.toUpperCase()} · ${model.trim()}`,
        provider,
        baseUrl: endpointCheck.endpoint.baseUrl,
        model: model.trim(),
        approvedCleartextBaseUrl: approvedCleartextBase,
        enabled: true,
        priority: profiles.length,
        apiKey,
      });
      setApiKey('');
      setRouteNotice('已保存模型路线（API Key 已独立存入安全密钥库）');
      await onProfilesChanged();
    } catch (err) {
      setRouteNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const runStorageSelfTest = useCallback(async () => {
    try {
      const info = vaultInfo ?? (await runtime.vault.getInfo());
      if (!vaultInfo) setVaultInfo(info);

      const stamp = `verify-${Date.now()}`;
      await runtime.storage.put('m0_probe', 'ping', { stamp, note: '未完本地存储自检' });
      const readBack = await runtime.storage.get('m0_probe', 'ping');

      await runtime.files.writeText('probes/m0-check.txt', `Unbound FilePort OK @ ${stamp}`);
      const fileText = await runtime.files.readText('probes/m0-check.txt');

      await runtime.vault.setSecret('m0_probe_token', `sk-unbound-probe-${stamp}`);
      const secretBack = await runtime.vault.getSecret('m0_probe_token');
      await runtime.vault.deleteSecret('m0_probe_token');

      const ok =
        readBack?.payload?.stamp === stamp &&
        fileText === `Unbound FilePort OK @ ${stamp}` &&
        secretBack === `sk-unbound-probe-${stamp}`;

      setDiagLog(
        ok
          ? `全部通过：Storage(${runtime.storage.backendKind}) + Files(${runtime.files.backendKind}) + Vault(${info.backendKind}) 往返一致`
          : '校验结果不匹配，请检查控制台日志',
      );
    } catch (err) {
      setDiagLog(`自检失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [runtime.files, runtime.storage, runtime.vault, vaultInfo]);

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const collectArchiveSnapshot = async () => {
    const [sessions, presets, characterCards, worldBooks, regexScripts, quickReplySets, globalVars, cinemaShots] =
      await Promise.all([
        workspace.listSessions(),
        workspace.listPresets(),
        workspace.listCharacterCards(),
        workspace.listWorldBooks(),
        workspace.listRegexScripts(),
        workspace.listQuickReplySets(),
        workspace.getGlobalVars(),
        cinemaStore.listShots(),
      ]);
    return {
      sessions,
      presets,
      characterCards,
      worldBooks,
      regexScripts,
      quickReplySets,
      globalVars,
      cinemaShots,
      theme: { presetId, overrides: { customCss: tokens.customCss } },
    };
  };

  const handleExportArchiveJson = async () => {
    setArchiveBusy(true);
    try {
      const snap = await collectArchiveSnapshot();
      const jsonText = exportUnboundArchiveJson(snap);
      triggerDownload(
        new Blob([jsonText], { type: 'application/json; charset=utf-8' }),
        `unbound-archive-${Date.now()}.json`,
      );
      setArchiveNotice(
        `已导出开放归档 JSON（${snap.sessions.length} 局会话 · ${snap.characterCards.length} 角色卡 · ${snap.worldBooks.length} 世界书 · 零 API Key）`,
      );
    } catch (err) {
      setArchiveNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleExportArchiveZip = async () => {
    setArchiveBusy(true);
    try {
      const snap = await collectArchiveSnapshot();
      const attachments: Array<{ path: string; bytes: Uint8Array }> = [];
      for (const shot of snap.cinemaShots) {
        const bytes = await cinemaStore.readShotBytes(shot);
        if (bytes) attachments.push({ path: shot.filePath, bytes });
      }
      const zipBytes = exportUnboundArchiveZip(snap, attachments);
      const zipCopy = new Uint8Array(zipBytes.byteLength);
      zipCopy.set(zipBytes);
      triggerDownload(
        new Blob([zipCopy], { type: 'application/zip' }),
        `unbound-archive-${Date.now()}.zip`,
      );
      setArchiveNotice(
        `已导出便携归档 ZIP（${snap.sessions.length} 局会话 · ${attachments.length} 张本地画廊图 · 零 API Key）`,
      );
    } catch (err) {
      setArchiveNotice(`ZIP 导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleImportOpenArchive = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setArchiveBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseOpenArchiveBytes(bytes);

      if (parsed.kind === 'unbound-archive') {
        const { archive, attachments, strippedCredentialKeys } = parsed;
        for (const p of archive.presets) await workspace.savePreset(p);
        for (const c of archive.characterCards) await workspace.saveCharacterCard(c);
        for (const w of archive.worldBooks) await workspace.saveWorldBook(w);
        for (const r of archive.regexScripts) await workspace.saveRegexScript(r);
        for (const q of archive.quickReplySets) await workspace.saveQuickReplySet(q);
        for (const s of archive.sessions) await workspace.saveSession(s);
        if (Object.keys(archive.globalVars).length > 0) {
          const existingVars = await workspace.getGlobalVars();
          await workspace.saveGlobalVars({ ...existingVars, ...archive.globalVars });
        }
        let restoredImages = 0;
        for (const [relPath, imgBytes] of attachments.entries()) {
          await runtime.files.writeBytes(relPath, imgBytes);
          restoredImages += 1;
        }
        if (archive.cinemaShots) {
          for (const shot of archive.cinemaShots) {
            await runtime.storage.put(
              'cinema_shots',
              shot.id,
              shot as unknown as Record<string, unknown>,
            );
          }
        }
        await onWorkspaceReload();
        const stripNote =
          strippedCredentialKeys.length > 0
            ? `（已安全剥离 ${strippedCredentialKeys.length} 项凭据字段）`
            : '';
        setArchiveNotice(
          `已导入 unbound.archive.v1：${archive.sessions.length} 局会话、${archive.characterCards.length} 角色卡、${archive.worldBooks.length} 世界书、${restoredImages} 张图片${stripNote}`,
        );
      } else {
        const { pkg } = parsed;
        if (pkg.generatedPreset) {
          await workspace.savePreset(pkg.generatedPreset);
        }
        await onWorkspaceReload();
        setArchiveNotice(
          `已导入阅境开放包（${pkg.format}）${pkg.generatedPreset ? `，已转为预设「${pkg.generatedPreset.name}」` : ''}${pkg.cinemaPreset ? ' 并读取电影风格配置' : ''}`,
        );
      }
    } catch (err) {
      setArchiveNotice(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setArchiveBusy(false);
    }
  };

  return (
    <div className="ub-container">
      {/* Model Providers & Fallback Routing */}
      <section className="ub-card">
        <div className="ub-card-header">
          <div>
            <h2 className="ub-card-title">模型路线与备用路由（OpenAI / Gemini / 局域网反代）</h2>
            <p className="ub-muted">
              按优先级依次请求；主路线若报错或超时，未输出正文前自动切换至下一条已启用备用路线。API Key 仅存原生安全密钥库。
            </p>
          </div>
          <span className="ub-badge">{runtime.http.backendKind}</span>
        </div>

        <div className="ub-form-grid">
          <input
            className="ub-input"
            placeholder="路线名称（如：主力 Gemini / 局域网反代）"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <select
            className="ub-select"
            value={provider}
            onChange={(e) => setProvider(e.target.value as AiProviderKind)}
          >
            <option value="openai">OpenAI 兼容协议</option>
            <option value="gemini">Gemini 原生协议</option>
          </select>
        </div>

        <div style={{ marginTop: 10 }}>
          <input
            className="ub-input ub-mono"
            data-testid="input-endpoint-url"
            value={baseUrl}
            onChange={(e) => handleBaseUrlChange(e.target.value)}
            placeholder="https://api.openai.com/v1 或 http://192.168.1.8:8080/v1"
          />
        </div>

        {endpointCheck.ok ? (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="ub-muted ub-mono" style={{ fontSize: 12 }}>
              规范化基础地址：{endpointCheck.endpoint.baseUrl}
              {provider === 'openai' ? ` → ${deriveOpenAIChatUrl(endpointCheck.endpoint.baseUrl)}` : ''}
            </div>
            {endpointCheck.endpoint.requiresCleartextApproval && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  padding: 10,
                  borderRadius: 'var(--ub-radius-control)',
                  background: 'var(--ub-accent-primary-soft)',
                  fontSize: 13,
                }}
              >
                <input
                  type="checkbox"
                  data-testid="checkbox-approve-cleartext"
                  checked={cleartextReady}
                  onChange={(e) =>
                    setApprovedCleartextBase(
                      e.target.checked ? endpointCheck.endpoint.baseUrl : null,
                    )
                  }
                />
                <span>
                  {endpointCheck.endpoint.iosLocalNetworkNote}（仅放行{' '}
                  <code className="ub-mono">{endpointCheck.endpoint.baseUrl}</code>）
                </span>
              </label>
            )}
          </div>
        ) : (
          <p className="ub-muted" style={{ color: 'var(--ub-danger)', marginTop: 8 }}>
            {endpointCheck.message}
          </p>
        )}

        <div className="ub-form-grid" style={{ marginTop: 10 }}>
          <input
            className="ub-input ub-mono"
            type="password"
            placeholder="API Key（无认证局域网反代可留空）"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <input
            className="ub-input ub-mono"
            data-testid="input-model-name"
            placeholder="模型名（可手填或点右侧拉取）"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </div>

        {fetchedModels.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <select
              className="ub-select"
              style={{ width: '100%' }}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {fetchedModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="ub-row" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="ub-btn"
            disabled={!cleartextReady || fetchingModels}
            onClick={() => void handleFetchModels()}
          >
            {fetchingModels ? '拉取中...' : '拉取 /models 列表'}
          </button>
          <button
            type="button"
            className="ub-btn ub-btn-primary"
            data-testid="btn-save-route"
            disabled={!cleartextReady || !model.trim()}
            onClick={() => void handleSaveRoute()}
          >
            添加模型路线
          </button>
        </div>

        {routeNotice && (
          <p className="ub-muted" style={{ marginTop: 8 }}>
            {routeNotice}
          </p>
        )}

        {profiles.length > 0 && (
          <div className="ub-list-stack" style={{ marginTop: 14 }}>
            {profiles.map((p, idx) => (
              <div key={p.id} className="ub-list-row" data-testid="model-route-item">
                <div>
                  <strong>
                    #{idx + 1} {p.label}
                  </strong>
                  <div className="ub-muted ub-mono" style={{ fontSize: 12 }}>
                    [{p.provider}] {p.model} @ {p.baseUrl}
                  </div>
                </div>
                <div className="ub-row">
                  <button
                    type="button"
                    className={`ub-btn ${p.enabled ? 'ub-btn-secondary' : 'ub-btn-ghost'}`}
                    onClick={async () => {
                      await profileStore.saveProfile({
                        ...p,
                        enabled: !p.enabled,
                        keepExistingKey: true,
                      });
                      await onProfilesChanged();
                    }}
                  >
                    {p.enabled ? '启用中' : '已禁用'}
                  </button>
                  <button
                    type="button"
                    className="ub-btn ub-btn-ghost"
                    onClick={async () => {
                      await profileStore.deleteProfile(p.id);
                      await onProfilesChanged();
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

      {/* Theme & Custom CSS */}
      <section className="ub-card">
        <div className="ub-card-header">
          <h2 className="ub-card-title">主题系统与酒馆美化扩展入口</h2>
          <button type="button" className="ub-btn ub-btn-ghost" onClick={resetOverrides}>
            还原默认
          </button>
        </div>

        <div className="ub-row" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={`ub-btn ${presetId === 'paper' ? 'ub-btn-primary' : ''}`}
            data-testid="btn-theme-paper"
            onClick={() => setPresetId('paper')}
          >
            日间 · 素笺
          </button>
          <button
            type="button"
            className={`ub-btn ${presetId === 'ink-night' ? 'ub-btn-primary' : ''}`}
            data-testid="btn-theme-ink"
            onClick={() => setPresetId('ink-night')}
          >
            夜间 · 松烟
          </button>
          {ACCENT_SWATCHES.map((swatch) => (
            <button
              key={swatch.name}
              type="button"
              className="ub-btn"
              onClick={() =>
                updateOverrides({
                  accentPrimary: swatch.color,
                  accentPrimarySoft: swatch.soft,
                })
              }
            >
              <span
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  borderRadius: 99,
                  backgroundColor: swatch.color,
                  marginRight: 6,
                }}
              />
              {swatch.name}
            </button>
          ))}
        </div>

        <div className="ub-row" style={{ marginBottom: 12 }}>
          <label className="ub-muted" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            正文字号
            <input
              type="range"
              min={14}
              max={26}
              value={tokens.readingFontSizePx}
              onChange={(e) => updateOverrides({ readingFontSizePx: Number(e.target.value) })}
            />
            <span className="ub-mono">{tokens.readingFontSizePx}px</span>
          </label>
          <label className="ub-muted" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            圆角
            <input
              type="range"
              min={0}
              max={24}
              value={tokens.radiusCardPx}
              onChange={(e) => updateOverrides({ radiusCardPx: Number(e.target.value) })}
            />
            <span className="ub-mono">{tokens.radiusCardPx}px</span>
          </label>
        </div>

        <label className="ub-muted" style={{ display: 'block', marginBottom: 6 }}>
          自定义 CSS（实时注入并持久化，适配酒馆美化样式扩展）
        </label>
        <textarea
          className="ub-textarea"
          data-testid="input-custom-css"
          placeholder="例如：.ub-turn { border-left: 3px solid var(--ub-accent-primary); }"
          value={tokens.customCss}
          onChange={(e) => updateOverrides({ customCss: e.target.value })}
        />

        <div className="ub-row" style={{ marginTop: 10 }}>
          <label className="ub-btn" style={{ cursor: 'pointer' }}>
            导入酒馆 / 未完主题 (.json)
            <input
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              data-testid="input-import-theme"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.currentTarget.value = '';
                if (!file) return;
                try {
                  const text = await file.text();
                  const parsed = parseThemeImportJson(text, file.name.replace(/\.json$/i, ''));
                  if (parsed.presetId) setPresetId(parsed.presetId);
                  updateOverrides(parsed.overrides);
                  setThemeImportNotice(
                    `已应用${parsed.source === 'sillytavern-theme' ? '酒馆' : '未完'}主题「${parsed.name}」（生效 ${parsed.appliedKeys.length} 项）`,
                  );
                } catch (err) {
                  setThemeImportNotice(
                    `主题导入失败：${err instanceof Error ? err.message : String(err)}`,
                  );
                }
              }}
            />
          </label>
          <button
            type="button"
            className="ub-btn"
            data-testid="btn-export-theme"
            onClick={() => {
              const json = exportUnboundThemeJson(`未完主题-${tokens.name}`, presetId, tokens);
              triggerDownload(
                new Blob([json], { type: 'application/json; charset=utf-8' }),
                `unbound-theme-${presetId}.json`,
              );
              setThemeImportNotice('已导出当前主题包 (.json)');
            }}
          >
            导出当前主题 (.json)
          </button>
        </div>
        {themeImportNotice && (
          <p
            className="ub-muted"
            style={{ marginTop: 8, color: 'var(--ub-accent-secondary)' }}
            data-testid="theme-import-result"
          >
            {themeImportNotice}
          </p>
        )}
      </section>

      {/* Native Storage / Vault Diagnostics */}
      <section className="ub-card">
        <div className="ub-card-header">
          <h2 className="ub-card-title">原生存储 · 文件系统 · 密钥库自检</h2>
          <button
            type="button"
            className="ub-btn ub-btn-primary"
            data-testid="btn-run-storage-probe"
            onClick={() => void runStorageSelfTest()}
          >
            运行往返自检
          </button>
        </div>
        <div className="ub-status-grid" style={{ marginBottom: 10 }}>
          <div className="ub-stat-box">
            <div className="ub-stat-label">结构化存储</div>
            <div className="ub-stat-value ub-mono">{runtime.storage.backendKind}</div>
          </div>
          <div className="ub-stat-box">
            <div className="ub-stat-label">文件存储</div>
            <div className="ub-stat-value ub-mono">{runtime.files.backendKind}</div>
          </div>
          <div className="ub-stat-box">
            <div className="ub-stat-label">安全密钥库</div>
            <div className="ub-stat-value ub-mono">
              {vaultInfo ? `${vaultInfo.backendKind} (${vaultInfo.hardwareBacked ? '硬件级' : '开发隔离'})` : '加载中...'}
            </div>
          </div>
        </div>
        <p className="ub-muted ub-mono" data-testid="storage-probe-result">
          {diagLog}
        </p>
      </section>

      {/* Slice 5: Open Portable Archive & YueJing Open Package Import */}
      <section className="ub-card" data-testid="open-archive-section">
        <div className="ub-card-header">
          <div>
            <h2 className="ub-card-title">开放归档互通（unbound.archive.v1 & 阅境开放包）</h2>
            <p className="ub-muted">
              导出本机全部会话分支、记忆账本、角色档案、酒馆生态资产与画廊图片；永不包含 API Key 或密钥库凭据。
              支持导入未完 JSON/ZIP 归档以及阅境 <code>yuejing.production.v1</code> /{' '}
              <code>yuejing.world.v1</code> 开放包。
            </p>
          </div>
        </div>
        <div className="ub-row">
          <button
            type="button"
            className="ub-btn ub-btn-primary"
            data-testid="btn-export-archive-json"
            disabled={archiveBusy}
            onClick={() => void handleExportArchiveJson()}
          >
            导出开放归档 (.json)
          </button>
          <button
            type="button"
            className="ub-btn"
            data-testid="btn-export-archive-zip"
            disabled={archiveBusy}
            onClick={() => void handleExportArchiveZip()}
          >
            导出便携包 (.zip)
          </button>
          <label className="ub-btn" style={{ cursor: 'pointer' }}>
            导入归档 / 阅境包
            <input
              type="file"
              accept=".json,.zip"
              style={{ display: 'none' }}
              data-testid="input-import-archive"
              onChange={(e) => {
                void handleImportOpenArchive(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </label>
        </div>
        {archiveNotice && (
          <p
            className="ub-muted"
            style={{ marginTop: 10, color: 'var(--ub-accent-secondary)' }}
            data-testid="archive-import-result"
          >
            {archiveNotice}
          </p>
        )}
      </section>
    </div>
  );
};
