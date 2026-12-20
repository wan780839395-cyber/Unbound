import { Capacitor } from '@capacitor/core';
import type {
  SecretVaultInfo,
  SecretVaultPort,
  StreamHttpCallbacks,
  StreamHttpHandle,
  StreamHttpPort,
  StreamHttpRequest,
} from '@core/ports/index.js';
import { UnboundBridge } from 'unbound-bridge';

interface PendingStream {
  callbacks: StreamHttpCallbacks;
  resolveDone: () => void;
  settled: boolean;
}

let streamSeq = 0;

export class UnboundBridgeStreamAdapter implements StreamHttpPort {
  readonly backendKind = Capacitor.isNativePlatform()
    ? ('capacitor-unbound-bridge' as const)
    : ('web-dev-proxy' as const);

  private readonly pending = new Map<string, PendingStream>();
  private listenersReady: Promise<void> | null = null;

  private ensureListeners(): Promise<void> {
    if (!this.listenersReady) {
      this.listenersReady = (async () => {
        await UnboundBridge.addListener('streamOpen', (ev) => {
          const entry = this.pending.get(ev.streamId);
          entry?.callbacks.onOpen?.({ status: ev.status, headers: ev.headers ?? {} });
        });
        await UnboundBridge.addListener('streamChunk', (ev) => {
          const entry = this.pending.get(ev.streamId);
          entry?.callbacks.onChunk(ev.chunk);
        });
        await UnboundBridge.addListener('streamDone', (ev) => {
          const entry = this.pending.get(ev.streamId);
          if (!entry || entry.settled) return;
          entry.settled = true;
          this.pending.delete(ev.streamId);
          entry.callbacks.onDone?.();
          entry.resolveDone();
        });
        await UnboundBridge.addListener('streamError', (ev) => {
          const entry = this.pending.get(ev.streamId);
          if (!entry || entry.settled) return;
          entry.settled = true;
          this.pending.delete(ev.streamId);
          entry.callbacks.onError?.(new Error(ev.message || 'Stream error'));
          entry.resolveDone();
        });
      })();
    }
    return this.listenersReady;
  }

  async startStream(
    request: StreamHttpRequest,
    callbacks: StreamHttpCallbacks,
  ): Promise<StreamHttpHandle> {
    await this.ensureListeners();
    streamSeq += 1;
    const streamId = `ub_stream_${Date.now()}_${streamSeq}`;

    let resolveDone!: () => void;
    const completed = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    this.pending.set(streamId, {
      callbacks,
      resolveDone,
      settled: false,
    });

    try {
      await UnboundBridge.startStream({
        streamId,
        url: request.url,
        method: request.method ?? 'GET',
        headers: request.headers ?? {},
        body: request.body,
        timeoutMs: request.timeoutMs,
      });
    } catch (err) {
      const entry = this.pending.get(streamId);
      if (entry && !entry.settled) {
        entry.settled = true;
        this.pending.delete(streamId);
        const error = err instanceof Error ? err : new Error(String(err));
        entry.callbacks.onError?.(error);
        entry.resolveDone();
      }
    }

    return {
      streamId,
      completed,
      abort: async () => {
        await UnboundBridge.abortStream({ streamId });
      },
    };
  }
}

export class UnboundBridgeVaultAdapter implements SecretVaultPort {
  async getInfo(): Promise<SecretVaultInfo> {
    const info = await UnboundBridge.vaultInfo();
    return {
      backendKind: info.backend,
      hardwareBacked: info.hardwareBacked,
      warning: info.hardwareBacked
        ? undefined
        : '当前为浏览器本地开发模式：密钥仅存在当前会话隔离区，真机安装后将自动切换为 iOS Keychain / Android KeyStore。',
    };
  }

  async setSecret(key: string, value: string): Promise<void> {
    await UnboundBridge.vaultSet({ key, value });
  }

  async getSecret(key: string): Promise<string | null> {
    const res = await UnboundBridge.vaultGet({ key });
    return res.value ?? null;
  }

  async deleteSecret(key: string): Promise<void> {
    await UnboundBridge.vaultDelete({ key });
  }

  async listKeys(): Promise<string[]> {
    const res = await UnboundBridge.vaultListKeys();
    return res.keys ?? [];
  }
}
