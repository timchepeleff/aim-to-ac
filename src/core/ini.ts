import { fx, num } from "./util";

/** A minimal .ini document that keeps the lines it does not touch. */
export class Ini {
  lines: string[];
  constructor(text = "") {
    this.lines = text === "" ? [] : text.replaceAll("\r\n", "\n").split("\n");
  }
  get text(): string { return this.lines.join("\r\n") + "\r\n"; }
  get isEmpty(): boolean { return this.lines.every((l) => l.trim() === ""); }

  private static header(line: string): string | null {
    const t = line.trim();
    const end = t.indexOf("]");
    return t.startsWith("[") && end >= 0 ? t.slice(1, end) : null;
  }
  private static pair(line: string): { key: string; value: string } | null {
    const semi = line.indexOf(";");
    const code = semi >= 0 ? line.slice(0, semi) : line;
    const eq = code.indexOf("=");
    return eq < 0 ? null : { key: code.slice(0, eq).trim(), value: code.slice(eq + 1).trim() };
  }
  get sections(): string[] {
    return this.lines.map(Ini.header).filter((h): h is string => h !== null);
  }
  /** Lines of a section, excluding its header: [start, end). */
  private body(section: string): [number, number] | null {
    const h = this.lines.findIndex((l) => Ini.header(l) === section);
    if (h < 0) return null;
    let end = this.lines.length;
    for (let i = h + 1; i < this.lines.length; i++) if (Ini.header(this.lines[i]) !== null) { end = i; break; }
    return [h + 1, end];
  }
  private find(section: string, key: string): number {
    const b = this.body(section);
    if (!b) return -1;
    for (let i = b[0]; i < b[1]; i++) if (Ini.pair(this.lines[i])?.key === key) return i;
    return -1;
  }
  get(section: string, key: string): string | null {
    const i = this.find(section, key);
    return i < 0 ? null : Ini.pair(this.lines[i])!.value;
  }
  number(section: string, key: string): number | null { return num(this.get(section, key)); }
  set(section: string, key: string, value: string | number, digits = 3): void {
    const v = typeof value === "number" ? fx(value, digits) : value;
    if (!this.body(section)) {
      if (this.lines.length > 0 && this.lines[this.lines.length - 1] !== "") this.lines.push("");
      this.lines.push(`[${section}]`);
    }
    const i = this.find(section, key);
    if (i >= 0) { this.lines[i] = `${key}=${v}`; return; }
    const b = this.body(section)!;
    let at = b[0];
    for (let j = b[1] - 1; j >= b[0]; j--) if (this.lines[j].trim() !== "") { at = j + 1; break; }
    this.lines.splice(at, 0, `${key}=${v}`);
  }
  setDefault(section: string, key: string, value: string): void {
    if (this.get(section, key) === null) this.set(section, key, value);
  }
  remove(section: string, key: string): void {
    const i = this.find(section, key);
    if (i >= 0) this.lines.splice(i, 1);
  }
  removeSection(section: string): void {
    const b = this.body(section);
    if (b) this.lines.splice(b[0] - 1, b[1] - b[0] + 1);
  }
}
