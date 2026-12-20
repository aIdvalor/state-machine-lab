# Orders fail in messy ways. This lab shows which design loses money.

**The problem:** Everyone loves a sleek checkout demo. Nobody talks about Tuesday afternoon when payment receipts arrive twice, show up late, or land in the wrong order—and a store quietly double-charges a loyal customer or hands out a $100 refund on a $60 pair of shoes. That's not a quirky edge case; at scale, it's how margin evaporates while the dashboard still looks green.

**The analogy:** Picture a **busy diner kitchen** where a waiter drops two copies of the same ticket on the rail, or hands the chef a "cancel the burger" slip before the order even hits the grill. A rookie kitchen cooks two burgers and throws away food; a disciplined kitchen checks the board first so every ticket is counted once, in order, and never over-refunded.

**What this is & why it's exciting:** Every payments pitch promises "rock-solid reliability," which is easy to put on a slide and impossible to verify until money goes missing. This lab puts a rookie checkout and a disciplined one side by side through the exact same bad day—and lets you flip one safety switch off to watch a $40 loss appear in real time.

Refunds, chargebacks and retries, replayed against a naive and a guarded state machine.

**[Try the live demo](https://aidvalor.github.io/state-machine-lab/)**

![Screen recording of the lab on the partial capture story. One timeline steps the naive and guarded machines together and marks step 4 as the divergence, where the refund cap blocks a $100 refund because only $60 was captured. Each record shows its state before and after, plus Allowed, Blocked, or Held. Turning off the refund cap adds a labeled fork beside the original, so the guarded result stays visible while the fork pays out $40 too much.](assets/demo-replay.gif)

![A comparison grid of eight order-failure stories. Rows are a simple order system and a guarded one. The simple system loses $84 on duplicate webhooks, $42 on a timeout then retry, $40 on a partial capture, $100 when a refund races a chargeback, $100 on a stale webhook after a refund, and $40 when two agents refund the same order. It gets stuck when events arrive out of order, and when a settlement webhook never arrives. The guarded system is correct in all eight. Property tests: the guarded system held its rules across 2,400 shuffled named stories, 1,500 random order stories, and 3,000 random composed stories. The simple system broke a rule on 1,019 of 1,500 random stories.](docs/failures-grid.png)

A refund flow is only correct if it stays correct when messages arrive twice, late, or never. I built this to show that without a whiteboard. Everything is simulated: no real payments, no network calls, no model calls.

## What to click
1. **Pick a failure** (duplicate webhook, refund racing a chargeback, and six more). Press **Replay**. The left side is a naive state machine. The right side is the guarded one.

![The lab page, replaying a custom failure story side by side](docs/screenshot.png)
2. **Break a guard.** Turn one protection off. The original, with all guards on, stays put, and a labeled fork shows what fails without that guard, and by how much.
3. **Build your own failure story.** Pick 3 to 6 things that go wrong. You get your own result and a link you can share. The link holds only your list of steps.

## How it works
- Every refund carries an idempotency key, so a retry can't pay twice.
- Each step is only valid from certain states. Too early: held. Too late: ignored. Finished orders never move.
- Every refund decision goes into an outbox and is retried until the provider confirms.
- A reconciliation job compares our books with the provider's ledger and repairs the gaps.
- A dispute is answered with evidence of any refund already paid, so the same money isn't lost twice.

## The three rules checked on every run
1. Never pay out more than was captured, chargeback losses included.
2. Never execute the same side effect twice.
3. A finished order never changes state.

The guarded machine holds all three across 2,400 shuffled deliveries of the named stories, 1,500 random order stories, and 3,000 random composed stories (each also run with a seeded shuffle). The naive one breaks them on 1,019 of the 1,500 random stories, and on 463 of 600 composed stories, so the checks have teeth. The composed-story tests caught a real bug in my own guard: a duplicate of a held event could cancel it, leaving the order stuck. Fixed, with a regression test.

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
- The provider and card network are simulated. Chargebacks follow one simplified rule: evidence of an earlier refund reduces what the network takes.
- It's a teaching model of order and refund state, not a payments system. Not for production use.

## Feedback
Think a result is wrong? Use "Think this is wrong?" on the page. It opens a public GitHub issue form.

Design notes: [docs/design.md](docs/design.md)
