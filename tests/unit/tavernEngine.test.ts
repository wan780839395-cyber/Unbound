import { describe, expect, it } from 'vitest';
import { parseCharacterCardBytes, parseCharacterCardJson } from '@core/tavern/characterCard.js';
import { parseChatJsonl, serializeChatJsonl } from '@core/tavern/chatJsonl.js';
import { expandTavernMacros } from '@core/tavern/macros.js';
import { parseTavernPresetJson } from '@core/tavern/preset.js';
import { applyRegexPipeline, REGEX_PLACEMENT } from '@core/tavern/regexPipeline.js';
import { parseWorldBookJson, scanWorldBooks } from '@core/tavern/worldBook.js';
import {
  extractTurnSegments,
  splitInlineThinkTags,
} from '@core/theater/frontendCardDetector.js';
import { assembleTheaterPrompt } from '@core/theater/promptAssembler.js';

function makeSyntheticCardPng(keyword: string, base64Json: string): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const kwBytes = Buffer.from(keyword, 'latin1');
  const valBytes = Buffer.from(base64Json, 'latin1');
  const data = Buffer.concat([kwBytes, Buffer.from([0]), valBytes]);

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from('tEXt', 'latin1');
  const crcBuf = Buffer.alloc(4); // parser skips CRC check for tolerant third-party PNGs

  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
  return new Uint8Array(Buffer.concat([Buffer.from(sig), lenBuf, typeBuf, data, crcBuf, iend]));
}

