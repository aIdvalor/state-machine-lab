import test from "node:test";
import assert from "node:assert/strict";
import { perturb, rng } from "../src/scenarios.ts";
import { PALETTE, compose, describeStory, encodeStory, parseStory, randomStory, validStory } from "../src/story.ts";
import { run } from "../src/sim.ts";

test("hash round-trips and rejects anything that is not a valid story", () => {
  const codes = ["r40", "dup", "cb"];
  assert.deepEqual(parseStory("#story=" + encodeStory(codes)), codes);
  for (const bad of ["", "#story=", "#story=r40-dup", "#story=r40-dup-cb-x", "#story=r40-dup-cb-cb", "#story=r40-r40-r40-r40-r40-r40-r40",
    "#story=<script>", "#story=r40-dup-cb&x=1", "#other=r40-dup-cb"])
    assert.equal(parseStory(bad), null, bad);
  assert.ok(validStory(["r40", "r40", "dup"]), "repeatable events may repeat");
  assert.ok(!validStory(["to", "to", "dup"]), "single-use events may not");
});

test("compose is deterministic and describes itself in plain words", () => {
  const a = compose(["r100", "cb", "stale"]), b = compose(["r100", "cb", "stale"]);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.match(describeStory(["r100", "cb", "stale"]), /^Your scenario: a \$100 order, then a \$100 refund request/);
});

test("a shared story reproduces the same result", () => {
  const codes = parseStory("#story=r100-dup-cb")!;
  const x = run(compose(codes), "naive"), y = run(compose(codes), "naive");
  assert.equal(JSON.stringify(x), JSON.stringify(y));
  assert.equal(x.verdict.kind, "overpaid");
  assert.equal(run(compose(codes), "guarded").verdict.kind, "ok");
});

test("composed stories: naive fails where expected", () => {
  assert.equal(run(compose(["part", "r100", "dup"]), "naive").verdict.kind, "overpaid");
  assert.equal(run(compose(["early", "r40", "dup"]), "naive").verdict.kind, "stuck");
  assert.equal(run(compose(["r40", "lost", "dup"]), "naive").verdict.kind, "overpaid");
});

const N = 3000;
test(`property: guarded holds all invariants on ${N} random composed stories (plain and seeded-perturbed)`, () => {
  const next = rng(2026);
  for (let i = 1; i <= N; i++) {
    const codes = randomStory(next);
    const sc = compose(codes);
    for (const s of [sc, perturb(sc, i)]) {
      const g = run(s, "guarded");
      const where = `story ${encodeStory(codes)}${s === sc ? "" : ` seed ${i}`}`;
      assert.deepEqual(g.violations, [], `${where}: ${JSON.stringify(g.violations)}`);
      assert.equal(g.order.pending.length, 0, `${where}: refund left in flight`);
      assert.equal(g.order.parked.length, 0, `${where}: event left parked`);
      assert.equal(g.order.refunded, g.refundsPaid, `${where}: books drifted from provider`);
    }
    assert.equal(run(sc, "guarded").verdict.kind, "ok", `story ${encodeStory(codes)} not ok`);
  }
});

test("property: the composer can express every palette item and naive breaks often", () => {
  const next = rng(99);
  let bad = 0; const used = new Set<string>();
  for (let i = 0; i < 600; i++) {
    const codes = randomStory(next); codes.forEach(c => used.add(c));
    if (run(compose(codes), "naive").violations.length) bad++;
  }
  assert.equal(used.size, PALETTE.length);
  assert.ok(bad > 150, `naive violated on only ${bad}/600`);
  console.log(`  naive violated an invariant on ${bad}/600 composed stories`);
});
