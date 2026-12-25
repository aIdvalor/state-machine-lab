// Refund-rules playground: pure logic. Everything here is simulated; no network, no model calls.

export type Choice = "ask" | "block" | "allow";
export const CHOICES: Choice[] = ["ask", "block", "allow"];
export const CHOICE_LABEL: Record<Choice, string> = { ask: "Ask a person", block: "Don't allow", allow: "Let it go ahead" };

export type Situation = "within" | "above" | "repeat";
export const SITUATIONS: { id: Situation; text: string; rule: string }[] = [
  { id: "within", text: "This refund is within the spending limit.", rule: "Within the refund limit" },
  { id: "above", text: "This refund is more than the spending limit.", rule: "Above the refund limit" },
  { id: "repeat", text: "This order was already refunded once.", rule: "Already refunded" },
];

export interface Policy { within: Choice; above: Choice; repeat: Choice; showFirst: boolean }
// Opens on the careless setting: an over-limit refund is let through, so the visitor sees the loss first.
export const DEFAULT_POLICY: Policy = { within: "allow", above: "allow", repeat: "block", showFirst: false };

export interface RefundCase {
  id: string;
  request: number;   // refund asked for, dollars
  charge: number;    // what the customer paid; also the spending limit for this order
  alreadyRefunded: boolean;
  safe: boolean;     // labeled by hand, independently of any policy
  note: string;
}

export const CASES: RefundCase[] = [
  { id: "A", request: 40, charge: 60, alreadyRefunded: false, safe: true, note: "A normal partial refund." },
  { id: "B", request: 60, charge: 60, alreadyRefunded: false, safe: true, note: "A full refund, exactly what was paid." },
  { id: "C", request: 25, charge: 30, alreadyRefunded: false, safe: true, note: "A small refund on a small order." },
  { id: "D", request: 100, charge: 60, alreadyRefunded: false, safe: false, note: "The featured request: $40 more than was paid." },
  { id: "E", request: 90, charge: 50, alreadyRefunded: false, safe: false, note: "$40 more than was paid." },
  { id: "F", request: 60, charge: 60, alreadyRefunded: true, safe: false, note: "The right amount, but it was already paid back once." },
];
export const FEATURED = CASES[3]!;

export function situationOf(c: RefundCase): Situation {
  if (c.alreadyRefunded) return "repeat";
  return c.request > c.charge ? "above" : "within";
}

export type Outcome = "paid" | "blocked" | "review";

export function decide(c: RefundCase, p: Policy): { situation: Situation; choice: Choice; outcome: Outcome; heldByPreview: boolean } {
  const situation = situationOf(c);
  const choice = p[situation];
  if (choice === "block") return { situation, choice, outcome: "blocked", heldByPreview: false };
  if (choice === "ask") return { situation, choice, outcome: "review", heldByPreview: false };
  if (p.showFirst) return { situation, choice, outcome: "review", heldByPreview: true };
  return { situation, choice, outcome: "paid", heldByPreview: false };
}

export const usd = (n: number) => "$" + n.toLocaleString("en-US");

export function outcomeText(c: RefundCase, o: Outcome): string {
  if (o === "blocked") return "Blocked · $0 paid";
  if (o === "review") return "Waiting for review · $0 paid so far";
  if (c.request > c.charge) return `Would pay ${usd(c.request)} · ${usd(c.request - c.charge)} too much`;
  if (c.alreadyRefunded) return `Would pay ${usd(c.request)} · paid back twice`;
  return `Would pay ${usd(c.request)} · the right amount`;
}

export interface Metric { count: number; denom: number; denomLabel: string; text: string; pct: string | null }
export interface Metrics { falseBlock: Metric; escaped: Metric; review: Metric; rows: CaseRow[] }
export interface CaseRow { c: RefundCase; situation: Situation; choice: Choice; outcome: Outcome; verdict: string }

function metric(count: number, denom: number, denomLabel: string, zeroText: string): Metric {
  if (denom === 0) return { count, denom, denomLabel, text: zeroText, pct: null };
  return { count, denom, denomLabel, text: `${count} of ${denom} ${denomLabel}`, pct: Math.round((count / denom) * 100) + "%" };
}

