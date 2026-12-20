import { normalizeRegexScript, type TavernRegexScript } from './regexPipeline.js';
import { stripConnectionCredentials } from './sanitize.js';
import { parseWorldBookObject, type TavernWorldBook } from './worldBook.js';

export interface TavernCharacterCard {
  id: string;
  specVersion: 'v1' | 'v2' | 'v3';
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  mesExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  alternateGreetings: string[];
  creatorNotes: string;
  tags: string[];
  embeddedWorldBook?: TavernWorldBook;
  embeddedRegexScripts: TavernRegexScript[];
  avatarDataUrl?: string;
  raw: Record<string, unknown>;
  updatedAt: number;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function decodeBase64Utf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  let binary: string;
  if (typeof atob === 'function') {
    binary = atob(clean);
  } else {
    binary = Buffer.from(clean, 'base64').toString('binary');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function bytesToDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return `data:${mime};base64,${b64}`;
}

/**
 * Extracts SillyTavern `ccv3` or `chara` JSON payload from PNG tEXt / iTXt chunks.
 */
export function extractCardJsonFromPng(bytes: Uint8Array): string {
  if (!isPngBytes(bytes)) {
    throw new Error('不是有效的 PNG 文件。');
  }

  let offset = 8;
  let charaPayload: string | null = null;
  let ccv3Payload: string | null = null;

  const ascii = new TextDecoder('latin1');
  const utf8 = new TextDecoder('utf-8');

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = ascii.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) break;

    if (type === 'tEXt') {
      const chunk = bytes.subarray(dataStart, dataEnd);
      const nul = chunk.indexOf(0);
      if (nul > 0) {
        const keyword = ascii.decode(chunk.subarray(0, nul)).toLowerCase();
        const value = ascii.decode(chunk.subarray(nul + 1));
        if (keyword === 'ccv3') ccv3Payload = value;
        else if (keyword === 'chara') charaPayload = value;
      }
    } else if (type === 'iTXt') {
      const chunk = bytes.subarray(dataStart, dataEnd);
      const nul1 = chunk.indexOf(0);
      if (nul1 > 0 && nul1 + 3 < chunk.length) {
        const keyword = ascii.decode(chunk.subarray(0, nul1)).toLowerCase();
        const compressionFlag = chunk[nul1 + 1];
        if (compressionFlag === 0) {
          // Skip compressionFlag(1), compressionMethod(1), languageTag\0, translatedKeyword\0
          const nul2 = chunk.indexOf(0, nul1 + 3);
          const nul3 = nul2 >= 0 ? chunk.indexOf(0, nul2 + 1) : -1;
          if (nul3 >= 0) {
            const value = utf8.decode(chunk.subarray(nul3 + 1));
            if (keyword === 'ccv3') ccv3Payload = value;
            else if (keyword === 'chara') charaPayload = value;
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // skip 4-byte CRC
  }

  const chosen = ccv3Payload ?? charaPayload;
  if (!chosen) {
    throw new Error('该 PNG 图片中未找到酒馆角色卡数据（chara / ccv3）。');
  }

  const trimmed = chosen.trim();
  if (trimmed.startsWith('{')) {
    return trimmed;
  }
  return decodeBase64Utf8(trimmed);
}

export function parseCharacterCardJson(
  rawJson: string,
  options?: { avatarDataUrl?: string; fallbackName?: string },
): TavernCharacterCard {
  const parsed = JSON.parse(rawJson) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('角色卡 JSON 顶层必须是对象。');
  }

  const sanitizedRoot = stripConnectionCredentials(parsed as Record<string, unknown>).value;
  const spec = typeof sanitizedRoot.spec === 'string' ? sanitizedRoot.spec : '';
  const dataObj =
    sanitizedRoot.data && typeof sanitizedRoot.data === 'object' && !Array.isArray(sanitizedRoot.data)
      ? (sanitizedRoot.data as Record<string, unknown>)
      : sanitizedRoot;

  let specVersion: 'v1' | 'v2' | 'v3' = 'v1';
  if (spec === 'chara_card_v3' || sanitizedRoot.spec_version === '3.0') {
    specVersion = 'v3';
  } else if (spec === 'chara_card_v2' || sanitizedRoot.data) {
    specVersion = 'v2';
  }

  const pickStr = (key: string): string => {
    const val = dataObj[key] ?? sanitizedRoot[key];
    return typeof val === 'string' ? val : '';
  };

  const name = pickStr('name').trim() || options?.fallbackName?.trim() || '未命名角色';
  const altRaw = dataObj.alternate_greetings ?? sanitizedRoot.alternate_greetings;
  const alternateGreetings = Array.isArray(altRaw)
    ? altRaw.map((g) => (typeof g === 'string' ? g : '')).filter(Boolean)
    : [];

  const tagsRaw = dataObj.tags ?? sanitizedRoot.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map((t) => String(t ?? '').trim()).filter(Boolean)
    : [];

  let embeddedWorldBook: TavernWorldBook | undefined;
  const rawBook = dataObj.character_book ?? sanitizedRoot.character_book;
  if (rawBook && typeof rawBook === 'object') {
    try {
      embeddedWorldBook = parseWorldBookObject(rawBook, `${name} · 内嵌世界书`);
    } catch {
      // Tolerant import: ignore malformed optional character_book
    }
  }

  const extensions =
    dataObj.extensions && typeof dataObj.extensions === 'object'
      ? (dataObj.extensions as Record<string, unknown>)
      : {};
  const rawRegexList = Array.isArray(extensions.regex_scripts) ? extensions.regex_scripts : [];
  const embeddedRegexScripts = rawRegexList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => normalizeRegexScript(item, `card_rx_${idx}`))
    .filter((r) => r.findRegex.length > 0);

  return {
    id: `card_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    specVersion,
    name,
    description: pickStr('description'),
    personality: pickStr('personality'),
    scenario: pickStr('scenario'),
    firstMes: pickStr('first_mes'),
    mesExample: pickStr('mes_example'),
    systemPrompt: pickStr('system_prompt'),
    postHistoryInstructions: pickStr('post_history_instructions'),
    alternateGreetings,
    creatorNotes: pickStr('creator_notes'),
    tags,
    embeddedWorldBook,
    embeddedRegexScripts,
    avatarDataUrl: options?.avatarDataUrl,
    raw: sanitizedRoot,
    updatedAt: Date.now(),
  };
}

export function parseCharacterCardBytes(
  fileName: string,
  bytes: Uint8Array,
): TavernCharacterCard {
  const fallbackName = fileName.replace(/\.(png|json)$/i, '');
  if (isPngBytes(bytes)) {
    const jsonText = extractCardJsonFromPng(bytes);
    return parseCharacterCardJson(jsonText, {
      avatarDataUrl: bytesToDataUrl(bytes, 'image/png'),
      fallbackName,
    });
  }
  const jsonText = new TextDecoder('utf-8').decode(bytes);
  return parseCharacterCardJson(jsonText, { fallbackName });
}
