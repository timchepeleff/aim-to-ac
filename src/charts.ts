import { CurvePoint } from "./core/torque";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
function ticks(lo: number, hi: number, about: number): number[] {
  const raw = (hi - lo) / about, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
const W = 372, H = 250, L = 34, R = 72, T = 30, B = 36;
function frame(x0: number, x1: number, y0: number, y1: number, xt: number[], yt: number[], xLabel: string, yLabel: string, fmtY: (v: number) => string) {
  const x = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R), y = (v: number) => H - B - ((v - y0) / (y1 - y0)) * (H - T - B);
  let s = "";
  for (const t of yt) s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)" stroke-width="1"/><text x="${L - 7}" y="${y(t) + 4}" text-anchor="end">${fmtY(t)}</text>`;
  for (const t of xt) s += `<text x="${x(t)}" y="${H - B + 16}" text-anchor="middle">${t}</text>`;
  s += `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="var(--ink)" stroke-width="1.5"/>`;
  s += `<text x="${W - R}" y="${H - 2}" text-anchor="end">${esc(xLabel)}</text><text x="0" y="12">${esc(yLabel)}</text>`;
  return { x, y, s };
}
const path = (pts: [number, number][]) => pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("");

/** Torque and power against rpm on one scale, the way a dyno sheet shows them. */
export function dynoChart(curve: CurvePoint[]): string {
  const tq = curve.map((p) => [p.rpm, p.nm / 1.355818] as [number, number]), hp = curve.map((p) => [p.rpm, (p.rpm * p.nm * Math.PI) / 30 / 745.7] as [number, number]);
  const top = Math.max(...tq.map((p) => p[1]), ...hp.map((p) => p[1]));
  const yt = ticks(0, top * 1.08, 5), x0 = Math.floor(curve[0].rpm / 1000) * 1000, x1 = Math.ceil(curve[curve.length - 1].rpm / 500) * 500;
  const f = frame(x0, x1, 0, yt[yt.length - 1] + (yt[1] - yt[0]) * 0.4, ticks(x0, x1, 6), yt, "engine rpm", "hp, lb-ft at the wheels", (v) => String(v));
  const end = (p: [number, number][], dy: number, label: string, colour: string) => {
    const l = p[p.length - 1];
    return `<text class="lbl" x="${f.x(l[0]) + 7}" y="${f.y(l[1]) + dy}" style="fill:${colour}">${label}</text>`;
  };
  const gap = f.y(tq[tq.length - 1][1]) - f.y(hp[hp.length - 1][1]);
  const dTq = gap < 15 && gap >= 0 ? 15 - gap + 4 : gap < 0 && gap > -15 ? -(15 + gap) + 4 : 4;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Torque and power at the wheels against engine rpm">${f.s}
<path d="${path(tq.map((p) => [f.x(p[0]), f.y(p[1])]))}" fill="none" stroke="var(--base)" stroke-width="2.5" stroke-linejoin="round"/>
<path d="${path(hp.map((p) => [f.x(p[0]), f.y(p[1])]))}" fill="none" stroke="var(--kerb)" stroke-width="2.5" stroke-linejoin="round"/>
${end(hp, 4, "Power", "var(--kerb)")}${end(tq, dTq, "Torque", "var(--base)")}</svg>`;
}

/** Logged cornering against the finished car's estimate, by speed. */
export function corneringChart(points: { speed: number; logged: number; car: number }[]): string {
  const mph = points.map((p) => p.speed * 2.23694);
  const lo = Math.min(...points.map((p) => Math.min(p.logged, p.car))), hi = Math.max(...points.map((p) => Math.max(p.logged, p.car)));
  const y0 = Math.floor((lo - 0.08) * 10) / 10, y1 = Math.ceil((hi + 0.08) * 10) / 10;
  const x0 = Math.floor((mph[0] - 5) / 10) * 10, x1 = Math.ceil((mph[mph.length - 1] + 5) / 10) * 10;
  const f = frame(x0, x1, y0, y1, ticks(x0, x1, 6), ticks(y0, y1, 5), "mph", "cornering, g", (v) => v.toFixed(1));
  const last = points[points.length - 1], lx = f.x(mph[mph.length - 1]) + 12;
  const apart = Math.abs(f.y(last.car) - f.y(last.logged)) < 15;
  const carY = f.y(last.car) + 4 + (apart ? (last.car >= last.logged ? -8 : 8) : 0), logY = f.y(last.logged) + 4 + (apart ? (last.car >= last.logged ? 8 : -8) : 0);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Logged cornering against this car's estimate, by speed">${f.s}
<path d="${path(points.map((p, i) => [f.x(mph[i]), f.y(p.car)]))}" fill="none" stroke="var(--kerb)" stroke-width="2.5" stroke-linejoin="round"/>
${points.map((p, i) => `<circle cx="${f.x(mph[i])}" cy="${f.y(p.logged)}" r="5" fill="var(--panel)" stroke="var(--ink)" stroke-width="2"><title>${mph[i].toFixed(0)} mph: logged ${p.logged.toFixed(2)} g, this car ${p.car.toFixed(2)} g</title></circle>`).join("")}
<text class="lbl" x="${lx}" y="${carY}" style="fill:var(--kerb)">This car</text><text class="lbl" x="${lx}" y="${logY}" style="fill:var(--ink)">Logged</text></svg>`;
}
export { esc };
