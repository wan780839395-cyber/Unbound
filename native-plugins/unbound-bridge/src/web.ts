import { WebPlugin } from '@capacitor/core';
import type {
  NativeStreamRequest,
  NativeVaultInfo,
  UnboundBridgePlugin,
} from './definitions.js';

const DEV_VAULT_PREFIX = '__unbound_dev_vault__:';

/**
 * Web fallback used in local browser development.
 * Routes cross-origin streams through Vite's same-origin `/__dev_proxy` middleware
 * so SSE streaming works identically without browser CORS blocks.
 */
export class UnboundBridgeWeb extends WebPlugin implements UnboundBridgePlugin {
  private readonly controllers = new Map<string, AbortController>();

  async startStream(options: NativeStreamRequest): Promise<{ streamId: string }> {
    const { streamId, url, method = 'GET', headers = {}, body } = options;
    const controller = new AbortController();
    this.controllers.set(streamId, controller);

    const isSameOrigin =
      typeof window !== 'undefined' &&
      (url.startsWith('/') || url.startsWith(window.location.origin));

    const fetchUrl = isSameOrigin
      ? url
      : `/__dev_proxy?target=${encodeURIComponent(url)}`;

    void (async () => {
      try {
        const response = await fetch(fetchUrl, {
          method,
          headers,
          body,
          signal: controller.signal,
        });

        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          responseHeaders[key.toLowerCase()] = value;
        });

        this.notifyListeners('streamOpen', {
          streamId,
          status: response.status,
          headers: responseHeaders,
        });

        if (!response.body) {
          const text = await response.text();
          if (text) {
            this.notifyListeners('streamChunk', { streamId, chunk: text });
          }
          this.notifyListeners('streamDone', { streamId });
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const chunk = decoder.decode(value, { stream: true });
            if (chunk) {
              this.notifyListeners('streamChunk', { streamId, chunk });
            }
          }
        }

        const tail = decoder.decode();
        if (tail) {
          this.notifyListeners('streamChunk', { streamId, chunk: tail });
        }

        this.notifyListeners('streamDone', { streamId });
      } catch (err) {
        if (controller.signal.aborted) {
          this.notifyListeners('streamDone', { streamId });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          this.notifyListeners('streamError', { streamId, message });
        }
      } finally {
        this.controllers.delete(streamId);
      }
    })();

    return { streamId };
  }

  async abortStream(options: { streamId: string }): Promise<void> {
    const controller = this.controllers.get(options.streamId);
    if (controller) {
      controller.abort();
      this.controllers.delete(options.streamId);
    }
  }

  async vaultInfo(): Promise<NativeVaultInfo> {
    return {
      backend: 'web-dev-isolated',
      hardwareBacked: false,
    };
  }

  async vaultSet(options: { key: string; value: string }): Promise<void> {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(`${DEV_VAULT_PREFIX}${options.key}`, options.value);
    }
  }

  async vaultGet(options: { key: string }): Promise<{ value: string | null }> {
    if (typeof sessionStorage === 'undefined') return { value: null };
    return { value: sessionStorage.getItem(`${DEV_VAULT_PREFIX}${options.key}`) };
  }

  async vaultDelete(options: { key: string }): Promise<void> {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(`${DEV_VAULT_PREFIX}${options.key}`);
    }
  }

  async vaultListKeys(): Promise<{ keys: string[] }> {
    if (typeof sessionStorage === 'undefined') return { keys: [] };
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const fullKey = sessionStorage.key(i);
      if (fullKey && fullKey.startsWith(DEV_VAULT_PREFIX)) {
        keys.push(fullKey.slice(DEV_VAULT_PREFIX.length));
      }
    }
    return { keys: keys.sort() };
  }
}
