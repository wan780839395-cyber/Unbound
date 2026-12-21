/**
 * Zero-OOC Film Director Image Generation & Local Compressed Gallery Store.
 *
 * Pure TypeScript (zero React/DOM/Capacitor imports).
 * - Inherits YueJing's core zero-OOC director principles:
 *   1. Scene scope selection: `fragment` (当前片段) / `scene` (智能同场) / `throughMoment` (本幕至此).
 *   2. Strict appearance/outfit lock: only cast members actually present or mentioned in the
 *      selected prose enter the prompt, using their locked appearance & outfit verbatim.
 *   3. Generated images NEVER write back into story facts, memory ledger, or cast bio.
 *   4. Uses `StreamHttpPort` (`UnboundBridge` on native, `/__dev_proxy` on web) so LAN HTTP
 *      image proxies and cloud OpenAI `/images/generations` work without WebView CORS blocks.
 *   5. Compressed binary images are stored in `FilePort` (`Directory.Data` under `cinema/...`),
 *      while lightweight metadata lives in `StoragePort` (`cinema_shots`).
 */

import type { ModelProfile } from '@core/ai/modelProfiles.js';
import { isCleartextApproved, normalizeEndpointUrl } from '@core/net/endpointPolicy.js';
import type { FilePort, StoragePort, StreamHttpPort } from '@core/ports/index.js';
import {
  describeAppearanceCompact,
  type CastDossier,
} from './castDossier.js';
import { extractVisibleNarrativeProse } from './memoryLedger.js';

export type CinemaScope = 'fragment' | 'scene' | 'throughMoment';

export interface CinemaDirectorConfig {
  enabled: boolean;
  scope: CinemaScope;
  stylePreference: string;
  /** Optional dedicated image model profile ID; falls back to first enabled route when null. */
  imageProfileId: string | null;
  imageSize: '1024x1024' | '1024x1792' | '1792x1024';
}

export interface CinemaShotRecord {
  id: string;
  sessionId: string;
  turnId: string | null;
  turnSequence: number | null;
  origin: 'scene-shot' | 'cast-portrait';
  scope: CinemaScope;
  targetCastIds: string[];
  targetCastNames: string[];
  prompt: string;
  filePath: string;
  mimeType: string;
  byteSize: number;
  createdAt: number;
}

export interface BuiltDirectorBrief {
  prompt: string;
  includedCast: CastDossier[];
  sourceExcerpt: string;
  scope: CinemaScope;
  origin: 'scene-shot' | 'cast-portrait';
}

export const DEFAULT_CINEMA_CONFIG: CinemaDirectorConfig = {
  enabled: true,
  scope: 'scene',
  stylePreference: '自然电影光影，细腻出版插画质感，忠实原著世界观与时代服饰',
  imageProfileId: null,
  imageSize: '1024x1024',
};

export const CINEMA_SCOPE_META: Record<CinemaScope, { title: string; detail: string }> = {
  fragment: {
    title: '当前片段',
    detail: '只截取当前选中的原文末尾片段，画面聚焦单个瞬间。',
  },
  scene: {
    title: '智能同场',
    detail: '推荐：带入本幕同一场景可见原文，遇到明显转场分隔线即收住。',
  },
  throughMoment: {
    title: '本幕至此',
    detail: '完整带入本幕从开头至此的可见叙述，保留前后环境呼应。',
  },
};

export function deriveOpenAIImagesUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/images\/generations$/i.test(clean)) return clean;
  if (/\/chat\/completions$/i.test(clean)) {
    return clean.replace(/\/chat\/completions$/i, '/images/generations');
  }
  if (/\/v\d+$/i.test(clean)) return `${clean}/images/generations`;
  return `${clean}/v1/images/generations`;
}

/**
 * Extracts visible scene excerpt according to `scope`, stripping `<think>` and code/HTML cards.
 */
export function selectCinemaSourceExcerpt(rawProse: string, scope: CinemaScope): string {
  const clean = extractVisibleNarrativeProse(rawProse);
  if (!clean) return '';

  const paragraphs = clean
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return clean;
  if (scope === 'fragment') {
    return paragraphs[paragraphs.length - 1];
  }
  if (scope === 'scene') {
    // Walk backwards until a clear scene break (`---`, `***`, `===`) if any
    const collected: string[] = [];
    for (let i = paragraphs.length - 1; i >= 0; i -= 1) {
      const p = paragraphs[i];
      if (/^[-*=~·—]{3,}$/.test(p)) break;
      collected.unshift(p);
    }
    return collected.join('\n\n') || clean;
  }
  return clean;
}

