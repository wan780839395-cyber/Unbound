import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UNBOUND_PRESET,
  movePresetPromptOrder,
  togglePresetPromptOrder,
} from '@core/tavern/preset.js';
import { parseQuickReplySetJson } from '@core/tavern/quickReply.js';
import { decideDraftChoiceEdit } from '@core/theater/draftChoiceEdit.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';

describe('Slice 1: Draft Choice Edit, Quick Replies, Preset Order & Pure Tavern Mode', () => {
  it('enforces exact YueJing StoryDraftChoiceEdit contract without overwriting or losing whitespace', () => {
    // 1. Empty draft fills trimmed choice
    expect(decideDraftChoiceEdit('', '  环顾四周  ')).toEqual({
      kind: 'fill',
      nextDraft: '环顾四周',
    });

    // 2. Whitespace-only draft preserves original whitespace prefix bytes
    expect(decideDraftChoiceEdit('  ', '推门而入')).toEqual({
      kind: 'fill',
      nextDraft: '  \n推门而入',
    });

    // 3. Existing draft with different text offers append instead of overwriting
    expect(decideDraftChoiceEdit('  先看看窗外 ', '推门而入', false)).toEqual({
      kind: 'offerAppend',
      choice: '推门而入',
    });

    // 4. Confirmed append preserves exact original prefix bytes (spaces + no double newline)
    expect(decideDraftChoiceEdit('  先看看窗外 ', '推门而入', true)).toEqual({
      kind: 'fill',
      nextDraft: '  先看看窗外 \n推门而入',
    });
    expect(decideDraftChoiceEdit('先看看窗外\n', '推门而入', true)).toEqual({
      kind: 'fill',
      nextDraft: '先看看窗外\n推门而入',
    });

    // 5. Already-present trimmed line returns focus (never duplicates)
    expect(decideDraftChoiceEdit('先看看窗外\n  推门而入  ', '推门而入', false)).toEqual({
      kind: 'focus',
    });

    // 6. Substring must NOT be falsely treated as already added
    expect(decideDraftChoiceEdit('我不打算推门而入', '推门而入', false)).toEqual({
      kind: 'offerAppend',
      choice: '推门而入',
    });

    // 7. Multiline or blank choice ignored
    expect(decideDraftChoiceEdit('', '第一行\n第二行')).toEqual({ kind: 'ignore' });
  });

  it('parses SillyTavern Quick Reply v2 JSON permissively and strips credentials', () => {
    const raw = JSON.stringify({
      name: '战斗快捷栏',
      api_key: 'sk-should-be-stripped',
      custom_theme_tag: 'keep-me',
      qrList: [
        { id: 1, label: '观察地形', message: '迅速扫视四周寻找掩体与退路', preventAutoExecute: true },
        { id: 2, label: '试探提问', message: '不动声色地追问对方来历' },
      ],
    });
    const set = parseQuickReplySetJson(raw);
    expect(set.name).toBe('战斗快捷栏');
    expect(set.items).toHaveLength(2);
    expect(set.items[0].raw.preventAutoExecute).toBe(true);
    expect(set.raw.custom_theme_tag).toBe('keep-me');
    expect(set.raw.api_key).toBeUndefined();
  });

  it('toggles & reorders preset prompts and honors pureTavernMode by suppressing Unbound canon injection', () => {
    const toggled = togglePresetPromptOrder(DEFAULT_UNBOUND_PRESET, 'jailbreak');
    expect(toggled.order.find((o) => o.identifier === 'jailbreak')?.enabled).toBe(false);

    const moved = movePresetPromptOrder(toggled, 'personaDescription', -1);
    const idxPersona = moved.order.findIndex((o) => o.identifier === 'personaDescription');
    const idxChar = moved.order.findIndex((o) => o.identifier === 'charDescription');
    expect(idxPersona).toBeLessThan(idxChar);

    const pureAssembled = assembleTheaterPrompt({
      preset: moved,
      canon: {
        bookId: 'b1',
        bookTitle: '原著测试',
        author: '作者',
        chapterTitle: '第一章',
        chapterIndex: 0,
        fraction: 0.2,
        excerpt: '这是不该在纯酒馆模式下注入的原著摘录。',
      },
      pureTavernMode: true,
      worldBooks: [],
      regexScripts: [],
      history: [],
      userName: '你',
      characterName: '角色',
      localVars: {},
      globalVars: {},
    });

    const joined = pureAssembled.messages.map((m) => m.content).join('\n');
    expect(joined).not.toContain('不该在纯酒馆模式下注入');
    expect(joined).not.toContain('直接输出故事正文'); // jailbreak was toggled off
  });
});
