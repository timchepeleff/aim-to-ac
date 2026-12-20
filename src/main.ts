import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-condensed/600.css";
import "./style.css";
import { corneringChart, dynoChart, esc } from "./charts";
import { AimLog, parseAim } from "./core/aim";
import { build, BuildResult } from "./core/pipeline";
import { CarFolder } from "./core/retune";
import { defaultSpec } from "./core/spec";
import { DynoRun, peaks, readDyno } from "./core/torque";
import { fx, gravity, textDecode } from "./core/util";
import { zipFolder } from "./core/zip";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const val = (id: string) => input(id).value.trim();
const numVal = (id: string) => (val(id) === "" ? NaN : Number(val(id)));

interface LogEntry { file: string; log: AimLog | null; error: string }
const state = {
  car: null as CarFolder | null,
  sound: null as CarFolder | null,
  logs: [] as LogEntry[],
  dyno: null as DynoRun | null,
  dynoError: "",
  result: null as BuildResult | null,
  url: "",
};

const mb = (n: number) => (n >= 1e6 ? `${fx(n / 1e6, 0)} MB` : `${fx(n / 1e3, 0)} kB`);
function lapTime(t: number): string {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${fx(s, 2)}`;
}
function status(id: string, text: string, kind: "" | "ok" | "err" = "") {
  const el = $(id);
  el.textContent = text;
  el.className = `status ${kind}`.trim();
}

/** A folder picked with a directory input: its name and files by path inside it. */
function folderOf(list: FileList | null): CarFolder | null {
  if (!list || list.length === 0) return null;
  const files = new Map<string, File>();
  let id = "";
  for (const f of Array.from(list)) {
    const parts = f.webkitRelativePath.split("/");
    if (parts.length < 2) continue;
    id = parts[0];
    const name = parts[parts.length - 1];
    if (name === ".DS_Store" || name === "Thumbs.db" || name === "desktop.ini") continue;
    files.set(parts.slice(1).join("/"), f);
  }
  return id ? { id, files } : null;
}
const folderSize = (c: CarFolder) => [...c.files.values()].reduce((a, f) => a + (f instanceof Uint8Array ? f.length : f.size), 0);

// ---- Step 1: base car
input("carDir").addEventListener("change", () => {
  const car = folderOf(input("carDir").files);
  state.car = null;
  if (!car) status("carStatus", "That folder is empty. Pick the car's own folder, the one that holds data.acd or data, sfx and ui.", "err");
  else if (!car.files.has("data.acd") && !car.files.has("data/car.ini")) {
    status("carStatus", `"${car.id}" has no data.acd file and no data folder, so it is not a car folder. Pick the folder one level down or up: the one that holds data.acd, sfx and ui.`, "err");
  } else {
    state.car = car;
    status("carStatus", `${car.id}: ${car.files.size} files, ${mb(folderSize(car))}. ${car.files.has("data/car.ini") ? "Unpacked data folder found." : "Packed data.acd found; it is unpacked when the car is built."}`, "ok");
  }
  refresh();
});

// ---- Step 2: logs
async function addLogs(files: File[]) {
  for (const f of files) {
    if (state.logs.some((l) => l.file === f.name)) continue;
    const entry: LogEntry = { file: f.name, log: null, error: "" };
    try {
      const log = parseAim(textDecode(new Uint8Array(await f.arrayBuffer())));
      if (!log.fastestLap) throw new Error("No complete lap in this file.");
      log.samples(log.fastestLap);
      entry.log = log;
    } catch (e) { entry.error = (e as Error).message; }
    state.logs.push(entry);
  }
  renderLogs();
  refresh();
}
function renderLogs() {
  $("logList").innerHTML = state.logs.map((l, i) => {
    let detail = l.error + " Export the session from Race Studio as CSV and add it again.";
    if (l.log) {
      const best = l.log.fastestLap!, n = l.log.flyingLaps.length;
      const acc = ["InlineAcc", "LateralAcc", "VerticalAcc"].every((c) => l.log!.column(c) >= 0);
      detail = `${l.log.session || "Session"}: ${n} ${n === 1 ? "lap" : "laps"}, fastest ${lapTime(best.time)}. ${acc ? "Accelerometers present." : "No accelerometer channels: cornering comes from the GPS path, which includes banking."}`;
    }
    return `<li class="${l.log ? "" : "err"}"><strong>${esc(l.file)}</strong><span>${esc(detail)}</span><button type="button" data-i="${i}" aria-label="Remove ${esc(l.file)}">Remove</button></li>`;
  }).join("");
}
input("logFiles").addEventListener("change", () => { void addLogs(Array.from(input("logFiles").files ?? [])); input("logFiles").value = ""; });
$("logList").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  state.logs.splice(Number(b.dataset.i), 1);
  renderLogs(); refresh();
});
const drop = $("logDrop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault(); drop.classList.remove("over");
  void addLogs(Array.from(e.dataTransfer?.files ?? []).filter((f) => /\.csv$/i.test(f.name)));
});

// ---- Step 3: engine
const powerMode = () => (document.querySelector<HTMLInputElement>('input[name="power"]:checked')!.value as "dyno" | "peaks");
document.querySelectorAll('input[name="power"]').forEach((r) => r.addEventListener("change", () => {
  $("dynoBox").hidden = powerMode() !== "dyno"; $("peaksBox").hidden = powerMode() !== "peaks";
  refresh();
}));
input("dynoFile").addEventListener("change", async () => {
  const f = input("dynoFile").files?.[0];
  state.dyno = null; state.dynoError = "";
  if (f) {
    try {
      state.dyno = readDyno(new Uint8Array(await f.arrayBuffer()));
      const p = peaks(state.dyno.curve), c = state.dyno.curve;
      status("dynoStatus", `${f.name}: ${fx(p.hp, 0)} hp at ${fx(p.hpRpm, 0)} rpm, ${fx(p.lbft, 0)} lb-ft at ${fx(p.lbftRpm, 0)} rpm at the wheels. The run covers ${fx(c[0].rpm, 0)} to ${fx(c[c.length - 1].rpm, 0)} rpm.`, "ok");
    } catch (e) { state.dynoError = (e as Error).message; status("dynoStatus", state.dynoError, "err"); }
  } else status("dynoStatus", "No file chosen.");
  refresh();
});

// ---- Step 4: car details
const toggles: [string, string][] = [["useGearing", "gearBox"], ["useAero", "aeroBox"], ["useAlign", "alignBox"]];
for (const [box, target] of toggles) input(box).addEventListener("change", () => { $(target).hidden = !input(box).checked; });
let idEdited = false;
input("carId").addEventListener("input", () => { idEdited = true; checkId(); });
input("name").addEventListener("input", () => {
  if (idEdited) return;
  input("carId").value = val("name").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  checkId();
});
function checkId(): boolean {
  const ok = /^[a-z0-9_]{3,64}$/.test(val("carId"));
  input("carId").classList.toggle("bad", !ok);
  $("idHint").textContent = ok ? "Lowercase letters, digits and underscores." : "Use 3 to 64 lowercase letters, digits and underscores, with no spaces.";
  return ok;
}
input("soundDir").addEventListener("change", () => {
  const s = folderOf(input("soundDir").files);
  state.sound = null;
  if (!s) status("soundStatus", "Keeping the base car's sound.");
  else if (!s.files.has(`sfx/${s.id}.bank`) || !s.files.has("sfx/GUIDs.txt")) status("soundStatus", `"${s.id}" has no sfx/${s.id}.bank and sfx/GUIDs.txt, so its sound cannot be used. Keeping the base car's sound.`, "err");
  else { state.sound = s; status("soundStatus", `Sound from ${s.id} (${mb((s.files.get(`sfx/${s.id}.bank`) as File).size)}).`, "ok"); }
});

