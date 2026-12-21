/**
 * Branch-Isolated Continuity Memory Ledger & Lossless Repair Engine.
 *
 * Design invariants (aligned with YueJing StoryMemoryProtocol / StoryMemoryRepair & Unbound Charter):
 * 1. Saved story prose is immutable source of truth; memory ledger entries are derived and rebuildable.
 * 2. Extraction or repair failure NEVER loses or mutates saved story prose — the turn stays `pending`
 *    until locally recovered or explicitly repaired by the user.
 * 3. Every accepted memory fact MUST carry a verbatim `evidence` quote present in the visible prose
 *    of that turn (excluding `<think>`, fenced code/HTML panels, and quoted dialogue unless verified).
 * 4. Current state is always projected in ascending original `turnSequence` order — NEVER by repair
 *    timestamp — so repairing an older turn cannot overwrite a newer turn's state change.
 * 5. Remote model repair ALWAYS builds a transparent preview first (URL, model, exact messages) and
 *    only sends after explicit user confirmation; never silently auto-retries paid network requests.
 */

import type { PromptChatMessage } from '@core/ai/client.js';
import type { ModelProfile } from '@core/ai/modelProfiles.js';
import { normalizeEndpointUrl } from '@core/net/endpointPolicy.js';
import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';

export type MemoryFactKind = 'possession' | 'agreement' | 'knowledge' | 'location' | 'fact';

export interface BranchMemoryFact {
  kind: MemoryFactKind;
  subject: string;
  value: string;
  evidence: string;
  turnId: string;
  turnSequence: number;
  source: 'inline-protocol' | 'local-recovery' | 'remote-repair';
}

export interface BranchRecallClip {
  entity: string;
  quote: string;
  turnId: string;
  turnSequence: number;
}

export type TurnMemoryStatus = 'done' | 'pending';

export interface TurnMemoryRecord {
  turnId: string;
  turnSequence: number;
  status: TurnMemoryStatus;
  facts: BranchMemoryFact[];
  recallClips: BranchRecallClip[];
  /** Partial verified facts projected for next prompt ONLY (does NOT close a `pending` turn). */
  partialFacts?: BranchMemoryFact[];
  failureReason?: string;
  updatedAt: number;
}

export interface SessionMemoryLedger {
  revision: number;
  turns: Record<string, TurnMemoryRecord>;
}

export interface ProjectedMemoryState {
  currentFacts: Array<{ slotKey: string; fact: BranchMemoryFact }>;
  historicalFacts: BranchMemoryFact[];
  pendingRecords: TurnMemoryRecord[];
  allRecallClips: BranchRecallClip[];
}

export interface MemoryRepairPreview {
  sessionId: string;
  turnId: string;
  turnSequence: number;
  ledgerRevision: number;
  endpointUrl: string;
  model: string;
  provider: ModelProfile['provider'];
  isCleartextHttp: boolean;
  messages: PromptChatMessage[];
  sourceProse: string;
}

export const MEMORY_MARKER_UB = '\n<UB_MEMORY_V1>\n';
export const MEMORY_MARKER_YJ = '\n<YJ_MEMORY_V1>\n';
export const RECALL_MARKER_UB = '\n<UB_RECALL_V1>\n';
export const RECALL_MARKER_YJ = '\n<YJ_RECALL_V1>\n';

const ALL_MARKERS = [
  MEMORY_MARKER_UB,
  MEMORY_MARKER_YJ,
  RECALL_MARKER_UB,
  RECALL_MARKER_YJ,
];

const VALID_KINDS = new Set<MemoryFactKind>([
  'possession',
  'agreement',
  'knowledge',
  'location',
  'fact',
]);

const NEGATION_OR_HYPOTHETICAL_RE =
  /(?:没有|并未|未曾|拒绝|否认|怀疑|听说|据说|传言|传闻|仿佛|似乎|也许|或许|可能|假如|如果|若是|打算|准备|想要|差点|险些|假装|谎称)/;

export function createEmptyMemoryLedger(): SessionMemoryLedger {
  return { revision: 0, turns: {} };
}

/**
 * Strips complete OR partial trailing `<UB_MEMORY_V1>` / `<YJ_MEMORY_V1>` / `<UB_RECALL_V1>`
 * markers during live SSE streaming so raw protocol tokens never flash in story prose.
 */
