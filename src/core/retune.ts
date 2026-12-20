import { acdUnpack } from "./acd";
import { ACCarModel } from "./accar";
import { readLut } from "./accar";
import { Ini } from "./ini";
import { CurvePoint } from "./torque";
import { fx, fxs, gravity, latin1Decode, latin1Encode, textDecode, utf8Encode } from "./util";

export type FileData = Blob | Uint8Array;
/** A car folder: its name (the car's id in the game) and its files by path relative to it. */
export interface CarFolder { id: string; files: Map<string, FileData> }

export interface Change { what: string; from: string; to: string; note?: string }
export interface RetuneResult {
  id: string;
  files: Map<string, FileData>;
  /** One line per step, as a plain-text report. */
  lines: string[];
  /** The same steps as before / after pairs. */
  changes: Change[];
  /** Logged cornering against the finished car's estimate, by speed [m/s]. */
  cornering: { speed: number; logged: number; car: number }[];
}

export interface RetuneInput {
  car: CarFolder;
  newId: string;
  name: string;
  tyreName: string;
  /** Car + driver + fuel [kg]; the new car weighs this with its default fuel load. */
  massAsRaced: number;
  curve: CurvePoint[];
  revLimit: number;
  /** The real car's gears, final drive and driven-tyre rolling radius; null = keep the base car's. */
  gearing: { gears: number[]; finalDrive: number; tyreRadius: number } | null;
  /** Static camber [deg] and total toe [deg, + = in]; null = keep the base car's. */
  alignment: { frontCamber: number; rearCamber: number; frontToeIn: number; rearToeIn: number } | null;
  /** Total downforce area, its front share, and the drag area the wing adds; null = keep the base car's aero. */
  aero: { clA: number; frontShare: number; addedCdA: number } | null;
  /** Logged cornering [g per g of tyre load] by speed [m/s]. */
  lateralEdge: { speed: number; g: number }[];
  lateralG: number; lateralSpeed: number;
  brakingG: number; brakingSpeed: number;
  capBrakesAtLogged: boolean;
  /** Another car whose sound bank replaces the base car's. */
  soundFrom: CarFolder | null;
}

const bytesOf = async (d: FileData) => (d instanceof Uint8Array ? d : new Uint8Array(await d.arrayBuffer()));

/** aero.ini as three flat elements of unit area: drag at the CG, downforce on each axle line. */
export function flatAero(wheelbase: number, frontWeight: number, cdA: number, clA: number, frontShare: number): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  let aero = "[HEADER]\r\nVERSION=2\r\n";
  const wings: [string, number, number, number][] = [["BODY", 0, 0, cdA], ["FRONT", wheelbase * (1 - frontWeight), clA * frontShare, 0], ["REAR", -wheelbase * frontWeight, clA * (1 - frontShare), 0]];
  wings.forEach((w, i) => {
    const low = w[0].toLowerCase();
    aero += "\n" + [
      `[WING_${i}]`, `NAME=${w[0]}`, "CHORD=1", "SPAN=1", `POSITION=0,0,${fx(w[1], 3)}`, `LUT_AOA_CL=wing_${low}_AOA_CL.lut`, "LUT_GH_CL=", "CL_GAIN=1",
      `LUT_AOA_CD=wing_${low}_AOA_CD.lut`, "LUT_GH_CD=", "CD_GAIN=1", "ANGLE=0", "ZONE_FRONT_CL=0", "ZONE_FRONT_CD=0", "ZONE_REAR_CL=0", "ZONE_REAR_CD=0",
      "ZONE_LEFT_CL=0", "ZONE_LEFT_CD=0", "ZONE_RIGHT_CL=0", "ZONE_RIGHT_CD=0",
    ].map((l) => l + "\r\n").join("");
    const flat = (v: number) => [-20, 0, 20].map((a) => `${a}|${fx(v, 4)}\r\n`).join("");
    out.set(`wing_${low}_AOA_CL.lut`, utf8Encode(flat(w[2])));
    out.set(`wing_${low}_AOA_CD.lut`, utf8Encode(flat(w[3])));
  });
  out.set("aero.ini", utf8Encode(aero));
  return out;
}

/**
 * Re-tunes an existing Assetto Corsa car to a logged one: mass, power, gearing, alignment, aero,
 * cornering grip and braking. Suspension rates and geometry, the tyre's thermal model, the 3D model
 * and everything else stay the base car's.
 */
