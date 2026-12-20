import { AimLog } from "./aim";
import { LogFit } from "./logfit";
import { CarFolder, retune, RetuneResult } from "./retune";
import { applyDyno, CarSpec, massKg, rollGradient, specifiedClA, torqueCurve, tyreRadius } from "./spec";
import { CurvePoint, DynoRun } from "./torque";
import { fx, gravity } from "./util";

export interface BuildInput {
  spec: CarSpec;
  car: CarFolder;
  newId: string;
  logs: AimLog[];
  dyno: DynoRun | null;
  keepGearing: boolean;
  setAlignment: boolean;
  capBrakesAtLogged: boolean;
  soundFrom: CarFolder | null;
}
export interface BuildResult extends RetuneResult {
  fit: LogFit;
  curve: CurvePoint[];
  /** Plain-text report: what the logs showed, then each change. */
  report: string[];
}

/** The whole job: fit the logs, build the torque curve, re-tune the base car. */
export async function build(input: BuildInput): Promise<BuildResult> {
  const spec = structuredClone(input.spec);
  const curve = torqueCurve(spec, input.dyno);
  if (curve.length < 2) throw new Error("The torque curve is empty: the rev limit is below the dyno run's lowest rpm.");
  const dynoNotes = input.dyno ? applyDyno(spec, input.dyno) : [];
  const fit = new LogFit(input.logs, rollGradient(spec));
  const report = [`${spec.name}: ${fit.laps.length} laps, ${fit.sampleCount} samples; torque curve ${input.dyno ? "from dyno" : "generated from peak figures"}`];
  for (const s of fit.sources) {
    report.push(s.accelerometer
      ? `  ${s.session}  cornering ${fx(s.accelG, 2)} g by accelerometers (left ${fx(s.accelLeftG, 2)}, right ${fx(s.accelRightG, 2)}), ${fx(s.gpsG, 2)} g by GPS path`
      : `  ${s.session}  cornering ${fx(s.gpsG, 2)} g by GPS path only (includes banking): ${s.why}`);
  }
  // Cornering target: the speed bins that sit on the edge of the envelope; their middle value.
  const bySpeed = fit.lateralEdge;
  const edge = bySpeed.map((p, i) => ({ p, i })).sort((a, b) => a.p.acc - b.p.acc || a.i - b.i).map((x) => x.p);
  const brake = fit.peakBraking;
  if (edge.length === 0) throw new Error("The logs show no usable cornering. Use laps driven at the limit, exported with the GPS channels.");
  if (!brake) throw new Error("The logs show no hard braking, so the brakes cannot be checked against them. Use full laps driven at speed.");
  const lat = edge[Math.floor(edge.length / 2)];
  report.push("  cornering edge (mph:g)" + bySpeed.map((p) => `  ${fx(p.speed * 2.23694, 0)}:${fx(p.acc / gravity, 2)}`).join(""));
  report.push("  braking (mph:g)" + fit.brake.map((p) => `  ${fx(p.speed * 2.23694, 0)}:${fx(p.acc / gravity, 2)}`).join(""));
  const clA = specifiedClA(spec);
  const res = await retune({
    car: input.car, newId: input.newId, name: spec.name, tyreName: spec.tyres.model, massAsRaced: massKg(spec), curve, revLimit: spec.engine.revLimit,
    gearing: input.keepGearing ? null : { gears: spec.drivetrain.gears, finalDrive: spec.drivetrain.finalDrive, tyreRadius: tyreRadius(spec) },
    alignment: input.setAlignment ? { frontCamber: spec.front.camberDeg, rearCamber: spec.rear.camberDeg, frontToeIn: spec.front.toeInDeg, rearToeIn: spec.rear.toeInDeg } : null,
    aero: clA !== null ? { clA, frontShare: spec.aero.frontPct / 100, addedCdA: spec.aero.rearWingCdA ?? 0 } : null,
    lateralEdge: bySpeed.map((p) => ({ speed: p.speed, g: p.acc / gravity })), lateralG: lat.acc / gravity, lateralSpeed: lat.speed,
    brakingG: brake.acc / gravity, brakingSpeed: brake.speed, capBrakesAtLogged: input.capBrakesAtLogged, soundFrom: input.soundFrom,
  });
  for (const l of [...dynoNotes, ...res.lines]) report.push(`  ${l}`);
  return { ...res, fit, curve, report };
}
