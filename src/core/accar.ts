import { Ini } from "./ini";
import { gravity, latin1Decode, num } from "./util";

export interface Tyre { dy: number; dx: number; fz0: number; lsY: number; lsX: number; radius: number }
interface Wing { name: string; area: number; z: number; height: number; cl: number; cd: number }
/** Reads one file of the car's data folder, or null. */
export type DataReader = (name: string) => Uint8Array | null;

export function readLut(bytes: Uint8Array | null): [number, number][] {
  if (!bytes) return [];
  const out: [number, number][] = [];
  for (const l of latin1Decode(bytes).split(/\r\n|\n|\r/)) {
    if (l === "") continue;
    const code = l.split(";").find((p) => p !== "");
    if (code === undefined) continue;
    const f = code.split("|").filter((p) => p !== "").map((p) => num(p.trim()));
    if (f.length === 2 && f[0] !== null && f[1] !== null) out.push([f[0], f[1]]);
  }
  return out;
}
function lutAt(l: [number, number][], x: number, empty: number): number {
  if (l.length === 0) return empty;
  const a = l[0], b = l[l.length - 1];
  if (x <= a[0]) return a[1];
  if (x >= b[0]) return b[1];
  const i = l.findIndex((p) => p[0] >= x);
  return l[i - 1][1] + ((l[i][1] - l[i - 1][1]) * (x - l[i - 1][0])) / (l[i][0] - l[i - 1][0]);
}

/**
 * The parts of an Assetto Corsa car's data that decide how hard it can corner and brake, read from its
 * files, and a steady-state estimate of both. An estimate: camber, tyre temperature and pressure,
 * slip-speed sensitivity, suspension geometry and the surface's grip level are not in it.
 */
export class ACCarModel {
  mass = 1300; wheelbase = 2.7; frontWeight = 0.5; cgHeight = 0.45;
  trackF = 1.5; trackR = 1.5; frontRollShare = 0.55;
  front: Tyre; rear: Tyre;
  frontSection = "FRONT"; rearSection = "REAR";
  private wings: Wing[] = [];
  gears: number[] = []; finalDrive = 3.5; limiter = 7000; coastTorque = 0; coastRPM = 7000;
  static readonly rho = 1.2;

