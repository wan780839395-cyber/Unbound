import { describe, expect, it } from 'vitest';
import { parseTxtBook } from '@core/books/txtParser.js';
import { DEFAULT_UNBOUND_PRESET } from '@core/tavern/preset.js';
import type { ChatTurnMessage } from '@core/tavern/chatJsonl.js';
import {
  buildBranchFamilyTree,
  compareBranches,
  forkSessionAtTurn,
} from '@core/theater/branchGraph.js';
import {
  buildSpoilerSafeTxtChunks,
  recallBranchReunionQuotes,
  runDualHopCanonRecall,
} from '@core/theater/canonRecall.js';
import {
  createEmptyMemoryLedger,
  evaluateTurnMemory,
  projectBranchMemoryState,
  recoverPendingTurnsLocally,
  stripStreamingProtocolTail,
  upsertTurnMemoryRecord,
  validateModelMemoryPayload,
} from '@core/theater/memoryLedger.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';
import type { TheaterSession } from '@core/theater/sessionStore.js';

function makeMsg(id: string, role: 'user' | 'assistant', content: string): ChatTurnMessage {
  return {
    id,
    role,
    name: role === 'user' ? '你' : '叙事者',
    content,
    swipes: [content],
    swipeIndex: 0,
    createdAt: Date.now(),
  };
}

