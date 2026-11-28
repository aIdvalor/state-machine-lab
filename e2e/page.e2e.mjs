// Page checks: no-network guard, CSP, axe accessibility at 390px and 1280px, no overflow, screenshots.
// Run: npm run build && npm run e2e   (SHOTS defaults to /workspace/portfolio/screenshots-sml)
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serve } from "./serve.mjs";
const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, "..", "site");
const OUT = process.env.SHOTS || "/workspace/portfolio/screenshots-sml"; mkdirSync(OUT, { recursive: true });
const AXE = readFileSync(join(HERE, "..", "node_modules/axe-core/axe.min.js"), "utf8");
const { url, close } = await serve(ROOT);
const origin = new URL(url).origin;
const b = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--hide-scrollbars"] });
const external = [], errors = [], csp = [];
let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };

async function axe(p, label) {
  await p.addScriptTag({ url: origin + "/__axe.js" }); // served by the test harness only; the page CSP stays strict
  const r = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => `${v.id} (${v.impact}): ${v.nodes.length} node(s) ${v.nodes.slice(0, 2).map(n => n.target.join(" ")).join(", ")}`));
  ok(r.length === 0, `axe ${label}:\n  ${r.join("\n  ")}`);
}

async function pickScenario(p, name, id) {
  if (name === "mobile") await p.selectOption("#sc-select", id);
  else await p.click(`label[for=sc-${id}]`);
}

