import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
const ROOT = "/workspace/portfolio/state-machine-lab";
const b = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--hide-scrollbars"] });

async function shot(svgPath, outPath, width) {
  const svg = readFileSync(svgPath, "utf8");
  const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  const [, w, h] = m;
  const scale = width / Number(w);
  const pxW = width, pxH = Math.round(Number(h) * scale);
  const html = `<!doctype html><html><head><style>html,body{margin:0;background:#fff}</style></head><body>${svg}</body></html>`;
  const ctx = await b.newContext({ viewport: { width: pxW, height: pxH }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.setContent(html, { waitUntil: "load" });
  await p.locator("svg").waitFor();
  await p.locator("svg").screenshot({ path: outPath, type: "png" });
  await ctx.close();
  console.log(outPath, pxW, "x", pxH);
}
await shot(join(ROOT, "docs/failures-grid.svg"), join(ROOT, "docs/failures-grid.png"), 1600);
await shot(join(ROOT, "docs/failures-grid-narrow.svg"), "/tmp/failures-grid-narrow.png", 390);
await b.close();
