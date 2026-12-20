/**
 * Endpoint normalization and cleartext HTTP approval policy.
 * - Normalizes user-supplied OpenAI / Gemini compatible endpoints.
 * - Requires explicit per-URL approval for cleartext `http://` endpoints.
 * - Never carries an approval or API key silently across endpoint edits.
 * - Supports empty API keys for unauthenticated local proxies.
 */

export type EndpointTransportKind = 'https' | 'http-lan-ipv4' | 'http-loopback' | 'http-custom';

export interface NormalizedEndpoint {
  rawInput: string;
  baseUrl: string;
  scheme: 'https' | 'http';
  host: string;
  port: string;
  transportKind: EndpointTransportKind;
  requiresCleartextApproval: boolean;
  iosLocalNetworkNote?: string;
}

export type EndpointValidationResult =
  | { ok: true; endpoint: NormalizedEndpoint }
  | { ok: false; code: 'empty' | 'invalid-url' | 'unsupported-scheme' | 'forbidden-url-parts'; message: string };

const IPV4_LITERAL_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isPrivateLanIpv4(hostname: string): boolean {
  const match = IPV4_LITERAL_RE.exec(hostname);
  if (!match) return false;
  const parts = match.slice(1).map((seg) => {
    if (seg.length > 1 && seg.startsWith('0')) return -1;
    return Number(seg);
  });
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

export function normalizeEndpointUrl(rawInput: string): EndpointValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, code: 'empty', message: '请输入模型服务地址。' };
  }

  if (trimmed.includes('\\')) {
    return {
      ok: false,
      code: 'forbidden-url-parts',
      message: '地址中不能包含反斜杠。',
    };
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, code: 'invalid-url', message: '地址格式无效，请检查协议、主机与端口。' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      code: 'unsupported-scheme',
      message: '仅支持 https:// 或经显式确认的 http:// 地址。',
    };
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return {
      ok: false,
      code: 'forbidden-url-parts',
      message: '基础地址请勿附带账号密码、查询参数或锚点。',
    };
  }

  if (!parsed.hostname) {
    return { ok: false, code: 'invalid-url', message: '缺少有效主机名。' };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.protocol}//${parsed.host}${normalizedPath}`;
  const scheme = parsed.protocol === 'https:' ? 'https' : 'http';

  if (scheme === 'https') {
    return {
      ok: true,
      endpoint: {
        rawInput,
        baseUrl,
        scheme,
        host: parsed.hostname,
        port: parsed.port,
        transportKind: 'https',
        requiresCleartextApproval: false,
      },
    };
  }

  if (isLoopbackHost(parsed.hostname)) {
    return {
      ok: true,
      endpoint: {
        rawInput,
        baseUrl,
        scheme,
        host: parsed.hostname,
        port: parsed.port,
        transportKind: 'http-loopback',
        requiresCleartextApproval: true,
        iosLocalNetworkNote:
          '提示：在手机真机上 127.0.0.1 / localhost 指向手机自身；如需连接电脑反代，请填写电脑的局域网 IP（如 192.168.x.x）。',
      },
    };
  }

  if (isPrivateLanIpv4(parsed.hostname)) {
    return {
      ok: true,
      endpoint: {
        rawInput,
        baseUrl,
        scheme,
        host: parsed.hostname,
        port: parsed.port,
        transportKind: 'http-lan-ipv4',
        requiresCleartextApproval: true,
        iosLocalNetworkNote:
          '将通过局域网明文 HTTP 连接该地址，请确认处于可信 Wi-Fi，并优先使用局域网专用令牌或空令牌。',
      },
    };
  }

  return {
    ok: true,
    endpoint: {
      rawInput,
      baseUrl,
      scheme,
      host: parsed.hostname,
      port: parsed.port,
      transportKind: 'http-custom',
      requiresCleartextApproval: true,
      iosLocalNetworkNote:
        '该地址为非私网明文 HTTP。iOS 真机默认仅通过 ATS 放行局域网明文，公网明文连接可能被系统拦截，建议优先改用 HTTPS。',
    },
  };
}

export function isCleartextApproved(
  endpoint: NormalizedEndpoint,
  approvedBaseUrl: string | null | undefined,
): boolean {
  if (!endpoint.requiresCleartextApproval) return true;
  return Boolean(approvedBaseUrl && approvedBaseUrl === endpoint.baseUrl);
}

export function deriveOpenAIChatUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function deriveOpenAIModelsUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) {
    return clean.replace(/\/chat\/completions$/i, '/models');
  }
  if (/\/models$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/models`;
  return `${clean}/v1/models`;
}
