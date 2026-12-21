/**
 * Open Portable Archive (`unbound.archive.v1` JSON / ZIP) & YueJing Open Package Importer
 * (`yuejing.production.v1` / `yuejing.world.v1`).
 *
 * Security Red Line (AGENTS.md §2 & §4):
 * - NEVER exports API Keys, auth tokens, or Keychain/KeyStore secrets.
 * - Defensively strips any connection credentials on BOTH export and import.
 * - Permissively preserves unknown third-party fields; zero artificial caps.
 */

import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import type { TavernPreset } from '@core/tavern/preset.js';
import type { QuickReplySet } from '@core/tavern/quickReply.js';
import type { TavernRegexScript } from '@core/tavern/regexPipeline.js';
import { stripConnectionCredentials } from '@core/tavern/sanitize.js';
import type { TavernWorldBook } from '@core/tavern/worldBook.js';
import type { CinemaShotRecord } from '@core/theater/cinemaDirector.js';
import type { TheaterSession } from '@core/theater/sessionStore.js';
import {
  createStoreZipBytes,
  isZipMagic,
  readStoreZipEntries,
  type ZipEntry,
} from './simpleZip.js';

export interface UnboundArchiveV1 {
  format: 'unbound.archive.v1';
  exportedAt: string;
  appVersion: string;
  includesSecrets: false;
  sessions: TheaterSession[];
  presets: TavernPreset[];
  characterCards: TavernCharacterCard[];
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
  quickReplySets: QuickReplySet[];
  globalVars: Record<string, string>;
  cinemaShots?: CinemaShotRecord[];
  theme?: {
    presetId?: string;
    overrides?: Record<string, unknown>;
  };
}

export interface ImportedYueJingPackage {
  format: 'yuejing.production.v1' | 'yuejing.world.v1';
  worldRules?: {
    worldPrompt?: string;
    worldBookPrompt?: string;
    peoplePrompt?: string;
    portraitPrompt?: string;
    calendar?: Record<string, unknown>;
    activity?: unknown;
    extraction?: unknown;
  };
  cinemaPreset?: Record<string, unknown>;
  /** Converted ready-to-use Unbound preset representing the imported YueJing world guidance. */
  generatedPreset?: TavernPreset;
  strippedCredentialKeys: string[];
  raw: Record<string, unknown>;
}

export type ParsedOpenImport =
  | {
      kind: 'unbound-archive';
      archive: UnboundArchiveV1;
      attachments: Map<string, Uint8Array>;
      strippedCredentialKeys: string[];
    }
  | {
      kind: 'yuejing-package';
      pkg: ImportedYueJingPackage;
    };

/**
 * Builds a guaranteed zero-API-Key `unbound.archive.v1` JSON object.
 */
export function buildUnboundArchivePayload(input: {
  sessions: TheaterSession[];
  presets: TavernPreset[];
  characterCards: TavernCharacterCard[];
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
  quickReplySets: QuickReplySet[];
  globalVars: Record<string, string>;
  cinemaShots?: CinemaShotRecord[];
  theme?: { presetId?: string; overrides?: Record<string, unknown> };
  appVersion?: string;
}): UnboundArchiveV1 {
  const rawPayload: UnboundArchiveV1 = {
    format: 'unbound.archive.v1',
    exportedAt: new Date().toISOString(),
    appVersion: input.appVersion ?? '0.2.0',
    includesSecrets: false,
    sessions: input.sessions,
    presets: input.presets,
    characterCards: input.characterCards,
    worldBooks: input.worldBooks,
    regexScripts: input.regexScripts,
    quickReplySets: input.quickReplySets,
    globalVars: input.globalVars,
    cinemaShots: input.cinemaShots ?? [],
    theme: input.theme,
  };

  // Defensively strip any accidental credential keys inside imported third-party raw blobs
  const sanitized = stripConnectionCredentials(rawPayload).value as UnboundArchiveV1;
  sanitized.format = 'unbound.archive.v1';
  sanitized.includesSecrets = false;
  return sanitized;
}

export function exportUnboundArchiveJson(
  input: Parameters<typeof buildUnboundArchivePayload>[0],
): string {
  const payload = buildUnboundArchivePayload(input);
  return JSON.stringify(payload, null, 2);
}

/**
 * Builds a portable `unbound.archive.v1` ZIP containing `archive.json` plus optional local gallery images.
 */
export function exportUnboundArchiveZip(
  input: Parameters<typeof buildUnboundArchivePayload>[0],
  attachments: Array<{ path: string; bytes: Uint8Array }> = [],
): Uint8Array {
  const jsonText = exportUnboundArchiveJson(input);
  const entries: ZipEntry[] = [
    { name: 'archive.json', data: new TextEncoder().encode(jsonText) },
  ];
  for (const att of attachments) {
    const cleanPath = att.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) continue;
    entries.push({ name: `files/${cleanPath}`, data: att.bytes });
  }
  return createStoreZipBytes(entries);
}

