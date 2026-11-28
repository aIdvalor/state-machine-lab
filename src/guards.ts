import type { BrokenGuard, GuardCode } from "./core.ts";
/** Plain-language names for each guard, used on the page's "How the guard works" panel. */
export const GUARD_INFO: Record<GuardCode, { name: string; plain: string }> = {
  "dedupe-event":  { name: "Event ledger", plain: "Every webhook has an id. If we have seen it, we ignore it." },
  "dedupe-key":    { name: "Idempotency key", plain: "A refund request carries a key. The same key never creates a second refund, even from a retry." },
  "provider-key":  { name: "Key at the payment provider", plain: "The same key is sent to the provider, so a retry returns the first result instead of paying again." },
  "outbox-retry":  { name: "Outbox", plain: "The payout is written down together with the state change, then sent and retried until confirmed." },
  "parked":        { name: "Hold until ready", plain: "An event that arrives too early is held, not dropped." },
  "released":      { name: "Release held event", plain: "Once the missing step arrives, held events are applied in order." },
  "refund-exceeds-captured": { name: "Refund cap", plain: "A refund can never exceed what was captured minus what was already refunded." },
  "refund-in-flight": { name: "One refund at a time", plain: "A second refund waits until the first is confirmed." },
  "dispute-open":  { name: "Dispute lock", plain: "While a chargeback is open, refunds are blocked so the same money isn't paid twice." },
  "terminal":      { name: "Finished stays finished", plain: "Refunded, charged back, voided and failed orders never move again." },
  "stale":         { name: "Stale event check", plain: "An old event that no longer fits the order's step is ignored." },
  "capture-exceeds-auth": { name: "Capture cap", plain: "You can't capture more than was authorized." },
  "bad-amount":    { name: "Amount check", plain: "Amounts must be positive." },
  "unknown-refund": { name: "Unknown refund", plain: "A settlement for a refund we never asked for is ignored." },
  "evidence":      { name: "Dispute evidence", plain: "If a refund was already issued, that is sent to the card network so the dispute only takes the remainder." },
  "reconcile":     { name: "Reconciliation", plain: "A scheduled job compares our books with the provider's ledger and repairs any difference." },
};

export const BREAKABLES: { id: BrokenGuard; name: string }[] = [
  { id: "refund-cap", name: "Refund cap" },
  { id: "one-in-flight", name: "One refund at a time" },
  { id: "terminal", name: "Finished stays finished" },
  { id: "idempotency-key", name: "Idempotency key" },
  { id: "hold-early", name: "Hold until ready" },
  { id: "reconcile", name: "Reconciliation" },
  { id: "evidence", name: "Dispute evidence" },
];
