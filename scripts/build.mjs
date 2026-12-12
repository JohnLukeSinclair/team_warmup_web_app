import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadAssets } from "./assets.mjs";

const out = new URL("../dist/server/", import.meta.url);
await mkdir(out, { recursive: true });
const src = await readFile(new URL("../src/app.mjs", import.meta.url), "utf8");
const assets = await loadAssets();
await writeFile(new URL("index.js", out), src + "\nexport default createApp(" + JSON.stringify(assets) + ");\n");
console.log("Built dist/server/index.js");