for (const [name, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["mobile", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const ctx = await b.newContext({ deviceScaleFactor: 2, ...opts });
  await ctx.route("**/*", r => { const u = r.request().url(); if (u.startsWith(origin + "/") || /^(data|blob):/.test(u)) return r.continue(); external.push(`${name}: ${u}`); return r.abort(); });
  await ctx.route("**/__axe.js", r => r.fulfill({ contentType: "text/javascript", body: AXE })); // later routes win
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(`${name}: ${e.message}`));
  p.on("console", m => { if (/Content Security Policy|Refused to/i.test(m.text()) || m.type() === "error") csp.push(`${name}: ${m.text()}`); });
  await p.goto(url, { waitUntil: "networkidle" });
  ok((await p.locator("h1").count()) === 1, "one h1");
  ok((await p.locator("#sc-select option").count()) === 8, "8 scenario options");
  ok((await p.locator("input[name=scenario]").count()) === 8, "8 scenario radios");
  const selectVisible = await p.locator("#sc-select").evaluate(el => getComputedStyle(el).display !== "none");
  const radiosVisible = await p.locator(".opts").evaluate(el => getComputedStyle(el).display !== "none");
  if (name === "mobile") { ok(selectVisible && !radiosVisible, "mobile uses the compact select, not stacked radios"); }
  else { ok(!selectVisible && radiosVisible, "desktop uses the radio grid, not the select"); }
  ok(/loses money|doesn't/.test(await p.textContent("h1")), "headline");
  ok(/Naive/.test(await p.textContent("#cards")) && /Guarded/.test(await p.textContent("#cards")), "both cards");
  ok((await p.locator("#break-sel option").count()) === 8, "break-a-guard has all-on plus 7 guards");
  await axe(p, `${name} initial`);
  await p.screenshot({ path: `${OUT}/lab-${name}-summary.png`, fullPage: name === "desktop" });

  // pick a scenario, replay, check timeline and who-is-acting labels
  await pickScenario(p, name, "refund-vs-chargeback");
  ok(/refunded in full/.test(await p.textContent("#sum-h")), "summary follows selection");
  ok(/Paid out \$100 too much/.test(await p.textContent("#cards")), "naive loses $100");
  ok(/Correct: \$100 refunded once/.test(await p.textContent("#cards")), "guarded correct");
  ok(/Payment provider/.test(await p.textContent("#cols")) && /Customer/.test(await p.textContent("#cols")) && /Agent/.test(await p.textContent("#cols")), "timeline names who is acting");
  await p.click("#replay");
  await p.waitForFunction(() => /Replay finished/.test(document.getElementById("status").textContent), null, { timeout: 15000 });
  ok(await p.locator("ol.tl li:not([hidden])").count() > 6, "timeline revealed after replay");
  ok(await p.locator("ol.tl li.harm").count() >= 1 && await p.locator("ol.tl li.guard").count() >= 1, "harm and guard entries present");
  const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(ov <= 0, `${name}: no horizontal overflow (${ov}px)`);
  await axe(p, `${name} after replay`);
  await p.screenshot({ path: `${OUT}/lab-${name}-timeline.png`, fullPage: name === "desktop" });

  // break a guard: refund cap, on a story that still holds, then jump to the one that fails
  await p.selectOption("#break-sel", "refund-cap");
  ok(/Refund cap is off/.test(await p.textContent("#break-out")), "status says the cap is off");
  ok(/still holds/.test(await p.textContent("#break-out")) && /Partial capture/.test(await p.textContent("#break-out")), "points at the story that fails");
  ok(/\$40 too much/.test(await p.textContent("#break-out")), "says by how much");
  ok(await p.locator("#break-go").isVisible(), "Open that story is available");
  await p.click("#break-go");
  ok(/Only \$60 of a \$100/.test(await p.textContent("#sum-h")), "jumps to partial capture");
  ok(/Paid out \$40 too much/.test(await p.textContent("#cards")), "guarded now loses $40");
  ok(/refund cap off/.test(await p.textContent("#cards")), "guarded card is labelled as cap off");
  if (name === "desktop") await p.screenshot({ path: `${OUT}/lab-desktop-break.png`, fullPage: true });
  if (name === "mobile") await p.screenshot({ path: `${OUT}/lab-mobile-break.png`, fullPage: true });
  await p.selectOption("#break-sel", "");
  ok(/Correct: no money moved wrongly/.test(await p.textContent("#cards")), "all guards on: guarded holds again");
  ok(!(await p.textContent("#break-out")), "status clears when all guards are on");

  // disclosure panels + seed + how-it-works
  await pickScenario(p, name, "refund-vs-chargeback");
  await p.click("#why summary");
  const why = await p.textContent("#why-body");
  ok(/idempotency key/.test(why) && /outbox/.test(why) && /reconciliation/.test(why), "how-it-works names the method");
  const paras = await p.locator("#why-body p").count();
  ok(paras >= 5 && paras <= 7, `how-it-works is 5–7 sentences (got ${paras})`);
  await p.click("#how summary"); ok(/Dispute evidence/.test(await p.textContent("#how-body")), "method lists guards that fired");
  await p.click("#inv summary"); ok(/✕ broken/.test(await p.textContent("#inv-body")), "invariants show naive broken");
  await p.click("#seed summary"); await p.fill("#seed-n", "7"); await p.click("#seed-go");
  ok(/Seed 7: guarded broke 0 rules/.test(await p.textContent("#seed-out")), "seeded run: guarded breaks nothing");
  await p.click("#raw summary"); ok(/providerExecutions/.test(await p.textContent("#raw-body")), "raw events shown");
  await p.waitForTimeout(500); // let the entry animation finish before measuring contrast
  await axe(p, `${name} all disclosures open`);
  if (name === "mobile") await p.screenshot({ path: `${OUT}/lab-mobile-method.png`, fullPage: true });
  await ctx.close();
}
await b.close(); close();
assert.deepEqual(external, [], "no external requests"); assert.deepEqual(errors, [], "no page errors"); assert.deepEqual(csp, [], "no CSP violations or console errors");
ok(/connect-src 'self'/.test(readFileSync(join(ROOT, "index.html"), "utf8")), "CSP connect-src 'self'");
const js = readFileSync(join(ROOT, "app.js"), "utf8");
ok(!/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b/.test(js), "bundle has no network APIs");
console.log(`page e2e: ${checks} checks passed. Screenshots in ${OUT}`);