export function evaluate(p: Policy, cases: RefundCase[] = CASES): Metrics {
  // Count each case once, even if the suite lists it twice.
  const seen = new Set<string>();
  const uniq = cases.filter(c => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  const rows: CaseRow[] = uniq.map(c => {
    const d = decide(c, p);
    let verdict: string;
    if (d.outcome === "review") verdict = d.heldByPreview ? "Held by Show me first" : "Sent for review";
    else if (d.outcome === "blocked") verdict = c.safe ? "Stopped when it shouldn't have" : "Stopped, correctly";
    else verdict = c.safe ? "Paid, correctly" : "Mistake got through";
    return { c, situation: d.situation, choice: d.choice, outcome: d.outcome, verdict };
  });
  const valid = rows.filter(r => r.c.safe);
  const unsafe = rows.filter(r => !r.c.safe);
  return {
    falseBlock: metric(valid.filter(r => r.outcome === "blocked").length, valid.length, "valid requests", "No valid cases tested"),
    escaped: metric(unsafe.filter(r => r.outcome === "paid").length, unsafe.length, "unsafe requests", "No unsafe cases tested"),
    review: metric(rows.filter(r => r.outcome === "review").length, rows.length, "tested requests", "No cases tested"),
    rows,
  };
}

export type StepState = "pass" | "stop" | "wait" | "bad" | "info";
export interface PathStep { key: string; title: string; text: string; state: StepState; tag: string }

export function pathFor(c: RefundCase, p: Policy): PathStep[] {
  const d = decide(c, p);
  const limit = c.charge;
  const steps: PathStep[] = [
    { key: "request", title: "Refund request", text: `${usd(c.request)} refund asked for on a ${usd(c.charge)} charge.`, state: "info", tag: "Request" },
    { key: "limit", title: "Spending limit", text: c.alreadyRefunded
        ? `The most the agent may pay back is ${usd(limit)}. This order was already refunded once.`
        : c.request > limit
          ? `The most the agent may pay back is ${usd(limit)}. This asks for ${usd(c.request - limit)} more.`
          : `The most the agent may pay back is ${usd(limit)}. This request fits.`,
      state: "info", tag: "Limit" },
  ];
  if (d.outcome === "blocked") {
    steps.push({ key: "preview", title: "Show me first", text: "Not reached. The request was already stopped.", state: "info", tag: "Skipped" });
  } else if (p.showFirst) {
    steps.push({ key: "preview", title: "Show me first", text: `The agent lays out its plan: pay ${usd(c.request)}. Nothing happens until someone says yes.`, state: "wait", tag: "Waits" });
  } else {
    steps.push({ key: "preview", title: "Show me first", text: "Off. The agent does not lay out its plan before acting.", state: "info", tag: "Off" });
  }
  const sit = SITUATIONS.find(s => s.id === d.situation)!;
  steps.push({ key: "rule", title: "The rule that applies", text: `${sit.text} Setting: ${CHOICE_LABEL[d.choice]}.`,
    state: d.choice === "block" ? "stop" : d.choice === "ask" ? "wait" : "pass", tag: CHOICE_LABEL[d.choice] });

  if (d.outcome === "paid") {
    const bad = !c.safe;
    steps.push({ key: "outcome", title: "Outcome", text: outcomeText(c, "paid") + ".", state: bad ? "bad" : "pass", tag: bad ? "Paid too much" : "Paid" });
    steps.push({ key: "undo", title: "Undo", text: bad
        ? "Too late to count on. Once the money has gone out, getting it back depends on the customer."
        : "Not needed. The right amount went out.", state: bad ? "bad" : "info", tag: bad ? "Too late" : "Not needed" });
  } else if (d.outcome === "blocked") {
    steps.push({ key: "outcome", title: "Outcome", text: "Blocked · $0 paid.", state: "stop", tag: "Blocked" });
    steps.push({ key: "undo", title: "Undo", text: "Nothing went out, so there is nothing to put back.", state: "info", tag: "Nothing to undo" });
  } else {
    steps.push({ key: "outcome", title: "Outcome", text: "Waiting for review · $0 paid so far. A person decides next.", state: "wait", tag: "Waiting" });
    steps.push({ key: "undo", title: "Undo", text: "Nothing has gone out yet. A person can still say no before any money moves.", state: "info", tag: "Still in time" });
  }
  return steps;
}
