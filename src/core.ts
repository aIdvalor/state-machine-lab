// Typed core: states, events, guarded transitions, an idempotent handler, and a naive twin for contrast.
// Pure functions only: (order, event) -> (new order, effects, notes). No clocks, no I/O.

export type State =
  | "created" | "authorized" | "captured" | "partially_refunded" | "refunded"
  | "disputed" | "charged_back" | "voided" | "failed";

export const TERMINAL: readonly State[] = ["refunded", "charged_back", "voided", "failed"];
export const isTerminal = (s: State): boolean => TERMINAL.includes(s);

export type EvBody =
  | { type: "authorized"; amount: number }
  | { type: "auth_declined" }
  | { type: "captured"; amount: number }
  | { type: "void_requested" }
  | { type: "refund_requested"; key: string; amount: number }
  | { type: "refund_settled"; key: string; amount: number }
  | { type: "chargeback_opened"; amount: number }
  | { type: "chargeback_won" }
  | { type: "chargeback_lost" };
export type Ev = EvBody & { id: string };

/** Side effects the machine asks the outside world to perform. `id` is the logical identity (also the idempotency key). */
export type Effect =
  | { kind: "refund"; id: string; amount: number }
  | { kind: "receipt_email"; id: string }
  | { kind: "dispute_evidence"; id: string; covered: number }
  | { kind: "release_auth"; id: string };

export interface Order {
  id: string;
  state: State;
  authorized: number;
  captured: number;
  refunded: number;
  pending: { key: string; amount: number }[]; // refunds in flight
  disputeAmount: number;
  disputeCovered: number; // part of a dispute already covered by refunds (sent as evidence)
  seen: string[];   // processed event ids
  keys: string[];   // accepted refund idempotency keys
  parked: Ev[];     // events that arrived before their prerequisites
}

export type GuardCode =
  | "dedupe-event" | "dedupe-key" | "parked" | "released" | "refund-exceeds-captured" | "refund-in-flight"
  | "dispute-open" | "terminal" | "stale" | "capture-exceeds-auth" | "bad-amount" | "unknown-refund"
  | "evidence" | "provider-key" | "outbox-retry" | "reconcile";

/** Guards the visitor can switch off, one at a time, to see which story then fails. */
export type BrokenGuard =
  | "refund-cap"
  | "one-in-flight"
  | "terminal"
  | "idempotency-key"
  | "hold-early"
  | "reconcile"
  | "evidence";

export interface Note {
  ev: Ev;
  verdict: "applied" | "duplicate" | "parked" | "rejected" | "released";
  code?: GuardCode;
  text: string;
  harm?: string; // naive, or a broken guard: what went wrong
}
export interface StepResult { order: Order; effects: Effect[]; notes: Note[] }

export const newOrder = (id: string): Order => ({
  id, state: "created", authorized: 0, captured: 0, refunded: 0, pending: [],
  disputeAmount: 0, disputeCovered: 0, seen: [], keys: [], parked: [],
});

export const usd = (c: number): string => `$${c % 100 === 0 ? c / 100 : (c / 100).toFixed(2)}`;

export function describe(e: Ev): string {
  switch (e.type) {
    case "authorized": return `Authorized ${usd(e.amount)}`;
    case "auth_declined": return "Card declined";
    case "captured": return `Captured ${usd(e.amount)}`;
    case "void_requested": return "Void requested";
    case "refund_requested": return `Refund requested ${usd(e.amount)} (key ${e.key})`;
    case "refund_settled": return `Refund settled ${usd(e.amount)} (key ${e.key})`;
    case "chargeback_opened": return `Chargeback opened ${usd(e.amount)}`;
    case "chargeback_won": return "Chargeback won";
    case "chargeback_lost": return "Chargeback lost";
  }
}

// ───────────────────────── guarded (idempotent) machine ─────────────────────────

type Decision = { kind: "apply" } | { kind: "park" | "duplicate" | "reject"; code: GuardCode; text: string };
const apply: Decision = { kind: "apply" };
const stale = (o: Order, broken: BrokenGuard | null): Decision =>
  isTerminal(o.state)
    ? (broken === "terminal"
      ? apply
      : { kind: "reject", code: "terminal", text: `Order is already ${o.state}; a finished order never moves again` })
    : { kind: "reject", code: "stale", text: `Too late: order is already ${o.state}` };

const pendingTotal = (o: Order): number => o.pending.reduce((s, p) => s + p.amount, 0);

