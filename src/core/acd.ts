/**
 * Assetto Corsa's packed car data (data.acd): a list of files, each byte stored as a 32-bit value
 * offset by a key derived from the car's folder name.
 */
export function acdKey(folder: string): Uint8Array {
  const s = Array.from(folder.toLowerCase()).map((c) => c.codePointAt(0)! | 0);
  const n = s.length;
  const k: number[] = [];
  let f = 0;
  for (const c of s) f = (f + c) | 0;
  k.push(f); f = 0;
  for (let i = 0; i < n - 1; i += 2) f = (Math.imul(s[i], f) - s[i + 1]) | 0;
  k.push(f); f = 0;
  for (let i = 1; i < n - 3; i += 3) f = (-27 - s[i - 1] + Math.trunc(Math.imul(s[i], f) / (s[i + 1] + 27))) | 0;
  k.push(f); f = 0x1683;
  for (let i = 1; i < n; i++) f = (f - s[i]) | 0;
  k.push(f); f = 0x42;
  for (let i = 1; i < n - 4; i += 4) f = (Math.imul(s[i - 1] + 15, Math.imul(s[i] + 15, f)) + 22) | 0;
  k.push(f); f = 0x65;
  for (let i = 0; i < n - 2; i += 2) f = (f - s[i]) | 0;
  k.push(f); f = 0xab;
  for (let i = 0; i < n - 2; i += 2) f = f % s[i];
  k.push(f); f = 0xab;
  for (let i = 0; i < n - 1; i++) f = (Math.trunc(f / s[i]) + s[i + 1]) | 0;
  k.push(f);
  return new TextEncoder().encode(k.map((x) => String(x & 0xff)).join("-"));
}

export function acdUnpack(b: Uint8Array, folderName: string): { name: string; data: Uint8Array }[] {
  const k = acdKey(folderName);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const corrupt = () => new Error("data.acd could not be read: it is damaged, or the car's folder was renamed after it was packed.");
  let p = 0;
  const int = () => {
    if (p + 4 > b.length) throw corrupt();
    p += 4;
    return view.getInt32(p - 4, true);
  };
  if (b.length >= 8 && view.getInt32(0, true) === -1111) p = 8;
  const out: { name: string; data: Uint8Array }[] = [];
  while (p < b.length) {
    const ln = int();
    if (!(ln > 0 && ln < 512 && p + ln <= b.length)) throw corrupt();
    const name = new TextDecoder().decode(b.subarray(p, p + ln));
    p += ln;
    const size = int();
    if (!(size >= 0 && p + 4 * size <= b.length) || name.includes("/") || name.includes("\\") || name.includes("..")) throw corrupt();
    const d = new Uint8Array(size);
    for (let i = 0; i < size; i++) d[i] = (b[p + 4 * i] - k[i % k.length]) & 0xff;
    p += 4 * size;
    out.push({ name, data: d });
  }
  return out;
}
