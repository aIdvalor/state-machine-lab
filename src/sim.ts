// Deterministic fault-injection simulator. Same scenario + same mode => same timeline, always.
import { type BrokenGuard, type Effect, type Ev, type Order, type State, type Note, type GuardCode, TERMINAL, describe, handleGuarded, handleNaive, newOrder, usd } from "./core.ts";
import type { Scenario } from "./scenarios.ts";

export type Mode = "naive" | "guarded";
export type Actor = "app" | "webhook" | "provider" | "outbox" | "reconcile";
export type Who = "Customer" | "Merchant" | "Payment provider" | "Agent";
export interface TimelineEntry {
  tick: number; actor: Actor; who: Who; event: string; result: string;
  verdict: "ok" | "guard" | "harm" | "info"; code?: GuardCode; state: State;
}
export interface Exec { logicalId: string; kind: Effect["kind"]; amount: number; tick: number }
export interface Violation { rule: "over-refund" | "duplicate-effect" | "terminal-moved"; detail: string }
export interface Verdict { kind: "ok" | "overpaid" | "duplicate" | "stuck" | "corrupt"; lostCents: number; headline: string }
export interface RunResult {
  mode: Mode; scenarioId: string; broken: BrokenGuard | null;
  timeline: TimelineEntry[]; order: Order; execs: Exec[];
  capturedTruth: number; refundsPaid: number; chargebackLoss: number;
  violations: Violation[]; verdict: Verdict; guards: GuardCode[]; rawEvents: { tick: number; ev: Ev }[];
}

type Item =
  | { tick: number; n: number; kind: "arrive"; ev: Ev }
  | { tick: number; n: number; kind: "dispatch" }
  | { tick: number; n: number; kind: "naive-call"; effect: Effect; attempt: number }
  | { tick: number; n: number; kind: "reconcile" };

type DistOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;
const MAX_ATTEMPTS = 6;

export const capturedTruth = (sc: Scenario): number => {
  const c = sc.arrivals.find(a => a.ev.type === "captured")?.ev;
  return c && c.type === "captured" ? c.amount : 0;
};

export function whoOf(actor: Actor, event: string): Who {
  if (actor === "app") return "Agent";
  if (actor === "outbox" || actor === "reconcile") return "Merchant";
  if (actor === "provider") return "Payment provider";
  // webhooks from the provider, except a chargeback which starts with the customer
  if (/^Chargeback /.test(event)) return "Customer";
  return "Payment provider";
}

