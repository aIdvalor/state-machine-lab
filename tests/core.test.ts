import test from "node:test";
import assert from "node:assert/strict";
import { handleGuarded, handleNaive, newOrder, type Ev, type Order } from "../src/core.ts";

const ev = (id: string, b: Omit<Ev, "id"> extends infer T ? any : never): Ev => ({ id, ...b });
const feedAll = (evs: Ev[], f = handleGuarded): { o: Order; fx: number } => {
  let o = newOrder("o"); let fx = 0;
  for (const e of evs) { const r = f(o, e); o = r.order; fx += r.effects.length; }
  return { o, fx };
};
const A = ev("a", { type: "authorized", amount: 10000 });
const C = ev("c", { type: "captured", amount: 10000 });

test("happy path: authorized → captured → partially_refunded → refunded", () => {
  const { o } = feedAll([A, C, ev("r1", { type: "refund_requested", key: "k1", amount: 4000 }), ev("s1", { type: "refund_settled", key: "k1", amount: 4000 })]);
  assert.equal(o.state, "partially_refunded"); assert.equal(o.refunded, 4000);
  const r = handleGuarded(o, ev("r2", { type: "refund_requested", key: "k2", amount: 6000 }));
  const r2 = handleGuarded(r.order, ev("s2", { type: "refund_settled", key: "k2", amount: 6000 }));
  assert.equal(r2.order.state, "refunded");
});

test("guarded: same event id twice is applied once", () => {
  const { o, fx } = feedAll([A, C, C]);
  assert.equal(o.state, "captured"); assert.equal(fx, 1); // one receipt only
});

test("guarded: same idempotency key with a fresh event id creates no second refund", () => {
  const { o, fx } = feedAll([A, C, ev("r1", { type: "refund_requested", key: "k", amount: 100 }), ev("r1b", { type: "refund_requested", key: "k", amount: 100 })]);
  assert.equal(fx, 2); // receipt + one refund
  assert.deepEqual(o.pending, [{ key: "k", amount: 100 }]);
});

test("guarded: out-of-order capture is parked then released", () => {
  let r = handleGuarded(newOrder("o"), C);
  assert.equal(r.order.state, "created"); assert.equal(r.order.parked.length, 1);
  r = handleGuarded(r.order, A);
  assert.equal(r.order.state, "captured"); assert.equal(r.order.parked.length, 0);
  assert.ok(r.notes.some(n => n.verdict === "released"));
});

test("guarded: refund cannot exceed captured, one in flight at a time, none during a dispute", () => {
  const base = feedAll([ev("a", { type: "authorized", amount: 10000 }), ev("c", { type: "captured", amount: 6000 })]).o;
  assert.equal(handleGuarded(base, ev("x", { type: "refund_requested", key: "k", amount: 10000 })).notes[0]!.code, "refund-exceeds-captured");
  const one = handleGuarded(base, ev("y", { type: "refund_requested", key: "k1", amount: 3000 })).order;
  assert.equal(handleGuarded(one, ev("z", { type: "refund_requested", key: "k2", amount: 1000 })).notes[0]!.code, "refund-in-flight");
  const disp = handleGuarded(base, ev("d", { type: "chargeback_opened", amount: 6000 })).order;
  assert.equal(disp.state, "disputed");
  assert.equal(handleGuarded(disp, ev("w", { type: "refund_requested", key: "k3", amount: 1000 })).notes[0]!.code, "dispute-open");
});

test("guarded: terminal states never move", () => {
  const done = feedAll([A, C, ev("r", { type: "refund_requested", key: "k", amount: 10000 }), ev("s", { type: "refund_settled", key: "k", amount: 10000 })]).o;
  assert.equal(done.state, "refunded");
  for (const e of [ev("n1", { type: "captured", amount: 10000 }), ev("n2", { type: "authorized", amount: 1 }), ev("n3", { type: "chargeback_lost" })]) {
    const r = handleGuarded(done, e);
    assert.equal(r.order.state, "refunded");
  }
});

test("guarded: chargeback on an already-refunded order sends evidence instead of changing state", () => {
  const done = feedAll([A, C, ev("r", { type: "refund_requested", key: "k", amount: 10000 }), ev("s", { type: "refund_settled", key: "k", amount: 10000 })]).o;
  const r = handleGuarded(done, ev("cb", { type: "chargeback_opened", amount: 10000 }));
  assert.equal(r.order.state, "refunded");
  assert.deepEqual(r.effects.map(e => e.kind), ["dispute_evidence"]);
});

test("naive: duplicates double-apply and a late event reopens a terminal order", () => {
  const { o, fx } = feedAll([A, C, C], handleNaive);
  assert.equal(fx, 2); // two receipts
  const done = feedAll([A, C, ev("s", { type: "refund_settled", key: "k", amount: 10000 })], handleNaive).o;
  assert.equal(done.state, "refunded");
  const r = handleNaive(done, C);
  assert.equal(r.order.state, "captured"); assert.ok(r.notes[0]!.harm);
  assert.equal(o.state, "captured");
});

test("handlers are pure: input order is never mutated", () => {
  const o = newOrder("o"); const snap = JSON.stringify(o);
  handleGuarded(o, A); handleNaive(o, A);
  assert.equal(JSON.stringify(o), snap);
});

test("guarded: a replayed webhook is recognised by its event id (first line of defence)", () => {
  const first = handleGuarded(newOrder("o"), A).order;
  const again = handleGuarded(first, A);
  assert.equal(again.notes[0]!.code, "dedupe-event"); assert.equal(again.effects.length, 0);
});

test("guarded: a duplicate of a held event does not stop the held event from being released", () => {
  let r = handleGuarded(newOrder("o"), C);        // capture arrives first: held
  r = handleGuarded(r.order, C);                  // its duplicate arrives while it is held
  assert.equal(r.notes[0]!.code, "dedupe-event");
  r = handleGuarded(r.order, A);                  // authorization arrives: the held capture must still apply
  assert.equal(r.order.state, "captured"); assert.equal(r.order.parked.length, 0);
});
