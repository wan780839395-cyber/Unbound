/**
 * Spoiler-Safe Dual-Hop Original Book Recall & Branch Reunion Quote Recall.
 *
 * Pure TypeScript, 100% offline, zero external dependencies, zero artificial file/book caps.
 * - Uses deterministic 512-dim hashed character unigram + adjacent bigram vectors (inspired by
 *   YueJing's LocalStoryEmbedding) for unsegmented CJK + Latin matching.
 * - Enforces a strict read-watermark barrier: unread chapters/passages beyond the user's
 *   reading position are NEVER indexed or recalled.
 * - Hop 1 matches the current action + recent scene tail against read-so-far passages.
 * - Hop 2 extracts salient non-generic bridge terms from Hop 1 hits and retrieves earlier
 *   connected foreshadowing / lore passages without duplicating Hop 1 chunks.
 * - Branch reunion recall retrieves verbatim quotes strictly from the CURRENT branch's own
 *   memory clips (never sibling branches), explicitly marked as textual mentions rather than
 *   proven current truth or shared character knowledge.
 */

import type { ParsedTxtBook } from '@core/books/txtParser.js';
import type { BranchRecallClip } from './memoryLedger.js';

export interface CanonPassageChunk {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  text: string;
}

export interface CanonRecallHit {
  chunk: CanonPassageChunk;
  hop: 1 | 2;
  score: number;
  matchedTerms: string[];
}

export interface ReunionQuoteHit {
  turnSequence: number;
  entity: string;
  quote: string;
  reason: '本轮行动提及' | '上一幕正文提及';
}

export interface DualHopRecallResult {
  canonHits: CanonRecallHit[];
  reunionHits: ReunionQuoteHit[];
  bridgeTerms: string[];
}

const VECTOR_DIMS = 512;

const GENERIC_TERMS = new Set([
  '大家', '别人', '旁人', '来人', '有人', '某人', '对方', '那人', '此人', '众人', '自己', '人家',
  '人们', '我们', '咱们', '你们', '他们', '她们', '它们', '那位', '这位', '那个', '这个', '所有',
  '什么', '怎么', '为什么', '哪里', '这里', '那里', '现在', '刚才', '然后', '但是', '因为', '所以',
  '如果', '已经', '可以', '没有', '不是', '知道', '看见', '听见', '时候', '地方', '东西', '事情',
  '一个', '一些', '一下', '一起', '开始', '继续', '直接', '突然', '慢慢', '轻轻', '微微', '看着',
  '说道', '问道', '笑道', '点了', '点头', '摇头', '转身', '起身', '走去', '过来', '过去', '出来',
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'they', 'them', 'their', 'what',
  'when', 'where', 'which', 'about', 'into', 'your', 'some', 'someone', 'anyone', 'everyone',
]);

function isWordChar(code: number): boolean {
  // ASCII 0-9, A-Z, a-z
  if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
    return true;
  }
  // CJK Unified Ideographs + Extensions basic block
  if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
    return true;
  }
  return false;
}

/**
 * Deterministic 512-dim hashed character unigram + adjacent bigram embedding.
 * Preserves Chinese proper nouns and compound locations without needing a segmenter.
 */
export function computeLocalTextVector(text: string): Float64Array {
  const bins = new Float64Array(VECTOR_DIMS);
  const lower = text.toLowerCase();
  let prev = -1;

  for (let i = 0; i < lower.length; i += 1) {
    const code = lower.charCodeAt(i);
    if (!isWordChar(code)) {
      prev = -1;
      continue;
    }
    const uni = Math.imul(code, 2654435761) >>> 0;
    bins[uni >>> 23] += 0.5;
    if (prev >= 0) {
      const bi = Math.imul(Math.imul(prev, 16777619) ^ code, 2246822519) >>> 0;
      bins[bi >>> 23] += 2.0;
    }
    prev = code;
  }
  return bins;
}

