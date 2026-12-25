import { CHOICES, CHOICE_LABEL, DEFAULT_POLICY, FEATURED, SITUATIONS, decide, evaluate, outcomeText, pathFor, usd, type Choice, type Outcome, type Policy, type Situation } from "./playground.ts";

const root = document.getElementById("playground");
if (root) init(root);

function init(root: HTMLElement) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  let policy: Policy = { ...DEFAULT_POLICY };
  let prev: { text: string; outcome: Outcome; rule: string } | null = null;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");

  const ruleName = (p: Policy) => CHOICE_LABEL[p.above] + (p.showFirst ? " · Show me first on" : "");

  function syncRadios() {
    for (const s of SITUATIONS) {
      for (const ch of CHOICES) {
        const input = document.getElementById(`pg-${s.id}-${ch}`) as HTMLInputElement | null;
        if (input) input.checked = policy[s.id] === ch;
      }
    }
    ($("pg-showfirst") as HTMLInputElement).checked = policy.showFirst;
    for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>(".pg-mirror"))) b.setAttribute("aria-pressed", String(b.dataset.choice === policy.above));
  }

  function renderOutcome() {
    const d = decide(FEATURED, policy);
    const text = outcomeText(FEATURED, d.outcome);
    const box = $("pg-outcome");
    box.dataset.outcome = d.outcome;
    $("pg-outcome-text").textContent = text;
    const why = d.outcome === "paid"
      ? "Nothing stopped it. The customer gets $40 more than they paid."
      : d.outcome === "blocked"
        ? "The rule stopped it before any money moved."
        : d.heldByPreview
          ? "Show me first laid out the plan. It waits until a person says yes or no."
          : "It waits for a person. Nobody has approved it, so nothing has been paid.";
    $("pg-outcome-why").textContent = why;
    const p = $("pg-prev");
    if (prev && prev.text !== text) {
      p.hidden = false;
      p.textContent = `Before (${prev.rule}): ${prev.text}`;
    } else if (prev) {
      p.hidden = false;
      p.textContent = `Before (${prev.rule}): ${prev.text} · same result`;
    } else {
      p.hidden = true;
    }
    return text;
  }

  function renderPath(animate: boolean) {
    const list = $("pg-path");
    const old = new Map<string, string>();
    for (const li of Array.from(list.children) as HTMLElement[]) old.set(li.dataset.key!, li.dataset.sig!);
    list.replaceChildren();
    for (const s of pathFor(FEATURED, policy)) {
      const sig = s.text + "|" + s.tag;
      const li = document.createElement("li");
      li.className = "pg-step pg-" + s.state;
      li.dataset.key = s.key;
      li.dataset.sig = sig;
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
      if (animate && old.size && old.get(s.key) !== sig && !reduce.matches) li.classList.add("pg-changed");
      list.append(li);
    }
  }

  function renderMetrics() {
    const m = evaluate(policy);
    const set = (id: string, x: { text: string; pct: string | null }) => {
      $(id).textContent = x.text;
      $(id + "-pct").textContent = x.pct ?? "";
    };
    set("pg-m-false", m.falseBlock);
    set("pg-m-esc", m.escaped);
    set("pg-m-load", m.review);
    const tb = $("pg-cases");
    tb.replaceChildren();
    for (const r of m.rows) {
      const tr = document.createElement("tr");
      const cells = [
        `${usd(r.c.request)} refund on a ${usd(r.c.charge)} charge${r.c.alreadyRefunded ? ", already refunded once" : ""}`,
        r.c.safe ? "Valid" : "Unsafe",
        CHOICE_LABEL[r.choice],
        outcomeText(r.c, r.outcome),
        r.verdict,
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

  function render(animate: boolean) {
    syncRadios();
    renderOutcome();
    renderPath(animate);
    renderMetrics();
  }

  function change(next: Partial<Policy>, announce: boolean) {
    const before = { text: outcomeText(FEATURED, decide(FEATURED, policy).outcome), outcome: decide(FEATURED, policy).outcome, rule: ruleName(policy) };
    policy = { ...policy, ...next };
    prev = before;
    render(true);
    if (announce) $("pg-live").textContent = `${ruleName(policy)}. Outcome: ${outcomeText(FEATURED, decide(FEATURED, policy).outcome)}.`;
  }

  root.addEventListener("click", e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".pg-mirror");
    if (b) change({ above: b.dataset.choice as Choice }, true);
  });
  root.addEventListener("change", e => {
    const t = e.target as HTMLInputElement;
    if (t.id === "pg-showfirst") return change({ showFirst: t.checked }, true);
    const m = /^pg-(within|above|repeat)-(ask|block|allow)$/.exec(t.id);
    if (m && t.checked) change({ [m[1] as Situation]: m[2] as Choice }, true);
  });
  $("pg-reset").addEventListener("click", () => {
    policy = { ...DEFAULT_POLICY };
    prev = null;
    render(false);
    $("pg-live").textContent = "Back to the starting rules. Outcome: " + outcomeText(FEATURED, decide(FEATURED, policy).outcome) + ".";
  });

  render(false);
}
