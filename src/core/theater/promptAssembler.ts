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
import {
  chunkCanonText,
  formatRecallPromptBlock,
  recallBranchReunionQuotes,
  runDualHopCanonRecall,
  type CanonPassageChunk,
  type DualHopRecallResult,
} from './canonRecall.js';
import {
  formatCastDossierPromptBlock,
  type CastDossier,
  type StoryInteractionMode,
} from './castDossier.js';
import type { FateRollOutcome } from './fateDice.js';
import {
  formatMemoryLedgerPromptBlock,
  INLINE_MEMORY_PROTOCOL_INSTRUCTION,
  projectBranchMemoryState,
  type SessionMemoryLedger,
} from './memoryLedger.js';

export interface AssemblePromptInput {
  preset: TavernPreset;
  characterCard?: TavernCharacterCard | null;
  canon?: CanonHandoff | null;
  /** Pre-sliced spoiler-safe chunks strictly at or before `canon.chapterIndex`. */
  canonChunks?: CanonPassageChunk[];
  pureTavernMode?: boolean;
  enableCanonRecall?: boolean;
  enableMemoryLedger?: boolean;
  memoryLedger?: SessionMemoryLedger;
  interactionMode?: StoryInteractionMode;
  castDossiers?: CastDossier[];
  fateOutcome?: FateRollOutcome | null;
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
  recallResult: DualHopRecallResult;
  memoryFactCount: number;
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

  const activeCanon = input.pureTavernMode ? null : input.canon;
  const allowCanonRecall = !input.pureTavernMode && input.enableCanonRecall !== false;
  const allowMemoryLedger = !input.pureTavernMode && input.enableMemoryLedger !== false;

  // Dual-hop spoiler-safe canon recall + branch reunion quotes (strictly isolated to current branch)
  let recallResult: DualHopRecallResult = {
    canonHits: [],
    reunionHits: [],
    bridgeTerms: [],
  };
  let recallBlock = '';
  if (allowCanonRecall) {
    const chunks =
      input.canonChunks && input.canonChunks.length > 0
        ? input.canonChunks
        : activeCanon?.excerpt
          ? chunkCanonText(activeCanon.excerpt, activeCanon.chapterIndex, activeCanon.chapterTitle)
          : [];
    const queryText = [lastUserMessage, lastCharMessage.slice(-400)].filter(Boolean).join('\n');
    const canonDualHop =
      activeCanon && chunks.length > 0
        ? runDualHopCanonRecall({
            chunks,
            maxChapterIndex: activeCanon.chapterIndex,
            queryText,
          })
        : { canonHits: [], bridgeTerms: [] };

    const projectedClips = allowMemoryLedger
      ? projectBranchMemoryState(input.memoryLedger).allRecallClips
      : [];
    const reunionHits = recallBranchReunionQuotes({
      clips: projectedClips,
      recentCutoffSequence: Math.max(1, input.history.length - 8),
      actionText: lastUserMessage,
      lastSceneTail: lastCharMessage.slice(-1600),
    });

    recallResult = {
      canonHits: canonDualHop.canonHits,
      reunionHits,
      bridgeTerms: canonDualHop.bridgeTerms,
    };
    recallBlock = formatRecallPromptBlock(activeCanon?.bookTitle ?? null, recallResult);
  }

  // Branch-isolated continuity memory ledger + optional inline recording protocol
  let memoryBlock = '';
  let memoryFactCount = 0;
  if (allowMemoryLedger) {
    const projected = projectBranchMemoryState(input.memoryLedger);
    memoryFactCount = projected.currentFacts.length;
    const ledgerText = formatMemoryLedgerPromptBlock(input.memoryLedger, input.history);
    memoryBlock = [ledgerText, INLINE_MEMORY_PROTOCOL_INSTRUCTION].filter(Boolean).join('\n\n');
  }

  // Slice 3: Cast dossiers (appearance/outfit anti-OOC lock + relationships) & Inline Fate Dice
  const castBlock =
    !input.pureTavernMode &&
    ((input.castDossiers && input.castDossiers.length > 0) ||
      (input.interactionMode && input.interactionMode !== 'roleplay'))
      ? formatCastDossierPromptBlock(input.castDossiers, input.interactionMode ?? 'roleplay')
      : '';
  const fateBlock =
    !input.pureTavernMode && input.fateOutcome ? input.fateOutcome.promptGuidance : '';

  const recentTexts = input.history.map((m) => m.content);
  const activatedLore = scanWorldBooks(
    effectiveWorldBooks,
    recentTexts,
    activeCanon?.excerpt ?? '',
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
  const charBlock = expand(buildCharBlock(input.characterCard, activeCanon));
  const personaBlock = input.persona?.trim() ? expand(`【用户身份】\n${input.persona.trim()}`) : '';

  const messages: PromptChatMessage[] = [];
  let emittedHistory = false;
  let emittedSlice2Context = false;

  const pushSlice2Context = () => {
    if (emittedSlice2Context) return;
    emittedSlice2Context = true;
    if (recallBlock) messages.push({ role: 'system', content: recallBlock });
    if (castBlock) messages.push({ role: 'system', content: castBlock });
    if (memoryBlock) messages.push({ role: 'system', content: memoryBlock });
    if (fateBlock) messages.push({ role: 'system', content: fateBlock });
  };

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
        pushSlice2Context();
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
    pushSlice2Context();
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
    recallResult,
    memoryFactCount,
    localVars,
    globalVars,
  };
}