  constructor(read: DataReader) {
    const ini = (n: string) => { const b = read(n); return new Ini(b ? latin1Decode(b) : ""); };
    const car = ini("car.ini"), sus = ini("suspensions.ini"), ty = ini("tyres.ini"), aero = ini("aero.ini"), dt = ini("drivetrain.ini"), eng = ini("engine.ini");
    this.mass = (car.number("BASIC", "TOTALMASS") ?? 1300) + (car.number("FUEL", "FUEL") ?? 0) * 0.74;
    this.wheelbase = sus.number("BASIC", "WHEELBASE") ?? 2.7;
    this.frontWeight = sus.number("BASIC", "CG_LOCATION") ?? 0.5;
    this.trackF = sus.number("FRONT", "TRACK") ?? 1.5; this.trackR = sus.number("REAR", "TRACK") ?? 1.5;
    const idx = Math.trunc(ty.number("COMPOUND_DEFAULT", "INDEX") ?? 0);
    this.frontSection = idx === 0 ? "FRONT" : `FRONT_${idx}`; this.rearSection = idx === 0 ? "REAR" : `REAR_${idx}`;
    const tyre = (s: string): Tyre => ({
      dy: ty.number(s, "DY_REF") ?? ty.number(s, "DY0") ?? 1.3, dx: ty.number(s, "DX_REF") ?? ty.number(s, "DX0") ?? 1.3, fz0: ty.number(s, "FZ0") ?? 3500,
      lsY: ty.number(s, "LS_EXPY") ?? 0.8, lsX: ty.number(s, "LS_EXPX") ?? 0.9, radius: ty.number(s, "RADIUS") ?? 0.3,
    });
    this.front = tyre(this.frontSection); this.rear = tyre(this.rearSection);
    // BASEY = wheel centre relative to the CG, so CG height = radius − BASEY on each axle.
    this.cgHeight = this.frontWeight * (this.front.radius - (sus.number("FRONT", "BASEY") ?? -0.15)) + (1 - this.frontWeight) * (this.rear.radius - (sus.number("REAR", "BASEY") ?? -0.15));
    // Roll stiffness per axle: springs act at ± half the track, the bar on the difference in travel.
    const roll = (s: string, t: number) => ((sus.number(s, "SPRING_RATE") ?? 30000) / 2 + (sus.number("ARB", s) ?? 0)) * t * t;
    const rf = roll("FRONT", this.trackF), rr = roll("REAR", this.trackR);
    this.frontRollShare = rf / Math.max(rf + rr, 1);
    // Aero elements at their static angle and height.
    const sections = aero.sections;
    for (let i = 0; sections.includes(`WING_${i}`); i++) {
      const s = `WING_${i}`;
      const pos = (aero.get(s, "POSITION") ?? "0,0,0").split(",").filter((p) => p !== "").map((p) => num(p.trim())).filter((p): p is number => p !== null);
      if (pos.length !== 3) continue;
      const h = this.cgHeight + pos[1], angle = aero.number(s, "ANGLE") ?? 0;
      const coef = (lutKey: string, ghKey: string, gainKey: string) => {
        const l = aero.get(s, lutKey) ?? "", gh = aero.get(s, ghKey) ?? "";
        return lutAt(l === "" ? [] : readLut(read(l)), angle, 0) * lutAt(gh === "" ? [] : readLut(read(gh)), h, 1) * (aero.number(s, gainKey) ?? 1);
      };
      this.wings.push({
        name: aero.get(s, "NAME") ?? "", area: (aero.number(s, "CHORD") ?? 0) * (aero.number(s, "SPAN") ?? 0), z: pos[2], height: h,
        cl: coef("LUT_AOA_CL", "LUT_GH_CL", "CL_GAIN"), cd: coef("LUT_AOA_CD", "LUT_GH_CD", "CD_GAIN"),
      });
    }
    for (let g = 1; ; g++) { const r = dt.number("GEARS", `GEAR_${g}`); if (r === null) break; this.gears.push(r); }
    this.finalDrive = dt.number("GEARS", "FINAL") ?? 3.5;
    this.limiter = eng.number("ENGINE_DATA", "LIMITER") ?? 7000;
    this.coastTorque = eng.number("COAST_REF", "TORQUE") ?? 0; this.coastRPM = eng.number("COAST_REF", "RPM") ?? this.limiter;
  }

  /**
   * Tie-rod length change [m] per radian of toe-out for one axle, from its hardpoints, or null.
   * TOE_OUT in suspensions.ini is taken as a length added to the tie rod; whether a longer rod gives
   * toe-out or toe-in depends on which side of the steering axis the rod attaches.
   */
  static toeRodPerRadian(sus: Ini, axle: string): number | null {
    const point = (key: string) => {
      const p = sus.get(axle, key)?.split(",").filter((x) => x !== "").map((x) => num(x.trim())).filter((x): x is number => x !== null);
      return p && p.length === 3 ? p : null;
    };
    const tyre = point("WBTYRE_STEER"), car = point("WBCAR_STEER"), low = point("WBTYRE_BOTTOM") ?? point("STRUT_TYRE"), high = point("WBTYRE_TOP") ?? point("STRUT_CAR");
    if (!tyre || !car || !low || !high || !(Math.abs(high[1] - low[1]) > 0.01)) return null;
    const t = (tyre[1] - low[1]) / (high[1] - low[1]);
    const armX = tyre[0] - (low[0] + t * (high[0] - low[0])), armZ = tyre[2] - (low[2] + t * (high[2] - low[2]));
    const d = [tyre[0] - car[0], tyre[1] - car[1], tyre[2] - car[2]], len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    if (!(len > 0.01)) return null;
    const k = (armX * d[2]) / len - (armZ * d[0]) / len;
    return Math.abs(k) > 0.01 ? k : null;
  }