export function run(sc: Scenario, mode: Mode, broken: BrokenGuard | null = null): RunResult {
  const guarded = mode === "guarded";
  if (!guarded) broken = null;
  const agenda: Item[] = [];
  let n = 0;
  const push = (i: DistOmit<Item, "n">) => agenda.push({ ...i, n: n++ } as Item);
  for (const a of sc.arrivals) push({ tick: a.at, kind: "arrive", ev: a.ev });
  const lastArrival = Math.max(...sc.arrivals.map(a => a.at));
  if (guarded && broken !== "reconcile") push({ tick: lastArrival + 20, kind: "reconcile" });

  let order = newOrder("ord_1");
  const timeline: TimelineEntry[] = [];
  const rawEvents: { tick: number; ev: Ev }[] = [];
  const guards = new Set<GuardCode>();
  const execs: Exec[] = [];
  const seenKeys = new Set<string>();
  const callCount = new Map<string, number>();
  const execCount = new Map<string, number>();
  let evidenceCovered = 0;
  let refundsPaid = 0;
  const truth = capturedTruth(sc);
  const outbox: { effect: Effect; attempts: number; nextAt: number; done: boolean }[] = [];
  const transitions: { from: State; to: State; tick: number }[] = [];

  const log = (tick: number, actor: Actor, event: string, result: string, verdict: TimelineEntry["verdict"], code?: GuardCode) => {
    if (code) guards.add(code);
    timeline.push({ tick, actor, who: whoOf(actor, event), event, result, verdict, code, state: order.state });
  };
  const label = (e: Effect): string =>
    e.kind === "refund" ? `Refund ${usd(e.amount)} sent to provider (key ${e.id})`
    : e.kind === "receipt_email" ? "Receipt email sent"
    : e.kind === "dispute_evidence" ? `Dispute evidence sent: ${usd(e.covered)} already refunded` : "Authorization released";

  /** The simulated payment provider. Returns whether a real execution happened and whether the caller saw an ack. */
  function provider(e: Effect, key: string | null, tick: number) {
    const calls = (callCount.get(e.id) ?? 0) + 1; callCount.set(e.id, calls);
    const ackLost = e.kind === "refund" && calls <= sc.faults.lostAcks;
    if (key && seenKeys.has(key)) return { executed: false, ackLost, first: false };
    seenKeys.add(e.id); // recorded even when the key is not enforced, so reconciliation can still see the payout
    if (key) seenKeys.add(key);
    const count = (execCount.get(e.id) ?? 0) + 1; execCount.set(e.id, count);
    const amount = e.kind === "refund" ? e.amount : 0;
    execs.push({ logicalId: e.id, kind: e.kind, amount, tick });
    if (e.kind === "refund") refundsPaid += amount;
    if (e.kind === "dispute_evidence") evidenceCovered = Math.max(evidenceCovered, e.covered);
    if (e.kind === "refund" && sc.faults.settled !== "dropped") {
      const ev: Ev = { id: `wh:${e.id}:${count}`, type: "refund_settled", key: e.id, amount };
      push({ tick: tick + 2, kind: "arrive", ev });
      if (sc.faults.settled === "duplicate") push({ tick: tick + 3, kind: "arrive", ev });
    }
    return { executed: true, ackLost, first: count === 1 };
  }

  function harmOf(e: Effect, tick: number): string | null {
    const c = execCount.get(e.id) ?? 0;
    if (e.kind === "refund") {
      if (c > 1) return `Second payout for the same request: ${usd(e.amount)} paid again`;
      if (refundsPaid > truth) return `Paid out ${usd(refundsPaid)} but only ${usd(truth)} was ever captured`;
    }
    if (e.kind === "receipt_email" && c > 1) return "Customer got a duplicate receipt";
    return null;
  }

  function callNaive(e: Effect, tick: number, attempt: number) {
    const r = provider(e, null, tick);
    const harm = r.executed ? harmOf(e, tick) : null;
    const lost = r.ackLost ? "; confirmation lost (timeout)" : "";
    log(tick, "provider", label(e), harm ?? `Executed${lost}`, harm ? "harm" : "ok");
    if (r.ackLost && attempt < 3) push({ tick: tick + 1, kind: "naive-call", effect: e, attempt: attempt + 1 });
    if (e.kind === "refund" && sc.faults.settled === "dropped") log(tick, "provider", "Settlement webhook", "Never delivered", "info");
  }

  function dispatch(tick: number) {
    for (const o of outbox) {
      if (o.done || o.nextAt > tick) continue;
      const r = provider(o.effect, broken === "idempotency-key" ? null : o.effect.id, tick);
      o.attempts++;
      const retry = o.attempts > 1;
      if (!r.executed) {
        log(tick, "outbox", label(o.effect), "Provider recognised the idempotency key: no second payout", "guard", "provider-key");
      } else {
        const lost = r.ackLost ? "; confirmation lost (timeout), will retry with the same key" : "";
        const code: GuardCode | undefined = r.ackLost ? "outbox-retry" : o.effect.kind === "dispute_evidence" ? "evidence" : undefined;
        log(tick, "outbox", label(o.effect), `${retry ? "Retry executed" : "Executed"}${lost}`, code ? "guard" : "ok", code);
        if (o.effect.kind === "refund" && sc.faults.settled === "dropped" && r.first) log(tick, "provider", "Settlement webhook", "Never delivered", "info");
      }
      if (r.ackLost && o.attempts < MAX_ATTEMPTS) { o.nextAt = tick + 2; push({ tick: tick + 2, kind: "dispatch" }); } else o.done = true;
    }
  }

  function feed(tick: number, ev: Ev, actor: Actor) {
    const r = guarded ? handleGuarded(order, ev, broken) : handleNaive(order, ev);
    const prev = order.state;
    order = r.order;
    for (const note of r.notes) {
      const v: TimelineEntry["verdict"] = note.harm ? "harm" : note.code ? "guard" : "ok";
      log(tick, actor, describe(note.ev), note.harm ? `${note.text}. ${note.harm}` : note.text, v, note.code);
    }
    if (order.state !== prev) transitions.push({ from: prev, to: order.state, tick });
    for (const e of r.effects) {
      if (guarded) { outbox.push({ effect: e, attempts: 0, nextAt: tick + 1, done: false }); push({ tick: tick + 1, kind: "dispatch" }); }
      else callNaive(e, tick, 1);
    }
  }

  while (agenda.length) {
    agenda.sort((a, b) => a.tick - b.tick || a.n - b.n);
    const it = agenda.shift()!;
    switch (it.kind) {
      case "arrive": {
        rawEvents.push({ tick: it.tick, ev: it.ev });
        const actor: Actor = it.ev.type === "refund_requested" ? "app" : "webhook";
        feed(it.tick, it.ev, actor); break;
      }
      case "dispatch": dispatch(it.tick); break;
      case "naive-call": callNaive(it.effect, it.tick, it.attempt); break;
      case "reconcile": {
        const recon = order.pending.find(p => seenKeys.has(p.key));
        if (recon) {
          const ev: Ev = { id: `recon:${recon.key}`, type: "refund_settled", key: recon.key, amount: recon.amount };
          const before = timeline.length;
          feed(it.tick, ev, "reconcile");
          for (const t of timeline.slice(before)) { t.actor = "reconcile"; t.code = "reconcile"; t.verdict = "guard"; t.event = "Reconciliation job compares books with provider ledger"; t.result = `Found refund ${ev.key} paid at the provider but never recorded; recorded it. ${t.result}`; }
          guards.add("reconcile");
        } else if (order.pending.length) {
          for (const o of outbox) if (!o.done) o.nextAt = it.tick;
          push({ tick: it.tick, kind: "dispatch" });
          log(it.tick, "reconcile", "Reconciliation job compares books with provider ledger", "Refund still unpaid; pushed it back through the outbox", "guard", "reconcile");
        } else log(it.tick, "reconcile", "Reconciliation job compares books with provider ledger", "Books match the provider ledger", "info");
        break;
      }
    }
  }

  // Card network settles any lost dispute; evidence of earlier refunds reduces what it takes.
  const opened = sc.arrivals.find(a => a.ev.type === "chargeback_opened")?.ev;
  const lost = sc.arrivals.some(a => a.ev.type === "chargeback_lost");
  const chargebackLoss = opened && opened.type === "chargeback_opened" && lost ? opened.amount - Math.min(opened.amount, evidenceCovered) : 0;
  if (opened && lost) {
    const total = refundsPaid + chargebackLoss;
    const bad = total > truth;
    const finalTick = timeline.length ? timeline[timeline.length - 1]!.tick : 0;
    const covered = evidenceCovered > 0 ? ` (evidence of ${usd(evidenceCovered)} already refunded was accepted)` : " (no evidence of the refund was sent)";
    log(finalTick, "provider", "Card network settles the dispute", bad
      ? `Takes back ${usd(chargebackLoss)}${covered}. Total out ${usd(total)} on a ${usd(truth)} sale`
      : `Takes back ${usd(chargebackLoss)}${covered}. Total out ${usd(total)} on a ${usd(truth)} sale`, bad ? "harm" : "ok");
  }

  const violations = checkInvariants({ execs, truth, chargebackLoss, transitions, order });
  const verdict = judge({ violations, order, execs, refundsPaid, truth, chargebackLoss, sc });
  return { mode, scenarioId: sc.id, broken, timeline, order, execs, capturedTruth: truth, refundsPaid, chargebackLoss, violations, verdict, guards: [...guards], rawEvents };
}

