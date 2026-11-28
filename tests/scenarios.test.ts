import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../src/scenarios.ts";
import { run, runBoth } from "../src/sim.ts";

// Expected outcomes, pinned. naive → what goes wrong; guarded → always correct.
const EXPECT: Record<string, { kind: string; lost: number; guard: string }> = {
  "duplicate-webhook":    { kind: "overpaid", lost: 8400,  guard: "dedupe-key" },
  "out-of-order":         { kind: "stuck",    lost: 0,     guard: "released" },
  "timeout-retry":        { kind: "overpaid", lost: 4200,  guard: "provider-key" },
  "lost-webhook":         { kind: "stuck",    lost: 0,     guard: "reconcile" },
  "partial-capture":      { kind: "overpaid", lost: 4000,  guard: "refund-exceeds-captured" },
  "refund-vs-chargeback": { kind: "overpaid", lost: 10000, guard: "evidence" },
  "stale-after-terminal": { kind: "overpaid", lost: 10000, guard: "terminal" },
  "two-agents":           { kind: "overpaid", lost: 4000,  guard: "refund-in-flight" },
};

test("there are 8 named scenarios", () => assert.equal(SCENARIOS.length, 8));

for (const sc of SCENARIOS) {
  test(`${sc.id}: naive fails, guarded is correct`, () => {
    const { naive, guarded } = runBoth(sc);
    const x = EXPECT[sc.id]!;
    assert.equal(naive.verdict.kind, x.kind, naive.verdict.headline);
    assert.equal(naive.verdict.lostCents, x.lost);
    assert.equal(guarded.verdict.kind, "ok", guarded.verdict.headline);
    assert.deepEqual(guarded.violations, []);
    assert.ok(guarded.guards.includes(x.guard as never), `guard ${x.guard} fired: ${guarded.guards}`);
    assert.equal(guarded.order.pending.length, 0); assert.equal(guarded.order.parked.length, 0);
  });
}

test("simulator is deterministic: same scenario, same timeline", () => {
  for (const sc of SCENARIOS) for (const m of ["naive", "guarded"] as const)
    assert.equal(JSON.stringify(run(sc, m)), JSON.stringify(run(sc, m)));
});

test("guarded books match the provider ledger in every scenario", () => {
  for (const sc of SCENARIOS) {
    const g = run(sc, "guarded");
    assert.equal(g.order.refunded, g.refundsPaid, sc.id);
  }
});