export function cosineSimilarity(a: Float64Array, b: Float64Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Splits a single chapter or excerpt into coherent paragraph-grouped chunks for retrieval.
 */
export function chunkCanonText(
  text: string,
  chapterIndex: number,
  chapterTitle: string,
  targetChunkChars = 320,
): CanonPassageChunk[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const paragraphs = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const chunks: CanonPassageChunk[] = [];
  let buffer = '';
  let seq = 0;

  const flush = () => {
    const trimmed = buffer.trim();
    if (!trimmed) return;
    chunks.push({
      id: `ch${chapterIndex}_p${seq}`,
      chapterIndex,
      chapterTitle,
      text: trimmed,
    });
    seq += 1;
    buffer = '';
  };

  for (const para of paragraphs) {
    if (buffer.length > 0 && buffer.length + para.length + 1 > targetChunkChars) {
      flush();
    }
    buffer = buffer ? `${buffer}\n${para}` : para;
    if (buffer.length >= targetChunkChars) {
      flush();
    }
  }
  flush();
  return chunks;
}

/**
 * Builds spoiler-safe chunks from a parsed TXT book strictly up to `maxChapterIndex` (inclusive).
 * Chapters strictly beyond `maxChapterIndex` are NEVER included.
 */
export function buildSpoilerSafeTxtChunks(
  parsed: ParsedTxtBook,
  maxChapterIndex: number,
  targetChunkChars = 320,
): CanonPassageChunk[] {
  if (parsed.chapters.length === 0) return [];
  const safeMax = Math.max(0, Math.min(maxChapterIndex, parsed.chapters.length - 1));
  const out: CanonPassageChunk[] = [];
  for (let i = 0; i <= safeMax; i += 1) {
    const ch = parsed.chapters[i];
    const body = parsed.text.slice(ch.startOffset, ch.endOffset).trim();
    if (!body) continue;
    out.push(...chunkCanonText(body, ch.index, ch.title, targetChunkChars));
  }
  return out;
}

/**
 * Extracts salient CJK / Latin candidate terms from text for Hop-2 bridge expansion.
 */
export function extractSalientTerms(text: string, limit = 12): string[] {
  const counts = new Map<string, number>();

  // 1. Explicitly bracketed proper names/titles: 《...》, 【...】, 「...」
  const bracketRe = /[《【「『]([^》】」』]{2,12})[》】」』]/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(text)) !== null) {
    const term = m[1].trim();
    if (term && !GENERIC_TERMS.has(term.toLowerCase())) {
      counts.set(term, (counts.get(term) ?? 0) + 4);
    }
  }

  // 2. Latin/alphanumeric tokens (length >= 3)
  const latinRe = /[A-Za-z][A-Za-z0-9_-]{2,20}/g;
  while ((m = latinRe.exec(text)) !== null) {
    const term = m[0];
    if (!GENERIC_TERMS.has(term.toLowerCase())) {
      counts.set(term, (counts.get(term) ?? 0) + 2);
    }
  }

  // 3. CJK 2-char and 3-char sliding tokens across continuous CJK runs
  const cjkRuns = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let len = 2; len <= 3; len += 1) {
      if (run.length < len) continue;
      for (let i = 0; i <= run.length - len; i += 1) {
        const gram = run.slice(i, i + len);
        if (GENERIC_TERMS.has(gram)) continue;
        counts.set(gram, (counts.get(gram) ?? 0) + (len === 3 ? 1.5 : 1));
      }
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term]) => term);
}

function findMatchedTerms(queryTerms: string[], targetText: string): string[] {
  const hits: string[] = [];
  for (const term of queryTerms) {
    if (term.length >= 2 && targetText.includes(term)) {
      hits.push(term);
    }
  }
  return hits;
}

