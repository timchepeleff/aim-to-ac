import { AimLog, Lap, Sample } from "./aim";
import { fx, gravity, percentile, round, smooth } from "./util";

export interface Point { speed: number; acc: number }
export interface LogSource {
  session: string; accelerometer: boolean;
  /** 95th-percentile cornering [g]: accelerometers (road plane, per g of tyre load), split by turn direction, and GPS path. */
  accelG: number; accelLeftG: number; accelRightG: number; gpsG: number; why: string;
}
type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * How the logger sits in the car, found from the data. Over everything above 15 m/s the three readings
 * are regressed on GPS forward and sideways acceleration: the constant term is the reading at rest on
 * the level ("up", its length the reading for 1 g), the forward term gives "forward", "left" completes
 * the set. Banking and body roll go with cornering, so they land in the sideways term, which is unused.
 */
function mount(data: { s: Sample[]; acc: V3[] }[]): { y: V3; z: V3; gain: number } | string {
  const n = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], rhs = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let count = 0;
  for (const { s, acc } of data) {
    const dt = Math.max(0.005, s[s.length - 1].time / (s.length - 1)), w = Math.max(1, round(0.2 / dt));
    if (!(s.length > 2 * w + 2)) continue;
    const v = smooth(s.map((p) => p.speed), w), k = smooth(s.map((p) => p.curvature), w);
    const c = [0, 1, 2].map((j) => smooth(acc.map((a) => a[j]), w));
    for (let i = w; i < s.length - w; i++) {
      if (!(v[i] > 15)) continue;
      const r = [1, (v[i + w] - v[i - w]) / (s[i + w].time - s[i - w].time) / gravity, (v[i] * v[i] * k[i]) / gravity];
      for (let p = 0; p < 3; p++) {
        for (let q = 0; q < 3; q++) n[p][q] += r[p] * r[q];
        for (let q = 0; q < 3; q++) rhs[q][p] += r[p] * c[q][i];
      }
      count++;
    }
  }
  if (!(count >= 300)) return "too few samples above 15 m/s to find how the logger is mounted";
  const det = (m: number[][]) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d0 = det(n);
  if (!(Math.abs(d0) > 1e-9)) return "accelerations in the log are too uniform to find how the logger is mounted";
  const solve = (b: number[]) => [0, 1, 2].map((col) => { const m = n.map((row) => row.slice()); for (let row = 0; row < 3; row++) m[row][col] = b[row]; return det(m) / d0; });
  const sx = solve(rhs[0]), sy = solve(rhs[1]), sz = solve(rhs[2]);
  const up: V3 = [sx[0], sy[0], sz[0]];
  let fwd: V3 = [sx[1], sy[1], sz[1]];
  const gain = Math.sqrt(dot(up, up));
  if (!(gain > 0.8 && gain < 1.2)) return `accelerometers read ${fx(gain, 2)} g at steady speed`;
  const z: V3 = [up[0] / gain, up[1] / gain, up[2] / gain];
  const along = dot(fwd, z);
  fwd = [fwd[0] - along * z[0], fwd[1] - along * z[1], fwd[2] - along * z[2]];
  const len = Math.sqrt(dot(fwd, fwd)), slope = len / gain;
  if (!(slope > 0.75 && slope < 1.25)) return `accelerometers do not track GPS acceleration (${fx(slope, 2)} g per g)`;
  const x: V3 = [fwd[0] / len, fwd[1] / len, fwd[2] / len];
  return { y: [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]], z, gain };
}

/**
 * What a set of logged laps says about the car: the edges of its speed / acceleration envelope.
 * Cornering comes from the logger's accelerometers where they can be calibrated: lateral force in the
 * road plane per unit of load on the tyres, with body roll (`rollGradient`, rad/g) removed. Logs without
 * usable accelerometers fall back to GPS speed² × curvature, which includes banking. Braking and
 * acceleration come from GPS speed, corrected for gradient.
 */
export class LogFit {
  laps: { session: string; lap: number; time: number }[] = [];
  sampleCount = 0;
  /** Upper edge of lateral, braking and forward acceleration [m/s²] by speed [m/s]. */
  lat: Point[] = []; brake: Point[] = []; accel: Point[] = [];
  /** Lateral edge as base + slope · v². */
  latBase = 0; latSlope = 0;
  sources: LogSource[] = [];

