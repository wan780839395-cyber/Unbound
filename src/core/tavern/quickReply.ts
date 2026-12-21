import { stripConnectionCredentials } from './sanitize.js';

/**
 * SillyTavern Quick Reply v2 compatible set & item model.
 * Permissively parses ST Quick Reply JSON files while preserving unknown fields verbatim.
 */

export interface QuickReplyItem {
  id: string;
  label: string;
  message: string;
  title?: string;
  showLabel?: boolean;
  raw: Record<string, unknown>;
}

export interface QuickReplySet {
  id: string;
  name: string;
  enabled: boolean;
  items: QuickReplyItem[];
  raw: Record<string, unknown>;
  updatedAt: number;
}

export function parseQuickReplySetJson(
  rawJson: string,
  fallbackName = '导入的快捷回复集',
): QuickReplySet {
  const parsed = JSON.parse(rawJson) as unknown;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('快捷回复 JSON 格式无效。');
  }

  const sanitized = stripConnectionCredentials(parsed).value;

  let rawRoot: Record<string, unknown>;
  let rawItems: unknown[];

  if (Array.isArray(sanitized)) {
    rawRoot = { name: fallbackName, qrList: sanitized };
    rawItems = sanitized;
  } else {
    rawRoot = sanitized as Record<string, unknown>;
    if (Array.isArray(rawRoot.qrList)) {
      rawItems = rawRoot.qrList;
    } else if (Array.isArray(rawRoot.items)) {
      rawItems = rawRoot.items;
    } else if (typeof rawRoot.label === 'string' || typeof rawRoot.message === 'string') {
      rawItems = [rawRoot];
    } else {
      rawItems = [];
    }
  }

  const name =
    (typeof rawRoot.name === 'string' && rawRoot.name.trim()) || fallbackName;

  const items: QuickReplyItem[] = rawItems
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((item, idx) => {
      const label =
        (typeof item.label === 'string' && item.label.trim()) ||
        (typeof item.title === 'string' && item.title.trim()) ||
        `快捷指令 #${idx + 1}`;
      const message =
        typeof item.message === 'string'
          ? item.message
          : typeof item.content === 'string'
            ? item.content
            : '';
      return {
        id: String(item.id ?? `qr_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`),
        label,
        message,
        title: typeof item.title === 'string' ? item.title : undefined,
        showLabel: item.showLabel !== false,
        raw: item,
      };
    })
    .filter((item) => item.message.trim().length > 0 || item.label.length > 0);

  return {
    id: `qrset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    enabled: true,
    items,
    raw: rawRoot,
    updatedAt: Date.now(),
  };
}
