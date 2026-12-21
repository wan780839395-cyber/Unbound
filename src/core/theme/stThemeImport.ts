/**
 * SillyTavern Theme JSON & Unbound Theme Pack Importer / Exporter.
 *
 * Permissively maps standard SillyTavern UI theme keys (`main_text_color`, `quote_text_color`,
 * `blur_tint_color`, `chat_tint_color`, `smart_theme_color`, `custom_css`, etc.) and Unbound
 * theme export files onto `ThemeOverrides` without rejecting unknown fields.
 */

import type { BuiltinThemeId, ThemeOverrides, ThemeTokens } from './tokens.js';

export interface ParsedThemeImport {
  name: string;
  source: 'sillytavern-theme' | 'unbound-theme';
  presetId?: BuiltinThemeId;
  overrides: ThemeOverrides;
  appliedKeys: string[];
}

const VALID_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.\s,%/-]+\)|hsla?\(\s*[\d.\s,%/-]+\))$/;

function pickColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !VALID_CSS_COLOR_RE.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Estimates perceived luminance (0..1) of hex/rgb colors to choose matching day/night base preset.
 */
function estimateLuminance(color: string): number | null {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(color);
  if (hex) {
    const r = parseInt(hex[1].slice(0, 2), 16) / 255;
    const g = parseInt(hex[1].slice(2, 4), 16) / 255;
    const b = parseInt(hex[1].slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(color);
  if (rgb) {
    const r = Number(rgb[1]) / 255;
    const g = Number(rgb[2]) / 255;
    const b = Number(rgb[3]) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return null;
}

/**
 * Parses either a SillyTavern `.json` theme file or an `unbound.theme.v1` JSON pack.
 */
export function parseThemeImportJson(rawJson: string, fallbackName = '自定义主题'): ParsedThemeImport {
  const cleaned = rawJson.charCodeAt(0) === 0xfeff ? rawJson.slice(1) : rawJson;
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('主题文件不是有效的 JSON 格式。');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('主题文件必须是 JSON 对象。');
  }

  const obj = parsed as Record<string, unknown>;
  const appliedKeys: string[] = [];

  // Native Unbound theme format
  if (obj.format === 'unbound.theme.v1') {
    const rawOv =
      obj.overrides && typeof obj.overrides === 'object'
        ? (obj.overrides as Record<string, unknown>)
        : {};
    const overrides: ThemeOverrides = {};
    for (const k of [
      'bgCanvas',
      'bgSurface',
      'bgElevated',
      'textPrimary',
      'textSecondary',
      'textMuted',
      'accentPrimary',
      'accentPrimarySoft',
      'accentSecondary',
      'borderSubtle',
      'borderStrong',
      'fontReading',
      'fontUi',
    ] as const) {
      if (typeof rawOv[k] === 'string' && rawOv[k].trim()) {
        overrides[k] = rawOv[k].trim();
        appliedKeys.push(k);
      }
    }
    if (typeof rawOv.readingFontSizePx === 'number') {
      overrides.readingFontSizePx = rawOv.readingFontSizePx;
      appliedKeys.push('readingFontSizePx');
    }
    if (typeof rawOv.readingLineHeight === 'number') {
      overrides.readingLineHeight = rawOv.readingLineHeight;
      appliedKeys.push('readingLineHeight');
    }
    if (typeof rawOv.radiusCardPx === 'number') {
      overrides.radiusCardPx = rawOv.radiusCardPx;
      appliedKeys.push('radiusCardPx');
    }
    if (typeof rawOv.customCss === 'string') {
      overrides.customCss = rawOv.customCss;
      appliedKeys.push('customCss');
    }

    const presetId: BuiltinThemeId | undefined =
      obj.presetId === 'paper' || obj.presetId === 'ink-night' ? obj.presetId : undefined;
    return {
      name: (typeof obj.name === 'string' && obj.name.trim()) || fallbackName,
      source: 'unbound-theme',
      presetId,
      overrides,
      appliedKeys,
    };
  }

  // SillyTavern Theme JSON mapping
  const overrides: ThemeOverrides = {};
  const mainText = pickColor(obj.main_text_color);
  const italicsText = pickColor(obj.italics_text_color);
  const quoteText = pickColor(obj.quote_text_color);
  const blurTint = pickColor(obj.blur_tint_color);
  const chatTint = pickColor(obj.chat_tint_color);
  const botBubble = pickColor(obj.bot_mes_blur_tint_color);
  const borderCol = pickColor(obj.border_color ?? obj.shadow_color);

  if (mainText) {
    overrides.textPrimary = mainText;
    appliedKeys.push('main_text_color');
  }
  if (italicsText) {
    overrides.textSecondary = italicsText;
    appliedKeys.push('italics_text_color');
  }
  if (quoteText) {
    overrides.accentPrimary = quoteText;
    appliedKeys.push('quote_text_color');
  }
  if (chatTint) {
    overrides.bgCanvas = chatTint;
    appliedKeys.push('chat_tint_color');
  }
  if (botBubble || blurTint) {
    overrides.bgSurface = botBubble ?? blurTint;
    overrides.bgElevated = blurTint ?? botBubble;
    appliedKeys.push(botBubble ? 'bot_mes_blur_tint_color' : 'blur_tint_color');
  }
  if (borderCol) {
    overrides.borderSubtle = borderCol;
    appliedKeys.push('border_color');
  }
  if (typeof obj.custom_css === 'string' && obj.custom_css.trim()) {
    overrides.customCss = obj.custom_css;
    appliedKeys.push('custom_css');
  }

  if (appliedKeys.length === 0) {
    throw new Error('未在 JSON 中识别到酒馆主题色值或 custom_css 字段。');
  }

  // Infer day/night base preset from canvas or text luminance
  let inferredPreset: BuiltinThemeId | undefined;
  const bgLum = overrides.bgCanvas ? estimateLuminance(overrides.bgCanvas) : null;
  if (bgLum !== null) {
    inferredPreset = bgLum < 0.42 ? 'ink-night' : 'paper';
  } else if (overrides.textPrimary) {
    const txtLum = estimateLuminance(overrides.textPrimary);
    if (txtLum !== null) inferredPreset = txtLum > 0.6 ? 'ink-night' : 'paper';
  }

  return {
    name: (typeof obj.name === 'string' && obj.name.trim()) || fallbackName,
    source: 'sillytavern-theme',
    presetId: inferredPreset,
    overrides,
    appliedKeys,
  };
}

export function exportUnboundThemeJson(
  name: string,
  presetId: BuiltinThemeId,
  tokens: ThemeTokens,
): string {
  return JSON.stringify(
    {
      format: 'unbound.theme.v1',
      name,
      presetId,
      overrides: {
        bgCanvas: tokens.bgCanvas,
        bgSurface: tokens.bgSurface,
        bgElevated: tokens.bgElevated,
        textPrimary: tokens.textPrimary,
        textSecondary: tokens.textSecondary,
        textMuted: tokens.textMuted,
        accentPrimary: tokens.accentPrimary,
        accentPrimarySoft: tokens.accentPrimarySoft,
        accentSecondary: tokens.accentSecondary,
        borderSubtle: tokens.borderSubtle,
        borderStrong: tokens.borderStrong,
        readingFontSizePx: tokens.readingFontSizePx,
        readingLineHeight: tokens.readingLineHeight,
        radiusCardPx: tokens.radiusCardPx,
        customCss: tokens.customCss,
      },
    },
    null,
    2,
  );
}
