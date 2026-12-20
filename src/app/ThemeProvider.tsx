import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  BUILTIN_THEMES,
  resolveThemeTokens,
  tokensToCssVariables,
  type BuiltinThemeId,
  type ThemeOverrides,
  type ThemeTokens,
} from '@core/theme/tokens.js';
import type { StoragePort } from '@core/ports/index.js';

interface PersistedThemeState {
  presetId: BuiltinThemeId;
  overrides: ThemeOverrides;
}

interface ThemeContextValue {
  presetId: BuiltinThemeId;
  overrides: ThemeOverrides;
  tokens: ThemeTokens;
  setPresetId: (presetId: BuiltinThemeId) => void;
  updateOverrides: (patch: ThemeOverrides) => void;
  resetOverrides: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const THEME_COLLECTION = 'settings';
const THEME_RECORD_ID = 'theme_v1';
const CUSTOM_STYLE_ELEMENT_ID = 'unbound-user-custom-css';

export const ThemeProvider: React.FC<{
  storage: StoragePort | null;
  children: React.ReactNode;
}> = ({ storage, children }) => {
  const [presetId, setPresetIdState] = useState<BuiltinThemeId>('paper');
  const [overrides, setOverridesState] = useState<ThemeOverrides>({});
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (!storage) return;
    let active = true;
    void storage.get(THEME_COLLECTION, THEME_RECORD_ID).then((record) => {
      if (!active) return;
      if (record?.payload) {
        const savedPreset = record.payload.presetId;
        if (savedPreset === 'paper' || savedPreset === 'ink-night') {
          setPresetIdState(savedPreset);
        }
        if (record.payload.overrides && typeof record.payload.overrides === 'object') {
          setOverridesState(record.payload.overrides as ThemeOverrides);
        }
      }
      setHydrated(true);
    });
    return () => {
      active = false;
    };
  }, [storage]);

  const tokens = useMemo(() => resolveThemeTokens(presetId, overrides), [presetId, overrides]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = tokens.id;
    root.style.colorScheme = tokens.colorScheme;
    const vars = tokensToCssVariables(tokens);
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value);
    }

    let styleEl = document.getElementById(CUSTOM_STYLE_ELEMENT_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = CUSTOM_STYLE_ELEMENT_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = tokens.customCss;
  }, [tokens]);

  const persist = useCallback(
    (next: PersistedThemeState) => {
      if (!storage || !hydrated) return;
      void storage.put(THEME_COLLECTION, THEME_RECORD_ID, {
        presetId: next.presetId,
        overrides: next.overrides,
      });
    },
    [storage, hydrated],
  );

  const setPresetId = useCallback(
    (nextPreset: BuiltinThemeId) => {
      if (!(nextPreset in BUILTIN_THEMES)) return;
      setPresetIdState(nextPreset);
      persist({ presetId: nextPreset, overrides });
    },
    [overrides, persist],
  );

  const updateOverrides = useCallback(
    (patch: ThemeOverrides) => {
      setOverridesState((prev) => {
        const merged = { ...prev, ...patch };
        persist({ presetId, overrides: merged });
        return merged;
      });
    },
    [presetId, persist],
  );

  const resetOverrides = useCallback(() => {
    setOverridesState({});
    persist({ presetId, overrides: {} });
  }, [presetId, persist]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      presetId,
      overrides,
      tokens,
      setPresetId,
      updateOverrides,
      resetOverrides,
    }),
    [presetId, overrides, tokens, setPresetId, updateOverrides, resetOverrides],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