// ───────────────────────── invariants ─────────────────────────

export function checkInvariants(a: {
  execs: Exec[]; truth: number; chargebackLoss: number;
  transitions: { from: State; to: State; tick: number }[]; order: Order;
}): Violation[] {
  const v: Violation[] = [];
  const refunds = a.execs.filter(e => e.kind === "refund").reduce((s, e) => s + e.amount, 0);
  if (refunds + a.chargebackLoss > a.truth)
    v.push({ rule: "over-refund", detail: `${usd(refunds)} refunded + ${usd(a.chargebackLoss)} lost to chargeback > ${usd(a.truth)} captured` });
  const per = new Map<string, number>();
  for (const e of a.execs) per.set(e.logicalId, (per.get(e.logicalId) ?? 0) + 1);
  for (const [id, c] of per) if (c > 1) v.push({ rule: "duplicate-effect", detail: `${id} executed ${c} times` });
  for (const t of a.transitions)
    if (TERMINAL.includes(t.from)) v.push({ rule: "terminal-moved", detail: `${t.from} → ${t.to} at t=${t.tick}` });
  return v;
}

/** Concrete guarded outcome per named story; other stories get a plain fallback. */
const OK_HEADLINES: Record<string, (paid: number, truth: number) => string> = {
  "duplicate-webhook": paid => `Correct: duplicate ignored, ${usd(paid)} refunded once`,
  "out-of-order": paid => `Correct: early capture held, ${usd(paid)} refunded once`,
  "timeout-retry": paid => `Correct: retry blocked, ${usd(paid)} refunded once`,
  "lost-webhook": paid => `Correct: missing settlement found, ${usd(paid)} refunded once`,
  "partial-capture": (_paid, truth) => `Correct: blocked a $100 refund on a ${usd(truth)} charge`,
  "refund-vs-chargeback": paid => `Correct: ${usd(paid)} refunded once, dispute took $0 more`,
  "stale-after-terminal": paid => `Correct: ${usd(paid)} refunded once, late webhook ignored`,
  "two-agents": paid => `Correct: second refund held, ${usd(paid)} refunded once`,
};
function okHeadline(sc: Scenario, paid: number, truth: number): string {
  const f = OK_HEADLINES[sc.id];
  if (f) return f(paid, truth);
  return paid > 0 ? `Correct: ${usd(paid)} refunded once` : "Correct: blocked invalid payout";
}

