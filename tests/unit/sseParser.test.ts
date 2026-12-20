import { describe, expect, it } from 'vitest';
import {
  createSseParser,
  extractGeminiSseDelta,
  extractOpenAISseDelta,
} from '@core/ai/sseParser.js';

describe('createSseParser', () => {
  it('reassembles events split across arbitrary chunk and CRLF boundaries', () => {
    const parser = createSseParser();
    const out1 = parser.feed('event: delta\r');
    const out2 = parser.feed('\ndata: {"choices":[{"delta":{"content":"纸页"}}]}\r\n');
    const out3 = parser.feed('\r\n: keep-alive\n\ndata: [DONE]\n\n');

    expect(out1).toEqual([]);
    expect(out2).toEqual([]);
    expect(out3).toHaveLength(2);
    expect(out3[0]).toEqual({
      event: 'delta',
      data: '{"choices":[{"delta":{"content":"纸页"}}]}',
    });
    expect(out3[1]).toEqual({
      event: 'message',
      data: '[DONE]',
    });
  });

  it('joins multi-line data fields and handles very large payloads without truncation', () => {
    const parser = createSseParser();
    const hugeChunk = '未完待续'.repeat(40_000); // > 480 KB UTF-8
    const events = [
      ...parser.feed(`data: line-1\ndata: ${hugeChunk}\n\n`),
      ...parser.flush(),
    ];

    expect(events).toHaveLength(1);
    expect(events[0].data).toBe(`line-1\n${hugeChunk}`);
  });

  it('extracts OpenAI content, reasoning_content, and [DONE]', () => {
    const d1 = extractOpenAISseDelta({
      event: 'message',
      data: JSON.stringify({
        choices: [{ delta: { reasoning_content: '思考中', content: '正文' }, finish_reason: null }],
      }),
    });
    expect(d1).toEqual({
      content: '正文',
      reasoning: '思考中',
      done: false,
      finishReason: undefined,
    });

    const d2 = extractOpenAISseDelta({ event: 'message', data: '[DONE]' });
    expect(d2).toEqual({ content: '', reasoning: '', done: true });
  });

  it('extracts Gemini SSE thought and text parts', () => {
    const delta = extractGeminiSseDelta({
      event: 'message',
      data: JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { text: '内部推演', thought: true },
                { text: '故事展开' },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      }),
    });
    expect(delta).toEqual({
      content: '故事展开',
      reasoning: '内部推演',
      done: true,
      finishReason: 'STOP',
    });
  });
});
