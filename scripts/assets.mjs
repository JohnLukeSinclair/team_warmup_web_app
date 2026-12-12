import { readFile } from "node:fs/promises";

export async function loadAssets() {
  const files = {
    authHTML: ["auth.html", "text/html; charset=utf-8"],
    appHTML: ["app.html", "text/html; charset=utf-8"],
    "/client.js": ["client.js", "text/javascript; charset=utf-8"],
    "/style.css": ["style.css", "text/css; charset=utf-8"],
    "/mark.svg": ["mark.svg", "image/svg+xml"]
  };
  const values = await Promise.all(Object.entries(files).map(async ([key,[name,type]]) => {
    const text = await readFile(new URL("../web/" + name, import.meta.url), "utf8");
    return [key,{type,text}];
  }));
  return Object.fromEntries(values);
}
