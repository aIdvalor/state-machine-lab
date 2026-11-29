# Transaction state-machine reliability lab: design

## User
A product manager, hiring manager or engineer who owns (or evaluates someone who owns) a flow where money moves: checkout, payouts, refunds, marketplace orders. They are not necessarily technical. They want to see, in under a minute, why "it works in the demo" is not the same as "it is correct when things go wrong".

## Problem
Payment providers and queues are *at-least-once* and *unordered*. In real life the same webhook arrives twice, the capture overtakes the authorization, a timeout hides a refund that actually went through, a settlement message never shows up, two support agents click refund at once, and a customer's bank opens a chargeback while the refund is in flight. A state machine that simply "does what the last message says" pays out too much, reopens finished orders, or gets stuck, and the damage only shows up later in finance.

## Solution
An interactive, deterministic lab. Pick one of eight named failures, press replay, and watch the same events hit two implementations side by side:

- **Naive**: last webhook wins, no checks, retries without a key.
- **Guarded**: idempotent event handler, guarded transitions, an outbox for side effects, idempotency keys end to end, and a reconciliation job.

Each run ends with a one-line verdict and money facts (what the customer was charged, what was paid out). Details are progressive: summary first, then timeline, then method, invariants and raw events.

## How it works
- **Core** (`src/core.ts`): pure functions `(order, event) → (order, effects, notes)`. States, events, a `decide()` guard table and two handlers: `handleGuarded` and `handleNaive`. Money is in integer cents.
- **Simulator** (`src/sim.ts`): a deterministic event loop with a tick clock and a simulated payment provider. It injects faults: duplicate delivery, reordering, lost confirmations (timeouts), dropped webhooks, concurrent requests, late deliveries. Same scenario and mode always produce the same timeline.
- **Scenarios** (`src/scenarios.ts`): eight scripted stories, plus `perturb(scenario, seed)` which reorders, duplicates and delays deliveries and picks faults from a seeded PRNG, and `randomScenario(seed)` for property tests.
- **Invariants** (`checkInvariants`): (1) never pay out more than was captured, counting chargeback losses; (2) no side effect is executed twice for the same logical request; (3) terminal states never move.
- **Page** (`site/`): static HTML, CSS and one bundled script. CSP is `connect-src 'self'` with no network or model calls. The page imports the same simulator the tests use, so what you see is what is tested.

```mermaid
stateDiagram-v2
    [*] --> created
    created --> authorized: authorized
    created --> failed: auth_declined
    authorized --> captured: captured (amount <= authorized)
    authorized --> voided: void_requested
    captured --> partially_refunded: refund settled (< captured)
    captured --> refunded: refund settled (= captured)
    partially_refunded --> refunded: refund settled (total = captured)
    captured --> disputed: chargeback_opened
    partially_refunded --> disputed: chargeback_opened
    disputed --> captured: chargeback_won
    disputed --> charged_back: chargeback_lost
    refunded --> [*]
    charged_back --> [*]
    voided --> [*]
    failed --> [*]
    note right of captured
        refund_requested is guarded:
        amount <= captured - refunded,
        one in flight, none while disputed,
        key never reused
    end note
```

Guards in the guarded handler (each shows up by name on the page when it fires):

| Guard | What it prevents |
| --- | --- |
| Event ledger (event id) | Replayed webhooks applied twice |
| Idempotency key on commands | Retries creating a second refund |
| Key sent to the provider | A retry after a timeout paying twice |
| Outbox with retry | Lost side effects and crash gaps between "decided" and "done" |
| Hold until ready | Out-of-order events being dropped |
| Refund cap, one in flight | Refunding more than was captured; two agents racing |
| Dispute lock + evidence | Paying a refund and losing a chargeback for the same money |
| Terminal states stay terminal | Stale webhooks reopening finished orders |
| Reconciliation | Missing confirmations leaving an order stuck |

## Why it works
- **Idempotency makes retries safe.** The key travels with the request from the app, through the outbox, to the provider. Retrying is harmless because "do it again" returns the first result.
- **Guards make ordering irrelevant.** Each transition says exactly which state it is valid from. Too early means hold; too late or already done means ignore. Delivery order stops mattering.
- **The outbox removes the gap between deciding and doing.** The state change and the intent to send money are recorded together. Delivery is retried until confirmed.
- **Reconciliation is the safety net.** Even if every message is lost, comparing our books to the provider's ledger repairs the difference.
- **Properties, not just examples.** The test suite runs the guarded machine through 2,400 seeded interleavings of the named stories, 1,500 random order stories, and 3,000 random composed stories (each also run with a seeded shuffle), and asserts all invariants every time. The same stories are run against the naive machine to prove the invariants can fail (it breaks 1,019 of the 1,500 random stories, and 463 of 600 composed stories). Deliberately breaking individual guards makes the suite fail.

## Honest limits
- The provider and card network are simulated. Chargeback rules are simplified to one rule: evidence that a refund was already issued reduces what the network takes.
- One order, one currency, no taxes, fees or multi-capture.
- The event-id ledger is a first line of defence; state guards and keys would also catch most replays. It is kept as defence in depth and has its own test.
- This is a teaching model of order and refund state, not a payments system. Not for production use.

The page also has a "Break a guard" control. Switching one protection off (refund cap, one-in-flight, terminal states, idempotency key, hold-until-ready, reconciliation, or dispute evidence) replays the same story and shows which one now fails, and by how much. Other guards stay on, so layered defences are visible: for example, turning off "finished stays finished" reopens the order, but the refund cap still stops a second payout.

**Build your own failure story.** The visitor picks 3 to 6 steps from a palette (refund requests, a second agent, a duplicate webhook, timeout and retry, lost confirmation, chargeback, stale webhook, early capture, partial capture). `compose()` turns the list into a scenario. The list is the whole input and lives in the URL hash (`#story=r100-dup-cb`). The parser accepts only known codes, so a shared link can't carry free text. Property tests run 3,000 random compositions, each plain and with a seeded shuffle, against the invariants.

**Feedback.** A "Think this is wrong?" link opens a GitHub issue form (`.github/ISSUE_TEMPLATE/looks-wrong.yml`) on `aIdvalor/state-machine-lab`. The copy says plainly that the issue is public. Only the scenario name or story code is prefilled, and the visitor can edit it.

## Next slice
Decide with Vlad when this goes public and who reviews it first. Then create the repo, enable GitHub Pages and run a post-publish check.
