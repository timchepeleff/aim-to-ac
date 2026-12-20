import { gravity, num } from "./util";

/** A Race Studio "AiM CSV File" export. */
export interface Lap { number: number; start: number; end: number; time: number }
export interface Sample {
  distance: number; time: number; speed: number;
  /** Signed path curvature [1/m], positive = left. */
  curvature: number; x: number; y: number; altitude: number;
}

export class AimLog {
  session = ""; vehicle = ""; date = ""; duration = 0;
  beacons: number[] = []; segmentTimes: number[] = [];
  columns: string[] = []; units: string[] = []; rows: number[][] = [];

  /** Every beacon-to-beacon interval. The first and last are normally out and in laps. */
  get laps(): Lap[] {
    const out: Lap[] = [];
    let t = 0;
    const timed = this.segmentTimes.length === this.beacons.length;
    this.beacons.forEach((b, i) => {
      if (!(b > t)) return;
      // A single-lap export starts mid-session: the lap begins one segment time before its beacon.
      const start = timed ? Math.max(t, b - this.segmentTimes[i]) : t;
      out.push({ number: i + 1, start, end: b, time: b - start });
      t = b;
    });
    return out;
  }
  get flyingLaps(): Lap[] {
    const all = this.laps;
    return all.length > 2 ? all.slice(1, all.length - 1) : all;
  }
  /** Fastest lap that is not the first or last interval of the session. */
  get fastestLap(): Lap | null {
    let best: Lap | null = null;
    for (const l of this.flyingLaps) if (!best || l.time < best.time) best = l;
    return best;
  }
  column(name: string): number { return this.columns.indexOf(name); }
  lapRows(lap: Lap): number[][] {
    const ct = this.column("Time");
    return this.rows.filter((r) => r[ct] >= lap.start && r[ct] < lap.end);
  }

  /** The samples of one lap, with distance, signed curvature and local position. */
  samples(lap: Lap): Sample[] {
    const ct = this.column("Time"), cv = this.column("GPS Speed");
    if (ct < 0 || cv < 0) throw new Error("Not a usable AiM CSV export: no Time / GPS Speed channel");
    let toMS: number;
    switch (this.units[cv].toLowerCase()) {
      case "mph": toMS = 0.44704; break;
      case "km/h": case "kph": toMS = 1 / 3.6; break;
      case "m/s": toMS = 1; break;
      default: throw new Error(`Not a usable AiM CSV export: GPS Speed unit '${this.units[cv]}'`);
    }
    const rows = this.lapRows(lap);
    if (!(rows.length > 20)) throw new Error(`Not a usable AiM CSV export: lap ${lap.number} has too few samples`);
    const opt = (n: string) => { const i = this.column(n); return i >= 0 ? i : null; };
    const cLat = opt("GPS Latitude"), cLon = opt("GPS Longitude"), cAlt = opt("GPS Altitude");
    const cGyro = opt("GPS Gyro"), cHead = opt("GPS Heading"), cAcc = opt("GPS LatAcc") ?? opt("GPS Lateral G");
    if (cGyro === null && cHead === null && cAcc === null) throw new Error("Not a usable AiM CSV export: no GPS Gyro, GPS Heading or GPS LatAcc channel");
    const altScale = cAlt !== null && this.units[cAlt].toLowerCase() === "ft" ? 0.3048 : 1;

    const out: Sample[] = [];
    let d = 0;
    const lat0 = cLat !== null ? rows[0][cLat] : 0, lon0 = cLon !== null ? rows[0][cLon] : 0;
    const mLat = 111_132.0, mLon = 111_320.0 * Math.cos((lat0 * Math.PI) / 180);
    rows.forEach((r, i) => {
      const v = r[cv] * toMS;
      if (i > 0) d += 0.5 * (v + rows[i - 1][cv] * toMS) * (r[ct] - rows[i - 1][ct]);
      let k = 0;
      if (v > 3) {
        if (cGyro !== null) k = (r[cGyro] * Math.PI) / 180 / v;
        else if (cHead === null && cAcc !== null) k = (r[cAcc] * gravity) / (v * v);
      }
      out.push({
        distance: d, time: r[ct] - rows[0][ct], speed: v, curvature: k,
        x: cLon !== null ? (r[cLon] - lon0) * mLon : 0, y: cLat !== null ? (r[cLat] - lat0) * mLat : 0,
        altitude: cAlt !== null ? r[cAlt] * altScale : 0,
      });
    });
    if (cGyro === null && cHead !== null) {
      // No yaw-rate channel: differentiate the (unwrapped) heading over distance.
      const half = (x: number) => Math.sign(x) * Math.round(Math.abs(x));
      const wrap = (deg: number) => deg - 360 * half(deg / 360);
      const raw = rows.map((r) => r[cHead]);
      // Resampled exports interpolate across the ±180° wrap, leaving one bogus sample.
      if (raw.length > 2) {
        for (let i = 1; i < raw.length - 1; i++) {
          if (Math.abs(wrap(raw[i] - raw[i - 1])) > 10 && Math.abs(wrap(raw[i + 1] - raw[i - 1])) < 10) raw[i] = raw[i - 1] + wrap(raw[i + 1] - raw[i - 1]) / 2;
        }
      }
      const h = [(raw[0] * Math.PI) / 180];
      for (let i = 1; i < raw.length; i++) h.push(h[i - 1] + (wrap(raw[i] - raw[i - 1]) * Math.PI) / 180);
      for (let i = 0; i < out.length; i++) {
        const a = Math.max(0, i - 1), b = Math.min(out.length - 1, i + 1);
        const dd = out[b].distance - out[a].distance;
        out[i].curvature = out[i].speed > 3 && dd > 0.1 ? (h[b] - h[a]) / dd : 0;
      }
    }
    // Fix the sign so positive = left: the lap's net rotation must agree with the way the position
    // trace goes round (shoelace area > 0 = anticlockwise = net left).
    let area = 0, turn = 0;
    for (let i = 1; i < out.length; i++) {
      area += out[i - 1].x * out[i].y - out[i].x * out[i - 1].y;
      turn += 0.5 * (out[i].curvature + out[i - 1].curvature) * (out[i].distance - out[i - 1].distance);
    }
    const flip = cLat !== null && cLon !== null && area !== 0 ? area > 0 !== turn > 0 : true;
    if (flip) for (const s of out) s.curvature = -s.curvature;
    return out;
  }
}

