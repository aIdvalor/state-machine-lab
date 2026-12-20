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
const add = (p, code) => p.click(`#palette button[data-code=${code}]`);

for (const [name, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["mobile", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const ctx = await b.newContext({ deviceScaleFactor: 2, ...opts });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await ctx.route("**/*", r => { const u = r.request().url(); if (u.startsWith(origin + "/") || /^(data|blob):/.test(u)) return r.continue(); external.push(`${name}: ${u}`); return r.abort(); });
  await ctx.route("**/__axe.js", r => r.fulfill({ contentType: "text/javascript", body: AXE })); // later routes win
  const p = await ctx.newPage();
  p.on("pageerror", e => errors.push(`${name}: ${e.message}`));
  p.on("console", m => { if (/Content Security Policy|Refused to/i.test(m.text()) || m.type() === "error") csp.push(`${name}: ${m.text()}`); });
  await p.goto(url, { waitUntil: "networkidle" });
  ok((await p.locator("h1").count()) === 1, "one h1");
  ok((await p.locator("#sc-select option").count()) === 9, "8 scenarios + build-your-own");
  ok((await p.locator("input[name=scenario]").count()) === 9, "8 scenario radios + build-your-own");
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
  ok(/Payment provider/.test(await p.textContent("#history")) && /Customer/.test(await p.textContent("#history")) && /Agent/.test(await p.textContent("#history")), "timeline names who is acting");
  // unified scrubber: one set of steps, naive and guarded side by side, divergence marked
  ok((await p.locator("#scrub li").count()) > 6, "scrubber has steps");
  ok((await p.locator("#scrub button.divergence").count()) === 1, "exactly one divergence step marked");
  ok((await p.locator("#lanes .lane").count()) === 2, "two lanes: naive and guarded");
  ok(await p.locator("#scrub button[aria-current=step]").getAttribute("class").then(c => /divergence/.test(c)), "page lands on the divergence step");
  ok(/Divergence\./.test(await p.textContent("#step-note")) && /Dispute evidence|Refund cap|Finished/.test(await p.textContent("#step-note")), "divergence note names the guard");
  ok((await p.locator("#lanes .preview").count()) >= 2, "inline preview beside the active step in both lanes");
  ok(/State: \w[\w ]* → [\w ]+ · (✓|⊘|‖|✕)/.test(await p.textContent("#lanes")), "preview reads State: before → after · outcome");
  ok(!/PROPOSED|Proposed/.test(await p.textContent("#lanes")), "preview does not repeat the event title");
  ok(/Ran unguarded — broke a rule/.test(await p.textContent("#lanes")), "naive problem preview says Ran unguarded");
  ok(!/· t=/.test(await p.textContent("#step-label")), "step label has no internal t= suffix");
  ok(await p.evaluate(() => [...document.querySelectorAll(".preview .pv-out, .card .verdict")].every(e => getComputedStyle(e).textDecorationLine === "none")), "no link-like underline on non-link text");
  // keyboard: focus the divergence step, move with the range slider keys, prev/next buttons
  await p.locator("#scrub button.divergence").focus();
  ok(await p.evaluate(() => document.activeElement.matches("#scrub button.divergence")), "divergence step is focusable");
  const before = await p.textContent("#step-label");
  await p.locator("#scrub-range").focus(); await p.keyboard.press("Home");
  ok(/Step 1 of/.test(await p.textContent("#step-label")), "Home on the slider goes to step 1");
  await p.keyboard.press("ArrowRight");
  ok(/Step 2 of/.test(await p.textContent("#step-label")), "ArrowRight advances one step");
  await p.click("#next");
  ok(/Step 3 of/.test(await p.textContent("#step-label")), "Next button advances one step");
  await p.click("#prev");
  ok(/Step 2 of/.test(await p.textContent("#step-label")), "Prev button goes back");
  ok(before !== "", "step label present");
  await p.locator("#scrub button.divergence").click();
  ok(/Divergence\./.test(await p.textContent("#step-note")), "clicking the divergence step shows the guard");
  await p.click("#replay");
  await p.waitForFunction(() => /Replay finished/.test(document.getElementById("status").textContent), null, { timeout: 20000 });
  await p.click("#history-d summary");
  ok(await p.locator("table.hist tbody tr").count() > 6, "full timeline lists every step after replay");
  ok(await p.locator(".hrec.harm").count() >= 1 && await p.locator(".hrec.guard").count() >= 1, "harm and guard entries present");
  await p.click("#history-d summary");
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
  ok((await p.locator("#cards .card").count()) === 3, "fork adds a third card");
  ok(/Original \(all guards\)/.test(await p.textContent("#cards")) && /Correct: blocked a \$100 refund on a \$60 charge/.test(await p.textContent("#cards")), "original guarded outcome stays visible");
  ok(/Fork \(without refund cap\)/i.test(await p.textContent("#cards")), "fork is labeled");
  ok(/Paid out \$40 too much/.test(await p.locator("#cards .card").nth(2).textContent()), "fork loses $40");
  ok((await p.locator("#lanes .lane").count()) === 3, "fork adds a third lane");
  ok((await p.locator("#scrub button.divergence").count()) === 1, "divergence still marked with a fork");
  ok(/This run now pays out \$40 too much/.test(await p.textContent("#break-out")) && !/This story/.test(await p.textContent("#break-out")), "break-a-guard helper says This run");
  ok(/Fork adds 2 steps/.test(await p.textContent("#step-label")), "fork notes how many steps it adds");
  ok(/⚠ Guard off — over-refund allowed/.test(await p.locator("#lanes .lane-fork").textContent()), "fork split step carries the Guard off badge");
  ok(/Refund recorded; state stays captured/.test(await p.locator("#lanes .lane-fork").textContent()) && !/Books updated/.test(await p.textContent("#lanes")), "fork refund step says Refund recorded, not Books updated");
  ok(/Step 4 of 8/.test(await p.textContent("#step-label")), "fork lands on the divergence step (step 4)");
  {
    const order = await p.evaluate(() => [...document.querySelectorAll("#lanes > *")].map(n => ({ lane: n.dataset.lane ?? n.querySelector(".lane")?.dataset.lane, x: n.getBoundingClientRect().left, y: n.getBoundingClientRect().top })));
    const naiveVisible = await p.locator("#lanes .naive-d").evaluate(d => d.open);
    if (name === "mobile") {
      ok(!naiveVisible, "mobile fork: naive baseline is collapsed");
      ok((await p.locator("#lanes .naive-d > summary").textContent()) === "Show naïve baseline", "mobile fork: disclosure is labelled Show naïve baseline");
      const og = order.find(o => o.lane === "guarded"), fk = order.find(o => o.lane === "fork"), nv = order.find(o => o.lane === "naive");
      ok(og.y < nv.y && fk.y < nv.y, "mobile fork: original and fork come before the naive baseline");
      await p.click("#lanes .naive-d > summary");
      ok(await p.locator("#lanes .naive-d").evaluate(d => d.open), "mobile fork: naive baseline opens from the disclosure");
      await p.click("#lanes .naive-d > summary");
    } else {
      ok(naiveVisible, "desktop fork: naive baseline stays visible");
      const og = order.find(o => o.lane === "guarded"), fk = order.find(o => o.lane === "fork"), nv = order.find(o => o.lane === "naive");
      ok(nv.x < og.x && og.x < fk.x, "desktop fork: naive, original, fork left to right");
    }
    await axe(p, `${name} fork`);
  }
  // anchoring: stepping to step 2 then toggling the guard keeps the same event in view
  await p.locator("#scrub button").nth(1).click();
  const evBefore = await p.locator("#lanes .rec .e").allTextContents();
  await p.selectOption("#break-sel", "one-in-flight");
  ok(/Step 2 of/.test(await p.textContent("#step-label")), "switching guards keeps the same step");
  const evAfter = await p.locator("#lanes .rec .e").allTextContents();
  ok(evAfter.some(e => evBefore.includes(e)), "switching guards keeps the same event in view");
  await p.selectOption("#break-sel", "refund-cap");
  await p.locator("#scrub button").nth(3).click();
  if (name === "desktop") await p.screenshot({ path: `${OUT}/lab-desktop-break.png`, fullPage: true });
  if (name === "mobile") await p.screenshot({ path: `${OUT}/lab-mobile-break.png`, fullPage: true });
  await p.selectOption("#break-sel", "");
  ok(/Correct: blocked a \$100 refund on a \$60 charge/.test(await p.textContent("#cards")), "all guards on: guarded holds again");
  ok((await p.locator("#cards .card").count()) === 2 && (await p.locator("#lanes .lane").count()) === 2, "fork removed when all guards are back on");
  ok(!(await p.textContent("#break-out")), "status clears when all guards are on");

  // build your own failure story: compose, run, share, reload
  await pickScenario(p, name, "custom");
  ok(await p.locator("#composer").isVisible() && !(await p.locator("#summary").isVisible()), "composer shown, results wait for a run");
  ok(await p.locator("#cmp-run").isDisabled(), "run is disabled until 3 steps");
  await axe(p, `${name} composer empty`);
  await add(p, "r100"); await add(p, "dup"); await add(p, "cb");
  ok(await p.locator("#seq li").count() === 3 && !(await p.locator("#cmp-run").isDisabled()), "3 steps enable run");
  ok(await p.locator("#palette button[data-code=cb]").isDisabled(), "single-use steps disable after use");
  await p.click("#cmp-run");
  ok((await p.evaluate(() => location.hash)) === "#story=r100-dup-cb", "story is encoded in the hash");
  ok(/Your scenario: a \$100 order, then a \$100 refund request/.test(await p.textContent("#sum-h")), "headline describes the story");
  ok(/Paid out \$[0-9]+ too much/.test(await p.textContent("#cards")) && /Correct/.test(await p.textContent("#cards")), "naive loses money, guarded correct");
  ok(/Custom%20story%20r100-dup-cb/.test(await p.getAttribute("#fb-link", "href")), "feedback link prefills the story");
  ok(/github\.com\/aIdvalor\/state-machine-lab\/issues\/new\?template=looks-wrong\.yml/.test(await p.getAttribute("#fb-link", "href")), "feedback link targets the issue form");
  ok(/public GitHub issue/.test(await p.textContent(".feedback")), "feedback copy is honest");
  await p.click("#cmp-copy");
  await p.waitForFunction(() => /Link copied/.test(document.getElementById("cmp-status").textContent));
  const copied = await p.evaluate(() => navigator.clipboard.readText());
  ok(copied.endsWith("#story=r100-dup-cb"), "copied link carries the story");
  await p.waitForTimeout(500); // entry animation
  await axe(p, `${name} custom result`);
  await p.screenshot({ path: `${OUT}/lab-${name}-custom.png`, fullPage: true });
  // a shared link reproduces the same result in a fresh page
  const p2 = await ctx.newPage();
  p2.on("pageerror", e => errors.push(`${name} shared: ${e.message}`));
  await p2.goto(copied, { waitUntil: "networkidle" });
  ok(/Your scenario:/.test(await p2.textContent("#sum-h")) && await p2.locator("#seq li").count() === 3, "shared link restores the story");
  ok((await p2.textContent("#cards")) === (await p.textContent("#cards")), "shared link gives the same result");
  await p2.close();
  // junk in the hash is ignored, not executed
  const p3 = await ctx.newPage();
  p3.on("pageerror", e => errors.push(`${name} junk: ${e.message}`));
  await p3.goto(url + "#story=<img src=x onerror=alert(1)>", { waitUntil: "networkidle" });
  ok(await p3.locator("#composer").isHidden() && /payment provider delivers/.test(await p3.textContent("#sum-h")), "invalid hash falls back to the default view");
  await p3.close();
  // break a guard also works on a custom story
  await p.selectOption("#break-sel", "idempotency-key");
  ok(/Idempotency key is off/.test(await p.textContent("#break-out")), "break-a-guard works on a custom story");
  await p.selectOption("#break-sel", "");
  await pickScenario(p, name, "refund-vs-chargeback");
  ok(!(await p.evaluate(() => location.hash)), "leaving custom mode clears the hash");

  // disclosure panels + seed + how-it-works
  await pickScenario(p, name, "refund-vs-chargeback");
  await p.click("#why summary");
  const why = await p.textContent("#why-body");
  ok(/idempotency key/.test(why) && /outbox/.test(why) && /reconciliation/.test(why), "how-it-works names the method");
  ok((await p.locator("#failures-grid img:visible").count()) === 1, "one failures chart visible");
  const chart = p.locator("#failures-grid img:visible");
  const alt = await chart.getAttribute("alt");
  ok(/loses \$84/.test(alt) && /1,019 of 1,500/.test(alt) && /correct in all eight/.test(alt), "chart alt uses real numbers");
  const src = await chart.getAttribute("src");
  if (name === "mobile") ok(/failures-grid-narrow\.svg$/.test(src), "mobile uses the narrow chart");
  else ok(/failures-grid\.svg$/.test(src), "desktop uses the wide chart");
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
{ // README screenshot: one clean desktop view of a shared custom story
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  await ctx.route("**/*", r => { const u = r.request().url(); if (u.startsWith(origin + "/")) return r.continue(); return r.abort(); });
  const p = await ctx.newPage();
  await p.goto(url + "#story=r100-dup-cb", { waitUntil: "networkidle" });
  await p.waitForTimeout(400);
  mkdirSync(join(HERE, "..", "docs"), { recursive: true });
  await p.screenshot({ path: join(HERE, "..", "docs", "screenshot.png") });
  await ctx.close();
}
await b.close(); close();
assert.deepEqual(external, [], "no external requests"); assert.deepEqual(errors, [], "no page errors"); assert.deepEqual(csp, [], "no CSP violations or console errors");
ok(/connect-src 'self'/.test(readFileSync(join(ROOT, "index.html"), "utf8")), "CSP connect-src 'self'");
const js = readFileSync(join(ROOT, "app.js"), "utf8");
ok(!/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b/.test(js), "bundle has no network APIs");
console.log(`page e2e: ${checks} checks passed. Screenshots in ${OUT}`);
