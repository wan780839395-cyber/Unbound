import type { PromptChatMessage } from '@core/ai/client.js';
import type { CanonHandoff } from '@core/books/bookStore.js';
import type { TavernCharacterCard } from '@core/tavern/characterCard.js';
import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';
import { expandTavernMacros, type MacroContext } from '@core/tavern/macros.js';
import type { TavernPreset } from '@core/tavern/preset.js';
import {
  applyRegexPipeline,
  REGEX_PLACEMENT,
  type TavernRegexScript,
} from '@core/tavern/regexPipeline.js';
import {
  scanWorldBooks,
  type ActivatedWorldBookEntry,
  type TavernWorldBook,
} from '@core/tavern/worldBook.js';

export interface AssemblePromptInput {
  preset: TavernPreset;
  characterCard?: TavernCharacterCard | null;
  canon?: CanonHandoff | null;
  worldBooks: TavernWorldBook[];
  regexScripts: TavernRegexScript[];
  history: ChatTurnMessage[];
  userName: string;
  characterName: string;
  persona?: string;
  localVars: Record<string, string>;
  globalVars: Record<string, string>;
}

export interface AssembledPromptResult {
  messages: PromptChatMessage[];
  activatedLore: ActivatedWorldBookEntry[];
  localVars: Record<string, string>;
  globalVars: Record<string, string>;
}

function buildCharBlock(
  card: TavernCharacterCard | null | undefined,
  canon: CanonHandoff | null | undefined,
): string {
  const parts: string[] = [];

  if (canon) {
    parts.push(
      `【原著锚点】\n作品：《${canon.bookTitle}》（${canon.author}）\n切入位置：${canon.chapterTitle}\n以下是截至当前已读水位的原著上下文，请严格遵守其世界观、人物设定与已发生事实，禁止剧透未读后续：\n${canon.excerpt}`,
    );
  }

  if (card) {
    if (card.systemPrompt.trim()) parts.push(card.systemPrompt.trim());
    parts.push(`【角色名称】${card.name}`);
    if (card.description.trim()) parts.push(`【角色描述】\n${card.description.trim()}`);
    if (card.personality.trim()) parts.push(`【性格】\n${card.personality.trim()}`);
    if (card.scenario.trim()) parts.push(`【场景设定】\n${card.scenario.trim()}`);
    if (card.mesExample.trim()) parts.push(`【对话示例】\n${card.mesExample.trim()}`);
  }

  return parts.join('\n\n').trim();
}

export function assembleTheaterPrompt(input: AssemblePromptInput): AssembledPromptResult {
  const localVars = { ...input.localVars };
  const globalVars = { ...input.globalVars };

  const lastMessage = input.history[input.history.length - 1]?.content ?? '';
  const lastUserMessage =
    [...input.history].reverse().find((m) => m.role === 'user')?.content ?? '';
  const lastCharMessage =
    [...input.history].reverse().find((m) => m.role === 'assistant')?.content ?? '';

  const macroCtx: MacroContext = {
    charName: input.characterCard?.name || input.characterName,
    userName: input.userName,
    persona: input.persona,
    scenario: input.characterCard?.scenario,
    lastMessage,
    lastUserMessage,
    lastCharMessage,
    localVars,
    globalVars,
  };

  const expand = (raw: string): string => expandTavernMacros(raw, macroCtx);

  const effectiveWorldBooks: TavernWorldBook[] = [...input.worldBooks];
  if (input.characterCard?.embeddedWorldBook) {
    effectiveWorldBooks.push(input.characterCard.embeddedWorldBook);
  }

  const effectiveRegex: TavernRegexScript[] = [
    ...input.regexScripts,
    ...(input.characterCard?.embeddedRegexScripts ?? []),
  ];

  const recentTexts = input.history.map((m) => m.content);
  const activatedLore = scanWorldBooks(
    effectiveWorldBooks,
    recentTexts,
    input.canon?.excerpt ?? '',
  );

  const loreBefore = activatedLore
    .filter((h) => h.entry.position === 'before_char' || h.entry.position === 'before_an')
    .map((h) =>
      applyRegexPipeline(expand(h.entry.content), effectiveRegex, {
        placement: REGEX_PLACEMENT.WORLD_INFO,
        mode: 'prompt',
        expandMacros: expand,
      }),
    )
    .filter(Boolean)
    .join('\n\n');

  const loreAfter = activatedLore
    .filter((h) => h.entry.position === 'after_char' || h.entry.position === 'after_an')
    .map((h) =>
      applyRegexPipeline(expand(h.entry.content), effectiveRegex, {
        placement: REGEX_PLACEMENT.WORLD_INFO,
        mode: 'prompt',
        expandMacros: expand,
      }),
    )
    .filter(Boolean)
    .join('\n\n');

  const loreAtDepth = activatedLore.filter((h) => h.entry.position === 'at_depth');

  // Prepare chat history messages with prompt-mode regex & depth injections
  const totalHistory = input.history.length;
  const historyMessages: PromptChatMessage[] = input.history.map((turn, idx) => {
    const depth = totalHistory - 1 - idx;
    const placement =
      turn.role === 'user' ? REGEX_PLACEMENT.USER_INPUT : REGEX_PLACEMENT.AI_OUTPUT;
    const content = applyRegexPipeline(expand(turn.content), effectiveRegex, {
      placement,
      mode: 'prompt',
      depth,
      expandMacros: expand,
    });
    return {
      role: turn.role,
      content,
    };
  });

  // Inject `at_depth` world book entries into history from the end (depth 0 = end of history)
  for (const hit of loreAtDepth) {
    const text = applyRegexPipeline(expand(hit.entry.content), effectiveRegex, {
      placement: REGEX_PLACEMENT.WORLD_INFO,
      mode: 'prompt',
      expandMacros: expand,
    });
    if (!text.trim()) continue;
    const insertAt = Math.max(0, historyMessages.length - hit.entry.depth);
    historyMessages.splice(insertAt, 0, { role: hit.entry.role, content: text });
  }

  const promptById = new Map(input.preset.prompts.map((p) => [p.identifier, p]));
  const charBlock = expand(buildCharBlock(input.characterCard, input.canon));
  const personaBlock = input.persona?.trim() ? expand(`【用户身份】\n${input.persona.trim()}`) : '';

  const messages: PromptChatMessage[] = [];
  let emittedHistory = false;

  for (const entry of input.preset.order) {
    if (!entry.enabled) continue;
    const prompt = promptById.get(entry.identifier);

    switch (entry.identifier) {
      case 'worldInfoBefore':
        if (loreBefore) messages.push({ role: 'system', content: loreBefore });
        break;
      case 'worldInfoAfter':
        if (loreAfter) messages.push({ role: 'system', content: loreAfter });
        break;
      case 'charDescription':
        if (charBlock) messages.push({ role: 'system', content: charBlock });
        break;
      case 'personaDescription':
        if (personaBlock) messages.push({ role: 'system', content: personaBlock });
        break;
      case 'chatHistory':
        messages.push(...historyMessages);
        emittedHistory = true;
        break;
      default: {
        if (!prompt || prompt.enabled === false) break;
        const expanded = expand(prompt.content).trim();
        if (!expanded) break;
        messages.push({ role: prompt.role, content: expanded });
        break;
      }
    }
  }

  if (!emittedHistory) {
    messages.push(...historyMessages);
  }

  if (input.characterCard?.postHistoryInstructions.trim()) {
    messages.push({
      role: 'system',
      content: expand(input.characterCard.postHistoryInstructions.trim()),
    });
  }

  return {
    messages,
    activatedLore,
    localVars,
    globalVars,
  };
}