export function decide(o: Order, e: Ev, broken: BrokenGuard | null = null): Decision {
  if (o.seen.includes(e.id) || o.parked.some(p => p.id === e.id))
    return { kind: "duplicate", code: "dedupe-event", text: "Already processed this event id; ignored" };
  const tooEarly = (text: string): Decision =>
    broken === "hold-early"
      ? { kind: "reject", code: "stale", text: text.replace("held until it is ready", "dropped because hold-until-ready is off") }
      : { kind: "park", code: "parked", text };
  const s = o.state;
  switch (e.type) {
    case "authorized":
    case "auth_declined":
      return s === "created" ? apply : stale(o, broken);
    case "captured":
      if (s === "created") return tooEarly("Arrived before the authorization; held until it is ready");
      if (s !== "authorized") return stale(o, broken);
      if (e.amount > o.authorized) return { kind: "reject", code: "capture-exceeds-auth", text: `Capture ${usd(e.amount)} exceeds authorization ${usd(o.authorized)}` };
      return apply;
    case "void_requested":
      if (s === "created") return tooEarly("Arrived before the authorization; held until it is ready");
      return s === "authorized" ? apply : stale(o, broken);
    case "refund_requested": {
      if (o.keys.includes(e.key) && broken !== "idempotency-key")
        return { kind: "duplicate", code: "dedupe-key", text: `Idempotency key ${e.key} already used; no second refund` };
      if (e.amount <= 0) return { kind: "reject", code: "bad-amount", text: "Refund amount must be positive" };
      if (s === "created" || s === "authorized") return tooEarly("Nothing captured yet; held until the capture lands");
      if (s === "disputed") return { kind: "reject", code: "dispute-open", text: "A chargeback is open; refunds are blocked so money isn't paid out twice" };
      if (isTerminal(s)) {
        const term = stale(o, broken);
        if (term.kind !== "apply") return term;
        // terminal is off: still honour the refund cap and one-in-flight
      }
      if (o.pending.length && broken !== "one-in-flight")
        return { kind: "reject", code: "refund-in-flight", text: `Refund ${o.pending[0]!.key} is still in flight; one at a time` };
      const refundable = o.captured - o.refunded;
      if (e.amount > refundable && broken !== "refund-cap")
        return { kind: "reject", code: "refund-exceeds-captured", text: `Refund ${usd(e.amount)} exceeds what is left to refund (${usd(refundable)})` };
      return apply;
    }
    case "refund_settled":
      if (o.pending.some(p => p.key === e.key)) return apply;
      if (o.keys.includes(e.key)) return { kind: "duplicate", code: "dedupe-key", text: `Refund ${e.key} is already recorded; ignored` };
      return { kind: "reject", code: "unknown-refund", text: `No refund with key ${e.key} was ever requested` };
    case "chargeback_opened":
      if (s === "captured" || s === "partially_refunded" || s === "refunded") return apply;
      if (s === "created" || s === "authorized") return tooEarly("Nothing captured yet; held until the capture lands");
      if (s === "disputed") return { kind: "duplicate", code: "dedupe-event", text: "A dispute is already open" };
      return stale(o, broken);
    case "chargeback_won":
    case "chargeback_lost":
      if (s === "disputed" || (s === "refunded" && o.disputeAmount > 0)) return apply;
      if (s === "created" || s === "authorized" || s === "captured" || s === "partially_refunded")
        return tooEarly("Arrived before the dispute was opened; held until it is ready");
      return stale(o, broken);
  }
}

