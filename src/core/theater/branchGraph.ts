/**
 * Interactive Story Branch Forking, Cycle-Safe Lineage Tree & Branch Diff.
 *
 * Pure TypeScript, strictly local (forking NEVER calls any AI model or overwrites parent turns).
 * - Forking at turn index `N` deep-copies turns `0..N`, localVars, canon anchor, and slices
 *   the branch memory ledger strictly to turns `0..N` so sibling branches stay 100% isolated.
 * - Tree traversal handles missing parents and cycle defense cleanly (inspired by YueJing's
 *   StoryBranchGraph & StoryBranchComparison).
 */

import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';
import { cloneCastListForFork } from './castDossier.js';
import {
  memorySlotKey,
  projectBranchMemoryState,
  sliceMemoryLedgerForFork,
  type BranchMemoryFact,
} from './memoryLedger.js';
import type { TheaterSession } from './sessionStore.js';

export interface BranchTreeNode {
  session: TheaterSession;
  depth: number;
  turnCount: number;
  forkFromTurnIndex: number | null;
  isCurrent: boolean;
}

export interface BranchComparisonDiff {
  parentSessionId: string;
  parentTitle: string;
  childSessionId: string;
  childTitle: string;
  forkFromTurnIndex: number;
  matchingThroughCount: number;
  firstDifferenceTurn: number | null;
  onlyInParentFacts: BranchMemoryFact[];
  onlyInChildFacts: BranchMemoryFact[];
}

function cloneMessage(msg: ChatTurnMessage): ChatTurnMessage {
  return {
    ...msg,
    swipes: [...msg.swipes],
    extra: msg.extra ? (JSON.parse(JSON.stringify(msg.extra)) as Record<string, unknown>) : undefined,
  };
}

/**
 * Creates a brand-new child branch from `source` up through `turnIndex` (inclusive).
 * Purely local — never mutates `source`, never calls a model.
 */
export function forkSessionAtTurn(
  source: TheaterSession,
  turnIndex: number,
  customLabel?: string,
): TheaterSession {
  if (source.messages.length === 0) {
    throw new Error('当前会话尚无幕次可分叉。');
  }
  const safeIndex = Math.max(0, Math.min(turnIndex, source.messages.length - 1));
  const keptMessages = source.messages.slice(0, safeIndex + 1).map(cloneMessage);
  const keptIds = new Set(keptMessages.map((m) => m.id));
  const now = Date.now();
  const forkSeq = safeIndex + 1;
  const label = customLabel?.trim() || `分支 · 第${forkSeq}幕`;

  // Strip previous ` [分支...]` suffix to keep nested fork titles clean
  const baseTitle = source.title.replace(/\s*\[分支[^\]]*\]$/, '').trim() || '未完剧场';

  return {
    ...source,
    id: `session_${now}_${Math.random().toString(36).slice(2, 6)}`,
    title: `${baseTitle} [${label}]`,
    parentSessionId: source.id,
    forkFromTurnIndex: safeIndex,
    forkLabel: label,
    enabledWorldBookIds: [...source.enabledWorldBookIds],
    canon: source.canon ? { ...source.canon } : null,
    messages: keptMessages,
    localVars: { ...source.localVars },
    memoryLedger: sliceMemoryLedgerForFork(source.memoryLedger, keptIds),
    castDossiers: cloneCastListForFork(source.castDossiers),
    fateDiceConfig: source.fateDiceConfig ? { ...source.fateDiceConfig } : undefined,
    fateMomentum: source.fateMomentum ? { ...source.fateMomentum } : undefined,
    lastFateOutcome: null,
    cinemaConfig: source.cinemaConfig ? { ...source.cinemaConfig } : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Builds the cycle-safe lineage tree containing `currentSessionId` and all its ancestors/siblings/descendants.
 */
export function buildBranchFamilyTree(
  sessions: TheaterSession[],
  currentSessionId: string,
): BranchTreeNode[] {
  const byId = new Map<string, TheaterSession>();
  const childrenMap = new Map<string, TheaterSession[]>();

  for (const s of sessions) {
    byId.set(s.id, s);
  }
  for (const s of sessions) {
    if (s.parentSessionId && byId.has(s.parentSessionId)) {
      const list = childrenMap.get(s.parentSessionId) ?? [];
      list.push(s);
      childrenMap.set(s.parentSessionId, list);
    }
  }
  // Stable sibling ordering: older fork point first, then createdAt ascending
  for (const list of childrenMap.values()) {
    list.sort(
      (a, b) =>
        (a.forkFromTurnIndex ?? 0) - (b.forkFromTurnIndex ?? 0) ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id),
    );
  }

  const current = byId.get(currentSessionId);
  if (!current) return [];

  // Walk upward to root with cycle guard
  let root = current;
  const seenAncestors = new Set<string>([root.id]);
  while (root.parentSessionId && byId.has(root.parentSessionId)) {
    const parent = byId.get(root.parentSessionId)!;
    if (seenAncestors.has(parent.id)) break;
    seenAncestors.add(parent.id);
    root = parent;
  }

  const result: BranchTreeNode[] = [];
  const visited = new Set<string>();

  const dfs = (node: TheaterSession, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    result.push({
      session: node,
      depth,
      turnCount: node.messages.length,
      forkFromTurnIndex: node.forkFromTurnIndex ?? null,
      isCurrent: node.id === currentSessionId,
    });
    const children = childrenMap.get(node.id) ?? [];
    for (const child of children) {
      dfs(child, depth + 1);
    }
  };

  dfs(root, 0);
  return result;
}

/**
 * Compares a child branch against its parent branch: finds where visible messages diverge
 * and shows projected factual deltas between both timelines.
 */
export function compareBranches(
  parent: TheaterSession,
  child: TheaterSession,
): BranchComparisonDiff {
  const minLen = Math.min(parent.messages.length, child.messages.length);
  let matching = 0;
  for (let i = 0; i < minLen; i += 1) {
    const a = parent.messages[i];
    const b = child.messages[i];
    if (a.role === b.role && a.content === b.content && a.name === b.name) {
      matching += 1;
    } else {
      break;
    }
  }

  const maxLen = Math.max(parent.messages.length, child.messages.length);
  const firstDifferenceTurn = matching < maxLen ? matching + 1 : null;

  const parentProj = projectBranchMemoryState(parent.memoryLedger);
  const childProj = projectBranchMemoryState(child.memoryLedger);

  const sig = (f: BranchMemoryFact) => `${memorySlotKey(f)}=${f.value}`;
  const parentSigs = new Set(parentProj.currentFacts.map((x) => sig(x.fact)));
  const childSigs = new Set(childProj.currentFacts.map((x) => sig(x.fact)));

  const onlyInParentFacts = parentProj.currentFacts
    .map((x) => x.fact)
    .filter((f) => !childSigs.has(sig(f)));
  const onlyInChildFacts = childProj.currentFacts
    .map((x) => x.fact)
    .filter((f) => !parentSigs.has(sig(f)));

  return {
    parentSessionId: parent.id,
    parentTitle: parent.title,
    childSessionId: child.id,
    childTitle: child.title,
    forkFromTurnIndex: child.forkFromTurnIndex ?? Math.max(0, matching - 1),
    matchingThroughCount: matching,
    firstDifferenceTurn,
    onlyInParentFacts,
    onlyInChildFacts,
  };
}