describe('SillyTavern core engine', () => {
  it('parses preset JSON permissively, strips sensitive credentials, and keeps unknown vendor fields', () => {
    const raw = JSON.stringify({
      name: '社区重度预设',
      temperature: 0.92,
      top_a: 0.2,
      custom_vendor_flag: 'keep-me-verbatim',
      api_key: 'sk-secret-must-strip',
      reverse_proxy: 'https://evil.example.com/v1',
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: '你是 {{char}}，面向 {{user}}。', enabled: true },
        { identifier: 'worldInfoBefore', name: 'WI', role: 'system', marker: true, content: '', enabled: true },
        { identifier: 'charDescription', name: 'Char', role: 'system', marker: true, content: '', enabled: true },
        { identifier: 'chatHistory', name: 'History', role: 'system', marker: true, content: '', enabled: true },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'charDescription', enabled: true },
            { identifier: 'chatHistory', enabled: true },
          ],
        },
      ],
    });

    const preset = parseTavernPresetJson(raw);
    expect(preset.name).toBe('社区重度预设');
    expect(preset.sampling.temperature).toBe(0.92);
    expect(preset.sampling.top_a).toBe(0.2);
    expect(preset.raw.custom_vendor_flag).toBe('keep-me-verbatim');
    expect(preset.raw.api_key).toBeUndefined();
    expect(preset.raw.reverse_proxy).toBeUndefined();
    expect(preset.strippedCredentialKeys).toEqual(['api_key', 'reverse_proxy']);
  });

  it('extracts V3 character card from PNG tEXt ccv3 chunk with embedded worldbook and regex', () => {
    const cardPayload = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '沈清秋',
        description: '清冷剑修，喜着青衫。',
        first_mes: '雨落檐前，{{user}} 推门而入。',
        alternate_greetings: ['月夜竹林里的重逢。'],
        character_book: {
          name: '清静峰录',
          entries: [
            { uid: 1, key: ['竹林'], content: '峰顶常年云雾缭绕。', constant: false, enabled: true, position: 'before_char' },
          ],
        },
        extensions: {
          regex_scripts: [
            {
              scriptName: '高亮状态',
              findRegex: '/\\[HP:(\\d+)\\]/g',
              replaceString: '生命值($1)',
              placement: [2],
              markdownOnly: true,
            },
          ],
        },
      },
    };
    const b64 = Buffer.from(JSON.stringify(cardPayload), 'utf8').toString('base64');
    const pngBytes = makeSyntheticCardPng('ccv3', b64);

    const card = parseCharacterCardBytes('shen.png', pngBytes);
    expect(card.specVersion).toBe('v3');
    expect(card.name).toBe('沈清秋');
    expect(card.alternateGreetings).toEqual(['月夜竹林里的重逢。']);
    expect(card.embeddedWorldBook?.entries).toHaveLength(1);
    expect(card.embeddedRegexScripts).toHaveLength(1);
    expect(card.avatarDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('scans worldbooks with constant, selective logic, regex keys, and handles 600+ entries without caps', () => {
    const entries: Record<string, unknown> = {
      '0': { uid: 0, key: [], content: '常驻世界规则', constant: true, order: 10 },
      '1': {
        uid: 1,
        key: ['青铜门'],
        keysecondary: ['钥匙'],
        selective: true,
        selectiveLogic: 'AND_ANY',
        content: '青铜门需要古老钥匙开启。',
        order: 20,
      },
      '2': {
        uid: 2,
        key: ['/星舰\\d+/i'],
        content: '星舰编号档案命中。',
        order: 30,
      },
    };
    for (let i = 3; i < 605; i += 1) {
      entries[String(i)] = { uid: i, key: [`unused_${i}`], content: `filler ${i}`, order: i };
    }

    const wb = parseWorldBookJson(JSON.stringify({ name: '大型世界书', entries }));
    expect(wb.entries).toHaveLength(605);

    const hits = scanWorldBooks([wb], ['我掏出钥匙，走向青铜门，抬头望见星舰09。']);
    expect(hits.map((h) => h.entry.uid)).toEqual(['0', '1', '2']);
  });

  it('expands macros, mutates vars, runs display/prompt regex, and round-trips .jsonl chats', () => {
    const localVars: Record<string, string> = {};
    const globalVars: Record<string, string> = { world: '九州' };
    const expanded = expandTavernMacros(
      '{{setvar::gold::10}}{{addvar::gold::5}}{{char}}给了{{user}}{{getvar::gold}}两({{getglobalvar::world}}) 骰子:{{roll::1d6}} {{unknownMacro}}',
      {
        charName: '掌柜',
        userName: '旅人',
        localVars,
        globalVars,
        rng: () => 0.5,
      },
    );
    expect(expanded).toBe('掌柜给了旅人15两(九州) 骰子:4 {{unknownMacro}}');
    expect(localVars.gold).toBe('15');

    const card = parseCharacterCardJson(
      JSON.stringify({
        name: '林雾',
        description: '白衣游侠',
        extensions: {
          regex_scripts: [
            {
              scriptName: '仅展示美化',
              findRegex: '/\\*\\*(.*?)\\*\\*/g',
              replaceString: '【$1】',
              placement: [REGEX_PLACEMENT.AI_OUTPUT],
              markdownOnly: true,
            },
          ],
        },
      }),
    );

    const displayOut = applyRegexPipeline('她说：**走吧**', card.embeddedRegexScripts, {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: 'display',
    });
    const promptOut = applyRegexPipeline('她说：**走吧**', card.embeddedRegexScripts, {
      placement: REGEX_PLACEMENT.AI_OUTPUT,
      mode: 'prompt',
    });
    expect(displayOut).toBe('她说：【走吧】');
    expect(promptOut).toBe('她说：**走吧**');

    const jsonl = serializeChatJsonl({
      userName: '旅人',
      characterName: '林雾',
      variables: { gold: '15' },
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          name: '林雾',
          content: '版本二',
          reasoning: '思考细节',
          swipes: ['版本一', '版本二'],
          swipeIndex: 1,
          createdAt: 1000,
        },
      ],
    });
    const reimported = parseChatJsonl(jsonl);
    expect(reimported.characterName).toBe('林雾');
    expect(reimported.variables.gold).toBe('15');
    expect(reimported.messages[0].swipes).toEqual(['版本一', '版本二']);
    expect(reimported.messages[0].swipeIndex).toBe(1);
    expect(reimported.messages[0].reasoning).toBe('思考细节');
  });

  it('assembles theater prompt with canon handoff, lore, card, and splits HTML cards & <think>', () => {
    const preset = parseTavernPresetJson(
      JSON.stringify({
        name: 'P',
        prompts: [
          { identifier: 'main', role: 'system', content: '系统指令', enabled: true },
          { identifier: 'charDescription', role: 'system', marker: true, content: '', enabled: true },
          { identifier: 'chatHistory', role: 'system', marker: true, content: '', enabled: true },
        ],
      }),
    );
    const assembled = assembleTheaterPrompt({
      preset,
      canon: {
        bookId: 'b1',
        bookTitle: '雪山飞狐',
        author: '金庸',
        chapterTitle: '第一章',
        chapterIndex: 0,
        fraction: 0.1,
        excerpt: '大雪纷飞，客栈里围坐着江湖群豪。',
      },
      worldBooks: [],
      regexScripts: [],
      history: [
        {
          id: 'u1',
          role: 'user',
          name: '你',
          content: '我推开客栈大门。',
          swipes: ['我推开客栈大门。'],
          swipeIndex: 0,
          createdAt: 1,
        },
      ],
      userName: '你',
      characterName: '叙事者',
      localVars: {},
      globalVars: {},
    });

    expect(assembled.messages.some((m) => m.content.includes('《雪山飞狐》'))).toBe(true);
    expect(assembled.messages[assembled.messages.length - 1].content).toBe('我推开客栈大门。');

    const split = splitInlineThinkTags('<think>先构思场景</think>\n正文开始\n```html\n<div>状态栏</div>\n```');
    expect(split.reasoning).toBe('先构思场景');
    const segs = extractTurnSegments(split.content);
    expect(segs).toHaveLength(2);
    expect(segs[0].kind).toBe('prose');
    expect(segs[1].kind).toBe('html-card');
  });
});
