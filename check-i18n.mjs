import fs from "node:fs";
import path from "node:path";
const root = "ui/src";
const files = [];
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) walk(p); else if (/\.(jsx|js)$/.test(e.name)) files.push(p);
});
walk(root);
const used = new Set();
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  for (const m of text.matchAll(/\bt\(\s*['"`]([\w.]+)['"`]/g)) used.add(m[1]);
}
const i18n = fs.readFileSync("ui/src/lib/i18n.jsx", "utf8");
const defined = new Set([...i18n.matchAll(/^\s*'([\w.]+)'\s*:/gm)].map((m) => m[1]));
const missing = [...used].filter((k) => !defined.has(k)).sort();
console.log("USED", used.size, "DEFINED", defined.size);
console.log("MISSING", missing.length);
console.log(missing.join("\n"));