// ---- Sheet
function needs(): { text: string; short: string; have: boolean }[] {
  return [
    { text: "A base car folder", short: "Base car", have: !!state.car },
    { text: "At least one readable AiM log", short: "Laps", have: state.logs.some((l) => l.log) },
    { text: powerMode() === "dyno" ? "A dyno file, or peak figures instead" : "Peak power and torque", short: "Engine", have: powerMode() === "dyno" ? !!state.dyno : numVal("peakHP") > 0 && numVal("peakTq") > 0 },
  ];
}
function refresh() {
  const n = needs();
  document.querySelectorAll(".step").forEach((li, i) => li.classList.toggle("done", i < 3 ? n[i].have : false));
  $("need").innerHTML = n.map((x) => `<li class="${x.have ? "have" : ""}">${x.short}<span class="sr">: ${x.have ? "ready" : "still needed"}</span></li>`).join("");
  if (state.result) return;
  $("sheet").innerHTML = `<div class="empty"><h2>Car sheet</h2><p>The finished car's figures, set against the base car and your logs, appear here once it is built.</p></div>`;
}

function collect() {
  const problems: string[] = [];
  const spec = defaultSpec();
  const need = (id: string, label: string, lo: number, hi: number) => {
    const v = numVal(id), ok = isFinite(v) && v >= lo && v <= hi;
    input(id).classList.toggle("bad", !ok);
    if (!ok) problems.push(`${label} must be a number from ${lo} to ${hi}.`);
    return v;
  };
  spec.name = val("name") || "My car";
  spec.weightLb = need("weight", "Weight", 500, 10000);
  spec.tyres.model = val("tyreName") || "Logged tyre";
  spec.engine.revLimit = need("revLimit", "Rev limiter", 1000, 20000);
  if (powerMode() === "peaks") {
    spec.engine.peakHP = need("peakHP", "Peak power", 1, 3000);
    spec.engine.peakTorqueLbFt = need("peakTq", "Peak torque", 1, 3000);
    spec.engine.atWheels = val("atWheels") === "1";
  }
  if (input("useGearing").checked) {
    const gears = val("gears").split(/[\s,;/]+/).filter((g) => g !== "").map(Number);
    const ok = gears.length >= 1 && gears.length <= 10 && gears.every((g) => isFinite(g) && g > 0.2 && g < 10);
    input("gears").classList.toggle("bad", !ok);
    if (!ok) problems.push("Gear ratios must be 1 to 10 numbers separated by commas, for example 4.20, 2.49, 1.66, 1.24, 1.00.");
    spec.drivetrain.gears = gears;
    spec.drivetrain.finalDrive = need("final", "Final drive", 1, 10);
    spec.tyres.widthMm = need("tyW", "Tyre width", 100, 500); spec.tyres.aspect = need("tyA", "Tyre aspect ratio", 20, 90); spec.tyres.rimIn = need("tyR", "Rim size", 10, 24);
  }
  if (input("useAero").checked) {
    const lb = need("wingLb", "Wing downforce", 0, 5000), drag = need("wingDragLb", "Wing drag", 0, 2000), mph = need("wingMph", "Wing speed", 20, 250);
    // Force = ½ · 1.225 kg/m³ · v² · area: the standard air the figures are quoted in.
    const q = 0.5 * 1.225 * Math.pow(mph * 0.44704, 2);
    spec.aero.rearWingClA = (lb * 4.448222) / q; spec.aero.rearWingCdA = (drag * 4.448222) / q;
    spec.aero.frontPct = need("frontPct", "Front share of downforce", 0, 90);
  }
  if (input("useAlign").checked) {
    spec.front.camberDeg = need("camF", "Front camber", -10, 5); spec.rear.camberDeg = need("camR", "Rear camber", -10, 5);
    spec.front.toeInDeg = need("toeF", "Front toe", -3, 3); spec.rear.toeInDeg = need("toeR", "Rear toe", -3, 3);
  }
  if (!checkId()) problems.push("The folder name must be 3 to 64 lowercase letters, digits and underscores.");
  const n = needs().filter((x) => !x.have);
  if (n.length) problems.unshift(`Still needed: ${n.map((x) => x.text.toLowerCase()).join("; ")}.`);
  return { spec, problems };
}

