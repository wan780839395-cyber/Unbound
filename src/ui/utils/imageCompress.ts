/**
 * Client-side Canvas image compressor for saving lean gallery/portrait images into native Directory.Data.
 * Lives outside `src/core/` to keep core domain pure TypeScript.
 * Gracefully returns original bytes if Canvas decoding is unavailable or produces a larger file.
 */

export async function compressImageBytesForGallery(
  bytes: Uint8Array,
  mimeType: string,
  maxDimension = 1280,
  jpegQuality = 0.84,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return { bytes, mimeType };
  }

  // Already very small (< 40 KB) -> keep lossless/original
  if (bytes.byteLength < 40 * 1024) {
    return { bytes, mimeType };
  }

  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mimeType || 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = url;
      });

      const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
      const targetW = Math.max(1, Math.round(img.width * scale));
      const targetH = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { bytes, mimeType };
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const compressedBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', jpegQuality),
      );
      if (!compressedBlob) return { bytes, mimeType };

      const outBytes = new Uint8Array(await compressedBlob.arrayBuffer());
      if (outBytes.byteLength < bytes.byteLength) {
        return { bytes: outBytes, mimeType: 'image/jpeg' };
      }
      return { bytes, mimeType };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return { bytes, mimeType };
  }
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}
