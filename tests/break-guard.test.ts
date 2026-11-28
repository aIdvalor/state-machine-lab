import test from "node:test";
import assert from "node:assert/strict";
import type { BrokenGuard } from "../src/core.ts";
import { BREAKABLES } from "../src/guards.ts";
import { SCENARIOS } from "../src/scenarios.ts";
import { impact, run, runBoth } from "../src/sim.ts";

// Pinned: the story each broken guard is meant to expose, and how it fails.
const PINS: { broken: BrokenGuard; id: string; kind: string; lost: number }[] = [
  { broken: "refund-cap",       id: "partial-capture",      kind: "overpaid", lost: 4000 },
  { broken: "one-in-flight",    id: "two-agents",           kind: "overpaid", lost: 4000 },
  { broken: "terminal",         id: "stale-after-terminal", kind: "corrupt",  lost: 0 },
  { broken: "idempotency-key",  id: "duplicate-webhook",    kind: "overpaid", lost: 4200 },
  { broken: "hold-early",       id: "out-of-order",         kind: "stuck",    lost: 0 },
  { broken: "reconcile",        id: "lost-webhook",         kind: "stuck",    lost: 0 },
  { broken: "evidence",         id: "refund-vs-chargeback", kind: "overpaid", lost: 10000 },
];

test("every breakable is listed exactly once", () => {
  assert.deepEqual(BREAKABLES.map(b => b.id).sort(), PINS.map(p => p.broken).sort());
});

for (const pin of PINS) {
  test(`${pin.broken}: "${pin.id}" fails as pinned, and is reported by impact()`, () => {
    const g = run(SCENARIOS.find(s => s.id === pin.id)!, "guarded", pin.broken);
    assert.equal(g.verdict.kind, pin.kind, g.verdict.headline);
    assert.equal(g.verdict.lostCents, pin.lost, g.verdict.headline);
    const hits = impact(pin.broken, SCENARIOS);
    assert.ok(hits.some(h => h.id === pin.id), `impact missed ${pin.id}: ${hits.map(h => h.id)}`);
    // The intact guarded machine still holds on the same story.
    assert.equal(run(SCENARIOS.find(s => s.id === pin.id)!, "guarded").verdict.kind, "ok");
  });
}

test("breaking the refund cap does not break a story that never needed it", () => {
  const g = run(SCENARIOS.find(s => s.id === "duplicate-webhook")!, "guarded", "refund-cap");
  assert.equal(g.verdict.kind, "ok", g.verdict.headline);
});

test("timeout-retry also overpays when the idempotency key is off", () => {
  const g = run(SCENARIOS.find(s => s.id === "timeout-retry")!, "guarded", "idempotency-key");
  assert.equal(g.verdict.kind, "overpaid");
  assert.equal(g.verdict.lostCents, 4200);
});

test("runBoth with a broken guard leaves the naive side unchanged", () => {
  const sc = SCENARIOS.find(s => s.id === "partial-capture")!;
  const plain = runBoth(sc);
  const broken = runBoth(sc, "refund-cap");
  assert.equal(JSON.stringify(plain.naive), JSON.stringify(broken.naive));
  assert.equal(plain.guarded.verdict.kind, "ok");
  assert.equal(broken.guarded.verdict.kind, "overpaid");
});

test("breaking a guard is deterministic", () => {
  const sc = SCENARIOS.find(s => s.id === "two-agents")!;
  assert.equal(JSON.stringify(run(sc, "guarded", "one-in-flight")), JSON.stringify(run(sc, "guarded", "one-in-flight")));
});
