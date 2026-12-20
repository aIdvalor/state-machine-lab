// Pure helpers for the unified step scrubber: align the lanes on one shared clock (ticks),
// work out Before → Proposed → outcome for each record, and find where lanes diverge.
import type { GuardCode } from "./core.ts";
import type { TimelineEntry } from "./sim.ts";
import { GUARD_INFO } from "./guards.ts";

export interface Lane { id: "naive" | "guarded" | "fork"; label: string; timeline: TimelineEntry[] }
export interface Step { tick: number; cells: TimelineEntry[][] }

/** One step per distinct tick across all lanes, in clock order. Each cell holds that lane's records at that tick. */
export function alignSteps(lanes: Lane[]): Step[] {
  const ticks = [...new Set(lanes.flatMap(l => l.timeline.map(t => t.tick)))].sort((a, b) => a - b);
  return ticks.map(tick => ({ tick, cells: lanes.map(l => l.timeline.filter(t => t.tick === tick)) }));
}

const name = (s: string) => s.replaceAll("_", " ");

const MOVE = /Moved ([a-z_]+) → ([a-z_]+)/;
const STAYS = /state stays ([a-z_]+)/;

/**
 * The state a record itself ends in, read from its own text. A record's stored `state` is the
 * state after everything in that delivery, so when a held event is released in the same
 * delivery, the releasing record (e.g. "Moved created → authorized") would otherwise show
 * the later state ("captured").
 */
export function afterState(tl: TimelineEntry[], i: number): string {
  const m = MOVE.exec(tl[i]!.result); if (m) return m[2]!;
  const s = STAYS.exec(tl[i]!.result); if (s) return s[1]!;
  return tl[i]!.state;
}

/** State just before record `i`, read from the record's own transition when it names one. */
export function beforeState(tl: TimelineEntry[], i: number): string {
  const t = tl[i]!;
  const m = MOVE.exec(t.result); if (m) return m[1]!;
  const s = STAYS.exec(t.result); if (s) return s[1]!;
  if (i === 0) return "created";
  return afterState(tl, i - 1);
}

export type Outcome = "Allowed" | "Blocked" | "Held";
export function outcomeOf(t: TimelineEntry): Outcome {
  if (t.code === "parked" || /^Arrived before|^Nothing captured yet; held/.test(t.result)) return "Held";
  if (t.code === "provider-key") return "Blocked";
  if (/ignored|already used|already recorded|never moves again|Too late|exceeds|still in flight|refunds are blocked|dropped|No refund with key/i.test(t.result)) return "Blocked";
  return "Allowed";
}

export interface Preview { before: string; proposed: string; outcome: Outcome; after: string; guard?: GuardCode; problem: boolean }
export function previewOf(tl: TimelineEntry[], i: number): Preview {
  const t = tl[i]!;
  return { before: name(beforeState(tl, i)), proposed: t.event, outcome: outcomeOf(t), after: name(afterState(tl, i)), guard: t.code, problem: t.verdict === "harm" };
}

const sig = (xs: TimelineEntry[]) => xs.map(x => `${x.event}|${x.result}|${x.state}`).join(";");
/** First step where two lanes' records differ at all (used for original vs fork). */
export function firstDifference(steps: Step[], a: number, b: number): number {
  return steps.findIndex(s => sig(s.cells[a] ?? []) !== sig(s.cells[b] ?? []));
}

const endState = (xs: TimelineEntry[]) => xs.length ? xs[xs.length - 1]!.state : null;

/**
 * Index of the first step where lanes a and b part ways, or -1.
 * Primary: the first step where lane a shows a problem or lane b's guard steps in.
 * Fallback (a broken guard, where nothing steps in): the first step where the two lanes end in different states.
 */
export function firstDivergence(steps: Step[], a: number, b: number): number {
  const marked = steps.findIndex(s => (s.cells[a] ?? []).some(x => x.verdict === "harm") || (s.cells[b] ?? []).some(x => x.verdict === "guard"));
  if (marked >= 0) return marked;
  let sa: string | null = "created", sb: string | null = "created";
  for (let i = 0; i < steps.length; i++) {
    sa = endState(steps[i]!.cells[a] ?? []) ?? sa; sb = endState(steps[i]!.cells[b] ?? []) ?? sb;
    if (sa !== sb) return i;
  }
  return -1;
}

/** The guard that stepped in at a step on a lane, if any. */
export function guardAt(step: Step, lane: number): { code: GuardCode; name: string; plain: string } | null {
  const t = (step.cells[lane] ?? []).find(x => x.code && x.verdict !== "info");
  return t?.code ? { code: t.code, ...GUARD_INFO[t.code] } : null;
}
