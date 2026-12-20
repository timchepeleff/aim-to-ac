import { fx, latin1Decode, num } from "./util";

export interface CurvePoint { rpm: number; nm: number }
export interface DynoRun {
  curve: CurvePoint[];
  /** Engine speed per road speed during the run [rad/m]: overall gear ratio / tyre radius. */
  engineRadPerMetre: number | null;
  notes: string[];
}

/**
 * A plausible naturally-aspirated torque curve through a peak torque and a peak power.
 * Power [W], torque [N·m]. The shape between and beyond the two peaks is assumed, not measured.
 */
export function generateCurve(peakPower: number, peakTorque: number, revLimit: number, powerRPM: number | null = null, torqueRPM: number | null = null): CurvePoint[] {
  // Peak power cannot sit below the speed where peak torque alone would make it.
  const minPowerRPM = (peakPower / Math.max(peakTorque, 1)) * 30 / Math.PI;
  const rpmP = Math.min(revLimit, powerRPM ?? Math.max(0.88 * revLimit, 1.08 * minPowerRPM));
  const tP = peakPower / ((rpmP * Math.PI) / 30);
  const tq = Math.max(peakTorque, tP);
  const rpmT = Math.min(torqueRPM ?? 0.65 * rpmP, rpmP - 500);
  const low = Math.min(1000, rpmT - 500);
  const torque = (r: number) => {
    if (r <= rpmT) { const x = (rpmT - r) / (rpmT - low); return tq * (1 - 0.22 * x * x); }
    if (r <= rpmP) {
      // Cubic from the torque peak (flat) to the power peak, where d(T·w)/dw = 0.
      const h = rpmP - rpmT, s = (r - rpmT) / h, m1 = (-tP / rpmP) * h;
      return Math.min(tq, (2 * s * s * s - 3 * s * s + 1) * tq + (-2 * s * s * s + 3 * s * s) * tP + (s * s * s - s * s) * m1);
    }
    const x = (r - rpmP) / rpmP;
    return tP * (1 - x - x * x);
  };
  const rpms = new Set<number>();
  for (let r = low; r <= revLimit; r += 250) rpms.add(r);
  rpms.add(rpmT); rpms.add(rpmP); rpms.add(revLimit);
  return [...rpms].sort((a, b) => a - b).map((rpm) => ({ rpm, nm: torque(rpm) }));
}

function bin250(pts: { rpm: number; v: number }[]): CurvePoint[] {
  let min = Infinity, max = -Infinity;
  for (const p of pts) { min = Math.min(min, p.rpm); max = Math.max(max, p.rpm); }
  const lo = Math.ceil(min / 250) * 250, hi = Math.floor(max / 250) * 250;
  const out: CurvePoint[] = [];
  for (let r = lo; r <= hi; r += 250) {
    const near = pts.filter((p) => Math.abs(p.rpm - r) <= 125);
    if (near.length > 0) out.push({ rpm: r, nm: near.reduce((a, p) => a + p.v, 0) / near.length });
  }
  return out;
}

/**
 * A dyno run exported as text: a header row naming an RPM column and a torque and/or power column,
 * then numbers. Comma, semicolon, tab or space separated. Returns 250 rpm steps.
 */
export function parseDynoText(text: string): CurvePoint[] {
  const fields = (line: string) => {
    const parts = /[,;\t]/.test(line) ? line.split(/[,;\t]/) : line.split(" ").filter((p) => p !== "");
    return parts.map((p) => p.replace(/^[" \r]+|[" \r]+$/g, ""));
  };
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l !== "");
  let iR = -1, iT = -1, iP = -1, head = -1;
  for (let n = 0; n < lines.length; n++) {
    const f = fields(lines[n]).map((x) => x.toLowerCase());
    const r = f.findIndex((x) => x.includes("rpm") || x.includes("engine speed"));
    if (r < 0) continue;
    const t = f.findIndex((x) => x.includes("torque") || x.startsWith("tq"));
    const p = f.findIndex((x) => x.includes("power") || x.includes("hp") || x.includes("kw"));
    if (t >= 0 || p >= 0) { iR = r; iT = t; iP = p; head = n; break; }
  }
  if (head < 0) throw new Error("Dyno file: no header row with an RPM column and a torque or power column.");
  // Units: from the header cell, or from the row under it.
  const h = fields(lines[head]).map((x) => x.toLowerCase());
  const u = head + 1 < lines.length ? fields(lines[head + 1]).map((x) => x.toLowerCase()) : [];
  const unit = (i: number) => (i < 0 ? "" : h[i] + " " + (i < u.length && num(u[i]) === null ? u[i] : ""));
  const tUnit = unit(iT), pUnit = unit(iP);
  const tScale = ["nm", "n-m", "n·m", "n.m"].some((x) => tUnit.includes(x)) ? 1 : tUnit.includes("kg") ? 9.80665 : 1.355818;
  const pScale = pUnit.includes("kw") ? 1000 : pUnit.includes("ps") ? 735.5 : 745.7;
  let pts: { rpm: number; v: number }[] = [];
  for (const l of lines.slice(head + 1)) {
    const f = fields(l);
    const r = iR < f.length ? num(f[iR]) : null;
    if (r === null || !(r > 0)) continue;
    const t = iT >= 0 && iT < f.length ? num(f[iT]) : null;
    if (t !== null) { pts.push({ rpm: r, v: t * tScale }); continue; }
    const p = iP >= 0 && iP < f.length ? num(f[iP]) : null;
    if (p !== null) pts.push({ rpm: r, v: p * pScale });
  }
  if (!(pts.length >= 5)) throw new Error("Dyno file: fewer than 5 data rows.");
  if (Math.max(...pts.map((p) => p.rpm)) < 30) pts = pts.map((p) => ({ rpm: p.rpm * 1000, v: p.v })); // "RPM x1000"
  if (iT < 0) pts = pts.map((p) => ({ rpm: p.rpm, v: p.v / ((p.rpm * Math.PI) / 30) })); // power only
  const out = bin250(pts);
  if (!(out.length >= 4)) throw new Error("Dyno file: the run covers too small an rpm range.");
  return out;
}

