/**
 * Pure domain contract for Theater action draft suggestions & quick replies.
 * Ported cleanly from YueJing's `StoryDraftChoiceEdit`:
 * - Selecting a suggestion is strictly local editing (never sends or opens model config).
 * - Never silently overwrites non-empty user drafts.
 * - Never duplicates an already-present trimmed line; never treats substrings as duplicates.
 * - Preserves the exact original draft prefix bytes (including leading/trailing whitespace).
 */

import type { CanonHandoff } from '@core/books/bookStore.js';
import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';

export type DraftChoiceDecision =
  | { kind: 'fill'; nextDraft: string }
  | { kind: 'focus' }
  | { kind: 'offerAppend'; choice: string }
  | { kind: 'ignore' };

export function decideDraftChoiceEdit(
  draft: string,
  choice: string,
  appendConfirmed = false,
): DraftChoiceDecision {
  const normalized = choice.trim();
  if (!normalized || /[\r\n]/.test(normalized)) {
    return { kind: 'ignore' };
  }

  if (draft.length === 0) {
    return { kind: 'fill', nextDraft: normalized };
  }

  const lines = draft.split(/\r?\n|\r/);
  if (lines.some((line) => line.trim() === normalized)) {
    return { kind: 'focus' };
  }

  const isWhitespaceOnly = /^\s+$/.test(draft);
  if (!appendConfirmed && !isWhitespaceOnly) {
    return { kind: 'offerAppend', choice: normalized };
  }

  const endsWithNewline = draft.endsWith('\n') || draft.endsWith('\r');
  return {
    kind: 'fill',
    nextDraft: `${draft}${endsWithNewline ? '' : '\n'}${normalized}`,
  };
}

/**
 * Generates lightweight, genre-neutral local action suggestions based on the current
 * session state (opening vs. ongoing turn). Purely local — zero network requests.
 */
export function buildLocalActionSuggestions(params: {
  canon?: CanonHandoff | null;
  characterName: string;
  messages: ChatTurnMessage[];
}): string[] {
  const lastAssistant = [...params.messages].reverse().find((m) => m.role === 'assistant');

  if (!lastAssistant) {
    if (params.canon) {
      return [
        `顺着《${params.canon.bookTitle}》此刻的局势不动声色地观察四周细节`,
        '主动开口打破眼前的沉默，试探对方真正的意图',
        '暂不表态，先确认退路与身边可借用的线索',
      ];
    }
    return [
      '环顾四周，细看此刻光影、声响与在场之人的神情',
      `向${params.characterName}开口搭话，抛出一个试探性的问题`,
      '按兵不动，静候下一刻的变故发生',
    ];
  }

  const text = lastAssistant.content;
  const suggestions: string[] = [];

  if (/[？?]/.test(text)) {
    suggestions.push('直面刚才的问题，先给出一个有所保留的回答');
  }
  if (/[“"「『]/.test(text)) {
    suggestions.push('追问对方话里的未尽之意，留心其微表情变化');
  }
  suggestions.push('留意现场容易被忽略的细微物件或动静');
  suggestions.push('顺势推进局势，采取一个出人意料的举动');

  return Array.from(new Set(suggestions)).slice(0, 3);
}
