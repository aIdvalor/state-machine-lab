import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, perturb, rng } from "../src/scenarios.ts";
import { run, runBoth } from "../src/sim.ts";
import { BREAKABLES } from "../src/guards.ts";
import { compose, randomStory } from "../src/story.ts";
import { alignSteps, beforeState, outcomeOf, firstDivergence, guardAt } from "../src/steps.ts";

const lanes = (sc = SCENARIOS[0]!) => { const r = runBoth(sc); return [{ id: "naive", label: "Naive", timeline: r.naive.timeline }, { id: "guarded", label: "Guarded", timeline: r.guarded.timeline }] as const; };

test("alignSteps: one step per tick, ascending, every record lands in its lane's cell", () => {
  for (const sc of SCENARIOS) {
    const ls = lanes(sc); const steps = alignSteps([...ls]);
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i]!.tick > steps[i - 1]!.tick);
    ls.forEach((l, k) => assert.equal(steps.reduce((n, s) => n + s.cells[k]!.length, 0), l.timeline.length, sc.id));
  }
});

test("every named story has a divergence step, and it names the guard that intervened", () => {
  for (const sc of SCENARIOS) {
    const steps = alignSteps([...lanes(sc)]);
    const d = firstDivergence(steps, 0, 1);
    assert.ok(d >= 0, sc.id);
  }
  const pc = alignSteps([...lanes(SCENARIOS.find(s => s.id === "partial-capture")!)]);
  const d = firstDivergence(pc, 0, 1);
  assert.equal(pc[d]!.tick, 5);
  assert.equal(guardAt(pc[d]!, 1)?.code, "refund-exceeds-captured");
  // the receipt is sent one tick later by the guarded outbox: a scheduling detail, not a divergence
  assert.ok(d > 1);
});

test("outcomes: blocked duplicates, held early events, allowed normal steps", () => {
  const g = run(SCENARIOS.find(s => s.id === "duplicate-webhook")!, "guarded").timeline;
  assert.ok(g.some(t => outcomeOf(t) === "Blocked"));
  const o = run(SCENARIOS.find(s => s.id === "out-of-order")!, "guarded").timeline;
  assert.equal(outcomeOf(o[0]!), "Held");
  assert.equal(outcomeOf(g[0]!), "Allowed");
});

test("before-state: the first record starts from created; later records chain from the previous state", () => {
  const g = run(SCENARIOS[0]!, "guarded").timeline;
  assert.equal(beforeState(g, 0), "created");
  assert.equal(beforeState(g, 1), g[0]!.state);
});

test("before-state and outcome stay consistent across seeded and composed stories, with every guard broken", () => {
  const bs = [null, ...BREAKABLES.map(b => b.id)];
  const check = (tl: ReturnType<typeof run>["timeline"]) => {
    for (let i = 0; i < tl.length; i++) {
      const b = beforeState(tl, i);
      assert.ok(typeof b === "string" && b.length > 0);
      assert.ok(["Allowed", "Blocked", "Held"].includes(outcomeOf(tl[i]!)));
    }
  };
  for (const sc of SCENARIOS) for (let k = 1; k <= 40; k++) for (const b of bs) { const r = runBoth(perturb(sc, k), b); check(r.naive.timeline); check(r.guarded.timeline); }
  for (let k = 1; k <= 300; k++) { const c = compose(randomStory(rng(k))); for (const b of bs) check(runBoth(c, b).guarded.timeline); }
});
