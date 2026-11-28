import { SCENARIOS, perturb, type Scenario } from "./scenarios.ts";
import { runBoth, type RunResult, type TimelineEntry } from "./sim.ts";
import { usd } from "./core.ts";
import { GUARD_INFO } from "./guards.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: { class?: string; text?: string; attrs?: Record<string, string> } = {}, kids: (Node | string)[] = []) {
  const n = document.createElement(tag);
  if (props.class) n.className = props.class;
  if (props.text !== undefined) n.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) n.setAttribute(k, v);
  for (const k of kids) n.append(k);
  return n;
}

let current: Scenario = SCENARIOS[0]!;
let shown: Scenario = current;
let timer: number | undefined;
let results: { naive: RunResult; guarded: RunResult };

const TAG = { guard: "✓ Guard", harm: "✕ Problem", ok: "", info: "" } as const;

function buildPicker() {
  const box = el("div", { class: "opts" });
  SCENARIOS.forEach((s, i) => {
    const id = `sc-${s.id}`;
    const input = el("input", { attrs: { type: "radio", name: "scenario", id, value: s.id } });
    if (i === 0) input.checked = true;
    input.addEventListener("change", () => { current = s; shown = s; clearSeed(); render(); });
    box.append(el("div", { class: "opt" }, [input, el("label", { text: s.title, attrs: { for: id } })]));
  });
  $("picker").append(box);
}

function card(r: RunResult, title: string): HTMLElement {
  const good = r.verdict.kind === "ok";
  const c = el("article", { class: `card ${good ? "good" : "bad"}` });
  c.append(el("h3", { text: title }));
  c.append(el("p", { class: "verdict", text: `${good ? "✓" : "✕"} ${r.verdict.headline}` }));
  const stateNote = r.order.pending ? `Still waiting on refund ${r.order.pending.key}.` : `Order ends as “${r.order.state.replace("_", " ")}”.`;
  c.append(el("p", { class: "facts", text: `Customer was charged ${usd(r.capturedTruth)}. Money paid out: ${usd(r.refundsPaid + r.chargebackLoss)}. ${stateNote}` }));
  return c;
}

function timelineCol(r: RunResult, title: string): HTMLElement {
  const col = el("div", { class: "col" });
  col.append(el("h3", { text: title }));
  const ol = el("ol", { class: "tl", attrs: { "aria-label": `${title} timeline` } });
  r.timeline.forEach(t => ol.append(item(t)));
  col.append(ol);
  return col;
}
function item(t: TimelineEntry): HTMLElement {
  const li = el("li", { class: t.verdict, attrs: { "data-tick": String(t.tick) } });
  li.append(el("span", { class: "t", text: `t=${t.tick} · ${t.actor} · state: ${t.state.replace("_", " ")}` }));
  li.append(el("span", { class: "e", text: t.event }));
  const r = el("span", { class: "r" });
  if (TAG[t.verdict]) r.append(el("span", { class: "tag", text: TAG[t.verdict] }));
  r.append(t.result);
  li.append(r);
  return li;
}

function render() {
  stop();
  results = runBoth(shown);
  const h = $("sum-h");
  h.textContent = shown.blurb;
  const cards = $("cards"); cards.replaceChildren(card(results.naive, "Naive state machine"), card(results.guarded, "Guarded state machine"));
  const cols = $("cols"); cols.replaceChildren(timelineCol(results.naive, "Naive"), timelineCol(results.guarded, "Guarded"));
  $("status").textContent = "";
  renderMethod();
  $("raw-body").textContent = JSON.stringify({
    scenario: shown.id, faults: shown.faults, arrivals: shown.arrivals,
    naive: { providerExecutions: results.naive.execs, finalOrder: results.naive.order },
    guarded: { providerExecutions: results.guarded.execs, finalOrder: results.guarded.order },
  }, null, 2);
}

function renderMethod() {
  const dl = el("dl");
  const fired = results.guarded.guards;
  if (!fired.length) dl.append(el("dd", { text: "No guard had to step in for this run." }));
  for (const g of fired) { dl.append(el("dt", { text: GUARD_INFO[g].name }), el("dd", { text: GUARD_INFO[g].plain })); }
  $("how-body").replaceChildren(el("p", { class: "muted", text: "Guards that fired in this run:" }), dl);

  const grid = el("div", { class: "chk" });
  grid.append(el("span", { class: "h", text: "Rule" }), el("span", { class: "h", text: "Naive" }), el("span", { class: "h", text: "Guarded" }));
  const rules: [string, string][] = [["over-refund", "Never pay out more than was captured"], ["duplicate-effect", "No duplicate side effects"], ["terminal-moved", "Finished orders stay finished"]];
  for (const [rule, text] of rules) {
    const n = results.naive.violations.filter(v => v.rule === rule).length === 0, g = results.guarded.violations.filter(v => v.rule === rule).length === 0;
    grid.append(el("span", { text }), el("span", { text: n ? "✓ holds" : "✕ broken" }), el("span", { text: g ? "✓ holds" : "✕ broken" }));
  }
  $("inv-body").replaceChildren(grid);
}

function stop() { if (timer !== undefined) { window.clearInterval(timer); timer = undefined; } }

function showAll() {
  stop();
  document.querySelectorAll<HTMLElement>("ol.tl li").forEach(li => (li.hidden = false));
  $("status").textContent = "";
}

function replay() {
  stop();
  const lis = [...document.querySelectorAll<HTMLElement>("ol.tl li")];
  const ticks = [...new Set(lis.map(li => Number(li.dataset.tick)))].sort((a, b) => a - b);
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finish = () => {
    stop();
    $("status").textContent = `Replay finished. Naive: ${results.naive.verdict.headline}. Guarded: ${results.guarded.verdict.headline}.`;
  };
  if (reduce) { showAll(); finish(); return; }
  lis.forEach(li => (li.hidden = true));
  $("status").textContent = "Replaying…";
  let i = 0;
  const step = () => {
    if (i >= ticks.length) return finish();
    const t = ticks[i++]!;
    lis.filter(li => Number(li.dataset.tick) === t).forEach(li => (li.hidden = false));
  };
  step();
  timer = window.setInterval(step, 700);
}

function clearSeed() { $("seed-out").textContent = ""; }

function runSeed() {
  const n = Math.max(1, Math.min(999999, Math.floor(Number(($("seed-n") as HTMLInputElement).value) || 1)));
  shown = perturb(current, n);
  render();
  const g = results.guarded, nv = results.naive;
  $("seed-out").textContent = `Seed ${n}: guarded broke ${g.violations.length} rules; naive broke ${nv.violations.length}. Guarded: ${g.verdict.headline}. Naive: ${nv.verdict.headline}.`;
}

buildPicker();
$("replay").addEventListener("click", replay);
$("showall").addEventListener("click", showAll);
$("seed-go").addEventListener("click", runSeed);
$("seed-reset").addEventListener("click", () => { shown = current; clearSeed(); render(); });
render();