/**
 * Dual-Hop Spoiler-Safe Canon Recall:
 * - Filters `chunks` by `maxChapterIndex` defensively so unread chapters can NEVER leak.
 * - Hop 1 ranks read chunks against `queryText` (vector cosine + lexical overlap bonus).
 * - Hop 2 extracts salient bridge terms from Hop 1 winners (excluding terms already present
 *   in the initial query) and retrieves connected earlier/sibling read passages.
 */
export function runDualHopCanonRecall(options: {
  chunks: CanonPassageChunk[];
  maxChapterIndex: number;
  queryText: string;
  hop1TopK?: number;
  hop2TopK?: number;
  minScore?: number;
}): { canonHits: CanonRecallHit[]; bridgeTerms: string[] } {
  const {
    chunks,
    maxChapterIndex,
    queryText,
    hop1TopK = 3,
    hop2TopK = 2,
    minScore = 0.08,
  } = options;

  const trimmedQuery = queryText.trim();
  if (!trimmedQuery || chunks.length === 0) {
    return { canonHits: [], bridgeTerms: [] };
  }

  // Strict spoiler barrier: never consider any chunk after maxChapterIndex
  const safeChunks = chunks.filter((c) => c.chapterIndex <= maxChapterIndex);
  if (safeChunks.length === 0) {
    return { canonHits: [], bridgeTerms: [] };
  }

  const queryVec = computeLocalTextVector(trimmedQuery);
  const queryTerms = extractSalientTerms(trimmedQuery, 16);
  const chunkVecs = safeChunks.map((c) => computeLocalTextVector(c.text));

  // Hop 1: Direct semantic + lexical recall
  const hop1Scored = safeChunks
    .map((chunk, idx) => {
      const cos = cosineSimilarity(queryVec, chunkVecs[idx]);
      const matched = findMatchedTerms(queryTerms, chunk.text);
      const lexicalBonus = Math.min(0.35, matched.length * 0.07);
      return {
        chunk,
        idx,
        score: cos + lexicalBonus,
        matchedTerms: matched,
      };
    })
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score || a.chunk.chapterIndex - b.chunk.chapterIndex);

  const hop1Winners = hop1Scored.slice(0, hop1TopK);
  const pickedIds = new Set(hop1Winners.map((w) => w.chunk.id));

  const canonHits: CanonRecallHit[] = hop1Winners.map((w) => ({
    chunk: w.chunk,
    hop: 1,
    score: Number(w.score.toFixed(4)),
    matchedTerms: w.matchedTerms.slice(0, 5),
  }));

  if (hop1Winners.length === 0 || hop2TopK <= 0) {
    return { canonHits, bridgeTerms: [] };
  }

  // Hop 2: Bridge expansion from Hop 1 winners into connected read-so-far passages
  const hop1CombinedText = hop1Winners.map((w) => w.chunk.text).join('\n');
  const queryTermSet = new Set(queryTerms);
  const candidateBridge = extractSalientTerms(hop1CombinedText, 24).filter(
    (t) => !queryTermSet.has(t),
  );
  const bridgeTerms = candidateBridge.slice(0, 10);

  if (bridgeTerms.length === 0) {
    return { canonHits, bridgeTerms: [] };
  }

  const bridgeVec = computeLocalTextVector(bridgeTerms.join(' '));
  const hop2Scored = safeChunks
    .map((chunk, idx) => {
      if (pickedIds.has(chunk.id)) return null;
      const matched = findMatchedTerms(bridgeTerms, chunk.text);
      if (matched.length === 0) return null;
      const cos = cosineSimilarity(bridgeVec, chunkVecs[idx]);
      const score = cos + Math.min(0.4, matched.length * 0.1);
      return {
        chunk,
        score,
        matchedTerms: matched,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.score >= minScore)
    .sort((a, b) => b.score - a.score || a.chunk.chapterIndex - b.chunk.chapterIndex);

  for (const w of hop2Scored.slice(0, hop2TopK)) {
    pickedIds.add(w.chunk.id);
    canonHits.push({
      chunk: w.chunk,
      hop: 2,
      score: Number(w.score.toFixed(4)),
      matchedTerms: w.matchedTerms.slice(0, 5),
    });
  }

  return { canonHits, bridgeTerms };
}

/**
 * Branch Reunion Quote Recall:
 * Retrieves verbatim recall clips strictly from the CURRENT branch's older turns
 * (`turnSequence < recentCutoffSequence`) whose entity is mentioned in the player's
 * current action (priority 2) or the latest scene prose tail (priority 1).
 */
export function recallBranchReunionQuotes(options: {
  clips: BranchRecallClip[];
  recentCutoffSequence: number;
  actionText: string;
  lastSceneTail: string;
  maxTotal?: number;
  maxPerEntity?: number;
}): ReunionQuoteHit[] {
  const {
    clips,
    recentCutoffSequence,
    actionText,
    lastSceneTail,
    maxTotal = 4,
    maxPerEntity = 2,
  } = options;

  if (recentCutoffSequence <= 1 || clips.length === 0) return [];

  const matched = clips
    .filter((c) => c.turnSequence < recentCutoffSequence && c.entity.trim().length >= 2)
    .map((clip) => {
      const inAction = actionText.includes(clip.entity);
      const inTail = !inAction && lastSceneTail.includes(clip.entity);
      if (!inAction && !inTail) return null;
      return {
        clip,
        priority: inAction ? 2 : 1,
        reason: (inAction ? '本轮行动提及' : '上一幕正文提及') as ReunionQuoteHit['reason'],
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Deduplicate identical (turnSequence, quote) anchors & prefer higher priority / newer turns
  matched.sort(
    (a, b) =>
      b.priority - a.priority ||
      b.clip.turnSequence - a.clip.turnSequence ||
      b.clip.entity.length - a.clip.entity.length ||
      a.clip.quote.localeCompare(b.clip.quote),
  );

  const seenAnchor = new Set<string>();
  const perEntity = new Map<string, number>();
  const out: ReunionQuoteHit[] = [];

  for (const item of matched) {
    const anchorKey = `${item.clip.turnSequence}::${item.clip.quote}`;
    if (seenAnchor.has(anchorKey)) continue;
    const count = perEntity.get(item.clip.entity) ?? 0;
    if (count >= maxPerEntity) continue;

    seenAnchor.add(anchorKey);
    perEntity.set(item.clip.entity, count + 1);
    out.push({
      turnSequence: item.clip.turnSequence,
      entity: item.clip.entity,
      quote: item.clip.quote,
      reason: item.reason,
    });
    if (out.length >= maxTotal) break;
  }

  return out;
}

/**
 * Formats dual-hop canon hits & branch reunion quotes into a concise, epistemically clear
 * system context block (never claims reunion quotes are current truth or shared knowledge).
 */
export function formatRecallPromptBlock(
  bookTitle: string | null,
  result: DualHopRecallResult,
): string {
  const sections: string[] = [];

  if (result.canonHits.length > 0) {
    const lines = result.canonHits.map((hit) => {
      const tag = hit.hop === 1 ? '一跳直达' : '二跳关联';
      const hint = hit.matchedTerms.length > 0 ? ` · 线索：${hit.matchedTerms.join('、')}` : '';
      return `- [${tag} · ${hit.chunk.chapterTitle}${hint}]\n  ${hit.chunk.text}`;
    });
    sections.push(
      `【原著防剧透双跳召回${bookTitle ? ` · 《${bookTitle}》` : ''}（仅限已读水位之前）】\n${lines.join('\n')}`,
    );
  }

  if (result.reunionHits.length > 0) {
    const lines = result.reunionHits.map(
      (r) => `- 第${r.turnSequence}幕 · ${r.entity} · ${r.reason}：「${r.quote}」`,
    );
    sections.push(
      `【本分支重逢旧引文（逐字历史提及，仅作文字线索，不证明现状、身份或他人知情）】\n${lines.join('\n')}`,
    );
  }

  return sections.join('\n\n').trim();
}