function renderResult(r: BuildResult, spec: ReturnType<typeof defaultSpec>) {
  const p = peaks(r.curve), brake = r.fit.peakBraking!;
  const kg = spec.weightLb * 0.45359237;
  const mid = r.cornering[Math.floor(r.cornering.length / 2)];
  const warnings: string[] = [];
  const worst = Math.max(...r.cornering.map((c) => Math.abs(c.car - c.logged)));
  if (worst > 0.06) warnings.push(`The car's cornering estimate is up to ${fx(worst, 2)} g away from the logs at some speeds. One friction figure cannot match every speed: check the downforce you entered.`);
  for (const s of r.fit.sources) {
    if (!s.accelerometer) warnings.push(`${s.session}: cornering came from the GPS path because ${s.why}. Banking counts as grip in that figure.`);
    else if (s.accelLeftG > 0 && s.accelRightG > 0 && Math.abs(s.accelLeftG - s.accelRightG) > 0.15) warnings.push(`${s.session}: left turns show ${fx(s.accelLeftG, 2)} g and right turns ${fx(s.accelRightG, 2)} g. That can be the track, or the logger not sitting level.`);
  }
  if (r.fit.laps.length < 3) warnings.push(`Only ${r.fit.laps.length} ${r.fit.laps.length === 1 ? "lap was" : "laps were"} used. More laps make the grip figure steadier.`);
  if (r.lines.some((l) => l.startsWith("ui/ui_car.json not updated"))) warnings.push("The base car's menu entry could not be rewritten, so the game's menu still shows the base car's name and figures.");
  if (r.lines.some((l) => l.includes("toe NOT set"))) warnings.push("Toe was not set on at least one axle: the base car has no steering hardpoints there.");

  const lapRows = r.fit.sources.map((s) => { const laps = r.fit.laps.filter((l) => l.session === s.session); return `<tr><th scope="row">${esc(s.session)}</th><td class="num">${laps.length}</td><td class="num">${laps.length ? lapTime(Math.min(...laps.map((l) => l.time))) : ""}</td><td class="num">${s.accelerometer ? `${fx(s.accelG, 2)} g` : "none"}</td><td class="num">${fx(s.gpsG, 2)} g</td></tr>`; }).join("");
  $("sheet").innerHTML = `
<div class="sheet-head"><h2>${esc(spec.name)}</h2><code>${esc(r.id)}</code></div>
<dl class="figures">
  <div><dt>Weight as raced</dt><dd>${fx(spec.weightLb, 0)}<span>lb</span><small>${fx(kg, 0)} kg</small></dd></div>
  <div><dt>Power at the wheels</dt><dd>${fx(p.hp, 0)}<span>hp</span><small>at ${fx(p.hpRpm, 0)} rpm</small></dd></div>
  <div><dt>Torque at the wheels</dt><dd>${fx(p.lbft, 0)}<span>lb-ft</span><small>at ${fx(p.lbftRpm, 0)} rpm</small></dd></div>
  <div><dt>Cornering, logged</dt><dd>${fx(mid.logged, 2)}<span>g</span><small>at ${fx(mid.speed * 2.23694, 0)} mph; this car ${fx(mid.car, 2)} g</small></dd></div>
  <div><dt>Hardest stop, logged</dt><dd>${fx(brake.acc / gravity, 2)}<span>g</span><small>at ${fx(brake.speed * 2.23694, 0)} mph</small></dd></div>
</dl>
<div class="install">
  <button type="button" class="download" id="download">Download ${esc(r.id)}.zip</button>
  <p id="dlStatus">${r.files.size} files, ${mb(folderSize({ id: r.id, files: r.files }))}. Drag the zip onto Content Manager, or unzip it into assettocorsa/content/cars.</p>
</div>
<div class="pair"><div><h3>What changed from the base car</h3>
<div class="scroll"><table class="changes"><thead><tr><th></th><th>Base car</th><th>This car</th></tr></thead><tbody>
${r.changes.map((c) => `<tr><th scope="row">${esc(c.what)}${c.note ? `<small>${esc(c.note)}</small>` : ""}</th><td class="from">${esc(c.from)}</td><td class="to">${esc(c.to)}</td></tr>`).join("")}
</tbody></table></div></div>
<div><h3>Laps used</h3>
<div class="scroll"><table><thead><tr><th>Session</th><th class="num">Laps</th><th class="num">Fastest</th><th class="num">Cornering, accelerometers</th><th class="num">Cornering, GPS path</th></tr></thead><tbody>
${lapRows}
</tbody></table></div></div></div>
<h3>Checked against your data</h3>
<div class="charts">
  <figure>${corneringChart(r.cornering)}<figcaption>Cornering at the limit by speed. Dots are your logs; the line is what this car's tyres, weight and downforce work out to.</figcaption></figure>
  <figure>${dynoChart(r.curve)}<figcaption>${state.dyno && powerMode() === "dyno" ? "Your dyno run in 250 rpm steps, as written to the car." : "Generated from your peak figures: the shape is typical, not measured."}</figcaption></figure>
</div>
${warnings.length ? `<div class="warn"><strong>Worth a look</strong><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
<details><summary>Full report</summary><pre>${esc(r.report.join("\n"))}</pre></details>`;
  const sheet = $("sheet");
  sheet.classList.add("built");
  sheet.classList.remove("fresh"); void sheet.offsetWidth; sheet.classList.add("fresh");
  $("download").addEventListener("click", download);
}

async function download() {
  const r = state.result;
  if (!r) return;
  const b = $<HTMLButtonElement>("download");
  b.disabled = true;
  try {
    if (!state.url) {
      const zip = await zipFolder(r.id, r.files, (f) => { b.textContent = `Packing ${fx(f * 100, 0)} %`; });
      state.url = URL.createObjectURL(zip);
    }
    const a = document.createElement("a");
    a.href = state.url; a.download = `${r.id}.zip`;
    document.body.append(a); a.click(); a.remove();
    $("dlStatus").textContent = `Downloaded ${r.id}.zip. Drag it onto Content Manager, or unzip it into assettocorsa/content/cars.`;
  } catch (e) {
    $("dlStatus").textContent = `The zip could not be made: ${(e as Error).message}`;
  }
  b.textContent = `Download ${r.id}.zip`;
  b.disabled = false;
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { spec, problems } = collect();
  if (problems.length) { status("buildStatus", problems.join(" "), "err"); return; }
  const b = $<HTMLButtonElement>("build");
  b.disabled = true; b.textContent = "Building car";
  status("buildStatus", "Reading the laps and fitting the car.");
  await new Promise((r) => setTimeout(r, 30));
  try {
    if (state.url) { URL.revokeObjectURL(state.url); state.url = ""; }
    const result = await build({
      spec, car: state.car!, newId: val("carId"), logs: state.logs.filter((l) => l.log).map((l) => l.log!), dyno: powerMode() === "dyno" ? state.dyno : null,
      keepGearing: !input("useGearing").checked, setAlignment: input("useAlign").checked, capBrakesAtLogged: val("brakes") === "logged", soundFrom: state.sound,
    });
    state.result = result;
    renderResult(result, spec);
    status("buildStatus", `Built ${result.id}. Change anything above and build again to update it.`, "ok");
    if (window.matchMedia("(max-width: 60rem)").matches) $("sheet").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    status("buildStatus", (err as Error).message, "err");
  }
  b.disabled = false; b.textContent = "Build car";
});

refresh();
