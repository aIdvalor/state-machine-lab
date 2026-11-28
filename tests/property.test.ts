import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, perturb, randomScenario } from "../src/scenarios.ts";
import { run } from "../src/sim.ts";

const N_NAMED = 300;   // seeded interleavings per named scenario
const N_RANDOM = 1500; // seeded random order stories

test(`property: guarded never breaks an invariant across ${SCENARIOS.length * N_NAMED} seeded interleavings of the named scenarios`, () => {
  let runs = 0;
  for (const sc of SCENARIOS) for (let seed = 1; seed <= N_NAMED; seed++) {
    const g = run(perturb(sc, seed), "guarded"); runs++;
    assert.deepEqual(g.violations, [], `${sc.id} seed ${seed}: ${JSON.stringify(g.violations)}`);
    assert.equal(g.order.pending.length, 0, `${sc.id} seed ${seed}: refund left in flight`);
    assert.equal(g.order.refunded, g.refundsPaid, `${sc.id} seed ${seed}: books drifted from provider`);
  }
  assert.equal(runs, SCENARIOS.length * N_NAMED);
});

test(`property: guarded holds on ${N_RANDOM} random order stories with random faults`, () => {
  for (let seed = 1; seed <= N_RANDOM; seed++) {
    const sc = perturb(randomScenario(seed), seed);
    const g = run(sc, "guarded");
    assert.deepEqual(g.violations, [], `random seed ${seed}: ${JSON.stringify(g.violations)}`);
    assert.equal(g.order.pending.length, 0, `random seed ${seed}: pending`);
    assert.equal(g.order.refunded, g.refundsPaid, `random seed ${seed}: books drift`);
  }
});

test("property: the invariants have teeth: naive breaks them on the same stories", () => {
  let bad = 0;
  for (let seed = 1; seed <= N_RANDOM; seed++) if (run(perturb(randomScenario(seed), seed), "naive").violations.length) bad++;
  assert.ok(bad > N_RANDOM * 0.2, `naive violated on only ${bad}/${N_RANDOM}`);
  console.log(`  naive violated an invariant on ${bad}/${N_RANDOM} random stories`);
});

test("property: a seed is reproducible", () => {
  const a = run(perturb(SCENARIOS[0]!, 42), "guarded"), b = run(perturb(SCENARIOS[0]!, 42), "guarded");
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});
