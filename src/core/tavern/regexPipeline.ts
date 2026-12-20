/**
 * SillyTavern Regex Script pipeline.
 * Supports display-only (markdownOnly), prompt-only (promptOnly), placement filters,
 * min/max message depth, trimStrings, and macro expansion inside regex patterns.
 */

export const REGEX_PLACEMENT = {
  USER_INPUT: 1,
  AI_OUTPUT: 2,
  SLASH_COMMAND: 3,
  WORLD_INFO: 5,
  REASONING: 6,
} as const;

export type RegexPlacement = (typeof REGEX_PLACEMENT)[keyof typeof REGEX_PLACEMENT];

export interface TavernRegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: number; // 0 = none, 1 = raw, 2 = escaped
  minDepth: number | null;
  maxDepth: number | null;
  raw: Record<string, unknown>;
}

export function normalizeRegexScript(raw: Record<string, unknown>, fallbackId: string): TavernRegexScript {
  const placement = Array.isArray(raw.placement)
    ? raw.placement.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : [REGEX_PLACEMENT.AI_OUTPUT];

  const minDepth =
    raw.minDepth !== null && raw.minDepth !== undefined && raw.minDepth !== ''
      ? Number(raw.minDepth)
      : null;
  const maxDepth =
    raw.maxDepth !== null && raw.maxDepth !== undefined && raw.maxDepth !== ''
      ? Number(raw.maxDepth)
      : null;

  return {
    id: String(raw.id ?? fallbackId),
    scriptName: String(raw.scriptName ?? raw.name ?? '未命名正则'),
    findRegex: typeof raw.findRegex === 'string' ? raw.findRegex : '',
    replaceString: typeof raw.replaceString === 'string' ? raw.replaceString : '',
    trimStrings: Array.isArray(raw.trimStrings)
      ? raw.trimStrings.map((s) => String(s ?? '')).filter(Boolean)
      : [],
    placement,
    disabled: raw.disabled === true,
    markdownOnly: raw.markdownOnly === true,
    promptOnly: raw.promptOnly === true,
    runOnEdit: raw.runOnEdit === true,
    substituteRegex: Number(raw.substituteRegex ?? 0) || 0,
    minDepth: minDepth !== null && Number.isFinite(minDepth) ? minDepth : null,
    maxDepth: maxDepth !== null && Number.isFinite(maxDepth) ? maxDepth : null,
    raw,
  };
}

export function parseRegexScriptsJson(rawJson: string): TavernRegexScript[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? [parsed]
      : [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) =>
      normalizeRegexScript(item, `rx_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`),
    )
    .filter((s) => s.findRegex.length > 0);
}

function compileUserRegex(patternText: string): RegExp | null {
  if (!patternText) return null;
  if (patternText.startsWith('/') && patternText.lastIndexOf('/') > 0) {
    const lastSlash = patternText.lastIndexOf('/');
    const body = patternText.slice(1, lastSlash);
    const flags = patternText.slice(lastSlash + 1);
    try {
      return new RegExp(body, flags);
    } catch {
      return null;
    }
  }
  try {
    return new RegExp(patternText, 'g');
  } catch {
    return null;
  }
}

export interface RegexExecutionOptions {
  placement: RegexPlacement;
  mode: 'display' | 'prompt';
  depth?: number;
  expandMacros?: (text: string) => string;
}

export function applyRegexPipeline(
  input: string,
  scripts: TavernRegexScript[],
  options: RegexExecutionOptions,
): string {
  let output = input;

  for (const script of scripts) {
    if (script.disabled || !script.findRegex) continue;
    if (!script.placement.includes(options.placement)) continue;

    if (options.mode === 'display' && script.promptOnly && !script.markdownOnly) continue;
    if (options.mode === 'prompt' && script.markdownOnly && !script.promptOnly) continue;

    if (options.depth !== undefined) {
      if (script.minDepth !== null && options.depth < script.minDepth) continue;
      if (script.maxDepth !== null && options.depth > script.maxDepth) continue;
    }

    let findSource = script.findRegex;
    if (script.substituteRegex > 0 && options.expandMacros) {
      findSource = options.expandMacros(findSource);
    }

    const regex = compileUserRegex(findSource);
    if (!regex) continue;

    const replacementTemplate = options.expandMacros
      ? options.expandMacros(script.replaceString)
      : script.replaceString;

    output = output.replace(regex, (match, ...args) => {
      let cleanedMatch = match;
      for (const trim of script.trimStrings) {
        if (trim) cleanedMatch = cleanedMatch.split(trim).join('');
      }
      // Support SillyTavern {{match}} and standard $1/$2 capture replacements
      let replaced = replacementTemplate.replace(/\{\{match\}\}/gi, cleanedMatch);
      replaced = replaced.replace(/\$(\d+)/g, (_, numStr: string) => {
        const idx = Number(numStr) - 1;
        return typeof args[idx] === 'string' ? args[idx] : '';
      });
      return replaced;
    });
  }

  return output;
}