function parseYueJingOpenJson(
  obj: Record<string, unknown>,
  strippedKeys: string[],
): ImportedYueJingPackage {
  const format = obj.format === 'yuejing.production.v1' ? 'yuejing.production.v1' : 'yuejing.world.v1';
  const worldObj =
    format === 'yuejing.production.v1' && obj.world && typeof obj.world === 'object'
      ? (obj.world as Record<string, unknown>)
      : format === 'yuejing.world.v1'
        ? obj
        : undefined;
  const cinemaObj =
    format === 'yuejing.production.v1' && obj.cinema && typeof obj.cinema === 'object'
      ? (obj.cinema as Record<string, unknown>)
      : undefined;

  const worldPrompt = typeof worldObj?.worldPrompt === 'string' ? worldObj.worldPrompt.trim() : '';
  const worldBookPrompt =
    typeof worldObj?.worldBookPrompt === 'string' ? worldObj.worldBookPrompt.trim() : '';
  const peoplePrompt =
    typeof worldObj?.peoplePrompt === 'string' ? worldObj.peoplePrompt.trim() : '';
  const portraitPrompt =
    typeof worldObj?.portraitPrompt === 'string' ? worldObj.portraitPrompt.trim() : '';

  const combinedGuidance = [
    worldPrompt && `【世界观规则（导入自阅境）】\n${worldPrompt}`,
    worldBookPrompt && `【世界书衔接指引】\n${worldBookPrompt}`,
    peoplePrompt && `【人物刻画与知情守则】\n${peoplePrompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const now = Date.now();
  const generatedPreset: TavernPreset | undefined = combinedGuidance
    ? {
        id: `preset_yj_${now}_${Math.random().toString(36).slice(2, 6)}`,
        name: `阅境导入预设 · ${new Date(now).toLocaleDateString('zh-CN')}`,
        source: 'imported',
        sampling: { temperature: 0.85, top_p: 0.95 },
        prompts: [
          {
            identifier: 'main',
            name: '阅境世界观与人物守则',
            role: 'system',
            content: combinedGuidance,
            enabled: true,
          },
        ],
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'worldInfoBefore', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'personaDescription', enabled: true },
          { identifier: 'worldInfoAfter', enabled: true },
          { identifier: 'chatHistory', enabled: true },
        ],
        strippedCredentialKeys: strippedKeys,
        raw: { importedFrom: format, world: worldObj ?? null, cinema: cinemaObj ?? null },
        updatedAt: now,
      }
    : undefined;

  return {
    format,
    worldRules: worldObj
      ? {
          worldPrompt: worldPrompt || undefined,
          worldBookPrompt: worldBookPrompt || undefined,
          peoplePrompt: peoplePrompt || undefined,
          portraitPrompt: portraitPrompt || undefined,
          calendar:
            worldObj.calendar && typeof worldObj.calendar === 'object'
              ? (worldObj.calendar as Record<string, unknown>)
              : undefined,
          activity: worldObj.activity,
          extraction: worldObj.extraction,
        }
      : undefined,
    cinemaPreset: cinemaObj,
    generatedPreset,
    strippedCredentialKeys: strippedKeys,
    raw: obj,
  };
}

/**
 * Parses either an `unbound.archive.v1` JSON/ZIP archive OR a YueJing `yuejing.production.v1`
 * / `yuejing.world.v1` open package, automatically stripping any accidental credentials.
 */
export function parseOpenArchiveBytes(bytes: Uint8Array): ParsedOpenImport {
  let jsonText: string;
  const attachments = new Map<string, Uint8Array>();

  if (isZipMagic(bytes)) {
    const entries = readStoreZipEntries(bytes);
    const manifest = entries.find((e) => e.name === 'archive.json');
    if (!manifest) {
      throw new Error('ZIP 归档中缺少 archive.json 清单文件。');
    }
    jsonText = new TextDecoder('utf-8').decode(manifest.data);
    for (const e of entries) {
      if (e.name.startsWith('files/') && e.name.length > 6) {
        attachments.set(e.name.slice(6), e.data);
      }
    }
  } else {
    jsonText = new TextDecoder('utf-8').decode(bytes);
  }

  let parsed: unknown;
  try {
    const cleaned = jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1) : jsonText;
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('归档文件不是有效的 JSON 格式。');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('归档顶层结构必须是 JSON 对象。');
  }

  const sanitized = stripConnectionCredentials(parsed);
  const obj = sanitized.value as Record<string, unknown>;
  const fmt = typeof obj.format === 'string' ? obj.format : '';

  if (fmt === 'unbound.archive.v1') {
    const archive: UnboundArchiveV1 = {
      format: 'unbound.archive.v1',
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
      appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : '0.2.0',
      includesSecrets: false,
      sessions: Array.isArray(obj.sessions) ? (obj.sessions as TheaterSession[]) : [],
      presets: Array.isArray(obj.presets) ? (obj.presets as TavernPreset[]) : [],
      characterCards: Array.isArray(obj.characterCards)
        ? (obj.characterCards as TavernCharacterCard[])
        : [],
      worldBooks: Array.isArray(obj.worldBooks) ? (obj.worldBooks as TavernWorldBook[]) : [],
      regexScripts: Array.isArray(obj.regexScripts) ? (obj.regexScripts as TavernRegexScript[]) : [],
      quickReplySets: Array.isArray(obj.quickReplySets)
        ? (obj.quickReplySets as QuickReplySet[])
        : [],
      globalVars:
        obj.globalVars && typeof obj.globalVars === 'object'
          ? (obj.globalVars as Record<string, string>)
          : {},
      cinemaShots: Array.isArray(obj.cinemaShots) ? (obj.cinemaShots as CinemaShotRecord[]) : [],
      theme:
        obj.theme && typeof obj.theme === 'object'
          ? (obj.theme as UnboundArchiveV1['theme'])
          : undefined,
    };
    return {
      kind: 'unbound-archive',
      archive,
      attachments,
      strippedCredentialKeys: sanitized.strippedKeys,
    };
  }

  if (fmt === 'yuejing.production.v1' || fmt === 'yuejing.world.v1') {
    return {
      kind: 'yuejing-package',
      pkg: parseYueJingOpenJson(obj, sanitized.strippedKeys),
    };
  }

  throw new Error(
    `暂不支持的开放归档格式「${fmt || '未知'}」。支持 unbound.archive.v1（JSON/ZIP）与阅境 yuejing.production.v1 / yuejing.world.v1。`,
  );
}
