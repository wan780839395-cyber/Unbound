/**
 * SillyTavern World Info / Lorebook parser and scanner.
 * Supports object-map entries, array entries, character_book embedded lorebooks,
 * constant entries, regex keys, primary+secondary selective logic, and insertion depth/position.
 * Zero artificial limits on entry count or entry length.
 */

export type WorldBookPosition =
  | 'before_char'
  | 'after_char'
  | 'before_an'
  | 'after_an'
  | 'at_depth';

export type SelectiveLogic = 'AND_ANY' | 'NOT_ALL' | 'NOT_ANY' | 'AND_ALL';

export interface WorldBookEntry {
  uid: string;
  comment: string;
  content: string;
  keys: string[];
  secondaryKeys: string[];
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  selectiveLogic: SelectiveLogic;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  order: number;
  position: WorldBookPosition;
  depth: number;
  role: 'system' | 'user' | 'assistant';
  scanDepth?: number;
  raw: Record<string, unknown>;
}

export interface TavernWorldBook {
  id: string;
  name: string;
  entries: WorldBookEntry[];
  scanDepth: number;
  enabled: boolean;
  raw: Record<string, unknown>;
  updatedAt: number;
}

function mapPosition(raw: unknown): WorldBookPosition {
  if (raw === 'before_char' || raw === 0) return 'before_char';
  if (raw === 'after_char' || raw === 1) return 'after_char';
  if (raw === 'before_an' || raw === 2) return 'before_an';
  if (raw === 'after_an' || raw === 3) return 'after_an';
  if (raw === 'at_depth' || raw === 4) return 'at_depth';
  return 'before_char';
}

function mapSelectiveLogic(raw: unknown): SelectiveLogic {
  if (raw === 1 || raw === 'NOT_ALL') return 'NOT_ALL';
  if (raw === 2 || raw === 'NOT_ANY') return 'NOT_ANY';
  if (raw === 3 || raw === 'AND_ALL') return 'AND_ALL';
  return 'AND_ANY';
}

function mapRole(raw: unknown): 'system' | 'user' | 'assistant' {
  if (raw === 1 || raw === 'user') return 'user';
  if (raw === 2 || raw === 'assistant') return 'assistant';
  return 'system';
}

function toStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function normalizeWorldBookEntry(raw: Record<string, unknown>, fallbackUid: string): WorldBookEntry {
  const keys = toStringList(raw.key ?? raw.keys);
  const secondaryKeys = toStringList(raw.keysecondary ?? raw.secondary_keys);
  const disabledFlag = raw.disable === true || raw.enabled === false;
  const orderNum = Number(raw.order ?? raw.insertion_order ?? 100);
  const depthNum = Number(raw.depth ?? 4);
  const scanDepthVal = raw.scanDepth !== undefined && raw.scanDepth !== null ? Number(raw.scanDepth) : undefined;

  return {
    uid: String(raw.uid ?? raw.id ?? fallbackUid),
    comment: String(raw.comment ?? raw.name ?? ''),
    content: typeof raw.content === 'string' ? raw.content : '',
    keys,
    secondaryKeys,
    enabled: !disabledFlag,
    constant: raw.constant === true,
    selective: raw.selective !== false && secondaryKeys.length > 0,
    selectiveLogic: mapSelectiveLogic(raw.selectiveLogic),
    caseSensitive: raw.caseSensitive === true || raw.case_sensitive === true,
    matchWholeWords: raw.matchWholeWords === true,
    order: Number.isFinite(orderNum) ? orderNum : 100,
    position: mapPosition(raw.position),
    depth: Number.isFinite(depthNum) ? Math.max(0, Math.floor(depthNum)) : 4,
    role: mapRole(raw.role),
    scanDepth: scanDepthVal !== undefined && Number.isFinite(scanDepthVal) ? Math.max(1, Math.floor(scanDepthVal)) : undefined,
    raw,
  };
}

