import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTheme } from '@app/ThemeProvider.js';
import { tokensToCssVariables } from '@core/theme/tokens.js';

interface SandboxedHtmlCardProps {
  html: string;
  label?: string;
  sessionVars: Record<string, string>;
  onSuggestDraft?: (text: string) => void;
  onSetSessionVar?: (key: string, value: string) => void;
}

/**
 * Security boundary:
 * - Uses `sandbox="allow-scripts"` WITHOUT `allow-same-origin`, `allow-top-navigation`,
 *   or `allow-popups`. Card scripts receive an opaque null origin and physically cannot
 *   access main-app localStorage, IndexedDB, Filesystem, Capacitor plugins, or API Keys.
 * - Communicates solely via a strict whitelisted `postMessage` channel (`resize`, `draft`, `setvar`).
 */
export const SandboxedHtmlCard: React.FC<SandboxedHtmlCardProps> = ({
  html,
  label = '交互前端卡片（沙盒隔离）',
  sessionVars,
  onSuggestDraft,
  onSetSessionVar,
}) => {
  const cardId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(180);
  const { tokens } = useTheme();

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || data.cardId !== cardId) return;

      if (data.type === 'unbound:resize') {
        const nextH = Number(data.height);
        if (Number.isFinite(nextH) && nextH >= 48) {
          setHeight(Math.ceil(nextH));
        }
      } else if (data.type === 'unbound:draft' && typeof data.text === 'string') {
        onSuggestDraft?.(data.text);
      } else if (
        data.type === 'unbound:setvar' &&
        typeof data.key === 'string' &&
        typeof data.value === 'string'
      ) {
        const key = data.key.trim();
        if (key) {
          onSetSessionVar?.(key, data.value);
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [cardId, onSetSessionVar, onSuggestDraft]);

  const srcDoc = useMemo(() => {
    const cssVars = Object.entries(tokensToCssVariables(tokens))
      .map(([k, v]) => `${k}: ${v};`)
      .join(' ');
    const safeVarsJson = JSON.stringify(sessionVars).replace(/</g, '\\u003c');
    const safeCardId = JSON.stringify(cardId);

    const bridgeBootstrap = `
<style>
  :root { ${cssVars} color-scheme: ${tokens.colorScheme}; }
  html, body {
    margin: 0;
    padding: 10px;
    background: transparent;
    color: var(--ub-text-primary);
    font-family: var(--ub-font-ui);
    box-sizing: border-box;
    overflow-x: hidden;
  }
</style>
<script>
(function() {
  var CARD_ID = ${safeCardId};
  var VARS = ${safeVarsJson};
  function postHeight() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    window.parent.postMessage({ type: 'unbound:resize', cardId: CARD_ID, height: h }, '*');
  }
  window.UnboundCardBridge = Object.freeze({
    getVars: function() { return Object.assign({}, VARS); },
    getVar: function(k) { return Object.prototype.hasOwnProperty.call(VARS, k) ? VARS[k] : ''; },
    setVar: function(key, value) {
      VARS[String(key)] = String(value);
      window.parent.postMessage({ type: 'unbound:setvar', cardId: CARD_ID, key: String(key), value: String(value) }, '*');
    },
    suggestAction: function(text) {
      window.parent.postMessage({ type: 'unbound:draft', cardId: CARD_ID, text: String(text) }, '*');
    }
  });
  window.addEventListener('load', postHeight);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(postHeight).observe(document.documentElement);
  }
  setTimeout(postHeight, 60);
})();
</script>`;

    if (/<head[^>]*>/i.test(html)) {
      return html.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeBootstrap}`);
    }
    return `<!doctype html><html><head><meta charset="utf-8" />${bridgeBootstrap}</head><body>${html}</body></html>`;
  }, [cardId, html, sessionVars, tokens]);

  return (
    <div className="ub-sandbox-wrap" data-testid="sandboxed-html-card">
      <div className="ub-sandbox-header">
        <span>{label}</span>
        <span className="ub-mono">sandbox=&quot;allow-scripts&quot; · 零宿主权限</span>
      </div>
      <iframe
        ref={iframeRef}
        title={label}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{
          width: '100%',
          height: `${height}px`,
          border: 'none',
          display: 'block',
          background: 'transparent',
        }}
      />
    </div>
  );
};