/**
 * Selects only cast members actually mentioned in `excerpt` or marked `present` (for scenes),
 * or the exact target cast member (for `cast-portrait`).
 */
function resolveRelevantCast(
  cast: CastDossier[],
  excerpt: string,
  portraitForCastId?: string | null,
): CastDossier[] {
  if (portraitForCastId) {
    const exact = cast.find((c) => c.id === portraitForCastId);
    return exact ? [exact] : [];
  }
  return cast.filter((c) => {
    const names = [c.name, ...c.aliases].filter(Boolean);
    const mentioned = names.some((n) => excerpt.includes(n));
    return mentioned || c.presence === 'present';
  });
}

/**
 * Builds a strict zero-OOC director prompt for either a story scene shot or a character portrait.
 * Never fabricates genre tropes or alters locked appearance/outfit attributes.
 */
export function buildZeroOocDirectorBrief(options: {
  prose: string;
  scope: CinemaScope;
  cast: CastDossier[];
  stylePreference?: string;
  worldTitle?: string | null;
  portraitForCastId?: string | null;
}): BuiltDirectorBrief {
  const origin: 'scene-shot' | 'cast-portrait' = options.portraitForCastId
    ? 'cast-portrait'
    : 'scene-shot';
  const sourceExcerpt =
    origin === 'cast-portrait'
      ? ''
      : selectCinemaSourceExcerpt(options.prose, options.scope);
  const includedCast = resolveRelevantCast(
    options.cast,
    sourceExcerpt,
    options.portraitForCastId,
  );

  const lines: string[] = [];

  if (origin === 'cast-portrait' && includedCast.length === 1) {
    const target = includedCast[0];
    const appText = describeAppearanceCompact(target.appearance);
    lines.push(`【角色定妆照 · 严格零 OOC】`);
    if (options.worldTitle) lines.push(`作品/世界背景：《${options.worldTitle}》`);
    lines.push(`主角：${target.name}${target.roleTag ? `（${target.roleTag}）` : ''}`);
    if (appText) {
      lines.push(
        `已锁定外貌与穿搭（必须 100% 忠实还原，严禁更改发色、瞳色、衣着或时代风格）：${appText}`,
      );
    }
    if (target.bio) {
      lines.push(`人物气质参考：${target.bio}`);
    }
    lines.push('构图：半身或七分身定妆肖像，自然光影与干净背景，无文字水印，不添加未设定武器或饰品。');
  } else {
    lines.push('【电影导演分镜 · 严格忠实原文与零 OOC】');
    if (options.worldTitle) lines.push(`作品/世界背景：《${options.worldTitle}》`);
    if (sourceExcerpt) {
      lines.push(`【本镜原文依据（只绘制已发生的可见画面，不自行加戏）】\n${sourceExcerpt}`);
    }
    if (includedCast.length > 0) {
      const castLines = includedCast.map((c) => {
        const app = describeAppearanceCompact(c.appearance);
        return `- ${c.name}：${app || '按原文外貌与衣着如实呈现'}${c.appearance.locked ? '【外貌穿搭已锁定，严禁篡改】' : ''}`;
      });
      lines.push(`【在场人物外貌与穿搭锁定】\n${castLines.join('\n')}`);
    }
    lines.push(
      '硬性导演守则：严格保持原文时代背景、服饰与人物外貌一致；不擅自把人物改为无关题材装束；画面不含文字气泡或水印。',
    );
  }

  if (options.stylePreference?.trim()) {
    lines.push(`【画面质感偏好（服从原文与外貌锁定）】${options.stylePreference.trim()}`);
  }

  return {
    prompt: lines.join('\n\n'),
    includedCast,
    sourceExcerpt,
    scope: options.scope,
    origin,
  };
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

function sniffImageMime(bytes: Uint8Array, fallback = 'image/png'): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45
  ) {
    return 'image/webp';
  }
  return fallback;
}

/**
 * Calls an OpenAI-compatible `/images/generations` endpoint via `StreamHttpPort` (zero CORS on native).
 */
