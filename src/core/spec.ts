import { CurvePoint, DynoRun, generateCurve } from "./torque";
import { fx, gravity } from "./util";

/** What the owner knows about the real car, in workshop units. */
export interface Axle {
  trackIn: number; springLbIn: number; motionRatio: number;
  /** Anti-roll bar rate at the wheel [lb/in]; null = unknown. */
  arbLbIn: number | null;
  camberDeg: number;
  /** Total toe [deg], positive = toe-in. */
  toeInDeg: number;
}
export interface CarSpec {
  name: string;
  /** As raced: driver and fuel on board. */
  weightLb: number;
  cgHeightIn: number;
  rollGradientDegPerG: number | null;
  engine: { peakHP: number; peakTorqueLbFt: number; peakHPRpm: number | null; peakTorqueRpm: number | null; revLimit: number; atWheels: boolean; drivelineLossPct: number };
  drivetrain: { gears: number[]; finalDrive: number };
  tyres: { model: string; widthMm: number; aspect: number; rimIn: number; rollingRadiusM: number | null };
  front: Axle; rear: Axle;
  aero: { clA: number | null; rearWingClA: number | null; rearWingCdA: number | null; frontPct: number };
}

export function defaultSpec(): CarSpec {
  return {
    name: "My car", weightLb: 2900, cgHeightIn: 19.5, rollGradientDegPerG: null,
    engine: { peakHP: 229, peakTorqueLbFt: 220, peakHPRpm: null, peakTorqueRpm: null, revLimit: 7000, atWheels: true, drivelineLossPct: 15 },
    drivetrain: { gears: [4.2, 2.49, 1.66, 1.24, 1.0], finalDrive: 3.23 },
    tyres: { model: "Logged tyre", widthMm: 245, aspect: 40, rimIn: 17, rollingRadiusM: null },
    front: { trackIn: 56.5, springLbIn: 600, motionRatio: 0.95, arbLbIn: null, camberDeg: -3.5, toeInDeg: -0.1 },
    rear: { trackIn: 56.0, springLbIn: 700, motionRatio: 0.66, arbLbIn: null, camberDeg: -2.2, toeInDeg: 0.2 },
    aero: { clA: null, rearWingClA: null, rearWingCdA: null, frontPct: 40 },
  };
}

export const massKg = (s: CarSpec) => s.weightLb * 0.45359237;
/** Loaded radius [m] from the tyre size: 97 % of the unloaded one. */
export const sizeRadius = (s: CarSpec) => 0.97 * (s.tyres.rimIn * 0.0127 + (s.tyres.widthMm * s.tyres.aspect) / 100_000);
export const tyreRadius = (s: CarSpec) => s.tyres.rollingRadiusM ?? sizeRadius(s);
const wheelRate = (a: Axle) => a.springLbIn * 175.1268 * a.motionRatio * a.motionRatio;

/**
 * Body roll [rad per g], used to take the body's lean out of the logger's lateral accelerometer.
 * Without bar rates the bars are taken to add 40 % to the springs' roll stiffness; roll centres are
 * taken at 15 % of the CG height; tyres add 0.4°/g.
 */
export function rollGradient(s: CarSpec): number {
  if (s.rollGradientDegPerG !== null) return (s.rollGradientDegPerG * Math.PI) / 180;
  const k = (a: Axle) => ((a.arbLbIn !== null ? wheelRate(a) + a.arbLbIn * 175.1268 : 1.4 * wheelRate(a)) * Math.pow(a.trackIn * 0.0254, 2)) / 2;
  const moment = massKg(s) * gravity * 0.85 * s.cgHeightIn * 0.0254;
  return moment / Math.max(k(s.front) + k(s.rear) - moment, moment) + (0.4 * Math.PI) / 180;
}

/** Total downforce area [m²] as specified: `aero.clA`, or from the rear wing and the balance. */
export function specifiedClA(s: CarSpec): number | null {
  return s.aero.clA ?? (s.aero.rearWingClA !== null ? s.aero.rearWingClA / Math.max(0.05, 1 - s.aero.frontPct / 100) : null);
}

/** Torque at the wheels referred to engine speed, ascending, up to the rev limit. */
export function torqueCurve(s: CarSpec, dyno: DynoRun | null): CurvePoint[] {
  const scale = s.engine.atWheels ? 1 : 1 - s.engine.drivelineLossPct / 100;
  if (dyno) return dyno.curve.filter((p) => p.rpm <= s.engine.revLimit).map((p) => ({ rpm: p.rpm, nm: p.nm * scale }));
  return generateCurve(s.engine.peakHP * 745.7 * scale, s.engine.peakTorqueLbFt * 1.355818 * scale, s.engine.revLimit, s.engine.peakHPRpm, s.engine.peakTorqueRpm);
}

/**
 * What the dyno file says besides the curve. Sets the rolling radius from the run's roller speed / rpm
 * when exactly one of the spec's gears gives a believable tyre (0.26–0.37 m) and none is set.
 */
export function applyDyno(s: CarSpec, run: DynoRun): string[] {
  const notes = run.notes.slice();
  const n = run.engineRadPerMetre;
  if (n !== null) {
    const fits = s.drivetrain.gears.map((g, i) => ({ gear: i + 1, r: (g * s.drivetrain.finalDrive) / n })).filter((f) => f.r >= 0.26 && f.r <= 0.37);
    if (fits.length === 1 && s.tyres.rollingRadiusM === null) {
      s.tyres.rollingRadiusM = fits[0].r;
      notes.push(`dyno: run made in gear ${fits[0].gear} (${fx(s.drivetrain.gears[fits[0].gear - 1], 2)} x ${fx(s.drivetrain.finalDrive, 2)}); rolling radius of the driven tyres ${fx(fits[0].r, 3)} m from roller speed / rpm`);
    } else if (fits.length !== 1) {
      notes.push(`dyno: engine turns ${fx(n, 2)} rad per metre in the run; that matches ${fits.length} of the spec's gears with a believable tyre, so the rolling radius was not taken from it`);
    }
  }
  return notes;
}
