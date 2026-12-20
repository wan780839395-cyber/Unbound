import {
  createSseParser,
  extractGeminiSseDelta,
  extractOpenAISseDelta,
} from '@core/ai/sseParser.js';
import type { ModelProfile } from '@core/ai/modelProfiles.js';
import {
  deriveOpenAIChatUrl,
  deriveOpenAIModelsUrl,
  isCleartextApproved,
  normalizeEndpointUrl,
} from '@core/net/endpointPolicy.js';
import type { StreamHttpHandle, StreamHttpPort } from '@core/ports/index.js';
import type { TavernSamplingParams } from '@core/tavern/preset.js';

export interface PromptChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface RouteAttemptEntry {
  profile: ModelProfile;
  apiKey: string | null;
}

export interface StreamCompletionCallbacks {
  onRouteStart?: (profile: ModelProfile) => void;
  onRouteFallback?: (from: ModelProfile, to: ModelProfile, reason: string) => void;
  onDelta: (delta: { content: string; reasoning: string }) => void;
  onComplete: (summary: {
    profile: ModelProfile;
    content: string;
    reasoning: string;
    chunkCount: number;
  }) => void;
  onError: (error: Error) => void;
}

export interface ActiveGenerationHandle {
  abort(): Promise<void>;
  readonly completed: Promise<void>;
}

export function deriveGeminiBaseUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/v1beta$/i.test(clean) || /\/v1$/i.test(clean)) return clean;
  return `${clean}/v1beta`;
}