  constructor(logs: AimLog[], rollGradient = 0.035, within = 1.04) {
    const V: number[] = [], AX: number[] = [], AY: number[] = [];
    for (const log of logs) {
      const best = log.fastestLap;
      if (!best) continue;
      const all = log.laps, flying = log.flyingLaps;
      const cAcc = ["InlineAcc", "LateralAcc", "VerticalAcc"].map((n) => log.column(n)).filter((i) => i >= 0 && log.units[i].trim().toLowerCase() === "g");
      const readings = (lap: Lap): V3[] => log.lapRows(lap).map((r) => [r[cAcc[0]], r[cAcc[1]], r[cAcc[2]]]);
      let mounting: { y: V3; z: V3; gain: number } | null = null;
      let why = "no InlineAcc / LateralAcc / VerticalAcc channels in g";
      if (cAcc.length === 3) {
        const data: { s: Sample[]; acc: V3[] }[] = [];
        for (const lap of all) {
          let s: Sample[];
          try { s = log.samples(lap); } catch { continue; }
          const acc = readings(lap);
          if (s.length === acc.length) data.push({ s, acc });
        }
        const m = mount(data);
        if (typeof m === "string") why = m; else { mounting = m; why = ""; }
      }
      const accP: number[] = [], accL: number[] = [], accR: number[] = [], gpsP: number[] = [];
      for (const lap of flying) {
        if (!(lap.time <= best.time * within)) continue;
        const s = log.samples(lap);
        const dt = Math.max(0.005, s[s.length - 1].time / (s.length - 1));
        const w = Math.max(1, round(0.2 / dt)), wg = Math.max(1, round(1.0 / dt));
        let road: number[] | null = null;
        if (mounting) {
          const a = readings(lap), mt = mounting;
          if (a.length === s.length) {
            const ay = smooth(a.map((r) => dot(r, mt.y) / mt.gain), w), az = smooth(a.map((r) => dot(r, mt.z) / mt.gain), w);
            // Body lean adds load·lean to the lateral reading and takes lateral·lean off the vertical one.
            road = ay.map((y, i) => {
              const lat = y / (1 + rollGradient * az[i]);
              return (gravity * Math.abs(lat)) / Math.max(0.3, az[i] + rollGradient * lat * lat);
            });
          }
        }
        const v = smooth(s.map((p) => p.speed), w), k = smooth(s.map((p) => p.curvature), w), z = smooth(s.map((p) => p.altitude), wg);
        const hasAlt = log.column("GPS Altitude") >= 0;
        if (!(s.length > 2 * wg + 2)) continue;
        this.laps.push({ session: log.session, lap: lap.number, time: lap.time });
        for (let i = wg; i < s.length - wg; i++) {
          if (!(v[i] > 8)) continue;
          let ax = (v[i + w] - v[i - w]) / (s[i + w].time - s[i - w].time);
          const ds = s[i + wg].distance - s[i - wg].distance;
          if (hasAlt && ds > 1) ax += gravity * Math.max(-0.15, Math.min(0.15, (z[i + wg] - z[i - wg]) / ds));
          const gps = v[i] * v[i] * Math.abs(k[i]);
          V.push(v[i]); AX.push(ax); AY.push(road ? road[i] : gps);
          if (Math.abs(ax) < 1.5) {
            gpsP.push(gps);
            if (road) { accP.push(road[i]); if (gps > 5) (k[i] > 0 ? accL : accR).push(road[i]); }
          }
        }
      }
      if (gpsP.length > 0) {
        const p95 = (x: number[]) => (x.length < 20 ? 0 : percentile(x, 0.95) / gravity);
        this.sources.push({ session: log.session, accelerometer: accP.length > 0, accelG: p95(accP), accelLeftG: p95(accL), accelRightG: p95(accR), gpsG: p95(gpsP), why });
      }
    }
    this.sampleCount = V.length;
    if (!(this.sampleCount > 200)) throw new Error("The logs hold too few usable samples: no flying laps above walking pace were found.");

    // Envelope by 5 m/s speed bin; a bin needs about a second of data.
    for (let s0 = 10; s0 < 90; s0 += 5) {
      const idx: number[] = [];
      for (let i = 0; i < V.length; i++) if (V[i] >= s0 && V[i] < s0 + 5) idx.push(i);
      const mid = s0 + 2.5;
      const cornering = idx.filter((i) => Math.abs(AX[i]) < 1.5).map((i) => AY[i]);
      if (cornering.length >= 20) this.lat.push({ speed: mid, acc: percentile(cornering, 0.95) });
      const braking = idx.filter((i) => AY[i] < 3 && AX[i] < -2).map((i) => -AX[i]);
      if (braking.length >= 10) this.brake.push({ speed: mid, acc: percentile(braking, 0.95) });
      const driving = idx.filter((i) => AY[i] < 2 && AX[i] > 0).map((i) => AX[i]);
      if (driving.length >= 20) this.accel.push({ speed: mid, acc: percentile(driving, 0.9) });
    }

    // Lateral edge = base + slope·v². Bins where the car is not on the limit (flat-out kinks) sit below
    // the line, so refit without the bins more than 6 % under it.
    let use = this.lat;
    for (let pass = 0; pass < 3; pass++) {
      if (!(use.length >= 2)) break;
      const n = use.length;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const p of use) sx += p.speed * p.speed;
      for (const p of use) sy += p.acc;
      for (const p of use) sxx += Math.pow(p.speed, 4);
      for (const p of use) sxy += p.speed * p.speed * p.acc;
      const den = n * sxx - sx * sx;
      this.latSlope = den > 0 ? Math.max(0, (n * sxy - sx * sy) / den) : 0;
      this.latBase = (sy - this.latSlope * sx) / n;
      const keep = use.filter((p) => p.acc >= 0.94 * (this.latBase + this.latSlope * p.speed * p.speed));
      if (keep.length === use.length) break;
      use = keep;
    }
  }

  /** The speed bins that sit on the edge of the cornering envelope, by speed. */
  get lateralEdge(): Point[] {
    return this.lat.filter((p) => p.acc >= 0.94 * (this.latBase + this.latSlope * p.speed * p.speed));
  }
  /** Peak braking, preferring speeds under 45 m/s where downforce matters least. */
  get peakBraking(): Point | null {
    const max = (x: Point[]) => x.reduce<Point | null>((m, p) => (!m || m.acc < p.acc ? p : m), null);
    return max(this.brake.filter((p) => p.speed < 45)) ?? max(this.brake);
  }
}
