// "Build your own failure story": a short, validated list of palette codes -> a Scenario.
// Only codes from PALETTE are ever accepted, so a shared URL hash can never carry free text.
import type { Arrival, Scenario } from "./scenarios.ts";
import type { Ev } from "./core.ts";

export interface PaletteItem { code: string; label: string; single: boolean; plain: string }
export const PALETTE: PaletteItem[] = [
  { code: "r40",   label: "Refund request, $40",       single: false, plain: "a $40 refund request" },
  { code: "r100",  label: "Refund request, $100",      single: false, plain: "a $100 refund request" },
  { code: "ag2",   label: "Second agent refunds $70",  single: false, plain: "a second agent refunding $70 at the same moment" },
  { code: "dup",   label: "Duplicate webhook",         single: false, plain: "the last message delivered twice" },
  { code: "to",    label: "Timeout, then retry",       single: true,  plain: "a refund that times out and is retried" },
  { code: "lost",  label: "Settlement webhook lost",   single: true,  plain: "a refund confirmation that never arrives" },
  { code: "cb",    label: "Chargeback",                single: true,  plain: "a chargeback that the merchant loses" },
  { code: "stale", label: "Stale webhook later",       single: true,  plain: "an old capture webhook arriving late" },
  { code: "early", label: "Capture overtakes auth",    single: true,  plain: "the capture arriving before the authorization" },
  { code: "part",  label: "Partial capture, $60",      single: true,  plain: "only $60 of the $100 being captured" },
];
export const MIN_STEPS = 3;
export const MAX_STEPS = 6;
const BY_CODE = new Map(PALETTE.map(p => [p.code, p]));

export function validStory(codes: string[]): boolean {
  if (codes.length < MIN_STEPS || codes.length > MAX_STEPS) return false;
  const seen = new Set<string>();
  for (const c of codes) {
    const p = BY_CODE.get(c);
    if (!p) return false;
    if (p.single) { if (seen.has(c)) return false; seen.add(c); }
  }
  return true;
}

export const encodeStory = (codes: string[]): string => codes.join("-");

/** Parse "#story=r40-dup-cb". Returns null for anything that is not a valid story. */
export function parseStory(hash: string): string[] | null {
  const m = /^#story=([a-z0-9-]{1,80})$/.exec(hash);
  if (!m) return null;
  const codes = m[1]!.split("-");
  return validStory(codes) ? codes : null;
}

export function describeStory(codes: string[]): string {
  const parts = codes.map(c => BY_CODE.get(c)!.plain);
  return `Your scenario: a $100 order, then ${parts.join(", then ")}.`;
}

export function compose(codes: string[]): Scenario {
  const part = codes.includes("part"), early = codes.includes("early");
  const cap = part ? 6000 : 10000, auth = 10000;
  const A = (id: string, at: number, ev: Omit<Ev, "id"> | Record<string, unknown>): Arrival => ({ at, ev: { id, ...ev } as Ev });
  const authorized = A("a0", early ? 2 : 1, { type: "authorized", amount: auth });
  const captured = A("c0", early ? 1 : 2, { type: "captured", amount: cap });
  const arrivals: Arrival[] = [authorized, captured];
  let t = 4;
  let last: Arrival = captured;
  let lastRefundAt: number | null = null;
  codes.forEach((c, i) => {
    const refund = (amount: number, at: number) => {
      const a = A(`s${i}`, at, { type: "refund_requested", key: `k${i}`, amount });
      arrivals.push(a); last = a; lastRefundAt = at;
    };
    switch (c) {
      case "r40": refund(4000, t); t += 4; break;
      case "r100": refund(10000, t); t += 4; break;
      case "ag2": if (lastRefundAt !== null) refund(7000, lastRefundAt); else { refund(7000, t); t += 4; } break;
      case "dup": arrivals.push({ at: last.at + 1, ev: last.ev }); break;
      case "cb": {
        arrivals.push(A(`s${i}`, t, { type: "chargeback_opened", amount: cap }));
        arrivals.push(A(`s${i}x`, t + 3, { type: "chargeback_lost" }));
        t += 6; break;
      }
      case "stale": arrivals.push({ at: t + 8, ev: captured.ev }); t += 4; break;
      default: break; // to / lost / early / part change faults or the opening, not the event list
    }
  });
  return {
    id: "custom", title: "Your own scenario", blurb: describeStory(codes), arrivals,
    faults: { lostAcks: codes.includes("to") ? 1 : 0, settled: codes.includes("lost") ? "dropped" : "normal" },
  };
}

/** Deterministic random valid story, for property tests. */
export function randomStory(next: () => number): string[] {
  const len = MIN_STEPS + Math.floor(next() * (MAX_STEPS - MIN_STEPS + 1));
  const out: string[] = [];
  while (out.length < len) {
    const p = PALETTE[Math.floor(next() * PALETTE.length)]!;
    if (p.single && out.includes(p.code)) continue;
    out.push(p.code);
  }
  return out;
}