export async function generateDirectorImageBytes(options: {
  http: StreamHttpPort;
  profile: ModelProfile;
  apiKey: string | null;
  prompt: string;
  size?: string;
}): Promise<{ bytes: Uint8Array; mimeType: string; revisedPrompt?: string }> {
  const { http, profile, apiKey, prompt, size = '1024x1024' } = options;
  const norm = normalizeEndpointUrl(profile.baseUrl);
  if (!norm.ok) throw new Error(norm.message);
  if (!isCleartextApproved(norm.endpoint, profile.approvedCleartextBaseUrl)) {
    throw new Error(`明文 HTTP 生图端点尚未确认放行：${norm.endpoint.baseUrl}`);
  }

  const url = deriveOpenAIImagesUrl(norm.endpoint.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  let statusCode = 0;
  let bodyText = '';
  let reqError: Error | null = null;

  const handle = await http.startStream(
    {
      url,
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: profile.model,
        prompt,
        n: 1,
        size,
        response_format: 'b64_json',
      }),
      timeoutMs: 120_000,
    },
    {
      onOpen: (ev) => {
        statusCode = ev.status;
      },
      onChunk: (chunk) => {
        bodyText += chunk;
      },
      onError: (err) => {
        reqError = err;
      },
    },
  );
  await handle.completed;

  if (reqError) throw reqError;
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`生图接口返回 HTTP ${statusCode}：${bodyText.slice(0, 200)}`);
  }

  const parsed = JSON.parse(bodyText) as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  };
  const first = parsed.data?.[0];
  if (!first) {
    throw new Error('生图接口未返回有效图片数据（data 为空）。');
  }

  if (first.b64_json) {
    const bytes = base64ToUint8Array(first.b64_json);
    return {
      bytes,
      mimeType: sniffImageMime(bytes),
      revisedPrompt: first.revised_prompt,
    };
  }

  if (first.url && first.url.startsWith('data:')) {
    const mimeMatch = /^data:([^;]+);base64,/.exec(first.url);
    const bytes = base64ToUint8Array(first.url);
    return {
      bytes,
      mimeType: mimeMatch?.[1] || sniffImageMime(bytes),
      revisedPrompt: first.revised_prompt,
    };
  }

  throw new Error('生图接口仅返回外链 URL 而非 base64 数据，离线画廊优先要求 b64_json。');
}

const CINEMA_COL = 'cinema_shots';

/**
 * Local native gallery store: saves compressed image files under `Directory.Data/unbound/cinema/...`
 * via `FilePort` and indexes metadata in `StoragePort`.
 */
export class CinemaGalleryStore {
  constructor(
    private readonly storage: StoragePort,
    private readonly files: FilePort,
  ) {}

  async listShots(sessionId?: string): Promise<CinemaShotRecord[]> {
    const rows = await this.storage.list(CINEMA_COL);
    const all = rows.map((r) => r.payload as unknown as CinemaShotRecord);
    return sessionId ? all.filter((s) => s.sessionId === sessionId) : all;
  }

  async saveShot(input: {
    sessionId: string;
    turnId: string | null;
    turnSequence: number | null;
    origin: 'scene-shot' | 'cast-portrait';
    scope: CinemaScope;
    targetCastIds: string[];
    targetCastNames: string[];
    prompt: string;
    bytes: Uint8Array;
    mimeType: string;
  }): Promise<CinemaShotRecord> {
    const now = Date.now();
    const id = `shot_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const ext =
      input.mimeType.includes('jpeg') || input.mimeType.includes('jpg')
        ? 'jpg'
        : input.mimeType.includes('webp')
          ? 'webp'
          : 'png';
    const filePath = `cinema/${input.sessionId}/${id}.${ext}`;

    await this.files.writeBytes(filePath, input.bytes, input.mimeType);

    const record: CinemaShotRecord = {
      id,
      sessionId: input.sessionId,
      turnId: input.turnId,
      turnSequence: input.turnSequence,
      origin: input.origin,
      scope: input.scope,
      targetCastIds: [...input.targetCastIds],
      targetCastNames: [...input.targetCastNames],
      prompt: input.prompt,
      filePath,
      mimeType: input.mimeType,
      byteSize: input.bytes.byteLength,
      createdAt: now,
    };

    await this.storage.put(CINEMA_COL, id, record as unknown as Record<string, unknown>);
    return record;
  }

  async readShotBytes(record: Pick<CinemaShotRecord, 'filePath'>): Promise<Uint8Array | null> {
    return this.files.readBytes(record.filePath);
  }

  async deleteShot(record: Pick<CinemaShotRecord, 'id' | 'filePath'>): Promise<void> {
    await this.storage.remove(CINEMA_COL, record.id);
    await this.files.remove(record.filePath);
  }
}