type Field = { n: number; wire: number; value: number; bytes: Uint8Array };
/** Fields of one protocol-buffer message, or null if the bytes are not one. */
function fields(b: Uint8Array): Field[] | null {
  let p = 0;
  const out: Field[] = [];
  const varint = (): number | null => {
    let v = 0, mul = 1, count = 0;
    while (p < b.length && count < 10) {
      const c = b[p++];
      v += (c & 0x7f) * mul; mul *= 128; count++;
      if (c < 0x80) return v;
    }
    return null;
  };
  const empty = new Uint8Array(0);
  while (p < b.length) {
    const key = varint();
    if (key === null || Math.floor(key / 8) <= 0) return null;
    const n = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) { const v = varint(); if (v === null) return null; out.push({ n, wire, value: v, bytes: empty }); }
    else if (wire === 1) { if (p + 8 > b.length) return null; out.push({ n, wire, value: 0, bytes: b.subarray(p, p + 8) }); p += 8; }
    else if (wire === 5) { if (p + 4 > b.length) return null; out.push({ n, wire, value: 0, bytes: b.subarray(p, p + 4) }); p += 4; }
    else if (wire === 2) {
      const len = varint();
      if (len === null || len > b.length - p) return null;
      out.push({ n, wire, value: 0, bytes: b.subarray(p, p + len) }); p += len;
    } else return null;
  }
  return out;
}

/**
 * Dynojet WinPEP 8 run file: a 5-byte header, then protocol-buffer records, one per channel:
 * field 2 = name, field 4 (repeated) = sample {1: value as float, 2: time in ms}. The layout was worked
 * out from real files, not from documentation. Figures are in the units WinPEP shows (lb-ft, hp, ft/s,
 * °F, kPa, %) and uncorrected; they are corrected here to SAE J1349 from the file's own weather.
 */
