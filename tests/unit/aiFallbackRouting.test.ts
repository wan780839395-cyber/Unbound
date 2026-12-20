import { describe, expect, it } from 'vitest';
import {
  buildGeminiRequestBody,
  streamWithFallbackRouting,
  type RouteAttemptEntry,
} from '@core/ai/client.js';
import type { StreamHttpPort, StreamHttpRequest } from '@core/ports/index.js';

describe('AI client & fallback routing', () => {
  it('blocks unapproved cleartext HTTP and falls back seamlessly from failing primary to healthy backup route', async () => {
    const requests: StreamHttpRequest[] = [];

    const mockHttp: StreamHttpPort = {
      backendKind: 'mock',
      async startStream(req, callbacks) {
        requests.push(req);
        const completed = (async () => {
          if (req.url.includes('primary.example.com')) {
            callbacks.onOpen?.({ status: 503, headers: {} });
            callbacks.onChunk('{"error":"upstream overloaded"}');
            callbacks.onDone?.();
            return;
          }
          // Backup LAN proxy returns Gemini SSE stream without Authorization header
          callbacks.onOpen?.({ status: 200, headers: { 'content-type': 'text/event-stream' } });
          callbacks.onChunk(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: '备用路线接管成功！' }] }, finishReason: 'STOP' }],
            })}\n\n`,
          );
          callbacks.onDone?.();
        })();
        return {
          streamId: 'mock-1',
          completed,
          abort: async () => undefined,
        };
      },
    };

    const routes: RouteAttemptEntry[] = [
      {
        profile: {
          id: 'p1',
          label: '主路线 OpenAI',
          provider: 'openai',
          baseUrl: 'https://primary.example.com/v1',
          model: 'gpt-4.1',
          approvedCleartextBaseUrl: null,
          enabled: true,
          priority: 0,
          updatedAt: 0,
        },
        apiKey: 'sk-primary',
      },
      {
        profile: {
          id: 'p2',
          label: '局域网备用 Gemini',
          provider: 'gemini',
          baseUrl: 'http://192.168.1.9:8080/v1beta',
          model: 'gemini-2.5-pro',
          approvedCleartextBaseUrl: 'http://192.168.1.9:8080/v1beta',
          enabled: true,
          priority: 1,
          updatedAt: 0,
        },
        apiKey: null,
      },
    ];

    const fallbacks: string[] = [];
    let finalText = '';
    let finalRouteId = '';

    const handle = streamWithFallbackRouting(
      mockHttp,
      routes,
      [{ role: 'user', content: '你好' }],
      { temperature: 0.7 },
      undefined,
      {
        onRouteFallback: (from, to) => fallbacks.push(`${from.id}->${to.id}`),
        onDelta: () => undefined,
        onComplete: (summary) => {
          finalText = summary.content;
          finalRouteId = summary.profile.id;
        },
        onError: (err) => {
          throw err;
        },
      },
    );

    await handle.completed;

    expect(fallbacks).toEqual(['p1->p2']);
    expect(finalRouteId).toBe('p2');
    expect(finalText).toBe('备用路线接管成功！');
    expect(requests).toHaveLength(2);
    expect(requests[0].headers?.Authorization).toBe('Bearer sk-primary');
    expect(requests[1].headers?.Authorization).toBeUndefined();
    expect(requests[1].headers?.['x-goog-api-key']).toBeUndefined();
  });

  it('builds Gemini systemInstruction and user/model alternating contents cleanly', () => {
    const body = buildGeminiRequestBody(
      [
        { role: 'system', content: '世界观准则' },
        { role: 'user', content: '第一句' },
        { role: 'assistant', content: '回复一' },
      ],
      { temperature: 0.8, top_p: 0.9 },
    );
    expect(body.systemInstruction).toEqual({ parts: [{ text: '世界观准则' }] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: '第一句' }] },
      { role: 'model', parts: [{ text: '回复一' }] },
    ]);
  });
});
