// Packs a folder with the browser zip writer and writes it out, for `unzip -t`.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { zipFolder } from "../src/core/zip";
const [root, out] = process.argv.slice(2);
const files = new Map<string, Uint8Array | Blob>();
const walk = (dir: string, rel: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n), r = rel ? `${rel}/${n}` : n; if (statSync(p).isDirectory()) walk(p, r); else files.set(r, files.size % 2 ? new Blob([readFileSync(p)]) : new Uint8Array(readFileSync(p))); } };
walk(root, "");
writeFileSync(out, new Uint8Array(await (await zipFolder(basename(root), files)).arrayBuffer()));
console.log(files.size, "files");
