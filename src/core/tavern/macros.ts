/**
 * SillyTavern-compatible macro expansion engine with session & global variable operations.
 */

export interface MacroContext {
  charName: string;
  userName: string;
  persona?: string;
  scenario?: string;
  lastMessage?: string;
  lastUserMessage?: string;
  lastCharMessage?: string;
  localVars: Record<string, string>;
  globalVars: Record<string, string>;
  rng?: () => number;
}

function rollDice(expr: string, rng: () => number): string {
  const match = /^\s*(\d*)\s*d\s*(\d+)\s*([+-]\s*\d+)?\s*$/i.exec(expr);
  if (!match) return expr;
  const count = Math.max(1, Math.min(100, Number(match[1] || '1')));
  const sides = Math.max(2, Number(match[2]));
  const mod = match[3] ? Number(match[3].replace(/\s+/g, '')) : 0;
  let total = mod;
  for (let i = 0; i < count; i += 1) {
    total += Math.floor(rng() * sides) + 1;
  }
  return String(total);
}

export function expandTavernMacros(text: string, ctx: MacroContext): string {
  if (!text || !text.includes('{{')) return text;
  const rng = ctx.rng ?? Math.random;

  return text.replace(/\{\{([^{}]+)\}\}/g, (full, rawInner: string) => {
    const inner = rawInner.trim();
    const lower = inner.toLowerCase();

    if (lower === 'char') return ctx.charName;
    if (lower === 'user') return ctx.userName;
    if (lower === 'persona') return ctx.persona ?? '';
    if (lower === 'scenario') return ctx.scenario ?? '';
    if (lower === 'lastmessage') return ctx.lastMessage ?? '';
    if (lower === 'lastusermessage') return ctx.lastUserMessage ?? '';
    if (lower === 'lastcharmessage') return ctx.lastCharMessage ?? '';
    if (lower === 'newline') return '\n';
    if (lower === 'date') return new Date().toLocaleDateString('zh-CN');
    if (lower === 'time') return new Date().toLocaleTimeString('zh-CN', { hour12: false });

    if (lower.startsWith('getvar::')) {
      const key = inner.slice('getvar::'.length).trim();
      return ctx.localVars[key] ?? '';
    }
    if (lower.startsWith('setvar::')) {
      const rest = inner.slice('setvar::'.length);
      const sep = rest.indexOf('::');
      if (sep !== -1) {
        const key = rest.slice(0, sep).trim();
        const val = rest.slice(sep + 2);
        if (key) ctx.localVars[key] = val;
        return '';
      }
    }
    if (lower.startsWith('addvar::')) {
      const rest = inner.slice('addvar::'.length);
      const sep = rest.indexOf('::');
      if (sep !== -1) {
        const key = rest.slice(0, sep).trim();
        const delta = rest.slice(sep + 2);
        if (key) {
          const curNum = Number(ctx.localVars[key] ?? 0);
          const addNum = Number(delta);
          if (Number.isFinite(curNum) && Number.isFinite(addNum)) {
            ctx.localVars[key] = String(curNum + addNum);
          } else {
            ctx.localVars[key] = `${ctx.localVars[key] ?? ''}${delta}`;
          }
        }
        return '';
      }
    }
    if (lower.startsWith('getglobalvar::')) {
      const key = inner.slice('getglobalvar::'.length).trim();
      return ctx.globalVars[key] ?? '';
    }
    if (lower.startsWith('setglobalvar::')) {
      const rest = inner.slice('setglobalvar::'.length);
      const sep = rest.indexOf('::');
      if (sep !== -1) {
        const key = rest.slice(0, sep).trim();
        const val = rest.slice(sep + 2);
        if (key) ctx.globalVars[key] = val;
        return '';
      }
    }
    if (lower.startsWith('random::')) {
      const parts = inner.slice('random::'.length).split('::');
      if (parts.length > 0) {
        return parts[Math.floor(rng() * parts.length)] ?? '';
      }
    }
    if (lower.startsWith('roll:')) {
      const expr = inner.replace(/^roll::?/i, '').trim();
      return rollDice(expr, rng);
    }

    // Leave unknown macros intact so third-party syntax is never destroyed
    return full;
  });
}
