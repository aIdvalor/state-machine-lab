import type { Ev } from "./core.ts";

export type SettledDelivery = "normal" | "duplicate" | "dropped";
export interface Faults { lostAcks: number; settled: SettledDelivery }
export interface Arrival { at: number; ev: Ev }
export interface Scenario {
  id: string;
  title: string;
  blurb: string;     // one sentence: what goes wrong
  arrivals: Arrival[];
  faults: Faults;
}

type DistOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;
const A = (id: string, at: number, ev: DistOmit<Ev, "id">): Arrival => ({ at, ev: { id, ...ev } as Ev });
const base = (cap = 10000, auth = 10000): Arrival[] => [
  A("e1", 1, { type: "authorized", amount: auth }),
  A("e2", 2, { type: "captured", amount: cap }),
];
const ok: Faults = { lostAcks: 0, settled: "normal" };

export const SCENARIOS: Scenario[] = [
  { id: "duplicate-webhook", title: "Duplicate webhooks",
    blurb: "The payment provider delivers the same webhooks twice, and a support tool retries the refund.",
    faults: ok,
    arrivals: [...base(), A("e2", 3, { type: "captured", amount: 10000 }),
      A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 }),
      A("e3", 6, { type: "refund_requested", key: "r1", amount: 4200 }),
      A("e3b", 10, { type: "refund_requested", key: "r1", amount: 4200 })] },
  { id: "out-of-order", title: "Events out of order",
    blurb: "The capture webhook overtakes the authorization, so the order sees events in the wrong order.",
    faults: ok,
    arrivals: [A("e2", 1, { type: "captured", amount: 10000 }), A("e1", 2, { type: "authorized", amount: 10000 }),
      A("e3", 6, { type: "refund_requested", key: "r1", amount: 4200 })] },
  { id: "timeout-retry", title: "Timeout, then retry",
    blurb: "The refund goes through but the confirmation is lost, so the system retries.",
    faults: { lostAcks: 1, settled: "normal" },
    arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 })] },
  { id: "lost-webhook", title: "Settlement webhook never arrives",
    blurb: "The refund succeeds at the provider, but the 'refund settled' message is never delivered.",
    faults: { lostAcks: 0, settled: "dropped" },
    arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 })] },
  { id: "partial-capture", title: "Partial capture, full refund",
    blurb: "Only $60 of a $100 authorization was captured, but the customer is refunded the $100 order total.",
    faults: ok,
    arrivals: [...base(6000, 10000), A("e3", 5, { type: "refund_requested", key: "r1", amount: 10000 })] },
  { id: "refund-vs-chargeback", title: "Refund races a chargeback",
    blurb: "The customer is refunded in full, then also disputes the charge with their bank and wins.",
    faults: ok,
    arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 10000 }),
      A("e4", 9, { type: "chargeback_opened", amount: 10000 }), A("e5", 13, { type: "chargeback_lost" })] },
  { id: "stale-after-terminal", title: "Stale webhook after refund",
    blurb: "A delayed copy of the old 'captured' webhook arrives after the order was fully refunded.",
    faults: ok,
    arrivals: [...base(), A("e3", 4, { type: "refund_requested", key: "r1", amount: 10000 }),
      A("e2-late", 12, { type: "captured", amount: 10000 }),
      A("e6", 14, { type: "refund_requested", key: "r2", amount: 10000 })] },
  { id: "two-agents", title: "Two agents, one order",
    blurb: "Two support agents refund the same $100 order at the same moment, $70 each.",
    faults: ok,
    arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 7000 }),
      A("e4", 5, { type: "refund_requested", key: "r2", amount: 7000 })] },
];

// ───────────────────────── seeded perturbation ─────────────────────────

/** mulberry32: tiny deterministic PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Same story, different bad day: jitter delivery times, duplicate webhooks, retry with fresh ids, lose acks. */
export function perturb(sc: Scenario, seed: number): Scenario {
  const r = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const arrivals: Arrival[] = [];
  for (const a of sc.arrivals) {
    arrivals.push({ at: Math.max(1, a.at + int(-3, 3)), ev: a.ev });
    if (r() < 0.25) arrivals.push({ at: Math.max(1, a.at + int(1, 5)), ev: a.ev });
    if (a.ev.type === "refund_requested" && r() < 0.2)
      arrivals.push({ at: a.at + int(1, 6), ev: { ...a.ev, id: `${a.ev.id}-retry` } });
  }
  const settled = (["normal", "duplicate", "dropped"] as const)[int(0, 2)]!;
  return { ...sc, arrivals, faults: { lostAcks: int(0, 2), settled } };
}

/** A random but plausible order story, for property tests. */
export function randomScenario(seed: number): Scenario {
  const r = rng(seed * 7919 + 13);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const auth = [5000, 10000, 12500][int(0, 2)]!;
  const cap = r() < 0.5 ? auth : Math.round(auth * 0.6);
  const arrivals: Arrival[] = base(cap, auth);
  const nRefunds = int(0, 3);
  for (let i = 1; i <= nRefunds; i++)
    arrivals.push(A(`rf${i}`, 3 + i * 3, { type: "refund_requested", key: `k${i}`, amount: int(10, auth / 100 + 20) * 100 }));
  const cb = int(0, 2);
  if (cb > 0) {
    const t = int(5, 14);
    arrivals.push(A("cb1", t, { type: "chargeback_opened", amount: r() < 0.5 ? cap : Math.round(cap / 2) }));
    arrivals.push(A("cb2", t + int(2, 6), cb === 1 ? { type: "chargeback_lost" } : { type: "chargeback_won" }));
  }
  return { id: `random-${seed}`, title: `Random story ${seed}`, blurb: "", arrivals, faults: ok };
}
