/**
 * Extensible Theme Token system for Unbound (未完).
 * - Built-in presets: "paper" (日间素笺) and "ink-night" (夜间松烟).
 * - Supports deep user overrides and future SillyTavern-compatible custom CSS extensions.
 */

export type BuiltinThemeId = 'paper' | 'ink-night';

export interface ThemeTokens {
  id: string;
  name: string;
  colorScheme: 'light' | 'dark';
  bgCanvas: string;
  bgSurface: string;
  bgElevated: string;
  bgSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accentPrimary: string;
  accentPrimarySoft: string;
  accentSecondary: string;
  accentSecondarySoft: string;
  borderSubtle: string;
  borderStrong: string;
  danger: string;
  success: string;
  fontReading: string;
  fontUi: string;
  fontMono: string;
  readingFontSizePx: number;
  readingLineHeight: number;
  paragraphGapEm: number;
  radiusCardPx: number;
  radiusControlPx: number;
  customCss: string;
}

export type ThemeOverrides = Partial<Omit<ThemeTokens, 'id' | 'name'>>;

export const BUILTIN_THEMES: Record<BuiltinThemeId, ThemeTokens> = {
  paper: {
    id: 'paper',
    name: '素笺',
    colorScheme: 'light',
    bgCanvas: '#F7F3EC',
    bgSurface: '#EFE9DE',
    bgElevated: '#FCF9F3',
    bgSubtle: '#E6DEC9',
    textPrimary: '#1F1D1A',
    textSecondary: '#544E46',
    textMuted: '#7E766B',
    accentPrimary: '#B8432E',
    accentPrimarySoft: 'rgba(184, 67, 46, 0.12)',
    accentSecondary: '#2F5266',
    accentSecondarySoft: 'rgba(47, 82, 102, 0.12)',
    borderSubtle: 'rgba(31, 29, 26, 0.10)',
    borderStrong: 'rgba(31, 29, 26, 0.22)',
    danger: '#B3261E',
    success: '#2E6B4E',
    fontReading:
      '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", "Georgia", serif',
    fontUi:
      '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei UI", sans-serif',
    fontMono: 'ui-monospace, "SF Mono", "Cascadia Code", "Consolas", monospace',
    readingFontSizePx: 18,
    readingLineHeight: 1.85,
    paragraphGapEm: 0.9,
    radiusCardPx: 14,
    radiusControlPx: 10,
    customCss: '',
  },
  'ink-night': {
    id: 'ink-night',
    name: '松烟',
    colorScheme: 'dark',
    bgCanvas: '#141311',
    bgSurface: '#1E1C19',
    bgElevated: '#26231F',
    bgSubtle: '#2F2B26',
    textPrimary: '#E8E2D8',
    textSecondary: '#B6AEA2',
    textMuted: '#867E72',
    accentPrimary: '#D9624B',
    accentPrimarySoft: 'rgba(217, 98, 75, 0.18)',
    accentSecondary: '#6B99B3',
    accentSecondarySoft: 'rgba(107, 153, 179, 0.18)',
    borderSubtle: 'rgba(232, 226, 216, 0.10)',
    borderStrong: 'rgba(232, 226, 216, 0.22)',
    danger: '#EF6C60',
    success: '#5CA982',
    fontReading:
      '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "STSong", "Georgia", serif',
    fontUi:
      '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei UI", sans-serif',
    fontMono: 'ui-monospace, "SF Mono", "Cascadia Code", "Consolas", monospace',
    readingFontSizePx: 18,
    readingLineHeight: 1.85,
    paragraphGapEm: 0.9,
    radiusCardPx: 14,
    radiusControlPx: 10,
    customCss: '',
  },
};

export function resolveThemeTokens(
  presetId: BuiltinThemeId,
  overrides: ThemeOverrides = {},
): ThemeTokens {
  const base = BUILTIN_THEMES[presetId] ?? BUILTIN_THEMES.paper;
  return {
    ...base,
    ...overrides,
  };
}

export function tokensToCssVariables(tokens: ThemeTokens): Record<string, string> {
  return {
    '--ub-bg-canvas': tokens.bgCanvas,
    '--ub-bg-surface': tokens.bgSurface,
    '--ub-bg-elevated': tokens.bgElevated,
    '--ub-bg-subtle': tokens.bgSubtle,
    '--ub-text-primary': tokens.textPrimary,
    '--ub-text-secondary': tokens.textSecondary,
    '--ub-text-muted': tokens.textMuted,
    '--ub-accent-primary': tokens.accentPrimary,
    '--ub-accent-primary-soft': tokens.accentPrimarySoft,
    '--ub-accent-secondary': tokens.accentSecondary,
    '--ub-accent-secondary-soft': tokens.accentSecondarySoft,
    '--ub-border-subtle': tokens.borderSubtle,
    '--ub-border-strong': tokens.borderStrong,
    '--ub-danger': tokens.danger,
    '--ub-success': tokens.success,
    '--ub-font-reading': tokens.fontReading,
    '--ub-font-ui': tokens.fontUi,
    '--ub-font-mono': tokens.fontMono,
    '--ub-reading-size': `${tokens.readingFontSizePx}px`,
    '--ub-reading-line-height': `${tokens.readingLineHeight}`,
    '--ub-paragraph-gap': `${tokens.paragraphGapEm}em`,
    '--ub-radius-card': `${tokens.radiusCardPx}px`,
    '--ub-radius-control': `${tokens.radiusControlPx}px`,
  };
}
