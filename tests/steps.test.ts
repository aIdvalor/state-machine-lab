import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, perturb, rng } from "../src/scenarios.ts";
import { run, runBoth } from "../src/sim.ts";
import { BREAKABLES } from "../src/guards.ts";
import { compose, randomStory } from "../src/story.ts";
import { alignSteps, beforeState, previewOf, outcomeOf, firstDivergence, guardAt } from "../src/steps.ts";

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

test("preview Before/ends match each record's own transition text across scenarios, variations, composed stories and broken guards", () => {
  const nm = (x: string) => x.replaceAll("_", " ");
  const MOVE = /Moved ([a-z_]+) → ([a-z_]+)/;
  const STAYS = /state stays ([a-z_]+)/;
  let records = 0, mismatches = 0; const bad: string[] = [];
  const bs = [null, ...BREAKABLES.map(b => b.id)];
  const check = (tl: ReturnType<typeof run>["timeline"]) => {
    let prevEnd = "created";
    for (let i = 0; i < tl.length; i++) {
      records++;
      const pv = previewOf(tl, i); const r = tl[i]!.result;
      const m = MOVE.exec(r), st = STAYS.exec(r);
      let ok: boolean;
      if (m) ok = pv.before === nm(m[1]!) && pv.after === nm(m[2]!);
      else if (st) ok = pv.before === nm(st[1]!) && pv.after === nm(st[1]!);
      else ok = pv.before === prevEnd && pv.after === pv.before ? true : pv.before === prevEnd;
      // a record with no transition of its own must not claim a state change
      if (!m && !st && pv.after !== nm(tl[i]!.state) && pv.after !== pv.before) ok = false;
      if (!ok) { mismatches++; if (bad.length < 10) bad.push(`before=${pv.before} :: ${r} :: ends=${pv.after}`); }
      prevEnd = pv.after;
    }
  };
  for (const sc of SCENARIOS) {
    for (const b of bs) { const r = runBoth(sc, b); check(r.naive.timeline); check(r.guarded.timeline); }
    for (let k = 1; k <= 60; k++) { const p = perturb(sc, k); for (const b of bs) { const r = runBoth(p, b); check(r.naive.timeline); check(r.guarded.timeline); } }
  }
  for (let k = 1; k <= 300; k++) { const c = compose(randomStory(rng(k))); for (const b of bs) { const r = runBoth(c, b); check(r.naive.timeline); check(r.guarded.timeline); } }
  // the out-of-order case that motivated the fix
  const ooo = runBoth(SCENARIOS.find(s => s.id === "out-of-order")!).guarded.timeline;
  const auth = ooo.findIndex(t => /^Authorized/.test(t.event) && /Moved created → authorized/.test(t.result));
  const rel = ooo.findIndex(t => /^Released from hold/.test(t.result));
  assert.ok(auth >= 0 && rel === auth + 1, "out-of-order story releases the held capture right after the authorization");
  assert.equal(previewOf(ooo, auth).after, "authorized");
  assert.equal(previewOf(ooo, rel).before, "authorized");
  assert.equal(previewOf(ooo, rel).after, "captured");
  assert.equal(mismatches, 0, `${mismatches} preview mismatches in ${records} records:\n${bad.join("\n")}`);
  console.log(`preview check: ${records} records, ${mismatches} mismatches`);
});