function judge(a: { violations: Violation[]; order: Order; execs: Exec[]; refundsPaid: number; truth: number; chargebackLoss: number; sc: Scenario }): Verdict {
  const { violations, order } = a;
  let dupExtra = 0;
  const seen = new Set<string>();
  for (const e of a.execs) { if (seen.has(e.logicalId)) dupExtra += e.amount; seen.add(e.logicalId); }
  const over = Math.max(0, a.refundsPaid + a.chargebackLoss - a.truth);
  const lost = Math.max(over, dupExtra);
  if (lost > 0) return { kind: "overpaid", lostCents: lost, headline: `Paid out ${usd(lost)} too much` };
  if (violations.some(x => x.rule === "terminal-moved")) return { kind: "corrupt", lostCents: 0, headline: "A finished order was reopened" };
  if (violations.some(x => x.rule === "duplicate-effect")) return { kind: "duplicate", lostCents: 0, headline: "Sent the customer duplicates" };
  const regressed = (order.state === "created" || order.state === "authorized") && a.truth > 0;
  if (order.pending.length || order.parked.length > 0 || regressed)
    return { kind: "stuck", lostCents: 0, headline: order.pending.length ? "Stuck: refund never confirmed" : "Stuck: order can't move forward" };
  const paid = a.refundsPaid;
  return { kind: "ok", lostCents: 0, headline: okHeadline(a.sc, paid, a.truth) };
}

export const runBoth = (sc: Scenario, broken: BrokenGuard | null = null) => ({ naive: run(sc, "naive"), guarded: run(sc, "guarded", broken) });

export interface Impact { id: string; title: string; headline: string; lostCents: number; kind: Verdict["kind"] }
/** Named scenarios that fail when a given guard is switched off. */
export function impact(broken: BrokenGuard, scenarios: Scenario[]): Impact[] {
  const out: Impact[] = [];
  for (const sc of scenarios) {
    const g = run(sc, "guarded", broken);
    if (g.verdict.kind !== "ok") out.push({ id: sc.id, title: sc.title, headline: g.verdict.headline, lostCents: g.verdict.lostCents, kind: g.verdict.kind });
  }
  return out;
}

