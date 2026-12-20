/**
 * Splits a turn's text into standard narrative prose segments and interactive HTML frontend
 * card blocks (SillyTavern status bars / mini UI widgets) that must be isolated inside a
 * restricted `<iframe sandbox="allow-scripts">` without `allow-same-origin`.
 */

export type TurnContentSegment =
  | { kind: 'prose'; text: string }
  | { kind: 'html-card'; html: string; label: string };

const HTML_FENCE_RE = /```(?:html|htm)\s*\r?\n([\s\S]*?)```/gi;
const RAW_HTML_DOC_RE = /(<!doctype\s+html[\s\S]*?<\/html>|<html[\s\S]*?<\/html>)/gi;

function looksLikeFrontendCard(snippet: string): boolean {
  const lower = snippet.toLowerCase();
  return (
    lower.includes('<style') ||
    lower.includes('<script') ||
    lower.includes('<!doctype') ||
    lower.includes('<html') ||
    lower.includes('<div') ||
    lower.includes('<table') ||
    lower.includes('<svg')
  );
}

export function extractTurnSegments(rawText: string): TurnContentSegment[] {
  if (!rawText) return [];

  const segments: TurnContentSegment[] = [];
  let cursor = 0;

  // First pass: fenced ```html ... ``` blocks
  HTML_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTML_FENCE_RE.exec(rawText)) !== null) {
    const before = rawText.slice(cursor, match.index);
    if (before.trim()) {
      segments.push({ kind: 'prose', text: before });
    }
    const code = match[1].trim();
    if (looksLikeFrontendCard(code)) {
      segments.push({ kind: 'html-card', html: code, label: '交互前端卡片（沙盒隔离）' });
    } else {
      segments.push({ kind: 'prose', text: match[0] });
    }
    cursor = match.index + match[0].length;
  }

  const remaining = rawText.slice(cursor);
  if (segments.length > 0) {
    if (remaining.trim()) {
      segments.push({ kind: 'prose', text: remaining });
    }
    return segments;
  }

  // Second pass: raw standalone <!doctype html> / <html> documents emitted directly by regex scripts
  RAW_HTML_DOC_RE.lastIndex = 0;
  let docCursor = 0;
  let docMatch: RegExpExecArray | null;
  while ((docMatch = RAW_HTML_DOC_RE.exec(rawText)) !== null) {
    const before = rawText.slice(docCursor, docMatch.index);
    if (before.trim()) {
      segments.push({ kind: 'prose', text: before });
    }
    segments.push({
      kind: 'html-card',
      html: docMatch[1].trim(),
      label: '交互前端卡片（沙盒隔离）',
    });
    docCursor = docMatch.index + docMatch[0].length;
  }

  if (segments.length > 0) {
    const tail = rawText.slice(docCursor);
    if (tail.trim()) segments.push({ kind: 'prose', text: tail });
    return segments;
  }

  return [{ kind: 'prose', text: rawText }];
}

/**
 * Extracts inline `<think>...</think>` blocks if a model embeds reasoning inside content.
 */
export function splitInlineThinkTags(rawText: string): { reasoning: string; content: string } {
  const thoughts: string[] = [];
  const cleaned = rawText.replace(/<think>([\s\S]*?)<\/think>/gi, (_, inner: string) => {
    const t = inner.trim();
    if (t) thoughts.push(t);
    return '';
  });
  return {
    reasoning: thoughts.join('\n\n'),
    content: cleaned.trimStart(),
  };
}
