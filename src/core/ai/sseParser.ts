/**
 * Zero-cap streaming Server-Sent Events (SSE) parser and provider delta extractors.
 * Handles arbitrary chunk boundaries, CRLF / LF / CR endings, multi-line data fields,
 * and both OpenAI-compatible and Gemini SSE payloads without artificial length limits.
 */

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

export interface SseParser {
  feed(chunk: string): SseEvent[];
  flush(): SseEvent[];
}

export function createSseParser(): SseParser {
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];
  let eventId: string | undefined;
  let retryMs: number | undefined;
  let hasField = false;

  function emitCurrent(out: SseEvent[]): void {
    if (!hasField && dataLines.length === 0) {
      eventName = 'message';
      eventId = undefined;
      retryMs = undefined;
      return;
    }
    out.push({
      event: eventName || 'message',
      data: dataLines.join('\n'),
      ...(eventId !== undefined ? { id: eventId } : {}),
      ...(retryMs !== undefined ? { retry: retryMs } : {}),
    });
    eventName = 'message';
    dataLines = [];
    eventId = undefined;
    retryMs = undefined;
    hasField = false;
  }

  function processLine(line: string, out: SseEvent[]): void {
    if (line === '') {
      emitCurrent(out);
      return;
    }
    if (line.startsWith(':')) {
      return; // SSE comment / keep-alive heartbeat
    }

    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    hasField = true;
    switch (field) {
      case 'event':
        eventName = value;
        break;
      case 'data':
        dataLines.push(value);
        break;
      case 'id':
        if (!value.includes('\0')) {
          eventId = value;
        }
        break;
      case 'retry':
        if (/^\d+$/.test(value)) {
          retryMs = Number(value);
        }
        break;
      default:
        // Ignore unknown SSE fields per WHATWG spec
        break;
    }
  }

  return {
    feed(chunk: string): SseEvent[] {
      const out: SseEvent[] = [];
      if (!chunk) return out;
      buffer += chunk;

      // Normalize \r\n and standalone \r without losing trailing \r across chunks
      let start = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const ch = buffer[i];
        if (ch === '\n') {
          const line = buffer.slice(start, i);
          processLine(line, out);
          start = i + 1;
        } else if (ch === '\r') {
          if (i + 1 === buffer.length) {
            // Wait for next chunk in case this is a split \r\n
            break;
          }
          const line = buffer.slice(start, i);
          processLine(line, out);
          if (buffer[i + 1] === '\n') {
            i += 1;
          }
          start = i + 1;
        }
      }

      buffer = buffer.slice(start);
      return out;
    },

    flush(): SseEvent[] {
      const out: SseEvent[] = [];
      if (buffer.length > 0) {
        const trailing = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
        processLine(trailing, out);
        buffer = '';
      }
      emitCurrent(out);
      return out;
    },
  };
}

export interface StreamTextDelta {
  content: string;
  reasoning: string;
  done: boolean;
  finishReason?: string;
}

export function extractOpenAISseDelta(event: SseEvent): StreamTextDelta | null {
  const payload = event.data.trim();
  if (!payload) return null;
  if (payload === '[DONE]') {
    return { content: '', reasoning: '', done: true };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }

  const choices = parsed.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as Record<string, unknown>;
  const delta = (first.delta ?? first.message ?? {}) as Record<string, unknown>;

  let content = '';
  if (typeof delta.content === 'string') {
    content = delta.content;
  } else if (Array.isArray(delta.content)) {
    content = delta.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
          return (part as Record<string, unknown>).text as string;
        }
        return '';
      })
      .join('');
  }

  const reasoning =
    typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string'
        ? delta.reasoning
        : '';

  const finishReason = typeof first.finish_reason === 'string' ? first.finish_reason : undefined;

  return {
    content,
    reasoning,
    done: Boolean(finishReason),
    finishReason,
  };
}

export function extractGeminiSseDelta(event: SseEvent): StreamTextDelta | null {
  const payload = event.data.trim();
  if (!payload || payload === '[DONE]') {
    return payload === '[DONE]' ? { content: '', reasoning: '', done: true } : null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }

  const candidates = parsed.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0] as Record<string, unknown>;
  const contentObj = first.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(contentObj?.parts) ? (contentObj.parts as Record<string, unknown>[]) : [];

  let content = '';
  let reasoning = '';
  for (const part of parts) {
    if (typeof part.text !== 'string') continue;
    if (part.thought === true) {
      reasoning += part.text;
    } else {
      content += part.text;
    }
  }

  const finishReason = typeof first.finishReason === 'string' ? first.finishReason : undefined;

  return {
    content,
    reasoning,
    done: Boolean(finishReason),
    finishReason,
  };
}