export function parseWP8(bytes: Uint8Array): DynoRun {
  const top = bytes.length > 5 ? fields(bytes.subarray(5)) : null;
  if (!top) throw new Error("Dyno file: this is a WinPEP 8 file, but its records could not be read.");
  type Ch = { t: number; v: number }[];
  const ch = new Map<string, Ch>();
  const dec = new TextDecoder();
  for (const f of top) {
    if (!(f.wire === 2 && f.n === 1)) continue;
    const m = fields(f.bytes);
    const nameField = m?.find((x) => x.n === 2 && x.wire === 2);
    if (!m || !nameField) continue;
    const samples: Ch = [];
    for (const s of m) {
      if (!(s.n === 4 && s.wire === 2)) continue;
      const sm = fields(s.bytes);
      if (!sm) continue;
      const vf = sm.find((x) => x.n === 1 && x.wire === 5);
      const v = vf ? new DataView(vf.bytes.buffer, vf.bytes.byteOffset, 4).getFloat32(0, true) : 0;
      samples.push({ t: sm.find((x) => x.n === 2 && x.wire === 0)?.value ?? 0, v });
    }
    ch.set(dec.decode(nameField.bytes), samples);
  }
  const rpm = ch.get("Engine RPM"), tq = ch.get("Torque (uncorrected)");
  if (!rpm || !(rpm.length > 10) || !tq || !(tq.length > 10)) throw new Error("Dyno file: this WinPEP 8 file has no Engine RPM / Torque (uncorrected) channels.");
  const at = (c: Ch, t: number) => {
    const i = c.findIndex((x) => x.t >= t);
    if (i < 0) return c[c.length - 1].v;
    if (i === 0 || c[i].t === c[i - 1].t) return c[i].v;
    return c[i - 1].v + ((c[i].v - c[i - 1].v) * (t - c[i - 1].t)) / (c[i].t - c[i - 1].t);
  };
  // The pull: from the lowest rpm before the highest, to the highest. What follows is the coast-down.
  const pts = tq.map((x) => ({ t: x.t, rpm: at(rpm, x.t), tq: x.v }));
  let iMax = 0;
  for (let i = 1; i < pts.length; i++) if (pts[iMax].rpm < pts[i].rpm) iMax = i;
  let iMin = 0;
  for (let i = 1; i <= iMax; i++) if (pts[i].rpm < pts[iMin].rpm) iMin = i;
  const pull = pts.slice(iMin, iMax + 1).filter((p) => p.tq > 0);
  if (!(pull.length >= 10)) throw new Error("Dyno file: no pull found in this WinPEP 8 file.");

  const run: DynoRun = { curve: [], engineRadPerMetre: null, notes: [] };
  // SAE J1349: cf = 1.18 · (99 / dry pressure [kPa]) · sqrt((T [°C] + 273) / 298) − 0.18.
  let cf = 1;
  const tF = ch.get("Temperature 1")?.[0]?.v, pk = ch.get("Pressure")?.[0]?.v, rh = ch.get("Humidity")?.[0]?.v;
  if (tF !== undefined && pk !== undefined && rh !== undefined && tF >= 0 && tF <= 130 && pk >= 80 && pk <= 110) {
    const tC = (tF - 32) / 1.8;
    const vapour = (0.61094 * Math.exp((17.625 * tC) / (tC + 243.04)) * rh) / 100;
    cf = 1.18 * (99 / (pk - vapour)) * Math.sqrt((tC + 273) / 298) - 0.18;
    run.notes.push(`dyno: corrected to SAE J1349 by x${fx(cf, 3)} (${fx(tF, 0)} °F, ${fx(pk, 1)} kPa, ${fx(rh, 0)} % humidity in the file)`);
  } else {
    run.notes.push("dyno: no usable weather in the file; figures are uncorrected");
  }
  run.curve = bin250(pull.map((p) => ({ rpm: p.rpm, v: p.tq }))).map((p) => ({ rpm: p.rpm, nm: p.nm * 1.355818 * cf }));
  if (!(run.curve.length >= 4)) throw new Error("Dyno file: the pull covers too small an rpm range.");
  // Roller surface speed [ft/s] against engine rpm gives the gearing the run was made in.
  const vel = ch.get("Velocity") ?? ch.get("Velocity 1");
  if (vel && vel.length > 10) {
    const ratios: number[] = [];
    for (const p of pull) { const v = at(vel, p.t) * 0.3048; if (v > 5) ratios.push((p.rpm * Math.PI) / 30 / v); }
    ratios.sort((a, b) => a - b);
    if (ratios.length > 0) run.engineRadPerMetre = ratios[Math.floor(ratios.length / 2)];
  }
  const s = peaks(run.curve);
  let lo = Infinity, hi = -Infinity;
  for (const p of pull) { lo = Math.min(lo, p.rpm); hi = Math.max(hi, p.rpm); }
  run.notes.push(`dyno: WinPEP 8 run, pull ${fx(lo, 0)}-${fx(hi, 0)} rpm, ${pull.length} samples; ${fx(s.hp, 0)} hp @ ${fx(s.hpRpm, 0)} rpm, ${fx(s.lbft, 0)} lb-ft @ ${fx(s.lbftRpm, 0)} rpm at the wheels after correction and 250 rpm averaging`);
  return run;
}

export function peaks(curve: CurvePoint[]) {
  let p = curve[0], t = curve[0];
  for (const c of curve) { if (p.rpm * p.nm < c.rpm * c.nm) p = c; if (t.nm < c.nm) t = c; }
  return { hp: (p.rpm * p.nm * Math.PI) / 30 / 745.7, hpRpm: p.rpm, lbft: t.nm / 1.355818, lbftRpm: t.rpm, nm: t.nm };
}

/** Reads a dyno run: a Dynojet WinPEP 8 run file (.wp8) or a text export. */
export function readDyno(bytes: Uint8Array): DynoRun {
  if (bytes.length >= 4 && bytes[0] === 0xfe && bytes[1] === 0xce && bytes[2] === 0xfa && bytes[3] === 0xce) return parseWP8(bytes);
  if (bytes.subarray(0, 2000).includes(0)) throw new Error("Dyno file: binary file in a format this tool does not read. Use a WinPEP 8 run file (.wp8) or a text/CSV export with RPM, power and torque.");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = latin1Decode(bytes); }
  return { curve: parseDynoText(text), engineRadPerMetre: null, notes: ["dyno: text export, figures taken as given (no atmospheric correction applied here)"] };
}
