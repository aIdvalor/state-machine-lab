import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "../src/scenarios.ts";
import { usd } from "../src/core.ts";
import { run } from "../src/sim.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const wideRaw = readFileSync(join(ROOT, "docs/failures-grid.svg"), "utf8");
const narrowRaw = readFileSync(join(ROOT, "docs/failures-grid-narrow.svg"), "utf8");
const plain = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const wide = plain(wideRaw), narrow = plain(narrowRaw);

test("the chart SVGs use the live results of the 8 scripted stories", () => {
  assert.equal(SCENARIOS.length, 8);
  let money = 0, stuck = 0;
  for (const sc of SCENARIOS) {
    const n = run(sc, "naive"), g = run(sc, "guarded");
    assert.equal(g.verdict.kind, "ok", sc.id);
    assert.match(wide, new RegExp(sc.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(narrow, new RegExp(sc.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    if (n.verdict.kind === "overpaid") {
      money++;
      const label = usd(n.verdict.lostCents);
      assert.ok(wide.includes(label), `${sc.id} ${label} missing from wide`);
      assert.ok(narrow.includes(label), `${sc.id} ${label} missing from narrow`);
    } else {
      stuck++;
      assert.equal(n.verdict.kind, "stuck", sc.id);
    }
  }
  assert.equal(money, 6);
  assert.equal(stuck, 2);
  for (const [text, raw] of [[wide, wideRaw], [narrow, narrowRaw]] as const) {
    assert.equal((raw.match(/>correct</g) || []).length, 8, "eight guarded cells");
    assert.equal((raw.match(/>stuck</g) || []).length, 2, "two stuck cells");
    assert.match(text, /2,400/);
    assert.match(text, /1,500/);
    assert.match(text, /3,000/);
    assert.match(text, /1,019 of 1,500/);
    assert.match(text, /A simple order system loses money in 6 of 8 real failures/);
    assert.match(text, /Source: this lab's 8 scripted failure stories and property tests/);
    assert.doesNotMatch(text, /payments engineering|payments library|payments plumbing/i);
  }
});