export function deriveGeminiStreamUrl(baseUrl: string, model: string): string {
  const apiRoot = deriveGeminiBaseUrl(baseUrl);
  const cleanModel = model.replace(/^models\//i, '');
  return `${apiRoot}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
}

export function deriveGeminiModelsUrl(baseUrl: string): string {
  return `${deriveGeminiBaseUrl(baseUrl)}/models`;
}

export function buildOpenAIRequestBody(
  model: string,
  messages: PromptChatMessage[],
  sampling?: TavernSamplingParams,
  customIncludeBody?: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ...(customIncludeBody ?? {}),
    model,
    messages,
    stream: true,
  };
  if (sampling?.temperature !== undefined) body.temperature = sampling.temperature;
  if (sampling?.top_p !== undefined) body.top_p = sampling.top_p;
  if (sampling?.frequency_penalty !== undefined) body.frequency_penalty = sampling.frequency_penalty;
  if (sampling?.presence_penalty !== undefined) body.presence_penalty = sampling.presence_penalty;
  if (sampling?.max_tokens !== undefined) body.max_tokens = sampling.max_tokens;
  if (sampling?.seed !== undefined) body.seed = sampling.seed;
  if (sampling?.stop && sampling.stop.length > 0) body.stop = sampling.stop;
  return body;
}

export function buildGeminiRequestBody(
  messages: PromptChatMessage[],
  sampling?: TavernSamplingParams,
): Record<string, unknown> {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push({ text: msg.content });
    } else {
      const role = msg.role === 'assistant' ? 'model' : 'user';
      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        last.parts.push({ text: msg.content });
      } else {
        contents.push({ role, parts: [{ text: msg.content }] });
      }
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: '继续叙事。' }] });
  }

  const generationConfig: Record<string, unknown> = {};
  if (sampling?.temperature !== undefined) generationConfig.temperature = sampling.temperature;
  if (sampling?.top_p !== undefined) generationConfig.topP = sampling.top_p;
  if (sampling?.top_k !== undefined) generationConfig.topK = sampling.top_k;
  if (sampling?.max_tokens !== undefined) generationConfig.maxOutputTokens = sampling.max_tokens;
  if (sampling?.stop && sampling.stop.length > 0) generationConfig.stopSequences = sampling.stop;

  return {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    contents,
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  };
}

function assertEndpointPermitted(profile: ModelProfile): void {
  const check = normalizeEndpointUrl(profile.baseUrl);
  if (!check.ok) {
    throw new Error(`端点地址无效：${check.message}`);
  }
  if (!isCleartextApproved(check.endpoint, profile.approvedCleartextBaseUrl)) {
    throw new Error(
      `明文 HTTP 地址 ${check.endpoint.baseUrl} 尚未获得当前端点的显式确认，已阻止出站请求。`,
    );
  }
}

export async function fetchProviderModels(
  http: StreamHttpPort,
  profile: ModelProfile,
  apiKey: string | null,
): Promise<string[]> {
  assertEndpointPermitted(profile);

  const url =
    profile.provider === 'gemini'
      ? deriveGeminiModelsUrl(profile.baseUrl)
      : deriveOpenAIModelsUrl(profile.baseUrl);

  const headers: Record<string, string> = { Accept: 'application/json' };
  const trimmedKey = apiKey?.trim();
  if (trimmedKey) {
    if (profile.provider === 'gemini') {
      headers['x-goog-api-key'] = trimmedKey;
    } else {
      headers.Authorization = `Bearer ${trimmedKey}`;
    }
  }

  let status = 0;
  let body = '';
  let streamErr: Error | null = null;

  const handle = await http.startStream(
    { url, method: 'GET', headers, timeoutMs: 20_000 },
    {
      onOpen: (ev) => {
        status = ev.status;
      },
      onChunk: (chunk) => {
        body += chunk;
      },
      onError: (err) => {
        streamErr = err;
      },
    },
  );
  await handle.completed;

  if (streamErr) throw streamErr;
  if (status === 401 || status === 403) {
    throw new Error(`认证失败（HTTP ${status}），请检查 API Key 或权限配置。`);
  }
  if (status < 200 || status >= 300) {
    throw new Error(`拉取模型列表失败（HTTP ${status}），仍可手动填写模型名。`);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new Error('模型列表返回的不是有效 JSON，请手动填写模型名。');
  }

  const ids: string[] = [];
  if (Array.isArray(parsed.data)) {
    for (const item of parsed.data) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        ids.push((item as Record<string, unknown>).id as string);
      }
    }
  } else if (Array.isArray(parsed.models)) {
    for (const item of parsed.models) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).name === 'string') {
        ids.push(((item as Record<string, unknown>).name as string).replace(/^models\//, ''));
      }
    }
  }

  return Array.from(new Set(ids)).sort();
}

function runSingleRouteStream(
  http: StreamHttpPort,
  route: RouteAttemptEntry,
  messages: PromptChatMessage[],
  sampling: TavernSamplingParams | undefined,
  customIncludeBody: Record<string, unknown> | undefined,
  onDelta: (delta: { content: string; reasoning: string }) => void,
  setActiveHandle: (h: StreamHttpHandle | null) => void,
): Promise<{ content: string; reasoning: string; chunkCount: number; aborted: boolean }> {
  return new Promise((resolve, reject) => {
    try {
      assertEndpointPermitted(route.profile);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    if (!route.profile.model.trim()) {
      reject(new Error(`路线「${route.profile.label}」未填写模型名称。`));
      return;
    }

    const isGemini = route.profile.provider === 'gemini';
    const url = isGemini
      ? deriveGeminiStreamUrl(route.profile.baseUrl, route.profile.model)
      : deriveOpenAIChatUrl(route.profile.baseUrl);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    const trimmedKey = route.apiKey?.trim();
    if (trimmedKey) {
      if (isGemini) {
        headers['x-goog-api-key'] = trimmedKey;
      } else {
        headers.Authorization = `Bearer ${trimmedKey}`;
      }
    }

    const payload = isGemini
      ? buildGeminiRequestBody(messages, sampling)
      : buildOpenAIRequestBody(route.profile.model, messages, sampling, customIncludeBody);

    const parser = createSseParser();
    let httpStatus = 200;
    let rawErrorBody = '';
    let accContent = '';
    let accReasoning = '';
    let chunkCount = 0;

    void http
      .startStream(
        {
          url,
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          timeoutMs: 300_000,
        },
        {
          onOpen: (ev) => {
            httpStatus = ev.status;
          },
          onChunk: (rawChunk) => {
            chunkCount += 1;
            if (httpStatus < 200 || httpStatus >= 300) {
              rawErrorBody += rawChunk;
              return;
            }
            const events = parser.feed(rawChunk);
            for (const ev of events) {
              const delta = isGemini ? extractGeminiSseDelta(ev) : extractOpenAISseDelta(ev);
              if (delta && (delta.content || delta.reasoning)) {
                accContent += delta.content;
                accReasoning += delta.reasoning;
                onDelta({ content: delta.content, reasoning: delta.reasoning });
              }
            }
          },
          onDone: () => {
            setActiveHandle(null);
            if (httpStatus < 200 || httpStatus >= 300) {
              reject(
                new Error(
                  `HTTP ${httpStatus}: ${rawErrorBody.trim().slice(0, 320) || '模型服务返回错误状态'}`,
                ),
              );
              return;
            }
            const tailEvents = parser.flush();
            for (const ev of tailEvents) {
              const delta = isGemini ? extractGeminiSseDelta(ev) : extractOpenAISseDelta(ev);
              if (delta && (delta.content || delta.reasoning)) {
                accContent += delta.content;
                accReasoning += delta.reasoning;
                onDelta({ content: delta.content, reasoning: delta.reasoning });
              }
            }
            resolve({
              content: accContent,
              reasoning: accReasoning,
              chunkCount,
              aborted: false,
            });
          },
          onError: (err) => {
            setActiveHandle(null);
            reject(err);
          },
        },
      )
      .then((handle) => {
        setActiveHandle(handle);
      })
      .catch((err) => {
        setActiveHandle(null);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

export function streamWithFallbackRouting(
  http: StreamHttpPort,
  routes: RouteAttemptEntry[],
  messages: PromptChatMessage[],
  sampling: TavernSamplingParams | undefined,
  customIncludeBody: Record<string, unknown> | undefined,
  callbacks: StreamCompletionCallbacks,
): ActiveGenerationHandle {
  const activeRoutes = routes.filter((r) => r.profile.enabled);
  let userAborted = false;
  let currentHandle: StreamHttpHandle | null = null;

  const completed = (async () => {
    if (activeRoutes.length === 0) {
      callbacks.onError(new Error('尚未启用任何模型路线，请先在设置中配置模型端点。'));
      return;
    }

    let lastError: Error = new Error('所有模型路线均请求失败。');

    for (let i = 0; i < activeRoutes.length; i += 1) {
      if (userAborted) return;
      const route = activeRoutes[i];
      callbacks.onRouteStart?.(route.profile);

      let emittedAnyOutput = false;
      try {
        const result = await runSingleRouteStream(
          http,
          route,
          messages,
          sampling,
          customIncludeBody,
          (delta) => {
            if (delta.content || delta.reasoning) emittedAnyOutput = true;
            callbacks.onDelta(delta);
          },
          (h) => {
            currentHandle = h;
          },
        );

        if (userAborted) {
          callbacks.onComplete({
            profile: route.profile,
            content: result.content,
            reasoning: result.reasoning,
            chunkCount: result.chunkCount,
          });
          return;
        }

        if (!result.content && !result.reasoning && i + 1 < activeRoutes.length) {
          const emptyErr = new Error(`路线「${route.profile.label}」返回空内容`);
          callbacks.onRouteFallback?.(route.profile, activeRoutes[i + 1].profile, emptyErr.message);
          lastError = emptyErr;
          continue;
        }

        callbacks.onComplete({
          profile: route.profile,
          content: result.content,
          reasoning: result.reasoning,
          chunkCount: result.chunkCount,
        });
        return;
      } catch (err) {
        if (userAborted) return;
        lastError = err instanceof Error ? err : new Error(String(err));
        // If partial output already streamed to user, do not silently concatenate a second model's reply
        if (!emittedAnyOutput && i + 1 < activeRoutes.length) {
          callbacks.onRouteFallback?.(
            route.profile,
            activeRoutes[i + 1].profile,
            lastError.message,
          );
          continue;
        }
        callbacks.onError(lastError);
        return;
      }
    }

    callbacks.onError(lastError);
  })();

  return {
    completed,
    abort: async () => {
      userAborted = true;
      if (currentHandle) {
        await currentHandle.abort();
      }
    },
  };
}