export function parseAim(text: string): AimLog {
  const log = new AimLog();
  const bad = (why: string) => new Error(`Not a usable AiM CSV export: ${why}`);
  const strip = (s: string) => s.replace(/^[" \r]+|[" \r]+$/g, "");
  const fields = (line: string) => line.split(",").map(strip);
  const lines = text.split(/\r\n|\n|\r/);
  let sawFormat = false, i = 0;
  // Header block: "key","value",... until the channel-name row.
  for (; i < lines.length; i++) {
    const f = fields(lines[i]);
    const key = f[0];
    if (!key) continue;
    if (key === "Time" && f.length > 3) { log.columns = f; i++; break; }
    switch (key) {
      case "Format": sawFormat = f.length > 1 && f[1].toLowerCase().startsWith("aim"); break;
      case "Session": case "Venue": log.session = f.length > 1 ? f[1] : ""; break;
      case "Segment Times":
        log.segmentTimes = f.slice(1).flatMap((t) => {
          const parts = t.split(":").filter((p) => p !== "").map(num).filter((p): p is number => p !== null);
          return parts.length === 0 ? [] : [parts.reduce((a, b) => a * 60 + b, 0)];
        });
        break;
      case "Vehicle": log.vehicle = f.length > 1 ? f[1] : ""; break;
      case "Date": log.date = f.slice(1).join(","); break;
      case "Duration": log.duration = f.length > 1 ? num(f[1]) ?? 0 : 0; break;
      case "Beacon Markers": log.beacons = f.slice(1).map(num).filter((p): p is number => p !== null); break;
    }
  }
  if (!sawFormat) throw bad('missing "Format","AiM CSV File" header');
  if (log.columns.length === 0) throw bad("no channel table");
  const n = log.columns.length;
  // Some exports repeat the name row and add a channel-index row; the unit row is the first other
  // row that starts with a time unit rather than a number.
  for (; i < lines.length; i++) {
    const f = fields(lines[i]);
    if (f.length !== n) continue;
    const first = f[0];
    if (log.units.length === 0) {
      if (!f.every((x, j) => x === log.columns[j]) && first !== "" && num(first) === null) log.units = f;
      continue;
    }
    if (first === "") continue;
    const v = f.map((x) => (x === "" ? 0 : num(x) ?? NaN));
    if (v.every(isFinite)) log.rows.push(v);
  }
  if (log.units.length === 0) throw bad("no unit row");
  if (!(log.rows.length > 20)) throw bad("no data rows");
  if (log.beacons.length === 0) log.beacons = [log.rows[log.rows.length - 1][0]];
  return log;
}