export function stripStreamingProtocolTail(rawText: string): string {
  let cutIndex = rawText.length;

  for (const marker of ALL_MARKERS) {
    const idx = rawText.indexOf(marker);
    if (idx !== -1 && idx < cutIndex) {
      cutIndex = idx;
    }
  }

  // Also check bare markers at start of string (without leading LF)
  for (const bare of ['<UB_MEMORY_V1>', '<YJ_MEMORY_V1>', '<UB_RECALL_V1>', '<YJ_RECALL_V1>']) {
    const idx = rawText.indexOf(bare);
    if (idx !== -1 && idx < cutIndex) {
      cutIndex = idx;
    }
  }

  // Guard partial trailing prefix like `\n<UB_MEM` during token-by-token streaming
  const candidate = rawText.slice(0, cutIndex);
  for (const marker of [...ALL_MARKERS, '<UB_MEMORY_V1>', '<YJ_MEMORY_V1>']) {
    const maxCheck = Math.min(marker.length - 1, candidate.length);
    for (let len = maxCheck; len >= 2; len -= 1) {
      if (candidate.endsWith(marker.slice(0, len))) {
        return candidate.slice(0, candidate.length - len);
      }
    }
  }

  return candidate;
}

/**
 * Splits a completed model response into visible prose, optional memory JSON block,
 * and optional recall clips JSON block.
 */
export function splitCompletedResponseProtocol(rawText: string): {
  visibleProse: string;
  memoryRaw: string | null;
  recallRaw: string | null;
} {
  const memMatch = /(?:^|\r?\n)<(?:UB|YJ)_MEMORY_V1>\r?\n([\s\S]*)$/.exec(rawText);
  if (!memMatch) {
    const recallOnly = /(?:^|\r?\n)<(?:UB|YJ)_RECALL_V1>\r?\n([\s\S]*)$/.exec(rawText);
    if (!recallOnly) {
      return { visibleProse: rawText, memoryRaw: null, recallRaw: null };
    }
    return {
      visibleProse: rawText.slice(0, recallOnly.index).trimEnd(),
      memoryRaw: null,
      recallRaw: recallOnly[1].trim(),
    };
  }

  const visibleProse = rawText.slice(0, memMatch.index).trimEnd();
  const tail = memMatch[1];
  const recallMatch = /(?:^|\r?\n)<(?:UB|YJ)_RECALL_V1>\r?\n([\s\S]*)$/.exec(tail);
  if (!recallMatch) {
    return {
      visibleProse,
      memoryRaw: tail.trim(),
      recallRaw: null,
    };
  }

  return {
    visibleProse,
    memoryRaw: tail.slice(0, recallMatch.index).trim(),
    recallRaw: recallMatch[1].trim(),
  };
}

/**
 * Strips `<think>...</think>`, fenced code/HTML blocks, and HTML comments so evidence
 * validation only matches genuine visible narrative prose.
 */
