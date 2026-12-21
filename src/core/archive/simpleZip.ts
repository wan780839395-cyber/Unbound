/**
 * Pure TypeScript zero-dependency Store-mode ZIP creator and reader.
 * Supports arbitrary UTF-8 filenames and binary/text payloads for `unbound.archive.v1` ZIP bundles.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

export function createStoreZipBytes(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const lh = new Uint8Array(30);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true); // UTF-8 flag
    lhv.setUint16(8, 0, true); // store (uncompressed)
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, data.byteLength, true);
    lhv.setUint32(22, data.byteLength, true);
    lhv.setUint16(26, nameBytes.byteLength, true);
    lhv.setUint16(28, 0, true);
    localParts.push(lh, nameBytes, data);

    const ch = new Uint8Array(46);
    const chv = new DataView(ch.buffer);
    chv.setUint32(0, 0x02014b50, true);
    chv.setUint16(4, 20, true);
    chv.setUint16(6, 20, true);
    chv.setUint16(8, 0x0800, true); // UTF-8 flag
    chv.setUint16(10, 0, true);
    chv.setUint32(16, crc, true);
    chv.setUint32(20, data.byteLength, true);
    chv.setUint32(24, data.byteLength, true);
    chv.setUint16(28, nameBytes.byteLength, true);
    chv.setUint32(42, offset, true);
    centralParts.push(ch, nameBytes);

    offset += lh.byteLength + nameBytes.byteLength + data.byteLength;
  }

  const centralDir = concatBytes(centralParts);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralDir.byteLength, true);
  ev.setUint32(16, offset, true);

  return concatBytes([...localParts, centralDir, eocd]);
}

export function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * Reads entries from a store-mode ZIP archive created by `createStoreZipBytes`.
 */
export function readStoreZipEntries(bytes: Uint8Array): ZipEntry[] {
  if (!isZipMagic(bytes)) {
    throw new Error('不是有效的 ZIP 文件头。');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let offset = 0;

  while (offset + 30 <= bytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart + compSize > bytes.byteLength) {
      throw new Error('ZIP 条目长度越界或已损坏。');
    }
    if (method !== 0) {
      throw new Error(`暂不支持的 ZIP 压缩方法 (${method})，请导入未完开放归档 ZIP 或 JSON。`);
    }
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const data = bytes.slice(dataStart, dataStart + compSize);
    entries.push({ name, data });
    offset = dataStart + compSize;
  }

  return entries;
}
