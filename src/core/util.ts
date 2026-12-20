export const gravity = 9.81;

/** Bytes <-> text one byte per character (ISO 8859-1), so untouched lines round-trip exactly. */
export function latin1Decode(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
export function latin1Encode(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c < 256 ? c : 63; }
  return b;
}
export const utf8Encode = (s: string) => new TextEncoder().encode(s);
/** UTF-8 when valid, else one byte per character. */
export function textDecode(b: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return latin1Decode(b); }
}

/** A number written the way a strict parser accepts it (no stray characters), else null. */
export function num(s: string | undefined | null): number | null {
  if (s == null) return null;
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? parseFloat(s) : null;
}

/** printf-style %.Nf: exact ties go to the even digit, as C does (toFixed sends them up). */
export function fx(x: number, digits: number): string {
  if (!isFinite(x)) return String(x);
  const exact = Math.abs(x).toFixed(Math.min(100, digits + 40));
  const cut = exact.length - (Math.min(100, digits + 40) - digits);
  const rest = exact.slice(cut);
  if (/^50*$/.test(rest)) {
    let kept = exact.slice(0, cut).replace(".", "");
    const last = kept.charCodeAt(kept.length - 1) - 48;
    let n = BigInt(kept);
    if (last % 2 === 1) n += 1n;
    kept = n.toString().padStart(digits + 1, "0");
    const out = digits > 0 ? kept.slice(0, kept.length - digits) + "." + kept.slice(kept.length - digits) : kept;
    return (x < 0 && Number(out) !== 0 ? "-" : "") + out;
  }
  const out = x.toFixed(digits);
  return out;
}
/** %+.Nf */
export const fxs = (x: number, digits: number) => (x >= 0 && !Object.is(x, -0) ? "+" : "") + fx(x, digits);

export function smooth(x: number[], w: number): number[] {
  if (!(w > 0 && x.length > 2 * w)) return x;
  const out = x.slice();
  let sum = 0;
  for (let i = 0; i <= 2 * w; i++) sum += x[i];
  for (let i = w; i < x.length - w; i++) {
    out[i] = sum / (2 * w + 1);
    if (i + w + 1 < x.length) sum += x[i + w + 1] - x[i - w];
  }
  return out;
}
export function percentile(x: number[], p: number): number {
  const s = x.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.trunc(s.length * p))];
}
/** Rounds half away from zero, like Swift's .rounded(). */
export const round = (x: number) => Math.sign(x) * Math.round(Math.abs(x));
