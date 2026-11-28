# Payments fail in messy ways. This lab shows which design loses money.

![Naive vs guarded state machine, replaying a custom failure story](docs/screenshot.png)

I built this to explain one idea without a whiteboard: a payment flow is only correct if it stays correct when messages arrive twice, late, or never. Everything is simulated. No real payments, no network calls, no model calls.

## What to click
1. **Pick a failure** (duplicate webhook, refund racing a chargeback, and six more). Press **Replay**. The left side is a naive state machine. The right side is the guarded one.
2. **Break a guard.** Turn one protection off and see which story fails, and by how much.
3. **Build your own failure story.** Pick 3 to 6 things that go wrong. You get your own result and a link you can share. The link holds only your list of steps.

## How it works
- Every refund carries an idempotency key, so a retry can't pay twice.
- Each step is only valid from certain states. Too early: held. Too late: ignored. Finished orders never move.
- The decision to send money goes into an outbox and is retried until the provider confirms.
- A reconciliation job compares our books with the provider's ledger and repairs the gaps.
- A dispute is answered with evidence of any refund already paid, so the same money isn't lost twice.

## The three rules checked on every run
1. Never pay out more than was captured, chargeback losses included.
2. Never execute the same side effect twice.
3. A finished order never changes state.

The guarded machine holds all three across thousands of shuffled deliveries, random order stories and random composed stories. The naive one breaks them on about two thirds of random stories, so the checks have teeth. While writing the composed-story tests, they caught a real bug in my own guard (a duplicate of a held event could cancel it). It's fixed, with a regression test.

## Run it
```
npm install
npm test         # unit, scenario, break-a-guard and property tests
npm run build    # bundles src/ui.ts into site/app.js
npm run e2e      # page checks: no network, CSP, accessibility at 390px and 1280px
npm run scan     # gitleaks
```
Then serve `site/` with any static server.

## Limits
- One order, one currency, no fees, taxes or multi-capture.
- The payment provider and card network are simulated. Chargebacks follow one simplified rule: evidence of an earlier refund reduces what the network takes.
- It's a teaching model, not a payments library. Don't copy it into production.

## Feedback
Think a result is wrong? Use "Think this is wrong?" on the page. It opens a public GitHub issue form.

Design notes: [docs/design.md](docs/design.md)
