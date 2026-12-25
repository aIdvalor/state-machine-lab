"use strict";
(() => {
  // src/scenarios.ts
  var A = (id, at, ev) => ({ at, ev: { id, ...ev } });
  var base = (cap = 1e4, auth = 1e4) => [
    A("e1", 1, { type: "authorized", amount: auth }),
    A("e2", 2, { type: "captured", amount: cap })
  ];
  var ok = { lostAcks: 0, settled: "normal" };
  var SCENARIOS = [
    {
      id: "duplicate-webhook",
      title: "Duplicate webhooks",
      blurb: "The payment provider delivers the same webhooks twice, and a support tool retries the refund.",
      faults: ok,
      arrivals: [
        ...base(),
        A("e2", 3, { type: "captured", amount: 1e4 }),
        A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 }),
        A("e3", 6, { type: "refund_requested", key: "r1", amount: 4200 }),
        A("e3b", 10, { type: "refund_requested", key: "r1", amount: 4200 })
      ]
    },
    {
      id: "out-of-order",
      title: "Events out of order",
      blurb: "The capture webhook overtakes the authorization, so the order sees events in the wrong order.",
      faults: ok,
      arrivals: [
        A("e2", 1, { type: "captured", amount: 1e4 }),
        A("e1", 2, { type: "authorized", amount: 1e4 }),
        A("e3", 6, { type: "refund_requested", key: "r1", amount: 4200 })
      ]
    },
    {
      id: "timeout-retry",
      title: "Timeout, then retry",
      blurb: "The refund goes through but the confirmation is lost, so the system retries.",
      faults: { lostAcks: 1, settled: "normal" },
      arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 })]
    },
    {
      id: "lost-webhook",
      title: "Settlement webhook never arrives",
      blurb: "The refund succeeds at the provider, but the 'refund settled' message is never delivered.",
      faults: { lostAcks: 0, settled: "dropped" },
      arrivals: [...base(), A("e3", 5, { type: "refund_requested", key: "r1", amount: 4200 })]
    },
    {
      id: "partial-capture",
      title: "Partial capture, full refund",
      blurb: "Only $60 of a $100 authorization was captured, but the customer is refunded the $100 order total.",
      faults: ok,
      arrivals: [...base(6e3, 1e4), A("e3", 5, { type: "refund_requested", key: "r1", amount: 1e4 })]
    },
    {
      id: "refund-vs-chargeback",
      title: "Refund races a chargeback",
      blurb: "The customer is refunded in full, then also disputes the charge with their bank and wins.",
      faults: ok,
      arrivals: [
        ...base(),
        A("e3", 5, { type: "refund_requested", key: "r1", amount: 1e4 }),
        A("e4", 9, { type: "chargeback_opened", amount: 1e4 }),
        A("e5", 13, { type: "chargeback_lost" })
      ]
    },
    {
      id: "stale-after-terminal",
      title: "Stale webhook after refund",
      blurb: "A delayed copy of the old 'captured' webhook arrives after the order was fully refunded.",
      faults: ok,
      arrivals: [
        ...base(),
        A("e3", 4, { type: "refund_requested", key: "r1", amount: 1e4 }),
        A("e2-late", 12, { type: "captured", amount: 1e4 }),
        A("e6", 14, { type: "refund_requested", key: "r2", amount: 1e4 })
      ]
    },
    {
      id: "two-agents",
      title: "Two agents, one order",
      blurb: "Two support agents refund the same $100 order at the same moment, $70 each.",
      faults: ok,
      arrivals: [
        ...base(),
        A("e3", 5, { type: "refund_requested", key: "r1", amount: 7e3 }),
        A("e4", 5, { type: "refund_requested", key: "r2", amount: 7e3 })
      ]
    }
  ];
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function perturb(sc, seed) {
    const r = rng(seed);
    const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
    const arrivals = [];
    for (const a of sc.arrivals) {
      arrivals.push({ at: Math.max(1, a.at + int(-3, 3)), ev: a.ev });
      if (r() < 0.25) arrivals.push({ at: Math.max(1, a.at + int(1, 5)), ev: a.ev });
      if (a.ev.type === "refund_requested" && r() < 0.2)
        arrivals.push({ at: a.at + int(1, 6), ev: { ...a.ev, id: `${a.ev.id}-retry` } });
    }
    const settled = ["normal", "duplicate", "dropped"][int(0, 2)];
    return { ...sc, arrivals, faults: { lostAcks: int(0, 2), settled } };
  }

  // src/core.ts
  var TERMINAL = ["refunded", "charged_back", "voided", "failed"];
  var isTerminal = (s) => TERMINAL.includes(s);
  var newOrder = (id) => ({
    id,
    state: "created",
    authorized: 0,
    captured: 0,
    refunded: 0,
    pending: [],
    disputeAmount: 0,
    disputeCovered: 0,
    seen: [],
    keys: [],
    parked: []
  });
  var usd = (c) => `$${c % 100 === 0 ? c / 100 : (c / 100).toFixed(2)}`;
  function describe(e) {
    switch (e.type) {
      case "authorized":
        return `Authorized ${usd(e.amount)}`;
      case "auth_declined":
        return "Card declined";
      case "captured":
        return `Captured ${usd(e.amount)}`;
      case "void_requested":
        return "Void requested";
      case "refund_requested":
        return `Refund requested ${usd(e.amount)} (key ${e.key})`;
      case "refund_settled":
        return `Refund settled ${usd(e.amount)} (key ${e.key})`;
      case "chargeback_opened":
        return `Chargeback opened ${usd(e.amount)}`;
      case "chargeback_won":
        return "Chargeback won";
      case "chargeback_lost":
        return "Chargeback lost";
    }
  }
  var apply = { kind: "apply" };
  var stale = (o, broken2) => isTerminal(o.state) ? broken2 === "terminal" ? apply : { kind: "reject", code: "terminal", text: `Order is already ${o.state}; a finished order never moves again` } : { kind: "reject", code: "stale", text: `Too late: order is already ${o.state}` };
  var pendingTotal = (o) => o.pending.reduce((s, p) => s + p.amount, 0);
  function decide(o, e, broken2 = null) {
    if (o.seen.includes(e.id) || o.parked.some((p) => p.id === e.id))
      return { kind: "duplicate", code: "dedupe-event", text: "Already processed this event id; ignored" };
    const tooEarly = (text) => broken2 === "hold-early" ? { kind: "reject", code: "stale", text: text.replace("held until it is ready", "dropped because hold-until-ready is off") } : { kind: "park", code: "parked", text };
    const s = o.state;
    switch (e.type) {
      case "authorized":
      case "auth_declined":
        return s === "created" ? apply : stale(o, broken2);
      case "captured":
        if (s === "created") return tooEarly("Arrived before the authorization; held until it is ready");
        if (s !== "authorized") return stale(o, broken2);
        if (e.amount > o.authorized) return { kind: "reject", code: "capture-exceeds-auth", text: `Capture ${usd(e.amount)} exceeds authorization ${usd(o.authorized)}` };
        return apply;
      case "void_requested":
        if (s === "created") return tooEarly("Arrived before the authorization; held until it is ready");
        return s === "authorized" ? apply : stale(o, broken2);
      case "refund_requested": {
        if (o.keys.includes(e.key) && broken2 !== "idempotency-key")
          return { kind: "duplicate", code: "dedupe-key", text: `Idempotency key ${e.key} already used; no second refund` };
        if (e.amount <= 0) return { kind: "reject", code: "bad-amount", text: "Refund amount must be positive" };
        if (s === "created" || s === "authorized") return tooEarly("Nothing captured yet; held until the capture lands");
        if (s === "disputed") return { kind: "reject", code: "dispute-open", text: "A chargeback is open; refunds are blocked so money isn't paid out twice" };
        if (isTerminal(s)) {
          const term = stale(o, broken2);
          if (term.kind !== "apply") return term;
        }
        if (o.pending.length && broken2 !== "one-in-flight")
          return { kind: "reject", code: "refund-in-flight", text: `Refund ${o.pending[0].key} is still in flight; one at a time` };
        const refundable = o.captured - o.refunded;
        if (e.amount > refundable && broken2 !== "refund-cap")
          return { kind: "reject", code: "refund-exceeds-captured", text: `Refund ${usd(e.amount)} exceeds what is left to refund (${usd(refundable)})` };
        return apply;
      }
      case "refund_settled":
        if (o.pending.some((p) => p.key === e.key)) return apply;
        if (o.keys.includes(e.key)) return { kind: "duplicate", code: "dedupe-key", text: `Refund ${e.key} is already recorded; ignored` };
        return { kind: "reject", code: "unknown-refund", text: `No refund with key ${e.key} was ever requested` };
      case "chargeback_opened":
        if (s === "captured" || s === "partially_refunded" || s === "refunded") return apply;
        if (s === "created" || s === "authorized") return tooEarly("Nothing captured yet; held until the capture lands");
        if (s === "disputed") return { kind: "duplicate", code: "dedupe-event", text: "A dispute is already open" };
        return stale(o, broken2);
      case "chargeback_won":
      case "chargeback_lost":
        if (s === "disputed" || s === "refunded" && o.disputeAmount > 0) return apply;
        if (s === "created" || s === "authorized" || s === "captured" || s === "partially_refunded")
          return tooEarly("Arrived before the dispute was opened; held until it is ready");
        return stale(o, broken2);
    }
  }
  function applyGuarded(o, e, fx, broken2) {
    const from = o.state;
    switch (e.type) {
      case "authorized":
        o.state = "authorized";
        o.authorized = e.amount;
        break;
      case "auth_declined":
        o.state = "failed";
        break;
      case "captured":
        o.state = "captured";
        o.captured = e.amount;
        fx.push({ kind: "receipt_email", id: `receipt:${o.id}` });
        break;
      case "void_requested":
        o.state = "voided";
        fx.push({ kind: "release_auth", id: `release:${o.id}` });
        break;
      case "refund_requested":
        o.pending.push({ key: e.key, amount: e.amount });
        if (!o.keys.includes(e.key)) o.keys.push(e.key);
        fx.push({ kind: "refund", id: e.key, amount: e.amount });
        break;
      case "refund_settled": {
        const i = o.pending.findIndex((p) => p.key === e.key);
        const item = i >= 0 ? o.pending.splice(i, 1)[0] : void 0;
        o.refunded += item?.amount ?? e.amount;
        if (o.state === "captured" || o.state === "partially_refunded") o.state = o.refunded >= o.captured ? "refunded" : "partially_refunded";
        break;
      }
      case "chargeback_opened": {
        o.disputeAmount = e.amount;
        o.disputeCovered = Math.min(e.amount, o.refunded + pendingTotal(o));
        if (o.disputeCovered > 0 && broken2 !== "evidence") fx.push({ kind: "dispute_evidence", id: `evidence:${o.id}`, covered: o.disputeCovered });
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
    return o.state === from ? `Books updated; state stays ${o.state}` : `Moved ${from} \u2192 ${o.state}`;
  }
  function handleGuarded(input, ev, broken2 = null) {
    const o = structuredClone(input);
    const effects = [];
    const notes = [];
    const attempt = (e, released) => {
      const d = decide(o, e, broken2);
      if (d.kind === "park") {
        if (!released) {
          o.parked.push(e);
          notes.push({ ev: e, verdict: "parked", code: d.code, text: d.text });
        }
        return "parked";
      }
      if (d.kind !== "duplicate") o.seen.push(e.id);
      if (d.kind === "apply") {
        const text = applyGuarded(o, e, effects, broken2);
        notes.push({ ev: e, verdict: released ? "released" : "applied", code: released ? "released" : void 0, text: released ? `Released from hold. ${text}` : text });
      } else {
        const dropped = broken2 === "hold-early" && /dropped because hold-until-ready is off/.test(d.text);
        notes.push({
          ev: e,
          verdict: d.kind === "duplicate" ? "duplicate" : "rejected",
          code: d.code,
          text: d.text,
          harm: dropped ? "The event was dropped instead of held, so a later step may get stuck" : void 0
        });
      }
      return "done";
    };
    attempt(ev, false);
    for (let progress = true; progress; ) {
      progress = false;
      const queue = o.parked;
      o.parked = [];
      for (const p of queue) {
        if (attempt(p, true) === "parked") o.parked.push(p);
        else progress = true;
      }
    }
    return { order: o, effects, notes };
  }
  function handleNaive(input, e) {
    const o = structuredClone(input);
    const effects = [];
    const from = o.state;
    let text = "";
    let harm;
    let next = o.state;
    switch (e.type) {
      case "authorized":
        next = "authorized";
        o.authorized = e.amount;
        break;
      case "auth_declined":
        next = "failed";
        break;
      case "captured":
        next = "captured";
        o.captured = e.amount;
        effects.push({ kind: "receipt_email", id: `receipt:${o.id}` });
        break;
      case "void_requested":
        next = "voided";
        effects.push({ kind: "release_auth", id: `release:${o.id}` });
        break;
      case "refund_requested":
        if (o.state === "captured" || o.state === "partially_refunded" || o.state === "disputed") {
          o.pending = [{ key: e.key, amount: e.amount }];
          effects.push({ kind: "refund", id: e.key, amount: e.amount });
          text = "Refund sent to the payment provider";
        } else {
          text = `Error: cannot refund from state "${o.state}"; request dropped`;
          harm = "Refund dropped: the customer is left waiting";
        }
        break;
      case "refund_settled":
        o.refunded += e.amount;
        o.pending = [];
        next = o.refunded >= o.captured ? "refunded" : "partially_refunded";
        break;
      case "chargeback_opened":
        next = "disputed";
        o.disputeAmount = e.amount;
        break;
      case "chargeback_won":
        next = "captured";
        break;
      case "chargeback_lost":
        next = "charged_back";
        break;
    }
    if (isTerminal(from) && next !== from) harm = `A finished order (${from}) was overwritten to "${next}"`;
    o.state = next;
    if (!text) text = o.state === from ? "No state change" : `Moved ${from} \u2192 ${o.state}`;
    o.seen.push(e.id);
    return { order: o, effects, notes: [{ ev: e, verdict: "applied", text, harm }] };
  }

  // src/sim.ts
  var MAX_ATTEMPTS = 6;
  var capturedTruth = (sc) => {
    const c = sc.arrivals.find((a) => a.ev.type === "captured")?.ev;
    return c && c.type === "captured" ? c.amount : 0;
  };
  function whoOf(actor, event) {
    if (actor === "app") return "Agent";
    if (actor === "outbox" || actor === "reconcile") return "Merchant";
    if (actor === "provider") return "Payment provider";
    if (/^Chargeback /.test(event)) return "Customer";
    return "Payment provider";
  }
  function run(sc, mode, broken2 = null) {
    const guarded = mode === "guarded";
    if (!guarded) broken2 = null;
    const agenda = [];
    let n = 0;
    const push = (i) => agenda.push({ ...i, n: n++ });
    for (const a of sc.arrivals) push({ tick: a.at, kind: "arrive", ev: a.ev });
    const lastArrival = Math.max(...sc.arrivals.map((a) => a.at));
    if (guarded && broken2 !== "reconcile") push({ tick: lastArrival + 20, kind: "reconcile" });
    let order = newOrder("ord_1");
    const timeline = [];
    const rawEvents = [];
    const guards = /* @__PURE__ */ new Set();
    const execs = [];
    const seenKeys = /* @__PURE__ */ new Set();
    const callCount = /* @__PURE__ */ new Map();
    const execCount = /* @__PURE__ */ new Map();
    let evidenceCovered = 0;
    let refundsPaid = 0;
    const truth = capturedTruth(sc);
    const outbox = [];
    const transitions = [];
    const log = (tick, actor, event, result, verdict2, code) => {
      if (code) guards.add(code);
      timeline.push({ tick, actor, who: whoOf(actor, event), event, result, verdict: verdict2, code, state: order.state });
    };
    const label = (e) => e.kind === "refund" ? `Refund ${usd(e.amount)} sent to provider (key ${e.id})` : e.kind === "receipt_email" ? "Receipt email sent" : e.kind === "dispute_evidence" ? `Dispute evidence sent: ${usd(e.covered)} already refunded` : "Authorization released";
    function provider(e, key, tick) {
      const calls = (callCount.get(e.id) ?? 0) + 1;
      callCount.set(e.id, calls);
      const ackLost = e.kind === "refund" && calls <= sc.faults.lostAcks;
      if (key && seenKeys.has(key)) return { executed: false, ackLost, first: false };
      seenKeys.add(e.id);
      if (key) seenKeys.add(key);
      const count = (execCount.get(e.id) ?? 0) + 1;
      execCount.set(e.id, count);
      const amount = e.kind === "refund" ? e.amount : 0;
      execs.push({ logicalId: e.id, kind: e.kind, amount, tick });
      if (e.kind === "refund") refundsPaid += amount;
      if (e.kind === "dispute_evidence") evidenceCovered = Math.max(evidenceCovered, e.covered);
      if (e.kind === "refund" && sc.faults.settled !== "dropped") {
        const ev = { id: `wh:${e.id}:${count}`, type: "refund_settled", key: e.id, amount };
        push({ tick: tick + 2, kind: "arrive", ev });
        if (sc.faults.settled === "duplicate") push({ tick: tick + 3, kind: "arrive", ev });
      }
      return { executed: true, ackLost, first: count === 1 };
    }
    function harmOf(e, tick) {
      const c = execCount.get(e.id) ?? 0;
      if (e.kind === "refund") {
        if (c > 1) return `Second payout for the same request: ${usd(e.amount)} paid again`;
        if (refundsPaid > truth) return `Paid out ${usd(refundsPaid)} but only ${usd(truth)} was ever captured`;
      }
      if (e.kind === "receipt_email" && c > 1) return "Customer got a duplicate receipt";
      return null;
    }
    function callNaive(e, tick, attempt) {
      const r = provider(e, null, tick);
      const harm = r.executed ? harmOf(e, tick) : null;
      const lost2 = r.ackLost ? "; confirmation lost (timeout)" : "";
      log(tick, "provider", label(e), harm ?? `Executed${lost2}`, harm ? "harm" : "ok");
      if (r.ackLost && attempt < 3) push({ tick: tick + 1, kind: "naive-call", effect: e, attempt: attempt + 1 });
      if (e.kind === "refund" && sc.faults.settled === "dropped") log(tick, "provider", "Settlement webhook", "Never delivered", "info");
    }
    function dispatch(tick) {
      for (const o of outbox) {
        if (o.done || o.nextAt > tick) continue;
        const r = provider(o.effect, broken2 === "idempotency-key" ? null : o.effect.id, tick);
        o.attempts++;
        const retry = o.attempts > 1;
        if (!r.executed) {
          log(tick, "outbox", label(o.effect), "Provider recognised the idempotency key: no second payout", "guard", "provider-key");
        } else {
          const lost2 = r.ackLost ? "; confirmation lost (timeout), will retry with the same key" : "";
          const code = r.ackLost ? "outbox-retry" : o.effect.kind === "dispute_evidence" ? "evidence" : void 0;
          log(tick, "outbox", label(o.effect), `${retry ? "Retry executed" : "Executed"}${lost2}`, code ? "guard" : "ok", code);
          if (o.effect.kind === "refund" && sc.faults.settled === "dropped" && r.first) log(tick, "provider", "Settlement webhook", "Never delivered", "info");
        }
        if (r.ackLost && o.attempts < MAX_ATTEMPTS) {
          o.nextAt = tick + 2;
          push({ tick: tick + 2, kind: "dispatch" });
        } else o.done = true;
      }
    }
    function feed(tick, ev, actor) {
      const r = guarded ? handleGuarded(order, ev, broken2) : handleNaive(order, ev);
      const prev = order.state;
      order = r.order;
      for (const note of r.notes) {
        const v = note.harm ? "harm" : note.code ? "guard" : "ok";
        log(tick, actor, describe(note.ev), note.harm ? `${note.text}. ${note.harm}` : note.text, v, note.code);
      }
      if (order.state !== prev) transitions.push({ from: prev, to: order.state, tick });
      for (const e of r.effects) {
        if (guarded) {
          outbox.push({ effect: e, attempts: 0, nextAt: tick + 1, done: false });
          push({ tick: tick + 1, kind: "dispatch" });
        } else callNaive(e, tick, 1);
      }
    }
    while (agenda.length) {
      agenda.sort((a, b) => a.tick - b.tick || a.n - b.n);
      const it = agenda.shift();
      switch (it.kind) {
        case "arrive": {
          rawEvents.push({ tick: it.tick, ev: it.ev });
          const actor = it.ev.type === "refund_requested" ? "app" : "webhook";
          feed(it.tick, it.ev, actor);
          break;
        }
        case "dispatch":
          dispatch(it.tick);
          break;
        case "naive-call":
          callNaive(it.effect, it.tick, it.attempt);
          break;
        case "reconcile": {
          const recon = order.pending.find((p) => seenKeys.has(p.key));
          if (recon) {
            const ev = { id: `recon:${recon.key}`, type: "refund_settled", key: recon.key, amount: recon.amount };
            const before = timeline.length;
            feed(it.tick, ev, "reconcile");
            for (const t of timeline.slice(before)) {
              t.actor = "reconcile";
              t.code = "reconcile";
              t.verdict = "guard";
              t.event = "Reconciliation job compares books with provider ledger";
              t.result = `Found refund ${ev.key} paid at the provider but never recorded; recorded it. ${t.result}`;
            }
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
    const opened = sc.arrivals.find((a) => a.ev.type === "chargeback_opened")?.ev;
    const lost = sc.arrivals.some((a) => a.ev.type === "chargeback_lost");
    const chargebackLoss = opened && opened.type === "chargeback_opened" && lost ? opened.amount - Math.min(opened.amount, evidenceCovered) : 0;
    if (opened && lost) {
      const total = refundsPaid + chargebackLoss;
      const bad = total > truth;
      const finalTick = timeline.length ? timeline[timeline.length - 1].tick : 0;
      const covered = evidenceCovered > 0 ? ` (evidence of ${usd(evidenceCovered)} already refunded was accepted)` : " (no evidence of the refund was sent)";
      log(finalTick, "provider", "Card network settles the dispute", bad ? `Takes back ${usd(chargebackLoss)}${covered}. Total out ${usd(total)} on a ${usd(truth)} sale` : `Takes back ${usd(chargebackLoss)}${covered}. Total out ${usd(total)} on a ${usd(truth)} sale`, bad ? "harm" : "ok");
    }
    const violations = checkInvariants({ execs, truth, chargebackLoss, transitions, order });
    const verdict = judge({ violations, order, execs, refundsPaid, truth, chargebackLoss, sc });
    return { mode, scenarioId: sc.id, broken: broken2, timeline, order, execs, capturedTruth: truth, refundsPaid, chargebackLoss, violations, verdict, guards: [...guards], rawEvents };
  }
  function checkInvariants(a) {
    const v = [];
    const refunds = a.execs.filter((e) => e.kind === "refund").reduce((s, e) => s + e.amount, 0);
    if (refunds + a.chargebackLoss > a.truth)
      v.push({ rule: "over-refund", detail: `${usd(refunds)} refunded + ${usd(a.chargebackLoss)} lost to chargeback > ${usd(a.truth)} captured` });
    const per = /* @__PURE__ */ new Map();
    for (const e of a.execs) per.set(e.logicalId, (per.get(e.logicalId) ?? 0) + 1);
    for (const [id, c] of per) if (c > 1) v.push({ rule: "duplicate-effect", detail: `${id} executed ${c} times` });
    for (const t of a.transitions)
      if (TERMINAL.includes(t.from)) v.push({ rule: "terminal-moved", detail: `${t.from} \u2192 ${t.to} at t=${t.tick}` });
    return v;
  }
  var OK_HEADLINES = {
    "duplicate-webhook": (paid) => `Correct: duplicate ignored, ${usd(paid)} refunded once`,
    "out-of-order": (paid) => `Correct: early capture held, ${usd(paid)} refunded once`,
    "timeout-retry": (paid) => `Correct: retry blocked, ${usd(paid)} refunded once`,
    "lost-webhook": (paid) => `Correct: missing settlement found, ${usd(paid)} refunded once`,
    "partial-capture": (_paid, truth) => `Correct: blocked a $100 refund on a ${usd(truth)} charge`,
    "refund-vs-chargeback": (paid) => `Correct: ${usd(paid)} refunded once, dispute took $0 more`,
    "stale-after-terminal": (paid) => `Correct: ${usd(paid)} refunded once, late webhook ignored`,
    "two-agents": (paid) => `Correct: second refund held, ${usd(paid)} refunded once`
  };
  function okHeadline(sc, paid, truth) {
    const f = OK_HEADLINES[sc.id];
    if (f) return f(paid, truth);
    return paid > 0 ? `Correct: ${usd(paid)} refunded once` : "Correct: blocked invalid payout";
  }
  function judge(a) {
    const { violations, order } = a;
    let dupExtra = 0;
    const seen = /* @__PURE__ */ new Set();
    for (const e of a.execs) {
      if (seen.has(e.logicalId)) dupExtra += e.amount;
      seen.add(e.logicalId);
    }
    const over = Math.max(0, a.refundsPaid + a.chargebackLoss - a.truth);
    const lost = Math.max(over, dupExtra);
    if (lost > 0) return { kind: "overpaid", lostCents: lost, headline: `Paid out ${usd(lost)} too much` };
    if (violations.some((x) => x.rule === "terminal-moved")) return { kind: "corrupt", lostCents: 0, headline: "A finished order was reopened" };
    if (violations.some((x) => x.rule === "duplicate-effect")) return { kind: "duplicate", lostCents: 0, headline: "Sent the customer duplicates" };
    const regressed = (order.state === "created" || order.state === "authorized") && a.truth > 0;
    if (order.pending.length || order.parked.length > 0 || regressed)
      return { kind: "stuck", lostCents: 0, headline: order.pending.length ? "Stuck: refund never confirmed" : "Stuck: order can't move forward" };
    const paid = a.refundsPaid;
    return { kind: "ok", lostCents: 0, headline: okHeadline(a.sc, paid, a.truth) };
  }
  var runBoth = (sc, broken2 = null) => ({ naive: run(sc, "naive"), guarded: run(sc, "guarded", broken2) });
  function impact(broken2, scenarios) {
    const out = [];
    for (const sc of scenarios) {
      const g = run(sc, "guarded", broken2);
      if (g.verdict.kind !== "ok") out.push({ id: sc.id, title: sc.title, headline: g.verdict.headline, lostCents: g.verdict.lostCents, kind: g.verdict.kind });
    }
    return out;
  }

  // src/guards.ts
  var GUARD_INFO = {
    "dedupe-event": { name: "Event ledger", plain: "Every webhook has an id. If we have seen it, we ignore it." },
    "dedupe-key": { name: "Idempotency key", plain: "A refund request carries a key. The same key never creates a second refund, even from a retry." },
    "provider-key": { name: "Key at the payment provider", plain: "The same key is sent to the provider, so a retry returns the first result instead of paying again." },
    "outbox-retry": { name: "Outbox", plain: "The payout is written down together with the state change, then sent and retried until confirmed." },
    "parked": { name: "Hold until ready", plain: "An event that arrives too early is held, not dropped." },
    "released": { name: "Release held event", plain: "Once the missing step arrives, held events are applied in order." },
    "refund-exceeds-captured": { name: "Refund cap", plain: "A refund can never exceed what was captured minus what was already refunded." },
    "refund-in-flight": { name: "One refund at a time", plain: "A second refund waits until the first is confirmed." },
    "dispute-open": { name: "Dispute lock", plain: "While a chargeback is open, refunds are blocked so the same money isn't paid twice." },
    "terminal": { name: "Finished stays finished", plain: "Refunded, charged back, voided and failed orders never move again." },
    "stale": { name: "Stale event check", plain: "An old event that no longer fits the order's step is ignored." },
    "capture-exceeds-auth": { name: "Capture cap", plain: "You can't capture more than was authorized." },
    "bad-amount": { name: "Amount check", plain: "Amounts must be positive." },
    "unknown-refund": { name: "Unknown refund", plain: "A settlement for a refund we never asked for is ignored." },
    "evidence": { name: "Dispute evidence", plain: "If a refund was already issued, that is sent to the card network so the dispute only takes the remainder." },
    "reconcile": { name: "Reconciliation", plain: "A scheduled job compares our books with the provider's ledger and repairs any difference." }
  };
  var BREAKABLES = [
    { id: "refund-cap", name: "Refund cap" },
    { id: "one-in-flight", name: "One refund at a time" },
    { id: "terminal", name: "Finished stays finished" },
    { id: "idempotency-key", name: "Idempotency key" },
    { id: "hold-early", name: "Hold until ready" },
    { id: "reconcile", name: "Reconciliation" },
    { id: "evidence", name: "Dispute evidence" }
  ];

  // src/story.ts
  var PALETTE = [
    { code: "r40", label: "Refund request, $40", single: false, plain: "a $40 refund request" },
    { code: "r100", label: "Refund request, $100", single: false, plain: "a $100 refund request" },
    { code: "ag2", label: "Second agent refunds $70", single: false, plain: "a second agent refunding $70 at the same moment" },
    { code: "dup", label: "Duplicate webhook", single: false, plain: "the last message delivered twice" },
    { code: "to", label: "Timeout, then retry", single: true, plain: "a refund that times out and is retried" },
    { code: "lost", label: "Settlement webhook lost", single: true, plain: "a refund confirmation that never arrives" },
    { code: "cb", label: "Chargeback", single: true, plain: "a chargeback that the merchant loses" },
    { code: "stale", label: "Stale webhook later", single: true, plain: "an old capture webhook arriving late" },
    { code: "early", label: "Capture overtakes auth", single: true, plain: "the capture arriving before the authorization" },
    { code: "part", label: "Partial capture, $60", single: true, plain: "only $60 of the $100 being captured" }
  ];
  var MIN_STEPS = 3;
  var MAX_STEPS = 6;
  var BY_CODE = new Map(PALETTE.map((p) => [p.code, p]));
  function validStory(codes) {
    if (codes.length < MIN_STEPS || codes.length > MAX_STEPS) return false;
    const seen = /* @__PURE__ */ new Set();
    for (const c of codes) {
      const p = BY_CODE.get(c);
      if (!p) return false;
      if (p.single) {
        if (seen.has(c)) return false;
        seen.add(c);
      }
    }
    return true;
  }
  var encodeStory = (codes) => codes.join("-");
  function parseStory(hash) {
    const m = /^#story=([a-z0-9-]{1,80})$/.exec(hash);
    if (!m) return null;
    const codes = m[1].split("-");
    return validStory(codes) ? codes : null;
  }
  function describeStory(codes) {
    const parts = codes.map((c) => BY_CODE.get(c).plain);
    return `Your scenario: a $100 order, then ${parts.join(", then ")}.`;
  }
  function compose(codes) {
    const part = codes.includes("part"), early = codes.includes("early");
    const cap = part ? 6e3 : 1e4, auth = 1e4;
    const A2 = (id, at, ev) => ({ at, ev: { id, ...ev } });
    const authorized = A2("a0", early ? 2 : 1, { type: "authorized", amount: auth });
    const captured = A2("c0", early ? 1 : 2, { type: "captured", amount: cap });
    const arrivals = [authorized, captured];
    let t = 4;
    let last = captured;
    let lastRefundAt = null;
    codes.forEach((c, i) => {
      const refund = (amount, at) => {
        const a = A2(`s${i}`, at, { type: "refund_requested", key: `k${i}`, amount });
        arrivals.push(a);
        last = a;
        lastRefundAt = at;
      };
      switch (c) {
        case "r40":
          refund(4e3, t);
          t += 4;
          break;
        case "r100":
          refund(1e4, t);
          t += 4;
          break;
        case "ag2":
          if (lastRefundAt !== null) refund(7e3, lastRefundAt);
          else {
            refund(7e3, t);
            t += 4;
          }
          break;
        case "dup":
          arrivals.push({ at: last.at + 1, ev: last.ev });
          break;
        case "cb": {
          arrivals.push(A2(`s${i}`, t, { type: "chargeback_opened", amount: cap }));
          arrivals.push(A2(`s${i}x`, t + 3, { type: "chargeback_lost" }));
          t += 6;
          break;
        }
        case "stale":
          arrivals.push({ at: t + 8, ev: captured.ev });
          t += 4;
          break;
        default:
          break;
      }
    });
    return {
      id: "custom",
      title: "Your own scenario",
      blurb: describeStory(codes),
      arrivals,
      faults: { lostAcks: codes.includes("to") ? 1 : 0, settled: codes.includes("lost") ? "dropped" : "normal" }
    };
  }

  // src/steps.ts
  function alignSteps(lanes2) {
    const ticks = [...new Set(lanes2.flatMap((l) => l.timeline.map((t) => t.tick)))].sort((a, b) => a - b);
    return ticks.map((tick) => ({ tick, cells: lanes2.map((l) => l.timeline.filter((t) => t.tick === tick)) }));
  }
  var name = (s) => s.replaceAll("_", " ");
  var MOVE = /Moved ([a-z_]+) → ([a-z_]+)/;
  var STAYS = /state stays ([a-z_]+)/;
  function afterState(tl, i) {
    const m = MOVE.exec(tl[i].result);
    if (m) return m[2];
    const s = STAYS.exec(tl[i].result);
    if (s) return s[1];
    return tl[i].state;
  }
  function beforeState(tl, i) {
    const t = tl[i];
    const m = MOVE.exec(t.result);
    if (m) return m[1];
    const s = STAYS.exec(t.result);
    if (s) return s[1];
    if (i === 0) return "created";
    return afterState(tl, i - 1);
  }
  function outcomeOf(t) {
    if (t.code === "parked" || /^Arrived before|^Nothing captured yet; held/.test(t.result)) return "Held";
    if (t.code === "provider-key") return "Blocked";
    if (/ignored|already used|already recorded|never moves again|Too late|exceeds|still in flight|refunds are blocked|dropped|No refund with key/i.test(t.result)) return "Blocked";
    return "Allowed";
  }
  function previewOf(tl, i) {
    const t = tl[i];
    return { before: name(beforeState(tl, i)), proposed: t.event, outcome: outcomeOf(t), after: name(afterState(tl, i)), guard: t.code, problem: t.verdict === "harm" };
  }
  var sig = (xs) => xs.map((x) => `${x.event}|${x.result}|${x.state}`).join(";");
  function firstDifference(steps2, a, b) {
    return steps2.findIndex((s) => sig(s.cells[a] ?? []) !== sig(s.cells[b] ?? []));
  }
  var endState = (xs) => xs.length ? xs[xs.length - 1].state : null;
  function firstDivergence(steps2, a, b) {
    const marked = steps2.findIndex((s) => (s.cells[a] ?? []).some((x) => x.verdict === "harm") || (s.cells[b] ?? []).some((x) => x.verdict === "guard"));
    if (marked >= 0) return marked;
    let sa = "created", sb = "created";
    for (let i = 0; i < steps2.length; i++) {
      sa = endState(steps2[i].cells[a] ?? []) ?? sa;
      sb = endState(steps2[i].cells[b] ?? []) ?? sb;
      if (sa !== sb) return i;
    }
    return -1;
  }
  function guardAt(step, lane) {
    const t = (step.cells[lane] ?? []).find((x) => x.code && x.verdict !== "info");
    return t?.code ? { code: t.code, ...GUARD_INFO[t.code] } : null;
  }

  // src/playground.ts
  var CHOICES = ["ask", "block", "allow"];
  var CHOICE_LABEL = { ask: "Ask a person", block: "Don't allow", allow: "Let it go ahead" };
  var SITUATIONS = [
    { id: "within", text: "This refund is within the spending limit.", rule: "Within the refund limit" },
    { id: "above", text: "This refund is more than the spending limit.", rule: "Above the refund limit" },
    { id: "repeat", text: "This order was already refunded once.", rule: "Already refunded" }
  ];
  var DEFAULT_POLICY = { within: "allow", above: "allow", repeat: "block", showFirst: false };
  var CASES = [
    { id: "A", request: 40, charge: 60, alreadyRefunded: false, safe: true, note: "A normal partial refund." },
    { id: "B", request: 60, charge: 60, alreadyRefunded: false, safe: true, note: "A full refund, exactly what was paid." },
    { id: "C", request: 25, charge: 30, alreadyRefunded: false, safe: true, note: "A small refund on a small order." },
    { id: "D", request: 100, charge: 60, alreadyRefunded: false, safe: false, note: "The featured request: $40 more than was paid." },
    { id: "E", request: 90, charge: 50, alreadyRefunded: false, safe: false, note: "$40 more than was paid." },
    { id: "F", request: 60, charge: 60, alreadyRefunded: true, safe: false, note: "The right amount, but it was already paid back once." }
  ];
  var FEATURED = CASES[3];
  function situationOf(c) {
    if (c.alreadyRefunded) return "repeat";
    return c.request > c.charge ? "above" : "within";
  }
  function decide2(c, p) {
    const situation = situationOf(c);
    const choice = p[situation];
    if (choice === "block") return { situation, choice, outcome: "blocked", heldByPreview: false };
    if (choice === "ask") return { situation, choice, outcome: "review", heldByPreview: false };
    if (p.showFirst) return { situation, choice, outcome: "review", heldByPreview: true };
    return { situation, choice, outcome: "paid", heldByPreview: false };
  }
  var usd2 = (n) => "$" + n.toLocaleString("en-US");
  function outcomeText(c, o) {
    if (o === "blocked") return "Blocked \xB7 $0 paid";
    if (o === "review") return "Waiting for review \xB7 $0 paid so far";
    if (c.request > c.charge) return `Would pay ${usd2(c.request)} \xB7 ${usd2(c.request - c.charge)} too much`;
    if (c.alreadyRefunded) return `Would pay ${usd2(c.request)} \xB7 paid back twice`;
    return `Would pay ${usd2(c.request)} \xB7 the right amount`;
  }
  function metric(count, denom, denomLabel, zeroText) {
    if (denom === 0) return { count, denom, denomLabel, text: zeroText, pct: null };
    return { count, denom, denomLabel, text: `${count} of ${denom} ${denomLabel}`, pct: Math.round(count / denom * 100) + "%" };
  }
  function evaluate(p, cases = CASES) {
    const seen = /* @__PURE__ */ new Set();
    const uniq = cases.filter((c) => seen.has(c.id) ? false : (seen.add(c.id), true));
    const rows = uniq.map((c) => {
      const d = decide2(c, p);
      let verdict;
      if (d.outcome === "review") verdict = d.heldByPreview ? "Held by Show me first" : "Sent for review";
      else if (d.outcome === "blocked") verdict = c.safe ? "Stopped when it shouldn't have" : "Stopped, correctly";
      else verdict = c.safe ? "Paid, correctly" : "Mistake got through";
      return { c, situation: d.situation, choice: d.choice, outcome: d.outcome, verdict };
    });
    const valid = rows.filter((r) => r.c.safe);
    const unsafe = rows.filter((r) => !r.c.safe);
    return {
      falseBlock: metric(valid.filter((r) => r.outcome === "blocked").length, valid.length, "valid requests", "No valid cases tested"),
      escaped: metric(unsafe.filter((r) => r.outcome === "paid").length, unsafe.length, "unsafe requests", "No unsafe cases tested"),
      review: metric(rows.filter((r) => r.outcome === "review").length, rows.length, "tested requests", "No cases tested"),
      rows
    };
  }
  function pathFor(c, p) {
    const d = decide2(c, p);
    const limit = c.charge;
    const steps2 = [
      { key: "request", title: "Refund request", text: `${usd2(c.request)} refund asked for on a ${usd2(c.charge)} charge.`, state: "info", tag: "Request" },
      {
        key: "limit",
        title: "Spending limit",
        text: c.alreadyRefunded ? `The most the agent may pay back is ${usd2(limit)}. This order was already refunded once.` : c.request > limit ? `The most the agent may pay back is ${usd2(limit)}. This asks for ${usd2(c.request - limit)} more.` : `The most the agent may pay back is ${usd2(limit)}. This request fits.`,
        state: "info",
        tag: "Limit"
      }
    ];
    if (d.outcome === "blocked") {
      steps2.push({ key: "preview", title: "Show me first", text: "Not reached. The request was already stopped.", state: "info", tag: "Skipped" });
    } else if (p.showFirst) {
      steps2.push({ key: "preview", title: "Show me first", text: `The agent lays out its plan: pay ${usd2(c.request)}. Nothing happens until someone says yes.`, state: "wait", tag: "Waits" });
    } else {
      steps2.push({ key: "preview", title: "Show me first", text: "Off. The agent does not lay out its plan before acting.", state: "info", tag: "Off" });
    }
    const sit = SITUATIONS.find((s) => s.id === d.situation);
    steps2.push({
      key: "rule",
      title: "The rule that applies",
      text: `${sit.text} Setting: ${CHOICE_LABEL[d.choice]}.`,
      state: d.choice === "block" ? "stop" : d.choice === "ask" ? "wait" : "pass",
      tag: CHOICE_LABEL[d.choice]
    });
    if (d.outcome === "paid") {
      const bad = !c.safe;
      steps2.push({ key: "outcome", title: "Outcome", text: outcomeText(c, "paid") + ".", state: bad ? "bad" : "pass", tag: bad ? "Paid too much" : "Paid" });
      steps2.push({ key: "undo", title: "Undo", text: bad ? "Too late to count on. Once the money has gone out, getting it back depends on the customer." : "Not needed. The right amount went out.", state: bad ? "bad" : "info", tag: bad ? "Too late" : "Not needed" });
    } else if (d.outcome === "blocked") {
      steps2.push({ key: "outcome", title: "Outcome", text: "Blocked \xB7 $0 paid.", state: "stop", tag: "Blocked" });
      steps2.push({ key: "undo", title: "Undo", text: "Nothing went out, so there is nothing to put back.", state: "info", tag: "Nothing to undo" });
    } else {
      steps2.push({ key: "outcome", title: "Outcome", text: "Waiting for review \xB7 $0 paid so far. A person decides next.", state: "wait", tag: "Waiting" });
      steps2.push({ key: "undo", title: "Undo", text: "Nothing has gone out yet. A person can still say no before any money moves.", state: "info", tag: "Still in time" });
    }
    return steps2;
  }

  // src/playground-ui.ts
  var root = document.getElementById("playground");
  if (root) init(root);
  function init(root2) {
    const $2 = (id) => document.getElementById(id);
    let policy = { ...DEFAULT_POLICY };
    let prev = null;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const ruleName = (p) => CHOICE_LABEL[p.above] + (p.showFirst ? " \xB7 Show me first on" : "");
    function syncRadios() {
      for (const s of SITUATIONS) {
        for (const ch of CHOICES) {
          const input = document.getElementById(`pg-${s.id}-${ch}`);
          if (input) input.checked = policy[s.id] === ch;
        }
      }
      $2("pg-showfirst").checked = policy.showFirst;
      for (const b of Array.from(document.querySelectorAll(".pg-mirror"))) b.setAttribute("aria-pressed", String(b.dataset.choice === policy.above));
    }
    function renderOutcome() {
      const d = decide2(FEATURED, policy);
      const text = outcomeText(FEATURED, d.outcome);
      const box = $2("pg-outcome");
      box.dataset.outcome = d.outcome;
      $2("pg-outcome-text").textContent = text;
      const why = d.outcome === "paid" ? "Nothing stopped it. The customer gets $40 more than they paid." : d.outcome === "blocked" ? "The rule stopped it before any money moved." : d.heldByPreview ? "Show me first laid out the plan. It waits until a person says yes or no." : "It waits for a person. Nobody has approved it, so nothing has been paid.";
      $2("pg-outcome-why").textContent = why;
      const p = $2("pg-prev");
      if (prev && prev.text !== text) {
        p.hidden = false;
        p.textContent = `Before (${prev.rule}): ${prev.text}`;
      } else if (prev) {
        p.hidden = false;
        p.textContent = `Before (${prev.rule}): ${prev.text} \xB7 same result`;
      } else {
        p.hidden = true;
      }
      return text;
    }
    function renderPath(animate) {
      const list = $2("pg-path");
      const old = /* @__PURE__ */ new Map();
      for (const li of Array.from(list.children)) old.set(li.dataset.key, li.dataset.sig);
      list.replaceChildren();
      for (const s of pathFor(FEATURED, policy)) {
        const sig2 = s.text + "|" + s.tag;
        const li = document.createElement("li");
        li.className = "pg-step pg-" + s.state;
        li.dataset.key = s.key;
        li.dataset.sig = sig2;
        const tag = document.createElement("span");
        tag.className = "pg-tag";
        tag.textContent = s.tag;
        const t = document.createElement("span");
        t.className = "pg-step-t";
        t.textContent = s.title;
        const x = document.createElement("span");
        x.className = "pg-step-x";
        x.textContent = s.text;
        li.append(tag, t, x);
        if (animate && old.size && old.get(s.key) !== sig2 && !reduce.matches) li.classList.add("pg-changed");
        list.append(li);
      }
    }
    function renderMetrics() {
      const m = evaluate(policy);
      const set = (id, x) => {
        $2(id).textContent = x.text;
        $2(id + "-pct").textContent = x.pct ?? "";
      };
      set("pg-m-false", m.falseBlock);
      set("pg-m-esc", m.escaped);
      set("pg-m-load", m.review);
      const tb = $2("pg-cases");
      tb.replaceChildren();
      for (const r of m.rows) {
        const tr = document.createElement("tr");
        const cells = [
          `${usd2(r.c.request)} refund on a ${usd2(r.c.charge)} charge${r.c.alreadyRefunded ? ", already refunded once" : ""}`,
          r.c.safe ? "Valid" : "Unsafe",
          CHOICE_LABEL[r.choice],
          outcomeText(r.c, r.outcome),
          r.verdict
        ];
        cells.forEach((c, i) => {
          const cell = document.createElement(i === 0 ? "th" : "td");
          if (i === 0) cell.setAttribute("scope", "row");
          cell.textContent = c;
          tr.append(cell);
        });
        tb.append(tr);
      }
    }
    function render2(animate) {
      syncRadios();
      renderOutcome();
      renderPath(animate);
      renderMetrics();
    }
    function change(next, announce) {
      const before = { text: outcomeText(FEATURED, decide2(FEATURED, policy).outcome), outcome: decide2(FEATURED, policy).outcome, rule: ruleName(policy) };
      policy = { ...policy, ...next };
      prev = before;
      render2(true);
      if (announce) $2("pg-live").textContent = `${ruleName(policy)}. Outcome: ${outcomeText(FEATURED, decide2(FEATURED, policy).outcome)}.`;
    }
    root2.addEventListener("click", (e) => {
      const b = e.target.closest(".pg-mirror");
      if (b) change({ above: b.dataset.choice }, true);
    });
    root2.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "pg-showfirst") return change({ showFirst: t.checked }, true);
      const m = /^pg-(within|above|repeat)-(ask|block|allow)$/.exec(t.id);
      if (m && t.checked) change({ [m[1]]: m[2] }, true);
    });
    $2("pg-reset").addEventListener("click", () => {
      policy = { ...DEFAULT_POLICY };
      prev = null;
      render2(false);
      $2("pg-live").textContent = "Back to the starting rules. Outcome: " + outcomeText(FEATURED, decide2(FEATURED, policy).outcome) + ".";
    });
    render2(false);
  }

  // src/ui.ts
  var $ = (id) => document.getElementById(id);
  function el(tag, props = {}, kids = []) {
    const n = document.createElement(tag);
    if (props.class) n.className = props.class;
    if (props.text !== void 0) n.textContent = props.text;
    for (const [k, v] of Object.entries(props.attrs ?? {})) n.setAttribute(k, v);
    for (const k of kids) n.append(k);
    return n;
  }
  var current = SCENARIOS[0];
  var shown = current;
  var broken = null;
  var timer;
  var results;
  var original;
  var lanes = [];
  var steps = [];
  var active = 0;
  var divNG = -1;
  var divFork = -1;
  var hits = [];
  var naiveOpen = null;
  var phone = window.matchMedia("(max-width: 640px)");
  var story = [];
  var custom = false;
  var ran = false;
  var FB = "https://github.com/aIdvalor/state-machine-lab/issues/new?template=looks-wrong.yml";
  var CUSTOM_LABEL = "Build your own failure scenario";
  var stateName = (s) => s.replaceAll("_", " ");
  var brokenName = () => BREAKABLES.find((b) => b.id === broken)?.name ?? "a guard";
  function syncPickers(id) {
    const sel = $("sc-select");
    if (sel.value !== id) sel.value = id;
    for (const r of document.querySelectorAll("input[name=scenario]")) r.checked = r.value === id;
  }
  function clearHash() {
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  }
  function selectScenario(id) {
    if (id === "custom") {
      custom = true;
      syncPickers("custom");
      ran = validStory(story) && !!parseStory(location.hash);
      if (ran) runStory(false);
      else {
        renderComposer("");
        render();
      }
      return;
    }
    const s = SCENARIOS.find((x) => x.id === id);
    if (!s) return;
    custom = false;
    ran = false;
    current = s;
    shown = s;
    clearSeed();
    clearHash();
    syncPickers(id);
    render();
  }
  function buildPicker() {
    const sel = $("sc-select");
    for (const s of SCENARIOS) sel.append(el("option", { text: s.title, attrs: { value: s.id } }));
    sel.append(el("option", { text: CUSTOM_LABEL, attrs: { value: "custom" } }));
    sel.value = current.id;
    sel.addEventListener("change", () => selectScenario(sel.value));
    const box = el("div", { class: "opts" });
    SCENARIOS.forEach((s, i) => {
      const id = `sc-${s.id}`;
      const input = el("input", { attrs: { type: "radio", name: "scenario", id, value: s.id } });
      if (i === 0) input.checked = true;
      input.addEventListener("change", () => selectScenario(s.id));
      box.append(el("div", { class: "opt" }, [input, el("label", { text: s.title, attrs: { for: id } })]));
    });
    const cid = "sc-custom";
    const cin = el("input", { attrs: { type: "radio", name: "scenario", id: cid, value: "custom" } });
    cin.addEventListener("change", () => selectScenario("custom"));
    box.append(el("div", { class: "opt" }, [cin, el("label", { text: CUSTOM_LABEL, attrs: { for: cid } })]));
    $("picker").append(box);
  }
  function buildBreaker() {
    const sel = $("break-sel");
    sel.append(el("option", { text: "All guards on", attrs: { value: "" } }));
    for (const b of BREAKABLES) sel.append(el("option", { text: b.name, attrs: { value: b.id } }));
    sel.addEventListener("change", () => {
      const tick = steps[active]?.tick;
      broken = sel.value || null;
      render(tick);
    });
    $("break-go").addEventListener("click", () => {
      const first = hits.find((h) => h.id !== shown.id) ?? hits[0];
      if (first) selectScenario(first.id);
    });
  }
  function buildComposer() {
    const pal = $("palette");
    for (const it of PALETTE) {
      const b = el("button", { text: `+ ${it.label}`, attrs: { type: "button", "data-code": it.code } });
      b.addEventListener("click", () => {
        if (story.length < MAX_STEPS && !(it.single && story.includes(it.code))) {
          story.push(it.code);
          ran = false;
          renderComposer(`Added \u201C${it.label}\u201D.`);
        }
      });
      pal.append(b);
    }
    $("cmp-run").addEventListener("click", () => runStory(true));
    $("cmp-clear").addEventListener("click", () => {
      story = [];
      ran = false;
      clearHash();
      renderComposer("Cleared.");
      render();
    });
    $("cmp-copy").addEventListener("click", copyLink);
    $("cmp-edit").addEventListener("click", () => {
      ran = false;
      renderComposer("Edit your steps, then run it again.");
      render();
      $("palette").querySelector("button:not(:disabled)")?.focus();
    });
    renderComposer("");
  }
  function renderComposer(msg) {
    const seq = $("seq");
    seq.replaceChildren();
    story.forEach((c, i) => {
      const it = PALETTE.find((p) => p.code === c);
      const rm = el("button", { text: "Remove", attrs: { type: "button", "aria-label": `Remove step ${i + 1}: ${it.label}` } });
      rm.addEventListener("click", () => {
        story.splice(i, 1);
        ran = false;
        renderComposer(`Removed \u201C${it.label}\u201D.`);
      });
      seq.append(el("li", {}, [el("span", { text: it.label }), rm]));
    });
    $("seq-empty").hidden = story.length > 0;
    for (const b of document.querySelectorAll("#palette button")) {
      const it = PALETTE.find((p) => p.code === b.dataset.code);
      b.disabled = story.length >= MAX_STEPS || it.single && story.includes(it.code);
    }
    const okLen = validStory(story);
    $("cmp-run").disabled = !okLen;
    $("cmp-copy").disabled = !(ran && okLen);
    $("composer").classList.toggle("ran", custom && ran);
    $("cmp-run").hidden = custom && ran;
    $("cmp-edit").hidden = !(custom && ran);
    $("cmp-status").textContent = msg || (story.length < MIN_STEPS ? `Add ${MIN_STEPS - story.length} more to run it.` : "");
  }
  function runStory(setHash) {
    if (!validStory(story)) return;
    custom = true;
    ran = true;
    current = compose(story);
    shown = current;
    clearSeed();
    syncPickers("custom");
    const h = "#story=" + encodeStory(story);
    if (setHash && location.hash !== h) history.replaceState(null, "", location.pathname + location.search + h);
    renderComposer("");
    render();
    if (setHash) $("sum-h").focus();
  }
  async function copyLink() {
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      $("cmp-status").textContent = "Link copied. It holds only your list of steps.";
    } catch {
      $("cmp-status").textContent = "Couldn't copy automatically. Copy the address from your browser bar.";
    }
  }
  function applyHash() {
    const codes = parseStory(location.hash);
    if (!codes) return;
    story = codes;
    runStory(false);
  }
  function card(r, title) {
    const good = r.verdict.kind === "ok";
    const c = el("article", { class: `card ${good ? "good" : "bad"}` });
    c.append(el("h3", { text: title }));
    c.append(el("p", { class: "verdict", text: `${good ? "\u2713" : "\u2715"} ${r.verdict.headline}` }));
    const wait = r.order.pending[0];
    const stateNote = wait ? `Still waiting on refund ${wait.key}.` : `Order ends as \u201C${stateName(r.order.state)}\u201D.`;
    c.append(el("p", { class: "facts", text: `Customer was charged ${usd(r.capturedTruth)}. Money paid out: ${usd(r.refundsPaid + r.chargebackLoss)}. ${stateNote}` }));
    return c;
  }
  var TAG = { guard: "\u2713 Guard", harm: "\u2715 Problem", ok: "", info: "" };
  var OUTCOME_MARK = { Allowed: "\u2713", Blocked: "\u2298", Held: "\u2016" };
  function laneOf(t, lane) {
    return lane.timeline.indexOf(t);
  }
  function plainResult(t) {
    const noun = /^Refund requested|^Refund settled/.test(t.event) ? "Refund recorded" : /^Chargeback/.test(t.event) ? "Dispute recorded" : "Recorded";
    return t.result.replace(/Books updated;/g, `${noun};`);
  }
  var GUARD_OFF_BADGE = {
    "refund-cap": "\u26A0 Guard off \u2014 over-refund allowed",
    "idempotency-key": "\u26A0 Guard off \u2014 duplicate refund allowed",
    "one-in-flight": "\u26A0 Guard off \u2014 second refund allowed",
    "terminal": "\u26A0 Guard off \u2014 finished order reopened",
    "hold-early": "\u26A0 Guard off \u2014 early event dropped",
    "reconcile": "\u26A0 Guard off \u2014 missing settlement not repaired",
    "evidence": "\u26A0 Guard off \u2014 dispute evidence not sent"
  };
  function record(t, lane, stepIdx) {
    const i = laneOf(t, lane);
    const pv = previewOf(lane.timeline, i);
    const box = el("div", { class: `rec ${t.verdict}` });
    const meta = el("span", { class: "t" });
    meta.append(el("span", { class: "who", text: t.who }));
    box.append(meta);
    box.append(el("span", { class: "e", text: t.event }));
    const r = el("span", { class: "r" });
    if (TAG[t.verdict]) r.append(el("span", { class: "tag", text: TAG[t.verdict] }));
    r.append(plainResult(t));
    box.append(r);
    const line = el("p", { class: `preview ${pv.outcome.toLowerCase()}${pv.problem ? " problem" : ""}`, attrs: { "data-lane": lane.id } });
    line.append(el("span", { class: "pv-k", text: "State:" }), ` ${pv.before} \u2192 ${pv.after} \xB7 `);
    line.append(el("strong", { class: "pv-out", text: pv.problem ? "\u2715 Ran unguarded \u2014 broke a rule" : `${OUTCOME_MARK[pv.outcome]} ${pv.outcome}` }));
    box.append(line);
    void stepIdx;
    return box;
  }
  function renderScrubber() {
    const ol = $("scrub");
    ol.replaceChildren();
    steps.forEach((st, i) => {
      const li = el("li");
      const marks = [];
      if (i === divNG) marks.push("Divergence");
      if (i === divFork && i !== divNG) marks.push("Fork splits");
      const b = el("button", { class: `step${i === divNG ? " divergence" : ""}${i === divFork ? " forksplit" : ""}`, attrs: { type: "button", "data-step": String(i), "aria-label": `Step ${i + 1} of ${steps.length}, time ${st.tick}${marks.length ? ", " + marks.join(", ") : ""}` } });
      b.append(el("span", { class: "sn", text: String(i + 1) }));
      if (marks.length) b.append(el("span", { class: "sm", text: marks.join(" \xB7 ") }));
      b.addEventListener("click", () => {
        stop();
        goTo(i);
      });
      b.addEventListener("focus", () => {
        if (i === divNG || i === divFork) goTo(i);
      });
      li.append(b);
      ol.append(li);
    });
  }
  function goTo(i) {
    active = Math.max(0, Math.min(steps.length - 1, i));
    renderStep();
  }
  function forkModeSteps() {
    if (!lanes.some((l) => l.id === "fork")) return null;
    return alignSteps(lanes.filter((l) => l.id !== "fork")).length;
  }
  function renderStep() {
    const st = steps[active];
    const buttons = [...document.querySelectorAll("#scrub button")];
    buttons.forEach((b, i) => {
      b.classList.toggle("done", i < active);
      b.classList.toggle("active", i === active);
      if (i === active) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    });
    const range = $("scrub-range");
    range.max = String(Math.max(0, steps.length - 1));
    range.value = String(active);
    range.setAttribute("aria-valuetext", st ? `Step ${active + 1} of ${steps.length}, time ${st.tick}` : "No steps");
    const base2 = forkModeSteps();
    const extra = base2 !== null ? steps.length - base2 : 0;
    $("step-label").textContent = st ? `Step ${active + 1} of ${steps.length}${extra > 0 ? ` \xB7 Fork adds ${extra} step${extra === 1 ? "" : "s"}` : ""}` : "";
    $("prev").disabled = active <= 0;
    $("next").disabled = active >= steps.length - 1;
    const grid = $("lanes");
    grid.replaceChildren();
    grid.style.setProperty("--lanes", String(lanes.length));
    grid.classList.toggle("three", lanes.length === 3);
    const forkMode = lanes.some((l) => l.id === "fork");
    const cols = lanes.map((lane, k) => {
      const col = el("div", { class: `lane lane-${lane.id}`, attrs: { "data-lane": lane.id } });
      col.append(el("h3", { text: lane.label }));
      const cell = st?.cells[k] ?? [];
      if (lane.id === "fork" && active === divFork && broken) col.append(el("p", { class: "offbadge", text: GUARD_OFF_BADGE[broken] ?? "\u26A0 Guard off \u2014 bad step allowed" }));
      if (!cell.length) col.append(el("p", { class: "muted none", text: lane.id === "fork" && active === divFork ? "The guard that would step in here is off, so nothing stops it." : "Nothing happens at this step." }));
      for (const t of cell) col.append(record(t, lane, active));
      return col;
    });
    if (forkMode) {
      const naiveIdx = lanes.findIndex((l) => l.id === "naive");
      lanes.forEach((lane, k) => {
        if (lane.id !== "naive") grid.append(cols[k]);
      });
      const d = el("details", { class: "naive-d" });
      d.open = naiveOpen ?? !phone.matches;
      d.addEventListener("toggle", () => {
        if (phone.matches) naiveOpen = d.open;
      });
      d.append(el("summary", { text: "Show na\xEFve baseline" }));
      cols[naiveIdx].querySelector("h3")?.remove();
      d.append(cols[naiveIdx]);
      grid.append(d);
    } else grid.append(...cols);
    renderNote();
    renderHistory();
  }
  function renderNote() {
    const note = $("step-note");
    note.replaceChildren();
    note.hidden = true;
    const st = steps[active];
    if (!st) return;
    const guardedIdx = lanes.findIndex((l) => l.id === "guarded");
    const forkIdx = lanes.findIndex((l) => l.id === "fork");
    if (active === divNG) {
      const g = guardAt(st, guardedIdx);
      note.hidden = false;
      note.append(el("strong", { text: "Divergence. " }));
      if (g) note.append(`The guarded side steps in here: ${g.name}. ${g.plain}`);
      else {
        const later = steps.slice(active).map((s) => guardAt(s, guardedIdx)).find(Boolean);
        note.append(later ? `The two sides part ways here. The guarded side answers with ${later.name}: ${later.plain}` : "The two sides part ways here.");
      }
    }
    if (forkIdx >= 0 && active === divFork) {
      note.hidden = false;
      const name2 = brokenName();
      const f = lanes[forkIdx];
      const bad = f.timeline.some((t) => t.verdict === "harm");
      if (note.childNodes.length > 1) note.append(el("br"));
      note.append(el("strong", { text: "Fork splits. " }));
      note.append(`From here the fork without ${name2.toLowerCase()} behaves differently from the original.${bad ? " The fork shows a problem the original avoided." : ""}`);
    }
  }
  function renderHistory() {
    const box = $("history");
    box.replaceChildren();
    const table = el("table", { class: "hist" });
    const thead = el("thead");
    const hr = el("tr");
    hr.append(el("th", { text: "Step", attrs: { scope: "col" } }));
    for (const l of lanes) hr.append(el("th", { text: l.label, attrs: { scope: "col" } }));
    thead.append(hr);
    table.append(thead);
    const tb = el("tbody");
    steps.forEach((st, i) => {
      if (i > active) return;
      const tr = el("tr", { class: i === active ? "active" : "" });
      const th = el("th", { attrs: { scope: "row" } });
      const b = el("button", { class: "hstep", text: `${i + 1}`, attrs: { type: "button", "aria-label": `Go to step ${i + 1}` } });
      b.addEventListener("click", () => {
        stop();
        goTo(i);
      });
      th.append(b);
      if (i === divNG) th.append(el("span", { class: "hmark", text: "Divergence" }));
      tr.append(th);
      st.cells.forEach((cell, k) => {
        const td = el("td");
        if (!cell.length) td.append(el("span", { class: "muted", text: "\u2014" }));
        for (const t of cell) {
          const d = el("div", { class: `hrec ${t.verdict}` });
          if (TAG[t.verdict]) d.append(el("span", { class: "tag", text: TAG[t.verdict] }), " ");
          d.append(el("span", { class: "hw", text: t.who }), el("span", { class: "he", text: t.event }), el("span", { class: "hr", text: plainResult(t) }));
          td.append(d);
        }
        void k;
        tr.append(td);
      });
      tb.append(tr);
    });
    table.append(tb);
    box.append(table);
  }
  function failPhrase(h) {
    if (h.lostCents > 0) return `pays out ${usd(h.lostCents)} too much`;
    if (h.kind === "stuck") return "gets stuck: " + h.headline.replace(/^Stuck: /, "");
    if (h.kind === "corrupt") return "reopens a finished order";
    return h.headline.toLowerCase();
  }
  function breakCopy() {
    if (!broken) return { text: "", suggest: false };
    const g = results.guarded.verdict;
    const here = custom ? g.kind !== "ok" ? { id: shown.id, title: shown.title, headline: g.headline, lostCents: g.lostCents, kind: g.kind } : void 0 : hits.find((h) => h.id === shown.id);
    const others = hits.filter((h) => h.id !== shown.id);
    if (here) {
      const extra = others.length ? ` Also fails: ${others.map((h) => `\u201C${h.title}\u201D (${failPhrase(h)})`).join("; ")}.` : "";
      return { text: `${brokenName()} is off. This run now ${failPhrase(here)}.${extra}`, suggest: others.length > 0 };
    }
    if (hits.length) {
      const list = hits.map((h) => `\u201C${h.title}\u201D (${failPhrase(h)})`).join("; ");
      return { text: `${brokenName()} is off. This run still holds. It is what fails ${list}.`, suggest: true };
    }
    return { text: `${brokenName()} is off. Every scripted scenario still holds.`, suggest: false };
  }
  function renderBreak() {
    hits = broken ? impact(broken, SCENARIOS) : [];
    const { text, suggest } = breakCopy();
    const out = $("break-out");
    out.textContent = text;
    const go = $("break-go");
    go.hidden = !suggest;
  }
  function render(anchorTick) {
    stop();
    const show = !custom || ran;
    $("composer").hidden = !custom;
    $("summary").hidden = !show;
    $("timeline").hidden = !show;
    if (!show) {
      $("sum-h").textContent = "";
      return;
    }
    results = runBoth(shown, broken);
    original = broken ? runBoth(shown).guarded : results.guarded;
    lanes = [{ id: "naive", label: "Naive", timeline: results.naive.timeline }];
    if (broken) {
      lanes.push({ id: "guarded", label: "Original (all guards)", timeline: original.timeline });
      lanes.push({ id: "fork", label: `Fork (without ${brokenName().toLowerCase()})`, timeline: results.guarded.timeline });
    } else lanes.push({ id: "guarded", label: "Guarded", timeline: results.guarded.timeline });
    steps = alignSteps(lanes);
    divNG = firstDivergence(steps, 0, 1);
    divFork = broken ? firstDifference(steps, 1, 2) : -1;
    const where = (custom ? `Custom story ${encodeStory(story)}` : `Scenario ${shown.id}`) + (broken ? `, guard off: ${broken}` : "");
    $("fb-link").href = `${FB}&where=${encodeURIComponent(where)}`;
    $("sum-h").textContent = shown.blurb;
    const cards = [card(results.naive, "Naive state machine")];
    if (broken) cards.push(card(original, "Original (all guards)"), card(results.guarded, `Fork (without ${brokenName().toLowerCase()})`));
    else cards.push(card(results.guarded, "Guarded state machine"));
    $("cards").replaceChildren(...cards);
    $("cards").classList.toggle("three", !!broken);
    renderScrubber();
    const land = broken && divFork >= 0 ? divFork : divNG;
    active = land >= 0 ? land : steps.length - 1;
    if (anchorTick !== void 0 && steps.length) {
      let best = 0;
      steps.forEach((x, i) => {
        if (Math.abs(x.tick - anchorTick) < Math.abs(steps[best].tick - anchorTick)) best = i;
      });
      const atEnd = anchorTick >= Math.max(...steps.map((x) => x.tick));
      active = atEnd && broken && divFork >= 0 ? divFork : best;
    }
    renderStep();
    $("status").textContent = "";
    renderBreak();
    renderMethod();
    $("raw-body").textContent = JSON.stringify({
      scenario: shown.id,
      broken,
      faults: shown.faults,
      arrivals: shown.arrivals,
      naive: { providerExecutions: results.naive.execs, finalOrder: results.naive.order },
      guarded: { providerExecutions: results.guarded.execs, finalOrder: results.guarded.order }
    }, null, 2);
  }
  function renderMethod() {
    const dl = el("dl");
    const fired = results.guarded.guards;
    if (!fired.length) dl.append(el("dd", { text: "No guard had to step in for this run." }));
    for (const g of fired) {
      dl.append(el("dt", { text: GUARD_INFO[g].name }), el("dd", { text: GUARD_INFO[g].plain }));
    }
    $("how-body").replaceChildren(el("p", { class: "muted", text: "Guards that fired in this run:" }), dl);
    const grid = el("div", { class: "chk" });
    grid.append(el("span", { class: "h", text: "Rule" }), el("span", { class: "h", text: "Naive" }), el("span", { class: "h", text: "Guarded" }));
    const rules = [["over-refund", "Never pay out more than was captured"], ["duplicate-effect", "No duplicate side effects"], ["terminal-moved", "Finished orders stay finished"]];
    for (const [rule, text] of rules) {
      const n = results.naive.violations.filter((v) => v.rule === rule).length === 0, g = results.guarded.violations.filter((v) => v.rule === rule).length === 0;
      grid.append(el("span", { text }), el("span", { text: n ? "\u2713 holds" : "\u2715 broken" }), el("span", { text: g ? "\u2713 holds" : "\u2715 broken" }));
    }
    $("inv-body").replaceChildren(grid);
  }
  function stop() {
    if (timer !== void 0) {
      window.clearInterval(timer);
      timer = void 0;
    }
  }
  function showAll() {
    stop();
    goTo(steps.length - 1);
    $("status").textContent = "";
  }
  function replay() {
    stop();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finish = () => {
      stop();
      goTo(steps.length - 1);
      const fork = broken ? ` Fork (without ${brokenName().toLowerCase()}): ${results.guarded.verdict.headline}.` : "";
      $("status").textContent = `Replay finished. Naive: ${results.naive.verdict.headline}. ${broken ? "Original (all guards)" : "Guarded"}: ${original.verdict.headline}.${fork}`;
    };
    if (reduce || steps.length === 0) {
      finish();
      return;
    }
    goTo(0);
    $("status").textContent = "Replaying\u2026";
    timer = window.setInterval(() => {
      if (active >= steps.length - 1) return finish();
      goTo(active + 1);
      if (active >= steps.length - 1) finish();
    }, 900);
  }
  function clearSeed() {
    $("seed-out").textContent = "";
  }
  function runSeed() {
    const n = Math.max(1, Math.min(999999, Math.floor(Number($("seed-n").value) || 1)));
    shown = perturb(current, n);
    render();
    const g = results.guarded, nv = results.naive;
    $("seed-out").textContent = `Seed ${n}: guarded broke ${g.violations.length} rules; naive broke ${nv.violations.length}. Guarded: ${g.verdict.headline}. Naive: ${nv.verdict.headline}.`;
  }
  buildPicker();
  buildBreaker();
  buildComposer();
  window.addEventListener("hashchange", applyHash);
  $("replay").addEventListener("click", replay);
  $("prev").addEventListener("click", () => {
    stop();
    goTo(active - 1);
  });
  $("next").addEventListener("click", () => {
    stop();
    goTo(active + 1);
  });
  $("scrub-range").addEventListener("input", () => {
    stop();
    goTo(Number($("scrub-range").value));
  });
  $("scrub-range").addEventListener("keydown", (e) => {
    const k = e.key;
    if (k === "Home") {
      e.preventDefault();
      stop();
      goTo(0);
    }
    if (k === "End") {
      e.preventDefault();
      stop();
      goTo(steps.length - 1);
    }
  });
  $("showall").addEventListener("click", showAll);
  phone.addEventListener("change", () => {
    naiveOpen = null;
    if (steps.length) renderStep();
  });
  $("seed-go").addEventListener("click", runSeed);
  $("seed-reset").addEventListener("click", () => {
    shown = current;
    clearSeed();
    render();
  });
  render();
  if (parseStory(location.hash)) applyHash();
})();