  /** Drag area of the body element alone [m²] (the one named BODY, else the first). */
  get bodyCdA(): number {
    const w = this.wings.find((x) => x.name.toUpperCase() === "BODY") ?? this.wings[0];
    return w ? w.area * w.cd : 0;
  }
  /** Replaces the aero with flat elements: drag at the CG, downforce on each axle line. */
  setAero(clA: number, frontShare: number, cdA: number): void {
    this.wings = [
      { name: "BODY", area: 1, z: 0, height: this.cgHeight, cl: 0, cd: cdA },
      { name: "FRONT", area: 1, z: this.wheelbase * (1 - this.frontWeight), height: 0, cl: clA * frontShare, cd: 0 },
      { name: "REAR", area: 1, z: -this.wheelbase * this.frontWeight, height: 0, cl: clA * (1 - frontShare), cd: 0 },
    ];
  }
  /** Downforce and drag areas [m²] and the front axle's share of the downforce, at static ride height. */
  get aero(): { clA: number; cdA: number; frontShare: number } {
    let cl = 0, cd = 0, moment = 0;
    for (const w of this.wings) cl += w.area * w.cl;
    for (const w of this.wings) cd += w.area * w.cd;
    for (const w of this.wings) moment += (w.area * w.cl * (w.z + this.wheelbase * this.frontWeight)) / this.wheelbase;
    return { clA: cl, cdA: cd, frontShare: cl !== 0 ? moment / cl : 0.5 };
  }
  /** Peak friction force of one tyre at load fz: reference friction × load, falling off with the load exponent. */
  private static grip(mu: number, fz0: number, e: number, fz: number): number { return fz <= 0 ? 0 : mu * fz * Math.pow(fz / fz0, e - 1); }

  /** Largest steady cornering [g, per g of static tyre load] at `speed`: the first axle to run out. */
  maxLateralG(speed: number): number {
    const w = this.mass * gravity, a = this.aero, down = 0.5 * ACCarModel.rho * a.clA * speed * speed;
    const ok = (ay: number) => {
      const transfer = this.mass * ay * this.cgHeight;
      const axle = (t: Tyre, share: number, aeroShare: number, rollShare: number, track: number) => {
        const load = w * share + down * aeroShare, d = Math.min((transfer * rollShare) / track, load / 2);
        return ACCarModel.grip(t.dy, t.fz0, t.lsY, load / 2 + d) + ACCarModel.grip(t.dy, t.fz0, t.lsY, load / 2 - d) >= this.mass * ay * share;
      };
      return axle(this.front, this.frontWeight, a.frontShare, this.frontRollShare, this.trackF) && axle(this.rear, 1 - this.frontWeight, 1 - a.frontShare, 1 - this.frontRollShare, this.trackR);
    };
    let lo = 0, hi = 5 * gravity;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
    return lo / gravity;
  }
  /** Largest deceleration [g] the tyres can give at `speed` with ideal brake balance (drag not counted). */
  maxBrakingG(speed: number): number {
    const w = this.mass * gravity, a = this.aero, down = 0.5 * ACCarModel.rho * a.clA * speed * speed;
    const ok = (d: number) => {
      const shift = (this.mass * d * this.cgHeight) / this.wheelbase;
      const f = Math.max(0, w * this.frontWeight + down * a.frontShare + shift) / 2, r = Math.max(0, w * (1 - this.frontWeight) + down * (1 - a.frontShare) - shift) / 2;
      return 2 * ACCarModel.grip(this.front.dx, this.front.fz0, this.front.lsX, f) + 2 * ACCarModel.grip(this.rear.dx, this.rear.fz0, this.rear.lsX, r) >= this.mass * d;
    };
    let lo = 0, hi = 5 * gravity;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
    return lo / gravity;
  }
  /**
   * Deceleration [g] other than from the brakes at `speed`: drag, rolling resistance (taken as 1.2 %) and
   * engine braking in the lowest gear that keeps the engine under 80 % of its limiter.
   */
  coastingG(speed: number): number {
    let engine = 0;
    const ratio = this.gears.find((g) => (speed / this.rear.radius) * g * this.finalDrive * 30 / Math.PI <= 0.8 * this.limiter);
    if (ratio !== undefined) {
      const rpm = (speed / this.rear.radius) * ratio * this.finalDrive * 30 / Math.PI;
      engine = (((this.coastTorque * rpm) / Math.max(this.coastRPM, 1)) * ratio * this.finalDrive) / this.rear.radius;
    }
    return (0.5 * ACCarModel.rho * this.aero.cdA * speed * speed + 0.012 * this.mass * gravity + engine) / (this.mass * gravity);
  }
}