function applyGuarded(o: Order, e: Ev, fx: Effect[], broken: BrokenGuard | null): string {
  const from = o.state;
  switch (e.type) {
    case "authorized": o.state = "authorized"; o.authorized = e.amount; break;
    case "auth_declined": o.state = "failed"; break;
    case "captured": o.state = "captured"; o.captured = e.amount; fx.push({ kind: "receipt_email", id: `receipt:${o.id}` }); break;
    case "void_requested": o.state = "voided"; fx.push({ kind: "release_auth", id: `release:${o.id}` }); break;
    case "refund_requested":
      o.pending.push({ key: e.key, amount: e.amount });
      if (!o.keys.includes(e.key)) o.keys.push(e.key);
      fx.push({ kind: "refund", id: e.key, amount: e.amount }); break;
    case "refund_settled": {
      const i = o.pending.findIndex(p => p.key === e.key);
      const item = i >= 0 ? o.pending.splice(i, 1)[0] : undefined;
      o.refunded += item?.amount ?? e.amount;
      if (o.state === "captured" || o.state === "partially_refunded") o.state = o.refunded >= o.captured ? "refunded" : "partially_refunded";
      break;
    }
    case "chargeback_opened": {
      o.disputeAmount = e.amount;
      o.disputeCovered = Math.min(e.amount, o.refunded + pendingTotal(o));
      if (o.disputeCovered > 0 && broken !== "evidence") fx.push({ kind: "dispute_evidence", id: `evidence:${o.id}`, covered: o.disputeCovered });
      if (o.state === "captured" || o.state === "partially_refunded") o.state = "disputed";
      break;
    }
    case "chargeback_won":
      if (o.state === "disputed") o.state = o.refunded >= o.captured ? "refunded" : o.refunded > 0 ? "partially_refunded" : "captured";
      break;
    case "chargeback_lost":
      if (o.state === "disputed") o.state = "charged_back";
      break;
  }
  return o.state === from ? `Books updated; state stays ${o.state}` : `Moved ${from} → ${o.state}`;
}

export function handleGuarded(input: Order, ev: Ev, broken: BrokenGuard | null = null): StepResult {
  const o = structuredClone(input);
  const effects: Effect[] = [];
  const notes: Note[] = [];
  const attempt = (e: Ev, released: boolean): "done" | "parked" => {
    const d = decide(o, e, broken);
    if (d.kind === "park") {
      if (!released) { o.parked.push(e); notes.push({ ev: e, verdict: "parked", code: d.code, text: d.text }); }
      return "parked";
    }
    if (d.kind !== "duplicate") o.seen.push(e.id); // a duplicate of a *held* event must not mark it as done
    if (d.kind === "apply") {
      const text = applyGuarded(o, e, effects, broken);
      notes.push({ ev: e, verdict: released ? "released" : "applied", code: released ? "released" : undefined, text: released ? `Released from hold. ${text}` : text });
    } else {
      const dropped = broken === "hold-early" && /dropped because hold-until-ready is off/.test(d.text);
      notes.push({
        ev: e, verdict: d.kind === "duplicate" ? "duplicate" : "rejected", code: d.code, text: d.text,
        harm: dropped ? "The event was dropped instead of held, so a later step may get stuck" : undefined,
      });
    }
    return "done";
  };
  attempt(ev, false);
  for (let progress = true; progress;) {
    progress = false;
    const queue = o.parked; o.parked = [];
    for (const p of queue) { if (attempt(p, true) === "parked") o.parked.push(p); else progress = true; }
  }
  return { order: o, effects, notes };
}

// ───────────────────────── naive machine: "last webhook wins" ─────────────────────────

export function handleNaive(input: Order, e: Ev): StepResult {
  const o = structuredClone(input);
  const effects: Effect[] = [];
  const from = o.state;
  let text = "";
  let harm: string | undefined;
  let next: State = o.state;
  switch (e.type) {
    case "authorized": next = "authorized"; o.authorized = e.amount; break;
    case "auth_declined": next = "failed"; break;
    case "captured": next = "captured"; o.captured = e.amount; effects.push({ kind: "receipt_email", id: `receipt:${o.id}` }); break;
    case "void_requested": next = "voided"; effects.push({ kind: "release_auth", id: `release:${o.id}` }); break;
    case "refund_requested":
      if (o.state === "captured" || o.state === "partially_refunded" || o.state === "disputed") {
        o.pending = [{ key: e.key, amount: e.amount }];
        effects.push({ kind: "refund", id: e.key, amount: e.amount });
        text = "Refund sent to the payment provider";
      } else { text = `Error: cannot refund from state "${o.state}"; request dropped`; harm = "Refund dropped: the customer is left waiting"; }
      break;
    case "refund_settled":
      o.refunded += e.amount; o.pending = [];
      next = o.refunded >= o.captured ? "refunded" : "partially_refunded"; break;
    case "chargeback_opened": next = "disputed"; o.disputeAmount = e.amount; break;
    case "chargeback_won": next = "captured"; break;
    case "chargeback_lost": next = "charged_back"; break;
  }
  if (isTerminal(from) && next !== from) harm = `A finished order (${from}) was overwritten to "${next}"`;
  o.state = next;
  if (!text) text = o.state === from ? "No state change" : `Moved ${from} → ${o.state}`;
  o.seen.push(e.id);
  return { order: o, effects, notes: [{ ev: e, verdict: "applied", text, harm }] };
}