describe('Slice 2: Spoiler-Safe Dual-Hop Recall, Branch Memory Ledger & Branch Graph', () => {
  it('runs dual-hop recall strictly within read chapters and never leaks unread spoiler chapters', () => {
    const bookText = [
      '第一章 青石古井',
      '十年前的雨夜，【玄铁印】被藏进了荒园深处的【青石古井】石缝里，只有旧祠堂守夜人见过。',
      '',
      '第二章 渡口重逢',
      '【沈青崖】在渡口低声提起【青石古井】，说当年有人在井边留下半截红绳。',
      '',
      '第三章 终局真相',
      '原来幕后真正的黑手竟然是【红衣阁主】，他早已派人盗走了密卷。',
    ].join('\n');

    const parsed = parseTxtBook(new TextEncoder().encode(bookText));
    expect(parsed.chapters.length).toBe(3);

    // User has only read through Chapter 2 (index 1); Chapter 3 (index 2) is unread!
    const chunks = buildSpoilerSafeTxtChunks(parsed, 1);
    expect(chunks.some((c) => c.text.includes('红衣阁主'))).toBe(false);

    const recall = runDualHopCanonRecall({
      chunks,
      maxChapterIndex: 1,
      queryText: '我向沈青崖打听渡口留下的线索',
      hop1TopK: 1,
      hop2TopK: 2,
    });

    // Hop 1 hits Chapter 2 (沈青崖 -> 青石古井)
    expect(recall.canonHits.some((h) => h.hop === 1 && h.chunk.text.includes('沈青崖'))).toBe(true);
    // Hop 2 bridges via 青石古井 into Chapter 1 (玄铁印)
    expect(recall.canonHits.some((h) => h.hop === 2 && h.chunk.text.includes('玄铁印'))).toBe(true);
    // Zero spoiler leakage from Chapter 3
    expect(recall.canonHits.some((h) => h.chunk.text.includes('红衣阁主'))).toBe(false);
  });

  it('isolates same-book sibling branches after 10 filler turns and reaches next prompt boundary', () => {
    const turn1 = makeMsg('m1', 'assistant', '我拿着铜钥匙。');
    const turn2A = makeMsg('m2a', 'assistant', '我把铜钥匙交给了阿宁。');
    const turn2B = makeMsg('m2b', 'assistant', '阿宁摇头拒绝，我收起了铜钥匙。');

    const filler = Array.from({ length: 10 }, (_, i) =>
      makeMsg(`f${i}`, i % 2 === 0 ? 'user' : 'assistant', `第${i + 3}幕：雨声淅沥，街巷寂静。`),
    );
    const sameKeywordFreeAction = makeMsg('act', 'user', '我走到那扇紧锁的木门前，准备开门。');

    // Build ledger A (key transferred to 阿宁)
    let ledgerA = createEmptyMemoryLedger();
    ledgerA = upsertTurnMemoryRecord(
      ledgerA,
      evaluateTurnMemory({ rawResponse: turn1.content, turnId: turn1.id, turnSequence: 1 }).record,
    );
    ledgerA = upsertTurnMemoryRecord(
      ledgerA,
      evaluateTurnMemory({ rawResponse: turn2A.content, turnId: turn2A.id, turnSequence: 2 }).record,
    );

    // Build ledger B (key stays with 我)
    let ledgerB = createEmptyMemoryLedger();
    ledgerB = upsertTurnMemoryRecord(
      ledgerB,
      evaluateTurnMemory({ rawResponse: turn1.content, turnId: turn1.id, turnSequence: 1 }).record,
    );
    ledgerB = upsertTurnMemoryRecord(
      ledgerB,
      evaluateTurnMemory({ rawResponse: turn2B.content, turnId: turn2B.id, turnSequence: 2 }).record,
    );

    const promptA = assembleTheaterPrompt({
      preset: DEFAULT_UNBOUND_PRESET,
      worldBooks: [],
      regexScripts: [],
      history: [turn1, turn2A, ...filler, sameKeywordFreeAction],
      memoryLedger: ledgerA,
      userName: '你',
      characterName: '叙事者',
      localVars: {},
      globalVars: {},
    });

    const promptB = assembleTheaterPrompt({
      preset: DEFAULT_UNBOUND_PRESET,
      worldBooks: [],
      regexScripts: [],
      history: [turn1, turn2B, ...filler, sameKeywordFreeAction],
      memoryLedger: ledgerB,
      userName: '你',
      characterName: '叙事者',
      localVars: {},
      globalVars: {},
    });

    const joinedA = promptA.messages.map((m) => m.content).join('\n');
    const joinedB = promptB.messages.map((m) => m.content).join('\n');

    expect(joinedA).toContain('[possession] 铜钥匙：阿宁');
    expect(joinedA).not.toContain('[possession] 铜钥匙：我');
    expect(joinedB).toContain('[possession] 铜钥匙：我');
    expect(joinedB).not.toContain('[possession] 铜钥匙：阿宁');
  });

  it('projects current state strictly by original turnSequence rather than repair timestamp', () => {
    let ledger = createEmptyMemoryLedger();
    // Turn 6 happens LATER in story time (key returned to 我)
    ledger = upsertTurnMemoryRecord(ledger, {
      turnId: 't6',
      turnSequence: 6,
      status: 'done',
      facts: [
        {
          kind: 'possession',
          subject: '铜钥匙',
          value: '我',
          evidence: '阿宁把铜钥匙还给了我。',
          turnId: 't6',
          turnSequence: 6,
          source: 'inline-protocol',
        },
      ],
      recallClips: [],
      updatedAt: 1000,
    });

    // Turn 2 is repaired MUCH LATER in wall-clock time (updatedAt: 999999)
    ledger = upsertTurnMemoryRecord(ledger, {
      turnId: 't2',
      turnSequence: 2,
      status: 'done',
      facts: [
        {
          kind: 'possession',
          subject: '铜钥匙',
          value: '阿宁',
          evidence: '我把铜钥匙交给了阿宁。',
          turnId: 't2',
          turnSequence: 2,
          source: 'remote-repair',
        },
      ],
      recallClips: [],
      updatedAt: 999999,
    });

    const projected = projectBranchMemoryState(ledger);
    const keySlot = projected.currentFacts.find((x) => x.slotKey === 'possession:铜钥匙');
    expect(keySlot?.fact.value).toBe('我');
    expect(keySlot?.fact.turnSequence).toBe(6);
    // Earlier Turn 2 transfer remains preserved as historical reference
    expect(projected.historicalFacts.some((f) => f.turnSequence === 2 && f.value === '阿宁')).toBe(
      true,
    );
  });

  it('preserves prose on bad protocol JSON, hides partial streaming tags, and guards quoted rumors', () => {
    // Partial marker during SSE streaming must not flash
    expect(stripStreamingProtocolTail('雨落青石阶。\n<UB_MEM')).toBe('雨落青石阶。');
    expect(stripStreamingProtocolTail('雨落青石阶。\n<UB_MEMORY_V1>\n[{"kind":"fact"')).toBe(
      '雨落青石阶。',
    );

    // Malformed protocol JSON -> prose stays intact, turn marked pending, local recovery can repair clean prose
    const evaluated = evaluateTurnMemory({
      rawResponse: '阿宁从我手里接过了铜钥匙。\n<UB_MEMORY_V1>\n{malformed_json',
      turnId: 't_bad',
      turnSequence: 3,
    });
    expect(evaluated.visibleProse).toBe('阿宁从我手里接过了铜钥匙。');
    expect(evaluated.record.status).toBe('pending');
    expect(evaluated.record.failureReason).toContain('JSON');

    let ledger = upsertTurnMemoryRecord(createEmptyMemoryLedger(), evaluated.record);
    const recovered = recoverPendingTurnsLocally(ledger, [
      makeMsg('t_bad', 'assistant', evaluated.visibleProse),
    ]);
    expect(recovered.recoveredCount).toBe(1);
    expect(recovered.ledger.turns['t_bad'].status).toBe('done');
    expect(recovered.ledger.turns['t_bad'].facts[0].value).toBe('阿宁');

    // Mixed turn: quoted hearsay must NOT enter state, while narrator transfer projects as partialFacts without closing pending
    const mixedProse = '阿宁说：“听说明早要封馆。丙拿着铜钥匙。”甲把地图交给了乙。';
    const mixedEval = evaluateTurnMemory({
      rawResponse: mixedProse,
      turnId: 't_mix',
      turnSequence: 4,
    });
    // Validate that model trying to commit a quoted rumor is rejected
    const rejectQuote = validateModelMemoryPayload({
      rawJson: JSON.stringify([
        { kind: 'possession', subject: '铜钥匙', value: '丙', evidence: '丙拿着铜钥匙。' },
      ]),
      visibleProse: mixedProse,
      turnId: 't_mix',
      turnSequence: 4,
      source: 'remote-repair',
    });
    expect(rejectQuote.ok).toBe(false);
    // Real narrator transfer outside quotes IS recognized
    const allExtracted = [...mixedEval.record.facts, ...(mixedEval.record.partialFacts ?? [])];
    expect(allExtracted.some((f) => f.subject === '地图' && f.value === '乙')).toBe(true);
    expect(allExtracted.some((f) => f.subject === '铜钥匙')).toBe(false);

    // Model claiming `[]` when unambiguous deterministic change occurred is rejected
    const rejectEmpty = validateModelMemoryPayload({
      rawJson: '[]',
      visibleProse: '阿宁从我手里接过了铜钥匙。',
      turnId: 't_empty',
      turnSequence: 5,
      source: 'inline-protocol',
    });
    expect(rejectEmpty.ok).toBe(false);
  });

  it('forks branches non-destructively, builds branch tree/diff, recalls reunion clips, and respects pureTavernMode', () => {
    const m1 = makeMsg('m1', 'assistant', '我拿着铜钥匙。');
    const m2 = makeMsg('m2', 'user', '把钥匙交给阿宁');
    const m3 = makeMsg('m3', 'assistant', '我把铜钥匙交给了阿宁。阿宁把蓝绳系在窗上。');
    const m4 = makeMsg('m4', 'assistant', '阿宁把铜钥匙还给了我。');

    let parentLedger = createEmptyMemoryLedger();
    parentLedger = upsertTurnMemoryRecord(
      parentLedger,
      evaluateTurnMemory({
        rawResponse: `${m1.content}\n<UB_MEMORY_V1>\n[{"kind":"possession","subject":"铜钥匙","value":"我","evidence":"我拿着铜钥匙。"}]`,
        turnId: m1.id,
        turnSequence: 1,
      }).record,
    );
    parentLedger = upsertTurnMemoryRecord(
      parentLedger,
      evaluateTurnMemory({
        rawResponse: `${m3.content}\n<UB_MEMORY_V1>\n[{"kind":"possession","subject":"铜钥匙","value":"阿宁","evidence":"我把铜钥匙交给了阿宁。"}]\n<UB_RECALL_V1>\n[{"entity":"阿宁","quote":"阿宁把蓝绳系在窗上。"}]`,
        turnId: m3.id,
        turnSequence: 3,
      }).record,
    );
    parentLedger = upsertTurnMemoryRecord(
      parentLedger,
      evaluateTurnMemory({ rawResponse: m4.content, turnId: m4.id, turnSequence: 4 }).record,
    );

    const parent: TheaterSession = {
      id: 'sess_root',
      title: '青石巷主线',
      userName: '你',
      characterName: '叙事者',
      persona: '',
      presetId: DEFAULT_UNBOUND_PRESET.id,
      characterCardId: null,
      enabledWorldBookIds: [],
      canon: null,
      messages: [m1, m2, m3, m4],
      localVars: { clue: '1' },
      memoryLedger: parentLedger,
      createdAt: 1000,
      updatedAt: 1000,
    };

    // Fork at Turn 3 (index 2) BEFORE Turn 4 happened!
    const child = forkSessionAtTurn(parent, 2);
    expect(child.id).not.toBe(parent.id);
    expect(child.parentSessionId).toBe(parent.id);
    expect(child.forkFromTurnIndex).toBe(2);
    expect(child.messages.length).toBe(3);
    // Parent untouched
    expect(parent.messages.length).toBe(4);

    // Child's memory ledger only has turns <= 3 (key belongs to 阿宁), whereas parent has key returned to 我!
    const childProj = projectBranchMemoryState(child.memoryLedger);
    expect(childProj.currentFacts.find((f) => f.slotKey === 'possession:铜钥匙')?.fact.value).toBe(
      '阿宁',
    );
    const parentProj = projectBranchMemoryState(parent.memoryLedger);
    expect(parentProj.currentFacts.find((f) => f.slotKey === 'possession:铜钥匙')?.fact.value).toBe(
      '我',
    );

    // Reunion quote recall finds 阿宁's earlier quote when outside recent window
    const reunion = recallBranchReunionQuotes({
      clips: childProj.allRecallClips,
      recentCutoffSequence: 10,
      actionText: '二十幕后再见阿宁',
      lastSceneTail: '',
    });
    expect(reunion.length).toBe(1);
    expect(reunion[0].quote).toBe('阿宁把蓝绳系在窗上。');

    // Family tree & diff
    const tree = buildBranchFamilyTree([parent, child], child.id);
    expect(tree.map((n) => [n.session.id, n.depth, n.isCurrent])).toEqual([
      [parent.id, 0, false],
      [child.id, 1, true],
    ]);
    const diff = compareBranches(parent, child);
    expect(diff.matchingThroughCount).toBe(3);
    expect(diff.firstDifferenceTurn).toBe(4);
    expect(diff.onlyInParentFacts.some((f) => f.value === '我')).toBe(true);
    expect(diff.onlyInChildFacts.some((f) => f.value === '阿宁')).toBe(true);

    // Pure Tavern Mode completely bypasses Slice 2 memory & recall prompts
    const purePrompt = assembleTheaterPrompt({
      preset: DEFAULT_UNBOUND_PRESET,
      worldBooks: [],
      regexScripts: [],
      history: parent.messages,
      memoryLedger: parentLedger,
      pureTavernMode: true,
      userName: '你',
      characterName: '叙事者',
      localVars: {},
      globalVars: {},
    });
    const pureJoined = purePrompt.messages.map((m) => m.content).join('\n');
    expect(pureJoined).not.toContain('<UB_MEMORY_V1>');
    expect(pureJoined).not.toContain('本分支当前已核实事实');
  });
});
