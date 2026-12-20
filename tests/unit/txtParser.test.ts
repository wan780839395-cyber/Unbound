import { describe, expect, it } from 'vitest';
import {
  decodeTxtBytes,
  extractTxtCanonExcerpt,
  parseTxtBook,
  splitTxtChapters,
} from '@core/books/txtParser.js';

describe('txtParser', () => {
  it('decodes UTF-8 BOM, UTF-16LE, and GB18030 Chinese bytes cleanly', () => {
    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('第一章 落雪', 'utf8')]);
    expect(decodeTxtBytes(utf8Bom)).toEqual({ encoding: 'utf-8-bom', text: '第一章 落雪' });

    const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from('序章', 'utf16le')]);
    expect(decodeTxtBytes(utf16)).toEqual({ encoding: 'utf-16le', text: '序章' });

    // "第一章" in GBK/GB18030: B5 DA D2 BB D5 C2
    const gbBytes = new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2]);
    const decodedGb = decodeTxtBytes(gbBytes);
    expect(decodedGb.encoding).toBe('gb18030');
    expect(decodedGb.text).toBe('第一章');
  });

  it('splits Chinese & English chapters accurately and preserves preface', () => {
    const sample = [
      '这是开篇题记。',
      '第一章 长街暮雨',
      '青石板上落着细雨，灯笼晃动。',
      '第二章 未完书页',
      '他推开旧书肆的木门。',
      'Chapter 3 Aftermath',
      'The rain stopped at midnight.',
    ].join('\n');

    const chapters = splitTxtChapters(sample);
    expect(chapters.map((c) => c.title)).toEqual([
      '卷首 / 引言',
      '第一章 长街暮雨',
      '第二章 未完书页',
      'Chapter 3 Aftermath',
    ]);
  });

  it('extracts spoiler-safe canon excerpt stopping at the current chapter watermark', () => {
    const text = [
      '第一章 起点',
      '主角刚刚抵达古城门口，尚未进城。',
      '第二章 剧透禁区',
      '终极秘密：反派竟然是城主本人！',
    ].join('\n');

    const parsed = parseTxtBook(Buffer.from(text, 'utf8'));
    const excerpt = extractTxtCanonExcerpt(parsed.text, parsed.chapters, 0, 1, 2000);
    expect(excerpt).toContain('主角刚刚抵达古城门口');
    expect(excerpt).not.toContain('反派竟然是城主本人');
  });
});