export function parseWorldBookObject(
  input: unknown,
  fallbackName = '导入的世界书',
): TavernWorldBook {
  let rawRoot: Record<string, unknown>;
  let entryObjects: Array<[string, Record<string, unknown>]> = [];

  if (Array.isArray(input)) {
    rawRoot = { entries: input };
    entryObjects = input
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x, idx) => [String(idx), x]);
  } else if (input && typeof input === 'object') {
    rawRoot = input as Record<string, unknown>;
    const rawEntries = rawRoot.entries;
    if (Array.isArray(rawEntries)) {
      entryObjects = rawEntries
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((x, idx) => [String(idx), x]);
    } else if (rawEntries && typeof rawEntries === 'object') {
      entryObjects = Object.entries(rawEntries as Record<string, unknown>)
        .filter((pair): pair is [string, Record<string, unknown>] =>
          Boolean(pair[1] && typeof pair[1] === 'object'),
        );
    }
  } else {
    throw new Error('世界书 JSON 格式无效。');
  }

  const name =
    (typeof rawRoot.name === 'string' && rawRoot.name.trim()) || fallbackName;
  const scanDepthNum = Number(rawRoot.scan_depth ?? rawRoot.scanDepth ?? 8);

  return {
    id: `wb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    entries: entryObjects.map(([k, obj]) => normalizeWorldBookEntry(obj, k)),
    scanDepth: Number.isFinite(scanDepthNum) && scanDepthNum > 0 ? Math.floor(scanDepthNum) : 8,
    enabled: true,
    raw: rawRoot,
    updatedAt: Date.now(),
  };
}

export function parseWorldBookJson(rawJson: string, fallbackName = '导入的世界书'): TavernWorldBook {
  return parseWorldBookObject(JSON.parse(rawJson), fallbackName);
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchSingleKey(
  haystack: string,
  key: string,
  caseSensitive: boolean,
  matchWholeWords: boolean,
): boolean {
  if (!key) return false;
  // Support SillyTavern `/pattern/flags` regex keys
  if (key.startsWith('/') && key.lastIndexOf('/') > 0) {
    const lastSlash = key.lastIndexOf('/');
    const pattern = key.slice(1, lastSlash);
    const flags = key.slice(lastSlash + 1);
    try {
      const safeFlags = flags.replace(/g/g, '');
      return new RegExp(pattern, safeFlags).test(haystack);
    } catch {
      // Fall through to plain substring if regex is malformed
    }
  }

  if (matchWholeWords) {
    try {
      const re = new RegExp(`\\b${escapeRegExp(key)}\\b`, caseSensitive ? '' : 'i');
      return re.test(haystack);
    } catch {
      // Fall through
    }
  }

  if (caseSensitive) {
    return haystack.includes(key);
  }
  return haystack.toLowerCase().includes(key.toLowerCase());
}

export interface ActivatedWorldBookEntry {
  bookId: string;
  bookName: string;
  entry: WorldBookEntry;
  matchedBy: 'constant' | 'keyword';
}

export function scanWorldBooks(
  books: TavernWorldBook[],
  recentMessages: string[],
  extraContextText = '',
): ActivatedWorldBookEntry[] {
  const hits: ActivatedWorldBookEntry[] = [];

  for (const book of books) {
    if (!book.enabled) continue;
    for (const entry of book.entries) {
      if (!entry.enabled || !entry.content.trim()) continue;

      if (entry.constant) {
        hits.push({ bookId: book.id, bookName: book.name, entry, matchedBy: 'constant' });
        continue;
      }

      if (entry.keys.length === 0) continue;

      const depth = entry.scanDepth ?? book.scanDepth;
      const slice = recentMessages.slice(-Math.max(1, depth));
      const corpus = [extraContextText, ...slice].filter(Boolean).join('\n');

      const primaryMatched = entry.keys.some((k) =>
        matchSingleKey(corpus, k, entry.caseSensitive, entry.matchWholeWords),
      );
      if (!primaryMatched) continue;

      if (entry.selective && entry.secondaryKeys.length > 0) {
        const secondaryResults = entry.secondaryKeys.map((k) =>
          matchSingleKey(corpus, k, entry.caseSensitive, entry.matchWholeWords),
        );
        const anySec = secondaryResults.some(Boolean);
        const allSec = secondaryResults.every(Boolean);

        let pass = true;
        switch (entry.selectiveLogic) {
          case 'AND_ANY':
            pass = anySec;
            break;
          case 'AND_ALL':
            pass = allSec;
            break;
          case 'NOT_ANY':
            pass = !anySec;
            break;
          case 'NOT_ALL':
            pass = !allSec;
            break;
        }
        if (!pass) continue;
      }

      hits.push({ bookId: book.id, bookName: book.name, entry, matchedBy: 'keyword' });
    }
  }

  return hits.sort((a, b) => a.entry.order - b.entry.order);
}
