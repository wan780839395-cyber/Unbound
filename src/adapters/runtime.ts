import { Capacitor } from '@capacitor/core';
import { UnboundBridgeStreamAdapter, UnboundBridgeVaultAdapter } from '@adapters/bridge/unboundBridgeAdapter.js';
import { CapacitorFileAdapter } from '@adapters/capacitor/nativeFiles.js';
import { CapacitorSqliteStorageAdapter } from '@adapters/capacitor/sqliteStorage.js';
import { IndexedDbFileAdapter } from '@adapters/web/indexedDbFiles.js';
import { IndexedDbStorageAdapter } from '@adapters/web/indexedDbStorage.js';
import type { AppRuntimePorts } from '@core/ports/index.js';

let cachedRuntime: AppRuntimePorts | null = null;

export async function getRuntimePorts(): Promise<AppRuntimePorts> {
  if (cachedRuntime) return cachedRuntime;

  const isNative = Capacitor.isNativePlatform();
  const storage = isNative
    ? new CapacitorSqliteStorageAdapter()
    : new IndexedDbStorageAdapter();
  const files = isNative ? new CapacitorFileAdapter() : new IndexedDbFileAdapter();
  const http = new UnboundBridgeStreamAdapter();
  const vault = new UnboundBridgeVaultAdapter();

  await Promise.all([storage.init(), files.init()]);

  cachedRuntime = { storage, files, http, vault };
  return cachedRuntime;
}
