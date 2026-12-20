import { describe, expect, it } from 'vitest';
import { resolveThemeTokens, tokensToCssVariables } from '@core/theme/tokens.js';

describe('theme tokens', () => {
  it('resolves built-in paper and ink-night themes with custom user overrides', () => {
    const paper = resolveThemeTokens('paper');
    expect(paper.colorScheme).toBe('light');
    expect(paper.accentPrimary).toBe('#B8432E');

    const customized = resolveThemeTokens('ink-night', {
      accentPrimary: '#2E6B4E',
      readingFontSizePx: 21,
      customCss: '.ub-turn { letter-spacing: 0.04em; }',
    });

    expect(customized.colorScheme).toBe('dark');
    expect(customized.accentPrimary).toBe('#2E6B4E');
    expect(customized.readingFontSizePx).toBe(21);
    expect(customized.customCss).toContain('letter-spacing');

    const cssVars = tokensToCssVariables(customized);
    expect(cssVars['--ub-accent-primary']).toBe('#2E6B4E');
    expect(cssVars['--ub-reading-size']).toBe('21px');
  });
});