export function extractVisibleNarrativeProse(rawProse: string): string {
  return rawProse
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

/**
 * Removes text inside Chinese or ASCII quotation marks (`“...”`, `「...」`, `"..."`)
 * so unverified dialogue / hearsay inside speech quotes is not mistaken for narrator truth.
 */
function stripQuotedDialogue(prose: string): {
  outsideDialogue: string;
  hadQuotedDialogue: boolean;
  hadUnclosedQuote: boolean;
} {
  const pairs: Array<[string, string]> = [
    ['“', '”'],
    ['「', '」'],
    ['『', '』'],
    ['"', '"'],
  ];

  let out = '';
  let i = 0;
  let hadQuotedDialogue = false;
  let unclosed = false;

  while (i < prose.length) {
    const ch = prose[i];
    const pair = pairs.find(([open]) => open === ch);
    if (pair) {
      const closeIdx = prose.indexOf(pair[1], i + 1);
      if (closeIdx === -1) {
        unclosed = true;
        break;
      }
      hadQuotedDialogue = true;
      // Split across closed dialogue boundaries so adjacent narrator sentences stay intact
      out += '\n';
      i = closeIdx + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return { outsideDialogue: out, hadQuotedDialogue, hadUnclosedQuote: unclosed };
}

/**
 * Deterministic slot key used to project the latest state of each tracked entity/item.
 */
export function memorySlotKey(fact: Pick<BranchMemoryFact, 'kind' | 'subject'>): string {
  return `${fact.kind}:${fact.subject.trim()}`;
}

/**
 * Conservative local prose fact extractor:
 * Recognizes clear, affirmative narrator sentences outside speech quotes (possession,
 * transfer, agreements, knowledge, location) with exact verbatim evidence sentences.
 * Never invents facts from negation, hearsay, hypotheticals, or unclosed dialogue.
 */
export function extractLocalDeterministicFacts(
  prose: string,
  turnId: string,
  turnSequence: number,
): { facts: BranchMemoryFact[]; hasAmbiguousContext: boolean } {
  const visible = extractVisibleNarrativeProse(prose);
  if (!visible) return { facts: [], hasAmbiguousContext: false };

  const { outsideDialogue, hadQuotedDialogue, hadUnclosedQuote } = stripQuotedDialogue(visible);
  if (hadUnclosedQuote) {
    return { facts: [], hasAmbiguousContext: true };
  }

  const sentences = outsideDialogue
    .split(/(?<=[。！？\n])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);

  const facts: BranchMemoryFact[] = [];
  const seenSlots = new Set<string>();
  let hasAmbiguousContext = hadQuotedDialogue;

  // Actor token: 1–6 CJK/alnum chars (or 【...】), excluding common punctuation/verbs
  const ACTOR = '(?:【[^】]{1,16}】|我|[\\u4e00-\\u9fff]{1,5})';
  const OBJ = '(?:【[^】]{1,16}】|[\\u4e00-\\u9fffA-Za-z0-9]{1,10})';

  const rules: Array<{
    re: RegExp;
    build: (m: RegExpExecArray, sentence: string) => Omit<BranchMemoryFact, 'turnId' | 'turnSequence' | 'source'> | null;
  }> = [
    // X 从 Y 手里接过了 Z
    {
      re: new RegExp(`(${ACTOR})从(${ACTOR})手里接过了?(${OBJ})`),
      build: (m, sentence) =>
        m[1] === m[2]
          ? null
          : { kind: 'possession', subject: m[3], value: m[1], evidence: sentence },
    },
    // X 把 Z 还给/交给了 Y
    {
      re: new RegExp(`(${ACTOR})把(${OBJ})(?:还给|交给|递给)了?(${ACTOR})`),
      build: (m, sentence) =>
        m[1] === m[3]
          ? null
          : { kind: 'possession', subject: m[2], value: m[3], evidence: sentence },
    },
    // X 拿着 / 接过 / 收起了 Z
    {
      re: new RegExp(`(${ACTOR})(?:拿着|接过了?|收起了?)(${OBJ})`),
      build: (m, sentence) => ({
        kind: 'possession',
        subject: m[2],
        value: m[1],
        evidence: sentence,
      }),
    },
    // X 答应 Y 在...会面
    {
      re: new RegExp(`(${ACTOR})答应(${ACTOR})([^。！？]{2,24})`),
      build: (m, sentence) =>
        m[1] === m[2]
          ? null
          : {
              kind: 'agreement',
              subject: `${m[1]}与${m[2]}的约定`,
              value: `已约定：${m[3].trim()}`,
              evidence: sentence,
            },
    },
    // X 兑现/履行/违背了与 Y 的约定
    {
      re: new RegExp(`(${ACTOR})(兑现|履行|违背|违反)了与(${ACTOR})([^。！？]{0,20})的约定`),
      build: (m, sentence) => ({
        kind: 'agreement',
        subject: `${m[1]}与${m[3]}的约定`,
        value: m[2] === '兑现' || m[2] === '履行' ? '已履行' : '已违背',
        evidence: sentence,
      }),
    },
    // X 知道了 ...
    {
      re: new RegExp(`(${ACTOR})(?:知道了?|得知了?|发现)(${OBJ}在[^。！？]{1,16})`),
      build: (m, sentence) => ({
        kind: 'knowledge',
        subject: `${m[1]}知情`,
        value: m[2].trim(),
        evidence: sentence,
      }),
    },
  ];

  for (const sentence of sentences) {
    // Must appear verbatim in visible prose
    if (!visible.includes(sentence)) continue;
    if (NEGATION_OR_HYPOTHETICAL_RE.test(sentence)) {
      hasAmbiguousContext = true;
      continue;
    }

    for (const rule of rules) {
      const m = rule.re.exec(sentence);
      if (!m) continue;
      const built = rule.build(m, sentence);
      if (!built) continue;
      const key = `${built.kind}:${built.subject}`;
      if (seenSlots.has(key)) {
        // Conflicting update for the same slot inside one sentence set -> mark ambiguous
        hasAmbiguousContext = true;
        continue;
      }
      seenSlots.add(key);
      facts.push({
        ...built,
        turnId,
        turnSequence,
        source: 'local-recovery',
      });
      break;
    }
  }

  return { facts, hasAmbiguousContext };
}

/**
 * Validates model-supplied memory JSON strictly against the turn's visible prose:
 * - Every fact's `evidence` MUST appear verbatim inside `visibleProse`.
 * - Rejects malformed JSON, missing required fields, duplicate conflicting slots, or
 *   `[]` when local deterministic extraction proves an unambiguous state change occurred.
 */
export function validateModelMemoryPayload(options: {
  rawJson: string;
  visibleProse: string;
  turnId: string;
  turnSequence: number;
  source: 'inline-protocol' | 'remote-repair';
}): { ok: true; facts: BranchMemoryFact[] } | { ok: false; reason: string } {
  const { rawJson, visibleProse, turnId, turnSequence, source } = options;
  const cleanProse = extractVisibleNarrativeProse(visibleProse);
  const { outsideDialogue } = stripQuotedDialogue(cleanProse);

  let parsed: unknown;
  try {
    // Allow optional fenced ```json ... ``` wrapper from models during repair
    const stripped = rawJson
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    parsed = JSON.parse(stripped);
  } catch {
    return { ok: false, reason: '记忆整理 JSON 语法无效，已保留正文并记为待补记。' };
  }

  if (!Array.isArray(parsed)) {
    return { ok: false, reason: '记忆整理结果不是 JSON 数组，已保留正文并记为待补记。' };
  }

  const facts: BranchMemoryFact[] = [];
  const seenSlots = new Set<string>();

  for (const item of parsed) {
    if (!item || typeof item !== 'object') {
      return { ok: false, reason: '记忆条目格式无效。' };
    }
    const obj = item as Record<string, unknown>;
    const rawKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : 'fact';
    const kind: MemoryFactKind = VALID_KINDS.has(rawKind as MemoryFactKind)
      ? (rawKind as MemoryFactKind)
      : 'fact';
    const subject = typeof obj.subject === 'string' ? obj.subject.trim() : '';
    const value = typeof obj.value === 'string' ? obj.value.trim() : '';
    const evidence = typeof obj.evidence === 'string' ? obj.evidence.trim() : '';

    if (!subject || !value || !evidence) {
      return { ok: false, reason: '记忆条目缺少 subject / value / evidence 必填字段。' };
    }
    if (!cleanProse.includes(evidence)) {
      return {
        ok: false,
        reason: `引文证据未在正文逐字出现：「${evidence.slice(0, 28)}」`,
      };
    }
    if (!outsideDialogue.includes(evidence) && cleanProse.includes(evidence)) {
      return {
        ok: false,
        reason: `引文仅出现在人物对白引号内，不能直接入账为客观现状：「${evidence.slice(0, 28)}」`,
      };
    }
    if (NEGATION_OR_HYPOTHETICAL_RE.test(evidence)) {
      return {
        ok: false,
        reason: `引文含否定/传闻/假设措辞，不能直接记为既成事实：「${evidence.slice(0, 28)}」`,
      };
    }

    const slot = `${kind}:${subject}`;
    if (seenSlots.has(slot)) {
      return { ok: false, reason: `同一幕对槽位「${slot}」出现冲突重复记录。` };
    }
    seenSlots.add(slot);

    facts.push({
      kind,
      subject,
      value,
      evidence,
      turnId,
      turnSequence,
      source,
    });
  }

  // Guard against silent omission: if model claims `[]` while local deterministic grammar clearly proves a fact
  if (facts.length === 0) {
    const localCheck = extractLocalDeterministicFacts(cleanProse, turnId, turnSequence);
    if (localCheck.facts.length > 0) {
      return {
        ok: false,
        reason: `模型返回空记忆数组，但正文包含明确事实变化（如：${localCheck.facts[0].subject} → ${localCheck.facts[0].value}）。`,
      };
    }
  }

  return { ok: true, facts };
}

/**
 * Validates optional `<UB_RECALL_V1>` / `<YJ_RECALL_V1>` recall clips strictly against visible prose.
 * Invalid clips are safely ignored without failing the turn.
 */
export function validateRecallClipsPayload(
  rawJson: string | null,
  visibleProse: string,
  turnId: string,
  turnSequence: number,
): BranchRecallClip[] {
  if (!rawJson) return [];
  const cleanProse = extractVisibleNarrativeProse(visibleProse);
  let parsed: unknown;
  try {
    const stripped = rawJson
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    parsed = JSON.parse(stripped);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const clips: BranchRecallClip[] = [];
  const seen = new Set<string>();
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const entity = typeof obj.entity === 'string' ? obj.entity.trim() : '';
    const quote = typeof obj.quote === 'string' ? obj.quote.trim() : '';
    if (entity.length < 2 || quote.length < 3) continue;
    if (!quote.includes(entity) || !cleanProse.includes(quote)) continue;
    const key = `${entity}::${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clips.push({ entity, quote, turnId, turnSequence });
  }
  return clips;
}

/**
 * Processes a newly completed assistant turn into a derived `TurnMemoryRecord`.
 * Never mutates the saved prose.
 */
export function evaluateTurnMemory(options: {
  rawResponse: string;
  turnId: string;
  turnSequence: number;
}): { visibleProse: string; record: TurnMemoryRecord } {
  const { rawResponse, turnId, turnSequence } = options;
  const split = splitCompletedResponseProtocol(rawResponse);
  const visibleProse = split.visibleProse;
  const recallClips = validateRecallClipsPayload(
    split.recallRaw,
    visibleProse,
    turnId,
    turnSequence,
  );
  const now = Date.now();

  if (split.memoryRaw !== null) {
    const validated = validateModelMemoryPayload({
      rawJson: split.memoryRaw,
      visibleProse,
      turnId,
      turnSequence,
      source: 'inline-protocol',
    });
    if (validated.ok) {
      return {
        visibleProse,
        record: {
          turnId,
          turnSequence,
          status: 'done',
          facts: validated.facts,
          recallClips,
          updatedAt: now,
        },
      };
    }

    // Protocol failed -> keep prose intact, compute read-only partial facts for next prompt, stay `pending`
    const localPartial = extractLocalDeterministicFacts(visibleProse, turnId, turnSequence);
    return {
      visibleProse,
      record: {
        turnId,
        turnSequence,
        status: 'pending',
        facts: [],
        partialFacts: localPartial.facts.length > 0 ? localPartial.facts : undefined,
        recallClips,
        failureReason: validated.reason,
        updatedAt: now,
      },
    };
  }

  // No inline protocol emitted -> try conservative local extraction
  const local = extractLocalDeterministicFacts(visibleProse, turnId, turnSequence);
  if (local.facts.length > 0 && !local.hasAmbiguousContext) {
    return {
      visibleProse,
      record: {
        turnId,
        turnSequence,
        status: 'done',
        facts: local.facts,
        recallClips,
        updatedAt: now,
      },
    };
  }

  // Mixed turn (deterministic fact + dialogue/hearsay) -> stay pending while keeping verified partialFacts
  if (local.facts.length > 0 && local.hasAmbiguousContext) {
    return {
      visibleProse,
      record: {
        turnId,
        turnSequence,
        status: 'pending',
        facts: [],
        partialFacts: local.facts,
        recallClips,
        failureReason: '本幕同时包含已核实事实与未核实传闻/对白，待确认补记。',
        updatedAt: now,
      },
    };
  }

  return {
    visibleProse,
    record: {
      turnId,
      turnSequence,
      status: 'done',
      facts: [],
      recallClips,
      updatedAt: now,
    },
  };
}

/**
 * Commits a `TurnMemoryRecord` into a ledger immutably and bumps `revision`.
 */
export function upsertTurnMemoryRecord(
  ledger: SessionMemoryLedger | undefined,
  record: TurnMemoryRecord,
): SessionMemoryLedger {
  const base = ledger ?? createEmptyMemoryLedger();
  return {
    revision: base.revision + 1,
    turns: {
      ...base.turns,
      [record.turnId]: record,
    },
  };
}

/**
 * Attempts free local-only recovery for `pending` turns in a session ledger.
 * Only closes a `pending` turn if local deterministic extraction produces unambiguous facts
 * with zero ambiguous hearsay/dialogue context. Never closes mixed turns silently.
 */
export function recoverPendingTurnsLocally(
  ledger: SessionMemoryLedger | undefined,
  messages: ChatTurnMessage[],
): { ledger: SessionMemoryLedger; recoveredCount: number } {
  const base = ledger ?? createEmptyMemoryLedger();
  const msgById = new Map(messages.map((m) => [m.id, m]));
  let nextLedger = base;
  let recoveredCount = 0;

  for (const rec of Object.values(base.turns)) {
    if (rec.status !== 'pending') continue;
    const msg = msgById.get(rec.turnId);
    if (!msg) continue;
    const local = extractLocalDeterministicFacts(msg.content, rec.turnId, rec.turnSequence);
    if (local.facts.length > 0 && !local.hasAmbiguousContext) {
      nextLedger = upsertTurnMemoryRecord(nextLedger, {
        ...rec,
        status: 'done',
        facts: local.facts,
        partialFacts: undefined,
        failureReason: undefined,
        updatedAt: Date.now(),
      });
      recoveredCount += 1;
    }
  }

  return { ledger: nextLedger, recoveredCount };
}

/**
 * Projects current branch state strictly by original `turnSequence` ascending (NOT repair time!).
 * Pending turns with `partialFacts` can project newer facts for the next prompt without closing `pending`.
 */
export function projectBranchMemoryState(
  ledger: SessionMemoryLedger | undefined,
): ProjectedMemoryState {
  if (!ledger) {
    return {
      currentFacts: [],
      historicalFacts: [],
      pendingRecords: [],
      allRecallClips: [],
    };
  }

  const ordered = Object.values(ledger.turns).sort((a, b) => a.turnSequence - b.turnSequence);
  const slotMap = new Map<string, BranchMemoryFact>();
  const historicalFacts: BranchMemoryFact[] = [];
  const pendingRecords: TurnMemoryRecord[] = [];
  const allRecallClips: BranchRecallClip[] = [];

  for (const rec of ordered) {
    if (rec.status === 'pending') {
      pendingRecords.push(rec);
    }
    if (rec.recallClips.length > 0) {
      allRecallClips.push(...rec.recallClips);
    }

    const effectiveFacts =
      rec.status === 'done' ? rec.facts : (rec.partialFacts ?? []);

    for (const fact of effectiveFacts) {
      const slot = memorySlotKey(fact);
      const prev = slotMap.get(slot);
      if (prev) {
        historicalFacts.push(prev);
      }
      slotMap.set(slot, fact);
    }
  }

  const currentFacts = [...slotMap.entries()].map(([slotKey, fact]) => ({ slotKey, fact }));

  return {
    currentFacts,
    historicalFacts,
    pendingRecords,
    allRecallClips,
  };
}

/**
 * Slices a parent session's memory ledger strictly to `turnIdsToKeep` (for non-destructive forking).
 */
export function sliceMemoryLedgerForFork(
  ledger: SessionMemoryLedger | undefined,
  keptTurnIds: Set<string>,
): SessionMemoryLedger {
  if (!ledger) return createEmptyMemoryLedger();
  const nextTurns: Record<string, TurnMemoryRecord> = {};
  for (const [turnId, rec] of Object.entries(ledger.turns)) {
    if (keptTurnIds.has(turnId)) {
      nextTurns[turnId] = {
        ...rec,
        facts: rec.facts.map((f) => ({ ...f })),
        partialFacts: rec.partialFacts?.map((f) => ({ ...f })),
        recallClips: rec.recallClips.map((c) => ({ ...c })),
      };
    }
  }
  return {
    revision: ledger.revision,
    turns: nextTurns,
  };
}

/**
 * Formats projected branch memory + older historical transfers + out-of-window pending prose
 * fallback for prompt assembly.
 */
export function formatMemoryLedgerPromptBlock(
  ledger: SessionMemoryLedger | undefined,
  history: ChatTurnMessage[],
  recentWindowCount = 8,
): string {
  const projected = projectBranchMemoryState(ledger);
  const sections: string[] = [];

  if (projected.currentFacts.length > 0) {
    const lines = projected.currentFacts.map(
      ({ fact }) =>
        `- [${fact.kind}] ${fact.subject}：${fact.value}（第${fact.turnSequence}幕，证据：「${fact.evidence}」）`,
    );
    sections.push(`【本分支当前已核实事实（按原幕次投影，优先于旧历史）】\n${lines.join('\n')}`);
  }

  if (projected.historicalFacts.length > 0) {
    const lines = projected.historicalFacts.map(
      (f) =>
        `- [历史变更 · 第${f.turnSequence}幕] ${f.subject} 曾为 ${f.value}（旧证据：「${f.evidence}」）`,
    );
    sections.push(
      `【本分支历史变更记录（已被后续幕次覆盖，仅供回引，不可当作现状）】\n${lines.join('\n')}`,
    );
  }

  // Fallback: pending turns that moved outside the recent turn window keep their prose visible
  if (projected.pendingRecords.length > 0 && history.length > recentWindowCount) {
    const recentIds = new Set(history.slice(-recentWindowCount).map((m) => m.id));
    const msgById = new Map(history.map((m) => [m.id, m]));
    const fallbackLines: string[] = [];
    for (const pending of projected.pendingRecords) {
      if (recentIds.has(pending.turnId)) continue;
      const msg = msgById.get(pending.turnId);
      if (!msg?.content.trim()) continue;
      fallbackLines.push(`- 第${pending.turnSequence}幕（待补记原文）：${msg.content.trim()}`);
    }
    if (fallbackLines.length > 0) {
      sections.push(`【待整理旧幕原文回退】\n${fallbackLines.join('\n')}`);
    }
  }

  return sections.join('\n\n').trim();
}

export const INLINE_MEMORY_PROTOCOL_INSTRUCTION = [
  '【可选：本分支连续记忆记账协议】',
  '完成剧情正文后，如本幕发生了明确的物品归属变化、约定成立/履行/违背、关键知情或地点变动，可在正文末尾另起一行输出分隔标记 <UB_MEMORY_V1> 并换行附严格 JSON 数组，例如：',
  '<UB_MEMORY_V1>',
  '[{"kind":"possession","subject":"铜钥匙","value":"阿宁","evidence":"阿宁从我手里接过铜钥匙。"}]',
  '规则：kind 仅限 possession / agreement / knowledge / location / fact；evidence 必须是从上面叙述正文中逐字照抄的肯定整句（不可抄对白引号内传闻、不可含否定或猜测）。无明确变动可省略该段。',
].join('\n');

/**
 * Builds a transparent, user-reviewable remote memory repair preview for a single turn.
 * Never sends any network request on its own.
 */
export function buildMemoryRepairPreview(options: {
  sessionId: string;
  turn: ChatTurnMessage;
  turnSequence: number;
  ledgerRevision: number;
  profile: ModelProfile;
}): MemoryRepairPreview {
  const { sessionId, turn, turnSequence, ledgerRevision, profile } = options;
  const norm = normalizeEndpointUrl(profile.baseUrl);
  const endpointUrl = norm.ok ? norm.endpoint.baseUrl : profile.baseUrl;
  const isCleartextHttp = norm.ok ? norm.endpoint.scheme === 'http' : endpointUrl.startsWith('http://');
  const sourceProse = extractVisibleNarrativeProse(turn.content);

  const messages: PromptChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是严格忠实于原文的故事场记校验器。',
        '请只根据下面提供的单幕正文，提取明确的既成事实变化，并输出严格 JSON 数组（不要输出任何解释或多余文字）。',
        '每条字段：{"kind":"possession|agreement|knowledge|location|fact","subject":"主体/物品","value":"当前归属或状态","evidence":"从正文逐字照抄的肯定叙述整句"}。',
        '禁止编造、禁止采纳引号内人物传闻或否定/猜测句；若正文确无明确变化，输出 []。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `【第 ${turnSequence} 幕正文】\n${sourceProse}`,
    },
  ];

  return {
    sessionId,
    turnId: turn.id,
    turnSequence,
    ledgerRevision,
    endpointUrl,
    model: profile.model,
    provider: profile.provider,
    isCleartextHttp,
    messages,
    sourceProse,
  };
}
