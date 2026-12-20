import { FileData } from "./retune";

const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
function crcUpdate(crc: number, b: Uint8Array): number {
  for (let i = 0; i < b.length; i++) crc = table[(crc ^ b[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}
async function crcOf(d: FileData, onBytes: (n: number) => void): Promise<number> {
  let crc = 0xffffffff;
  if (d instanceof Uint8Array) { crc = crcUpdate(crc, d); onBytes(d.length); }
  else {
    // Large files (the 3D model) are read in pieces so they never sit in memory whole.
    const step = 8 << 20;
    for (let at = 0; at < d.size; at += step) {
      const part = new Uint8Array(await d.slice(at, at + step).arrayBuffer());
      crc = crcUpdate(crc, part); onBytes(part.length);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A zip archive of `files` under one top folder, stored without compression (the big files in a car
 * are already compressed). The result references the original files rather than copying them.
 */
export async function zipFolder(folder: string, files: Map<string, FileData>, onProgress: (fraction: number) => void = () => {}): Promise<Blob> {
  const enc = new TextEncoder();
  const entries = [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const size = (d: FileData) => (d instanceof Uint8Array ? d.length : d.size);
  const total = entries.reduce((a, e) => a + size(e[1]), 0);
  if (total > 0xf0000000 || entries.length > 0xfff0) throw new Error("This car is too large to pack here (over 4 GB or 65,000 files). Remove unused skins from the base car and try again.");
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts: BlobPart[] = [], central: Uint8Array[] = [];
  let offset = 0, done = 0;
  for (const [path, d] of entries) {
    const name = enc.encode(`${folder}/${path}`), n = size(d);
    const crc = await crcOf(d, (b) => { done += b; onProgress(total ? done / total : 1); });
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, time, true); lv.setUint16(12, date, true); lv.setUint32(14, crc, true); lv.setUint32(18, n, true); lv.setUint32(22, n, true);
    lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true); local.set(name, 30);
    const cen = new Uint8Array(46 + name.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true); cv.setUint16(14, date, true); cv.setUint32(16, crc, true); cv.setUint32(20, n, true); cv.setUint32(24, n, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); cen.set(name, 46);
    parts.push(local, d as BlobPart); central.push(cen);
    offset += local.length + n;
  }
  const cenSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end], { type: "application/zip" });
}
