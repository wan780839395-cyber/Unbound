import { stripConnectionCredentials } from './sanitize.js';

export type PresetPromptRole = 'system' | 'user' | 'assistant';

export interface TavernPresetPrompt {
  identifier: string;
  name: string;
  role: PresetPromptRole;
  content: string;
  enabled: boolean;
  marker?: boolean;
  system_prompt?: boolean;
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  [extra: string]: unknown;
}

export interface TavernSamplingParams {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  top_a?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  max_tokens?: number;
  seed?: number;
  stop?: string[];
  [extra: string]: unknown;
}

export interface TavernPreset {
  id: string;
  name: string;
  source: 'builtin' | 'imported';
  prompts: TavernPresetPrompt[];
  order: Array<{ identifier: string; enabled: boolean }>;
  sampling: TavernSamplingParams;
  customIncludeBody?: Record<string, unknown>;
  /** Sanitized original JSON preserved verbatim for lossless round-trip & unknown field passthrough */
  raw: Record<string, unknown>;
  strippedCredentialKeys: string[];
  updatedAt: number;
}

export const DEFAULT_UNBOUND_PRESET: TavernPreset = {
  id: 'unbound-default-preset',
  name: '未完 · 通用叙事预设',
  source: 'builtin',
  prompts: [
    {
      identifier: 'main',
      name: '核心叙事准则',
      role: 'system',
      enabled: true,
      content: [
        '你是「未完（Unbound）」互动叙事引擎。',
        '1. 世界观自适应：严格遵循当前原著摘录、角色卡与世界书所确立的题材、时代、力量体系、语言风格与物理规律，不强行套用无关题材套路。',
        '2. 零 OOC 与人物弧光：所有角色保持既定性格、立场、记忆、外貌穿搭与说话方式；角色只知道自己合理获知的信息。',
        '3. 承接用户行动：忠实回应 {{user}} 的选择与细节，推进具体可感的场景、动作、对话与因果后果，不替 {{user}} 擅自决定重大意愿。',
        '4. 留白与推进并重：用沉浸式文学质感描写当下，在自然转折处留出可继续介入的空间。',
      ].join('\n'),
    },
    { identifier: 'worldInfoBefore', name: '世界书（角色前）', role: 'system', enabled: true, marker: true, content: '' },
    { identifier: 'charDescription', name: '角色/原著设定', role: 'system', enabled: true, marker: true, content: '' },
    { identifier: 'personaDescription', name: '玩家身份设定', role: 'system', enabled: true, marker: true, content: '' },
    { identifier: 'worldInfoAfter', name: '世界书（角色后）', role: 'system', enabled: true, marker: true, content: '' },
    { identifier: 'chatHistory', name: '对话历史', role: 'system', enabled: true, marker: true, content: '' },
    {
      identifier: 'jailbreak',
      name: '叙事收束提醒',
      role: 'system',
      enabled: true,
      content: '直接输出故事正文，保持上下文连续与人物一致性。',
    },
  ],
  order: [
    { identifier: 'main', enabled: true },
    { identifier: 'worldInfoBefore', enabled: true },
    { identifier: 'charDescription', enabled: true },
    { identifier: 'personaDescription', enabled: true },
    { identifier: 'worldInfoAfter', enabled: true },
    { identifier: 'chatHistory', enabled: true },
    { identifier: 'jailbreak', enabled: true },
  ],
  sampling: {
    temperature: 0.85,
    top_p: 0.95,
  },
  raw: {},
  strippedCredentialKeys: [],
  updatedAt: 0,
};

