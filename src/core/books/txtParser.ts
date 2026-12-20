/**
 * Pure TypeScript TXT encoding sniffer, smart chapter splitter, and canon watermark extractor.
 * Zero artificial file size or chapter count caps.
 */

export interface TxtChapter {
  index: number;
  title: string;
  startOffset: number;
  endOffset: number;
  charCount: number;
}

export interface ParsedTxtBook {
  encoding: string;
  text: string;
  chapters: TxtChapter[];
}

export function decodeTxtBytes(bytes: Uint8Array): { encoding: string; text: string } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      encoding: 'utf-8-bom',
      text: new TextDecoder('utf-8').decode(bytes.subarray(3)),
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      encoding: 'utf-16le',
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      encoding: 'utf-16be',
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
    };
  }

  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
    return {
      encoding: 'utf-8',
      text: strictUtf8.decode(bytes),
    };
  } catch {
    // Fallback for GBK / GB2312 / GB18030 Chinese novels
    try {
      return {
        encoding: 'gb18030',
        text: new TextDecoder('gb18030').decode(bytes),
      };
    } catch {
      return {
        encoding: 'utf-8-lossy',
        text: new TextDecoder('utf-8').decode(bytes),
      };
    }
  }
}

const CHAPTER_HEADING_RE =
  /^\s*(?:第[零〇一二三四五六七八九十百千万两\d]{1,12}\s*[章回节卷部篇集折幕](?:[：:\s　].*)?|(?:楔子|序章|序幕|序言|引言|前言|终章|尾声|后记|番外(?:\s*[一二三四五六七八九十\d]+)?)(?:[：:\s　].*)?|(?:Chapter|CHAPTER|Part|PART|Prologue|Epilogue|Interlude)\s+[\dIVXivx]+(?:[:.\s-].*)?|#{1,3}\s+\S.*)$/;

const FALLBACK_SECTION_CHARS = 12_000;

export function splitTxtChapters(rawText: string): TxtChapter[] {
  const text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const markers: Array<{ title: string; offset: number }> = [];

  let cursor = 0;
  while (cursor <= text.length) {
    const nextNl = text.indexOf('\n', cursor);
    const lineEnd = nextNl === -1 ? text.length : nextNl;
    const line = text.slice(cursor, lineEnd);
    const trimmed = line.trim();

    if (trimmed.length > 0 && trimmed.length <= 80 && CHAPTER_HEADING_RE.test(trimmed)) {
      markers.push({
        title: trimmed.replace(/^#{1,3}\s+/, '').trim(),
        offset: cursor,
      });
    }

    if (nextNl === -1) break;
    cursor = nextNl + 1;
  }

  const chapters: TxtChapter[] = [];

  if (markers.length >= 1) {
    // Preserve preface text before first detected chapter heading if non-empty
    if (markers[0].offset > 0 && text.slice(0, markers[0].offset).trim().length > 0) {
      chapters.push({
        index: 0,
        title: '卷首 / 引言',
        startOffset: 0,
        endOffset: markers[0].offset,
        charCount: markers[0].offset,
      });
    }

    for (let i = 0; i < markers.length; i += 1) {
      const startOffset = markers[i].offset;
      const endOffset = i + 1 < markers.length ? markers[i + 1].offset : text.length;
      chapters.push({
        index: chapters.length,
        title: markers[i].title,
        startOffset,
        endOffset,
        charCount: endOffset - startOffset,
      });
    }
    return chapters;
  }

  // No chapter headings detected: slice cleanly along paragraph boundaries so large books remain smooth
  if (text.length <= FALLBACK_SECTION_CHARS) {
    return [
      {
        index: 0,
        title: '正文',
        startOffset: 0,
        endOffset: text.length,
        charCount: text.length,
      },
    ];
  }

  let offset = 0;
  let partNum = 1;
  while (offset < text.length) {
    let targetEnd = Math.min(text.length, offset + FALLBACK_SECTION_CHARS);
    if (targetEnd < text.length) {
      const nlIdx = text.indexOf('\n', targetEnd);
      if (nlIdx !== -1 && nlIdx - targetEnd < 2000) {
        targetEnd = nlIdx + 1;
      }
    }
    chapters.push({
      index: partNum - 1,
      title: `第 ${partNum} 节`,
      startOffset: offset,
      endOffset: targetEnd,
      charCount: targetEnd - offset,
    });
    offset = targetEnd;
    partNum += 1;
  }

  return chapters;
}

export function parseTxtBook(bytes: Uint8Array): ParsedTxtBook {
  const { encoding, text: decoded } = decodeTxtBytes(bytes);
  const text = decoded.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const chapters = splitTxtChapters(text);
  return { encoding, text, chapters };
}

export function getChapterText(text: string, chapter: TxtChapter): string {
  return text.slice(chapter.startOffset, chapter.endOffset);
}

/**
 * Extracts a spoiler-safe canon excerpt ending at the user's current reading position.
 */
export function extractTxtCanonExcerpt(
  text: string,
  chapters: TxtChapter[],
  chapterIndex: number,
  scrollRatio = 1,
  targetChars = 3200,
): string {
  const safeIdx = Math.max(0, Math.min(chapterIndex, chapters.length - 1));
  const chapter = chapters[safeIdx];
  if (!chapter) return '';

  const clampedRatio = Math.max(0.05, Math.min(1, scrollRatio));
  const watermarkOffset = Math.min(
    text.length,
    Math.round(chapter.startOffset + (chapter.endOffset - chapter.startOffset) * clampedRatio),
  );
  const startOffset = Math.max(0, watermarkOffset - Math.max(400, targetChars));
  return text.slice(startOffset, watermarkOffset).trim();
}