export async function retune(input: RetuneInput): Promise<RetuneResult> {
  const { car, newId, curve, revLimit, massAsRaced } = input;
  const lines: string[] = [], changes: Change[] = [];
  const files = new Map<string, FileData>(car.files);

  // Physics files: the unpacked data folder, or data.acd unpacked here.
  const data = new Map<string, Uint8Array>();
  for (const [path, d] of car.files) {
    if (path.startsWith("data/") && !path.slice(5).includes("/")) data.set(path.slice(5), await bytesOf(d));
  }
  if (data.size === 0) {
    const acd = car.files.get("data.acd");
    if (!acd) throw new Error(`"${car.id}" has neither a data folder nor a data.acd file. Pick the car's own folder, the one that holds data.acd, sfx and ui.`);
    const unpacked = acdUnpack(await bytesOf(acd), car.id);
    if (!unpacked.some((f) => f.name === "car.ini")) throw new Error("data.acd could not be read: it is damaged, or the car's folder was renamed after it was packed.");
    for (const f of unpacked) data.set(f.name, f.data);
    lines.push(`unpacked ${unpacked.length} files from data.acd`);
  }
  // The game prefers data.acd when present; the unpacked folder must be the only copy.
  files.delete("data.acd");

  const read = (n: string) => data.get(n) ?? null;
  const load = (n: string) => { const b = read(n); return new Ini(b ? latin1Decode(b) : ""); };
  const save = (n: string, i: Ini) => data.set(n, latin1Encode(i.text));
  const base = new ACCarModel(read);
  const baseLat = base.maxLateralG(input.lateralSpeed);

  // Mass: TOTALMASS excludes fuel, which the game adds.
  const carIni = load("car.ini");
  const fuel = (carIni.number("FUEL", "FUEL") ?? 0) * 0.74;
  carIni.set("BASIC", "TOTALMASS", massAsRaced - fuel, 0);
  carIni.set("INFO", "SCREEN_NAME", input.name);
  save("car.ini", carIni);
  lines.push(`mass: ${fx(base.mass, 0)} -> ${fx(massAsRaced, 0)} kg with the default ${fx(fuel / 0.74, 0)} L of fuel (TOTALMASS ${fx(massAsRaced - fuel, 0)})`);
  changes.push({ what: "Weight", from: `${fx(base.mass, 0)} kg`, to: `${fx(massAsRaced, 0)} kg`, note: `with the default ${fx(fuel / 0.74, 0)} L of fuel` });

  // Power: torque at the wheels against engine rpm, and the limiter.
  const eng = load("engine.ini");
  let oldPeak = 0;
  for (const p of readLut(read(eng.get("HEADER", "POWER_CURVE") ?? "power.lut"))) oldPeak = Math.max(oldPeak, (p[0] * p[1] * Math.PI) / 30);
  eng.set("HEADER", "POWER_CURVE", "power.lut");
  eng.set("ENGINE_DATA", "LIMITER", revLimit, 0);
  save("engine.ini", eng);
  // The automatic-gearbox assist and the AI shift at the rpm in ai.ini; it must sit under the limiter.
  const ai = load("ai.ini");
  const up = ai.number("GEARS", "UP");
  if (up !== null && up > revLimit - 300) {
    ai.set("GEARS", "UP", revLimit - 300, 0);
    const dn = ai.number("GEARS", "DOWN");
    if (dn !== null) ai.set("GEARS", "DOWN", (dn * (revLimit - 300)) / up, 0);
    save("ai.ini", ai);
    lines.push(`ai.ini: automatic / AI upshift ${fx(up, 0)} -> ${fx(revLimit - 300, 0)} rpm to stay under the new limiter`);
  }
  let lut = `0|${fx((curve[0]?.nm ?? 0) * 0.6, 1)}\r\n`;
  for (const p of curve) if (p.rpm > 0) lut += `${fx(p.rpm, 0)}|${fx(p.nm, 1)}\r\n`;
  const last = curve[curve.length - 1];
  if (last) lut += `${fx(last.rpm + 500, 0)}|${fx(last.nm * 0.8, 1)}\r\n${fx(last.rpm + 1500, 0)}|0\r\n`;
  data.set("power.lut", utf8Encode(lut));
  let peak = 0;
  for (const p of curve) peak = Math.max(peak, (p.rpm * p.nm * Math.PI) / 30);
  lines.push(`power: peak ${fx(oldPeak / 745.7, 0)} -> ${fx(peak / 745.7, 0)} hp at the wheels, limiter ${fx(base.limiter, 0)} -> ${fx(revLimit, 0)} rpm`);
  changes.push({ what: "Peak power at the wheels", from: `${fx(oldPeak / 745.7, 0)} hp`, to: `${fx(peak / 745.7, 0)} hp` });
  changes.push({ what: "Rev limiter", from: `${fx(base.limiter, 0)} rpm`, to: `${fx(revLimit, 0)} rpm` });

  if (input.gearing) {
    const g = input.gearing, dt = load("drivetrain.ini");
    for (let n = 1; dt.get("GEARS", `GEAR_${n}`) !== null; n++) dt.remove("GEARS", `GEAR_${n}`);
    dt.set("GEARS", "COUNT", `${g.gears.length}`);
    g.gears.forEach((r, i) => dt.set("GEARS", `GEAR_${i + 1}`, r));
    const final = (g.finalDrive * base.rear.radius) / g.tyreRadius;
    dt.set("GEARS", "FINAL", final, 4);
    save("drivetrain.ini", dt);
    const ratios = g.gears.map((r) => fx(r, 2)).join(" / ");
    lines.push(`gearing: ${base.gears.length} gears x ${fx(base.finalDrive, 2)} -> ${ratios} x ${fx(g.finalDrive, 2)}. FINAL written as ${fx(final, 3)} because the base car's tyre is ${fx(base.rear.radius, 3)} m against the real ${fx(g.tyreRadius, 3)} m: same road speed per rpm as the real car`);
    changes.push({ what: "Gearing", from: `${base.gears.length} gears, final ${fx(base.finalDrive, 2)}`, to: `${ratios}, final ${fx(g.finalDrive, 2)}`, note: `final drive written as ${fx(final, 3)} to allow for the base car's ${fx(base.rear.radius, 3)} m tyre against your ${fx(g.tyreRadius, 3)} m` });
  }

  if (input.alignment) {
    const al = input.alignment, sus = load("suspensions.ini");
    for (const [axle, camber, toeIn] of [["FRONT", al.frontCamber, al.frontToeIn], ["REAR", al.rearCamber, al.rearToeIn]] as [string, number, number][]) {
      const oldCamber = sus.number(axle, "STATIC_CAMBER") ?? 0, oldRod = sus.number(axle, "TOE_OUT") ?? 0;
      sus.set(axle, "STATIC_CAMBER", camber, 2);
      const k = ACCarModel.toeRodPerRadian(sus, axle);
      const label = axle === "FRONT" ? "Front" : "Rear";
      changes.push({ what: `${label} camber`, from: `${fx(oldCamber, 1)}°`, to: `${fx(camber, 1)}°` });
      if (k !== null) {
        const rod = ((-(toeIn / 2) * Math.PI) / 180) * k;
        sus.set(axle, "TOE_OUT", rod, 6);
        const oldToe = ((-oldRod / k) * 360) / Math.PI;
        lines.push(`alignment ${axle}: camber ${fx(oldCamber, 1)} -> ${fx(camber, 1)}°; toe ${fxs(oldToe, 2)} -> ${fxs(toeIn, 2)}° total (+ = in), written as TOE_OUT ${fxs(oldRod, 6)} -> ${fxs(rod, 6)} m of tie rod (${fx(Math.abs(k) * 1000, 0)} mm effective steering arm, rod ${k > 0 ? "ahead of" : "behind"} the steering axis)`);
        changes.push({ what: `${label} toe (total, + = in)`, from: `${fxs(oldToe, 2)}°`, to: `${fxs(toeIn, 2)}°`, note: "check the angle in the game: the sign convention of the game's toe value is not documented" });
      } else {
        lines.push(`alignment ${axle}: camber ${fx(oldCamber, 1)} -> ${fx(camber, 1)}°; toe NOT set (no steering hardpoints)`);
      }
    }
    save("suspensions.ini", sus);
  }

  // Grip: scale the default compound's friction until the whole car, on its own suspension and aero at
  // the new mass, corners at the logged figures. Longitudinal friction keeps its ratio to lateral.
  const model = new ACCarModel(read);
  if (input.aero) {
    const a = input.aero, cdA = base.bodyCdA + a.addedCdA;
    model.setAero(a.clA, a.frontShare, cdA);
    for (const [n, b] of flatAero(model.wheelbase, model.frontWeight, cdA, a.clA, a.frontShare)) data.set(n, b);
    const b = base.aero;
    lines.push(`aero: downforce Cl·A ${fx(b.clA, 2)} -> ${fx(a.clA, 2)} m² (${fx(b.frontShare * 100, 0)} % -> ${fx(a.frontShare * 100, 0)} % front), drag Cd·A ${fx(b.cdA, 2)} -> ${fx(cdA, 2)} m² (base car's body ${fx(base.bodyCdA, 2)} + wing ${fx(a.addedCdA, 3)}; nothing added for the splitter). Flat with ride height and pitch.`);
    changes.push({ what: "Downforce area", from: `${fx(b.clA, 2)} m², ${fx(b.frontShare * 100, 0)} % front`, to: `${fx(a.clA, 2)} m², ${fx(a.frontShare * 100, 0)} % front`, note: "does not change with ride height, pitch or wing angle" });
    changes.push({ what: "Drag area", from: `${fx(b.cdA, 2)} m²`, to: `${fx(cdA, 2)} m²`, note: "base car's body plus your wing; nothing added for a splitter" });
  }
  const edge = input.lateralEdge.length === 0 ? [{ speed: input.lateralSpeed, g: input.lateralG }] : input.lateralEdge;
  let lo = 0.3, hi = 4.0;
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    model.front.dy = base.front.dy * k; model.rear.dy = base.rear.dy * k;
    let sum = 0;
    for (const e of edge) sum = sum + model.maxLateralG(e.speed) - e.g;
    if (sum < 0) lo = k; else hi = k;
  }
  const k = (lo + hi) / 2;
  const ty = load("tyres.ini");
  for (const [s, t] of [[base.frontSection, base.front], [base.rearSection, base.rear]] as const) {
    const v10 = ty.get(s, "DY_REF") !== null;
    ty.set(s, v10 ? "DY_REF" : "DY0", t.dy * k, 4);
    ty.set(s, v10 ? "DX_REF" : "DX0", t.dx * k, 4);
    ty.set(s, "NAME", input.tyreName);
  }
  save("tyres.ini", ty);
  const a = model.aero;
  model.front.dy = base.front.dy * k; model.rear.dy = base.rear.dy * k;
  model.front.dx = base.front.dx * k; model.rear.dx = base.rear.dx * k;
  const cornering = edge.map((e) => ({ speed: e.speed, logged: e.g, car: model.maxLateralG(e.speed) }));
  if (edge.length > 1) lines.push("      cornering by speed, logged vs this car (mph: g / g):" + cornering.map((c) => `  ${fx(c.speed * 2.23694, 0)}: ${fx(c.logged, 2)} / ${fx(c.car, 2)}`).join(""));
  lines.push(`grip: base car estimated at ${fx(baseLat, 2)} g cornering at ${fx(input.lateralSpeed * 2.23694, 0)} mph (at its own mass); logged ${fx(input.lateralG, 2)} g. Friction of the default tyre x${fx(k, 3)}: lateral ${fx(base.front.dy, 3)} -> ${fx(base.front.dy * k, 3)}, longitudinal ${fx(base.front.dx, 3)} -> ${fx(base.front.dx * k, 3)} (front)`);
  lines.push(`      base car's own figures used for that: CG height ${fx(model.cgHeight, 2)} m, tracks ${fx(model.trackF, 2)} / ${fx(model.trackR, 2)} m, ${fx(model.frontRollShare * 100, 0)} % of roll stiffness in front, downforce Cl·A ${fx(a.clA, 2)} m² (${fx(a.frontShare * 100, 0)} % front), drag Cd·A ${fx(a.cdA, 2)} m²`);
  changes.push({ what: "Tyre friction, lateral", from: fx(base.front.dy, 3), to: fx(base.front.dy * k, 3), note: `scaled x${fx(k, 3)} so the whole car corners as logged; the base car was estimated at ${fx(baseLat, 2)} g` });
  changes.push({ what: "Tyre friction, longitudinal", from: fx(base.front.dx, 3), to: fx(base.front.dx * k, 3) });

  // Braking. MAX_TORQUE is read as per wheel before the front/rear split (total = 2 x MAX_TORQUE); the
  // game's files do not say so, but only that reading lets stock cars reach their tyres' grip.
  const br = load("brakes.ini");
  const oldTorque = br.number("DATA", "MAX_TORQUE") ?? 0;
  let torque: number;
  if (input.capBrakesAtLogged) {
    const coast = model.coastingG(input.brakingSpeed);
    torque = (Math.max(0, input.brakingG - coast) * massAsRaced * gravity * model.front.radius) / 2;
    lines.push(`braking: full pedal capped at the logged ${fx(input.brakingG, 2)} g at ${fx(input.brakingSpeed * 2.23694, 0)} mph (${fx(coast, 2)} g of it from drag, rolling resistance and engine braking): MAX_TORQUE ${fx(oldTorque, 0)} -> ${fx(torque, 0)}. The car cannot lock a wheel.`);
    changes.push({ what: "Brake torque", from: fx(oldTorque, 0), to: fx(torque, 0), note: `full pedal gives the logged ${fx(input.brakingG, 2)} g; the car cannot lock a wheel` });
  } else {
    // As on a real car: the brakes can overcome the tyres, here by 12 % at 100 mph, and the driver modulates.
    const limit = model.maxBrakingG(44.7);
    torque = (1.12 * limit * massAsRaced * gravity * model.front.radius) / 2;
    const used = (input.brakingG / model.maxBrakingG(input.brakingSpeed)) * 100;
    lines.push(`braking: tyres can give about ${fx(limit, 2)} g at 100 mph and ${fx(model.maxBrakingG(22.35), 2)} g at 50 mph; brakes sized 12 % over that: MAX_TORQUE ${fx(oldTorque, 0)} -> ${fx(torque, 0)}. Logged peak was ${fx(input.brakingG, 2)} g at ${fx(input.brakingSpeed * 2.23694, 0)} mph, i.e. the driver used about ${fx(used, 0)} % of it. Bias unchanged.`);
    changes.push({ what: "Brake torque", from: fx(oldTorque, 0), to: fx(torque, 0), note: `12 % over what the tyres can take (about ${fx(limit, 2)} g at 100 mph); your logged peak of ${fx(input.brakingG, 2)} g is about ${fx(used, 0)} % of the tyre limit` });
  }
  br.set("DATA", "MAX_TORQUE", torque, 0);
  save("brakes.ini", br);

  for (const path of [...files.keys()]) if (path.startsWith("data/")) files.delete(path);
  for (const [n, b] of data) files.set(`data/${n}`, b);

  // Sound: the bank file and the event paths in GUIDs.txt are looked up by the car's folder name.
  let soundId = car.id;
  if (input.soundFrom) {
    const src = input.soundFrom;
    soundId = src.id;
    const bank = src.files.get(`sfx/${soundId}.bank`), guids = src.files.get("sfx/GUIDs.txt");
    if (!bank || !guids) throw new Error(`"${src.id}" has no sfx/${soundId}.bank and sfx/GUIDs.txt. Pick the folder of the car whose sound you want.`);
    for (const path of [...files.keys()]) if (path.startsWith("sfx/")) files.delete(path);
    files.set(`sfx/${soundId}.bank`, bank);
    files.set("sfx/GUIDs.txt", guids);
    lines.push(`sound: bank and GUIDs taken from ${soundId}`);
    changes.push({ what: "Sound", from: car.id, to: soundId });
  }
  const bank = files.get(`sfx/${soundId}.bank`);
  if (bank) { files.delete(`sfx/${soundId}.bank`); files.set(`sfx/${newId}.bank`, bank); }
  const guids = files.get("sfx/GUIDs.txt");
  if (guids) files.set("sfx/GUIDs.txt", latin1Encode(latin1Decode(await bytesOf(guids)).replaceAll(soundId, newId)));

  // Menu entry.
  const ui = files.get("ui/ui_car.json");
  let uiDone = false;
  if (ui) {
    try {
      const j = JSON.parse(textDecode(await bytesOf(ui)));
      if (j && typeof j === "object" && !Array.isArray(j)) {
        j.name = input.name;
        const specs = j.specs && typeof j.specs === "object" ? j.specs : {};
        const hp = peak / 745.7;
        let maxNm = 0;
        for (const p of curve) maxNm = Math.max(maxNm, p.nm);
        specs.bhp = `${fx(hp, 0)} whp`;
        specs.torque = `${fx(maxNm, 0)} Nm`;
        specs.weight = `${fx(massAsRaced, 0)} kg`;
        specs.pwratio = `${fx(massAsRaced / Math.max(hp, 1), 2)} kg/hp`;
        specs.topspeed = "-"; specs.acceleration = "-";
        j.specs = specs;
        j.torqueCurve = curve.map((p) => [p.rpm, p.nm]);
        j.powerCurve = curve.map((p) => [p.rpm, (p.rpm * p.nm * Math.PI) / 30 / 745.7]);
        files.set("ui/ui_car.json", utf8Encode(JSON.stringify(j, null, 2)));
        uiDone = true;
      }
    } catch { /* not plain JSON */ }
  }
  if (!uiDone) lines.push("ui/ui_car.json not updated (missing or not plain JSON): the menu still shows the base car's name and figures");

  return { id: newId, files, lines, changes, cornering };
}
