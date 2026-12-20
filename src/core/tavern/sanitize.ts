/**
 * Strips sensitive connection/credential fields from imported third-party JSON
 * while preserving all unknown creative, prompt, sampling, and extension fields verbatim.
 */

const CONNECTION_KEYS = new Set([
  'apikey',
  'apitoken',
  'accesskey',
  'secretkey',
  'keysecret',
  'clientsecret',
  'password',
  'proxypassword',
  'reverseproxy',
  'proxyurl',
  'token',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'secret',
  'authorization',
  'auth',
  'credentials',
  'cookie',
  'cookies',
  'headers',
  'customincludeheaders',
  'requestheaders',
  'customurl',
  'apiurl',
  'endpoint',
  'baseurl',
  'bearer',
  'apibase',
  'apibaseurl',
  'apihost',
  'serverurl',
  'serviceurl',
  'proxyhost',
  'openaiapikey',
  'authheader',
  'requestheader',
  'privatekey',
  'apikeys',
  'secretaccesskey',
  'openaiurl',
  'requesturl',
  'apiaddress',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z]/g, '');
}

function isSensitiveConnectionKey(key: string): boolean {
  const norm = normalizeKey(key);
  if (CONNECTION_KEYS.has(norm)) return true;
  return (
    norm.endsWith('apikey') ||
    norm.endsWith('password') ||
    norm.endsWith('secretkey') ||
    norm.endsWith('apitoken') ||
    norm.endsWith('accesstoken')
  );
}

export interface SanitizeResult<T> {
  value: T;
  strippedKeys: string[];
}

export function stripConnectionCredentials<T>(input: T): SanitizeResult<T> {
  const strippedKeys: string[] = [];

  function walk(node: unknown, pathPrefix: string): unknown {
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${pathPrefix}[${idx}]`));
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
        const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
        if (isSensitiveConnectionKey(key)) {
          strippedKeys.push(fullPath);
          continue;
        }
        out[key] = walk(val, fullPath);
      }
      return out;
    }
    return node;
  }

  return {
    value: walk(input, '') as T,
    strippedKeys,
  };
}