function toRole(raw: unknown): PresetPromptRole {
  if (raw === 'user' || raw === 'assistant' || raw === 'system') return raw;
  return 'system';
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function parseTavernPresetJson(rawInput: string, fallbackName = '导入的酒馆预设'): TavernPreset {
  const parsed = JSON.parse(rawInput) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('预设 JSON 顶层必须是对象。');
  }

  const { value: sanitized, strippedKeys } = stripConnectionCredentials(
    parsed as Record<string, unknown>,
  );

  const name =
    (typeof sanitized.name === 'string' && sanitized.name.trim()) ||
    (typeof sanitized.preset_name === 'string' && sanitized.preset_name.trim()) ||
    fallbackName;

  // Parse prompts[] (SillyTavern OpenAI/Chat Completion preset format)
  const rawPrompts = Array.isArray(sanitized.prompts) ? sanitized.prompts : [];
  const prompts: TavernPresetPrompt[] = rawPrompts
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      ...item,
      identifier:
        typeof item.identifier === 'string' && item.identifier.trim()
          ? item.identifier
          : `prompt_${idx}`,
      name:
        typeof item.name === 'string' && item.name.trim()
          ? item.name
          : typeof item.identifier === 'string'
            ? item.identifier
            : `提示词 #${idx + 1}`,
      role: toRole(item.role),
      content: typeof item.content === 'string' ? item.content : '',
      enabled: item.enabled !== false,
      marker: item.marker === true,
      injection_position: asFiniteNumber(item.injection_position),
      injection_depth: asFiniteNumber(item.injection_depth),
      injection_order: asFiniteNumber(item.injection_order),
    }));

  // Support legacy flat system_prompt / main_prompt presets gracefully
  if (prompts.length === 0) {
    const legacyMain =
      (typeof sanitized.main_prompt === 'string' && sanitized.main_prompt) ||
      (typeof sanitized.system_prompt === 'string' && sanitized.system_prompt) ||
      '';
    if (legacyMain) {
      prompts.push({
        identifier: 'main',
        name: 'Main Prompt',
        role: 'system',
        content: legacyMain,
        enabled: true,
      });
    }
    prompts.push(
      { identifier: 'worldInfoBefore', name: 'World Info (before)', role: 'system', enabled: true, marker: true, content: '' },
      { identifier: 'charDescription', name: 'Char Description', role: 'system', enabled: true, marker: true, content: '' },
      { identifier: 'personaDescription', name: 'Persona', role: 'system', enabled: true, marker: true, content: '' },
      { identifier: 'worldInfoAfter', name: 'World Info (after)', role: 'system', enabled: true, marker: true, content: '' },
      { identifier: 'chatHistory', name: 'Chat History', role: 'system', enabled: true, marker: true, content: '' },
    );
  }

  // Parse prompt_order (prefer character_id === 100001 SillyTavern global order, else last group)
  let order: Array<{ identifier: string; enabled: boolean }> = [];
  if (Array.isArray(sanitized.prompt_order)) {
    const groups = sanitized.prompt_order.filter(
      (g): g is Record<string, unknown> => Boolean(g && typeof g === 'object' && Array.isArray((g as Record<string, unknown>).order)),
    );
    const chosen =
      groups.find((g) => Number(g.character_id) === 100001) ?? groups[groups.length - 1];
    if (chosen && Array.isArray(chosen.order)) {
      order = chosen.order
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
        .map((o) => ({
          identifier: String(o.identifier ?? ''),
          enabled: o.enabled !== false,
        }))
        .filter((o) => o.identifier.length > 0);
    }
  }

  if (order.length === 0) {
    order = prompts.map((p) => ({ identifier: p.identifier, enabled: p.enabled }));
  }

  const sampling: TavernSamplingParams = {};
  const temp = asFiniteNumber(sanitized.temperature ?? sanitized.temp);
  const topP = asFiniteNumber(sanitized.top_p);
  const topK = asFiniteNumber(sanitized.top_k);
  const topA = asFiniteNumber(sanitized.top_a);
  const minP = asFiniteNumber(sanitized.min_p);
  const freq = asFiniteNumber(sanitized.frequency_penalty ?? sanitized.freq_pen);
  const pres = asFiniteNumber(sanitized.presence_penalty ?? sanitized.pres_pen);
  const rep = asFiniteNumber(sanitized.repetition_penalty ?? sanitized.rep_pen);
  const maxTokens = asFiniteNumber(
    sanitized.openai_max_tokens ?? sanitized.max_tokens ?? sanitized.max_response_tokens,
  );
  const seed = asFiniteNumber(sanitized.seed);

  if (temp !== undefined) sampling.temperature = temp;
  if (topP !== undefined) sampling.top_p = topP;
  if (topK !== undefined) sampling.top_k = topK;
  if (topA !== undefined) sampling.top_a = topA;
  if (minP !== undefined) sampling.min_p = minP;
  if (freq !== undefined) sampling.frequency_penalty = freq;
  if (pres !== undefined) sampling.presence_penalty = pres;
  if (rep !== undefined) sampling.repetition_penalty = rep;
  if (maxTokens !== undefined && maxTokens > 0) sampling.max_tokens = Math.floor(maxTokens);
  if (seed !== undefined && seed >= 0) sampling.seed = Math.floor(seed);

  let customIncludeBody: Record<string, unknown> | undefined;
  if (typeof sanitized.custom_include_body === 'string' && sanitized.custom_include_body.trim()) {
    try {
      const parsedBody = JSON.parse(sanitized.custom_include_body) as unknown;
      if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
        customIncludeBody = stripConnectionCredentials(parsedBody as Record<string, unknown>).value;
      }
    } catch {
      // Preserve raw string inside `raw`, do not fail preset import
    }
  } else if (
    sanitized.custom_include_body &&
    typeof sanitized.custom_include_body === 'object' &&
    !Array.isArray(sanitized.custom_include_body)
  ) {
    customIncludeBody = sanitized.custom_include_body as Record<string, unknown>;
  }

  return {
    id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    source: 'imported',
    prompts,
    order,
    sampling,
    customIncludeBody,
    raw: sanitized,
    strippedCredentialKeys: strippedKeys,
    updatedAt: Date.now(),
  };
}

/**
 * Toggles a prompt entry inside a preset's active order list without mutating the original.
 */
export function togglePresetPromptOrder(preset: TavernPreset, identifier: string): TavernPreset {
  const nextOrder = preset.order.map((entry) =>
    entry.identifier === identifier ? { ...entry, enabled: !entry.enabled } : entry,
  );
  const targetNow = nextOrder.find((e) => e.identifier === identifier)?.enabled;
  const nextPrompts = preset.prompts.map((p) =>
    p.identifier === identifier && targetNow !== undefined ? { ...p, enabled: targetNow } : p,
  );
  return {
    ...preset,
    order: nextOrder,
    prompts: nextPrompts,
    updatedAt: Date.now(),
  };
}

/**
 * Moves a prompt entry up (-1) or down (+1) in the preset's active order list.
 */
export function movePresetPromptOrder(
  preset: TavernPreset,
  identifier: string,
  delta: -1 | 1,
): TavernPreset {
  const idx = preset.order.findIndex((e) => e.identifier === identifier);
  if (idx === -1) return preset;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= preset.order.length) return preset;

  const nextOrder = [...preset.order];
  const [moved] = nextOrder.splice(idx, 1);
  nextOrder.splice(targetIdx, 0, moved);

  return {
    ...preset,
    order: nextOrder,
    updatedAt: Date.now(),
  };
}

