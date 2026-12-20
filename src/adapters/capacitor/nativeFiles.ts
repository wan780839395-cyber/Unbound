import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { FileEntryMeta, FilePort } from '@core/ports/index.js';

const ROOT_DIR = 'unbound';

function normalizePath(raw: string): string {
  const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Invalid relative path: ${raw}`);
  }
  return `${ROOT_DIR}/${clean}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class CapacitorFileAdapter implements FilePort {
  readonly backendKind = 'capacitor-filesystem' as const;

  async init(): Promise<void> {
    await Filesystem.mkdir({
      path: ROOT_DIR,
      directory: Directory.Data,
      recursive: true,
    }).catch(() => undefined);
  }

  async writeBytes(path: string, data: Uint8Array, mimeType?: string): Promise<FileEntryMeta> {
    const fullPath = normalizePath(path);
    await Filesystem.writeFile({
      path: fullPath,
      data: bytesToBase64(data),
      directory: Directory.Data,
      recursive: true,
    });
    return {
      path: path.replace(/\\/g, '/').replace(/^\/+/, ''),
      size: data.byteLength,
      updatedAt: Date.now(),
      mimeType,
    };
  }

  async readBytes(path: string): Promise<Uint8Array | null> {
    const fullPath = normalizePath(path);
    try {
      const result = await Filesystem.readFile({
        path: fullPath,
        directory: Directory.Data,
      });
      if (typeof result.data === 'string') {
        return base64ToBytes(result.data);
      }
      const buffer = await result.data.arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      return null;
    }
  }

  async writeText(path: string, text: string, mimeType = 'text/plain; charset=utf-8'): Promise<FileEntryMeta> {
    const fullPath = normalizePath(path);
    await Filesystem.writeFile({
      path: fullPath,
      data: text,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return {
      path: path.replace(/\\/g, '/').replace(/^\/+/, ''),
      size: new TextEncoder().encode(text).byteLength,
      updatedAt: Date.now(),
      mimeType,
    };
  }

  async readText(path: string): Promise<string | null> {
    const fullPath = normalizePath(path);
    try {
      const result = await Filesystem.readFile({
        path: fullPath,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      if (typeof result.data === 'string') return result.data;
      return await result.data.text();
    } catch {
      return null;
    }
  }

  async exists(path: string): Promise<boolean> {
    const fullPath = normalizePath(path);
    try {
      await Filesystem.stat({ path: fullPath, directory: Directory.Data });
      return true;
    } catch {
      return false;
    }
  }

  async remove(path: string): Promise<void> {
    const fullPath = normalizePath(path);
    await Filesystem.deleteFile({ path: fullPath, directory: Directory.Data }).catch(() => undefined);
  }

  async list(prefix = ''): Promise<FileEntryMeta[]> {
    const cleanPrefix = prefix.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    const targetDir = cleanPrefix ? `${ROOT_DIR}/${cleanPrefix}` : ROOT_DIR;
    try {
      const res = await Filesystem.readdir({ path: targetDir, directory: Directory.Data });
      return res.files
        .filter((f) => f.type === 'file')
        .map((f) => ({
          path: cleanPrefix ? `${cleanPrefix}/${f.name}` : f.name,
          size: f.size,
          updatedAt: f.mtime ?? Date.now(),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    } catch {
      return [];
    }
  }
}
