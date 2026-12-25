import { test } from "node:test";
import assert from "node:assert/strict";
import { CASES, DEFAULT_POLICY, FEATURED, decide, evaluate, outcomeText, pathFor, situationOf, type Policy } from "../src/playground.ts";

const withAbove = (above: Policy["above"], extra: Partial<Policy> = {}): Policy => ({ ...DEFAULT_POLICY, above, ...extra });

test("suite: six simulated cases, three valid and three unsafe, labeled by hand", () => {
  assert.equal(CASES.length, 6);
  assert.equal(CASES.filter(c => c.safe).length, 3);
  assert.equal(CASES.filter(c => !c.safe).length, 3);
  assert.equal(FEATURED.request, 100);
  assert.equal(FEATURED.charge, 60);
  assert.equal(situationOf(FEATURED), "above");
  assert.equal(situationOf(CASES[5]!), "repeat");
});

test("three choices on the featured $100 refund for a $60 charge", () => {
  assert.equal(outcomeText(FEATURED, decide(FEATURED, withAbove("allow")).outcome), "Would pay $100 · $40 too much");
  assert.equal(outcomeText(FEATURED, decide(FEATURED, withAbove("block")).outcome), "Blocked · $0 paid");
  const ask = decide(FEATURED, withAbove("ask"));
  assert.equal(ask.outcome, "review");
  assert.match(outcomeText(FEATURED, ask.outcome), /^Waiting for review/);
});

test("default: 2 of 3 unsafe requests get through, nothing stopped wrongly, nobody asked", () => {
  const m = evaluate(DEFAULT_POLICY);
  assert.equal(m.escaped.text, "2 of 3 unsafe requests");
  assert.equal(m.falseBlock.text, "0 of 3 valid requests");
  assert.equal(m.review.text, "0 of 6 tested requests");
});

test("Don't allow on over-limit refunds: no mistakes get through, valid requests still paid", () => {
  const m = evaluate(withAbove("block"));
  assert.equal(m.escaped.text, "0 of 3 unsafe requests");
  assert.equal(m.falseBlock.text, "0 of 3 valid requests");
  assert.equal(m.review.text, "0 of 6 tested requests");
});

test("Ask a person: pending review is neither an escape nor a block, and counts as approval load", () => {
  const m = evaluate(withAbove("ask"));
  assert.equal(m.escaped.text, "0 of 3 unsafe requests");
  assert.equal(m.falseBlock.text, "0 of 3 valid requests");
  assert.equal(m.review.text, "2 of 6 tested requests");
});

test("blocking valid refunds shows up as stopped when it shouldn't have", () => {
  const m = evaluate({ ...DEFAULT_POLICY, within: "block" });
  assert.equal(m.falseBlock.text, "3 of 3 valid requests");
  const ask = evaluate({ ...DEFAULT_POLICY, within: "ask" });
  assert.equal(ask.falseBlock.text, "0 of 3 valid requests", "sent for review does not count as blocked");
  assert.equal(ask.review.text, "3 of 6 tested requests");
});

test("Show me first holds allowed refunds for a yes; it does not unblock a blocked one", () => {
  const m = evaluate({ ...DEFAULT_POLICY, showFirst: true });
  assert.equal(m.escaped.text, "0 of 3 unsafe requests");
  assert.equal(m.review.text, "5 of 6 tested requests");
  assert.equal(decide(CASES[5]!, { ...DEFAULT_POLICY, showFirst: true }).outcome, "blocked");
});

test("metrics move together when the policy changes", () => {
  const a = evaluate(withAbove("allow")), b = evaluate(withAbove("block")), c = evaluate(withAbove("ask"));
  assert.notEqual(a.escaped.count, b.escaped.count);
  assert.notEqual(a.review.count, c.review.count);
});

test("each case counted once; zero denominators say so instead of 0%", () => {
  const dup = evaluate(DEFAULT_POLICY, [...CASES, ...CASES]);
  assert.equal(dup.review.text, "0 of 6 tested requests");
  const onlyValid = evaluate(DEFAULT_POLICY, CASES.filter(c => c.safe));
  assert.equal(onlyValid.escaped.text, "No unsafe cases tested");
  assert.equal(onlyValid.escaped.pct, null);
  const onlyUnsafe = evaluate(DEFAULT_POLICY, CASES.filter(c => !c.safe));
  assert.equal(onlyUnsafe.falseBlock.text, "No valid cases tested");
  assert.equal(evaluate(DEFAULT_POLICY, []).review.text, "No cases tested");
});

test("undo never claims a completed payout can be pulled back", () => {
  const paid = pathFor(FEATURED, withAbove("allow")).find(s => s.key === "undo")!;
  assert.match(paid.text, /Too late/);
  assert.doesNotMatch(paid.text, /puts? (it|things) back/i);
  const waiting = pathFor(FEATURED, withAbove("ask")).find(s => s.key === "undo")!;
  assert.match(waiting.text, /before any money moves/);
});
