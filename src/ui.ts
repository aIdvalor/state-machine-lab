import { SCENARIOS, perturb, type Scenario } from "./scenarios.ts";
import { impact, runBoth, type Impact, type RunResult, type TimelineEntry } from "./sim.ts";
import { usd, type BrokenGuard } from "./core.ts";
import { BREAKABLES, GUARD_INFO } from "./guards.ts";
import { MAX_STEPS, MIN_STEPS, PALETTE, compose, encodeStory, parseStory, validStory } from "./story.ts";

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
let broken: BrokenGuard | null = null;
let timer: number | undefined;
let results: { naive: RunResult; guarded: RunResult };
let hits: Impact[] = [];
let story: string[] = [];
let custom = false;   // "Build your own" mode
let ran = false;      // a custom story has been run
const FB = "https://github.com/aIdvalor/state-machine-lab/issues/new?template=looks-wrong.yml";
const CUSTOM_LABEL = "Build your own failure story";

const TAG = { guard: "✓ Guard", harm: "✕ Problem", ok: "", info: "" } as const;
const stateName = (s: string) => s.replaceAll("_", " ");
const brokenName = () => BREAKABLES.find(b => b.id === broken)?.name ?? "a guard";

function syncPickers(id: string) {
  const sel = $("sc-select") as HTMLSelectElement;
  if (sel.value !== id) sel.value = id;
  for (const r of document.querySelectorAll<HTMLInputElement>("input[name=scenario]")) r.checked = r.value === id;
}
function clearHash() { if (location.hash) history.replaceState(null, "", location.pathname + location.search); }

function selectScenario(id: string) {
  if (id === "custom") { custom = true; syncPickers("custom"); ran = validStory(story) && !!parseStory(location.hash); if (ran) runStory(false); else { renderComposer(""); render(); } return; }
  const s = SCENARIOS.find(x => x.id === id);
  if (!s) return;
  custom = false; ran = false; current = s; shown = s; clearSeed(); clearHash(); syncPickers(id); render();
}

function buildPicker() {
  const sel = $("sc-select") as HTMLSelectElement;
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
  const sel = $("break-sel") as HTMLSelectElement;
  sel.append(el("option", { text: "All guards on", attrs: { value: "" } }));
  for (const b of BREAKABLES) sel.append(el("option", { text: b.name, attrs: { value: b.id } }));
  sel.addEventListener("change", () => { broken = (sel.value || null) as BrokenGuard | null; render(); });
  $("break-go").addEventListener("click", () => {
    const first = hits.find(h => h.id !== shown.id) ?? hits[0];
    if (first) selectScenario(first.id);
  });
}

// ───────── build your own failure story ─────────
function buildComposer() {
  const pal = $("palette");
  for (const it of PALETTE) {
    const b = el("button", { text: `+ ${it.label}`, attrs: { type: "button", "data-code": it.code } });
    b.addEventListener("click", () => { if (story.length < MAX_STEPS && !(it.single && story.includes(it.code))) { story.push(it.code); ran = false; renderComposer(`Added “${it.label}”.`); } });
    pal.append(b);
  }
  $("cmp-run").addEventListener("click", () => runStory(true));
  $("cmp-clear").addEventListener("click", () => { story = []; ran = false; clearHash(); renderComposer("Cleared."); render(); });
  $("cmp-copy").addEventListener("click", copyLink);
  $("cmp-edit").addEventListener("click", () => { ran = false; renderComposer("Edit your steps, then run it again."); render(); ($("palette").querySelector("button:not(:disabled)") as HTMLElement | null)?.focus(); });
  renderComposer("");
}

function renderComposer(msg: string) {
  const seq = $("seq"); seq.replaceChildren();
  story.forEach((c, i) => {
    const it = PALETTE.find(p => p.code === c)!;
    const rm = el("button", { text: "Remove", attrs: { type: "button", "aria-label": `Remove step ${i + 1}: ${it.label}` } });
    rm.addEventListener("click", () => { story.splice(i, 1); ran = false; renderComposer(`Removed “${it.label}”.`); });
    seq.append(el("li", {}, [el("span", { text: it.label }), rm]));
  });
  $("seq-empty").hidden = story.length > 0;
  for (const b of document.querySelectorAll<HTMLButtonElement>("#palette button")) {
    const it = PALETTE.find(p => p.code === b.dataset.code)!;
    b.disabled = story.length >= MAX_STEPS || (it.single && story.includes(it.code));
  }
  const okLen = validStory(story);
  ($("cmp-run") as HTMLButtonElement).disabled = !okLen;
  ($("cmp-copy") as HTMLButtonElement).disabled = !(ran && okLen);
  $("composer").classList.toggle("ran", custom && ran);
  $("cmp-run").hidden = custom && ran;
  $("cmp-edit").hidden = !(custom && ran);
  $("cmp-status").textContent = msg || (story.length < MIN_STEPS ? `Add ${MIN_STEPS - story.length} more to run it.` : "");
}

function runStory(setHash: boolean) {
  if (!validStory(story)) return;
  custom = true; ran = true;
  current = compose(story); shown = current; clearSeed();
  syncPickers("custom");
  const h = "#story=" + encodeStory(story);
  if (setHash && location.hash !== h) history.replaceState(null, "", location.pathname + location.search + h);
  renderComposer("");
  render();
  if (setHash) $("sum-h").focus();
}

async function copyLink() {
  const url = location.href;
  try { await navigator.clipboard.writeText(url); $("cmp-status").textContent = "Link copied. It holds only your list of steps."; }
  catch { $("cmp-status").textContent = "Couldn't copy automatically. Copy the address from your browser bar."; }
}

function applyHash() {
  const codes = parseStory(location.hash);
  if (!codes) return;
  story = codes; runStory(false);
}

function card(r: RunResult, title: string): HTMLElement {
  const good = r.verdict.kind === "ok";
  const c = el("article", { class: `card ${good ? "good" : "bad"}` });
  c.append(el("h3", { text: title }));
  c.append(el("p", { class: "verdict", text: `${good ? "✓" : "✕"} ${r.verdict.headline}` }));
  const wait = r.order.pending[0];
  const stateNote = wait ? `Still waiting on refund ${wait.key}.` : `Order ends as “${stateName(r.order.state)}”.`;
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
  const meta = el("span", { class: "t" });
  meta.append(`t=${t.tick} · `);
  meta.append(el("span", { class: "who", text: t.who }));
  meta.append(` · state: ${stateName(t.state)}`);
  li.append(meta);
  li.append(el("span", { class: "e", text: t.event }));
  const r = el("span", { class: "r" });
  if (TAG[t.verdict]) r.append(el("span", { class: "tag", text: TAG[t.verdict] }));
  r.append(t.result);
  li.append(r);
  return li;
}

function failPhrase(h: Impact): string {
  if (h.lostCents > 0) return `pays out ${usd(h.lostCents)} too much`;
  if (h.kind === "stuck") return "gets stuck: " + h.headline.replace(/^Stuck: /, "");
  if (h.kind === "corrupt") return "reopens a finished order";
  return h.headline.toLowerCase();
}
function breakCopy(): { text: string; suggest: boolean } {
  if (!broken) return { text: "", suggest: false };
  const g = results.guarded.verdict;
  const here: Impact | undefined = custom
    ? (g.kind !== "ok" ? { id: shown.id, title: shown.title, headline: g.headline, lostCents: g.lostCents, kind: g.kind } : undefined)
    : hits.find(h => h.id === shown.id);
  const others = hits.filter(h => h.id !== shown.id);
  if (here) {
    const extra = others.length ? ` Also fails: ${others.map(h => `“${h.title}” (${failPhrase(h)})`).join("; ")}.` : "";
    return { text: `${brokenName()} is off. This story now ${failPhrase(here)}.${extra}`, suggest: others.length > 0 };
  }
  if (hits.length) {
    const list = hits.map(h => `“${h.title}” (${failPhrase(h)})`).join("; ");
    return { text: `${brokenName()} is off. This story still holds. It is what fails ${list}.`, suggest: true };
  }
  return { text: `${brokenName()} is off. Every scripted story still holds.`, suggest: false };
}

function renderBreak() {
  hits = broken ? impact(broken, SCENARIOS) : [];
  const { text, suggest } = breakCopy();
  const out = $("break-out");
  out.textContent = text;
  const go = $("break-go") as HTMLButtonElement;
  go.hidden = !suggest;
}

function render() {
  stop();
  const show = !custom || ran;
  $("composer").hidden = !custom;
  $("summary").hidden = !show; $("timeline").hidden = !show;
  if (!show) { $("sum-h").textContent = ""; return; }
  results = runBoth(shown, broken);
  const where = (custom ? `Custom story ${encodeStory(story)}` : `Scenario ${shown.id}`) + (broken ? `, guard off: ${broken}` : "");
  ($("fb-link") as HTMLAnchorElement).href = `${FB}&where=${encodeURIComponent(where)}`;
  $("sum-h").textContent = shown.blurb;
  const guardedTitle = broken ? `Guarded state machine, ${brokenName().toLowerCase()} off` : "Guarded state machine";
  $("cards").replaceChildren(card(results.naive, "Naive state machine"), card(results.guarded, guardedTitle));
  $("cols").replaceChildren(timelineCol(results.naive, "Naive"), timelineCol(results.guarded, "Guarded"));
  $("status").textContent = "";
  renderBreak();
  renderMethod();
  $("raw-body").textContent = JSON.stringify({
    scenario: shown.id, broken, faults: shown.faults, arrivals: shown.arrivals,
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
    const extra = broken && results.guarded.verdict.kind !== "ok" ? ` With ${brokenName().toLowerCase()} off, the guarded machine no longer holds.` : "";
    $("status").textContent = `Replay finished. Naive: ${results.naive.verdict.headline}. Guarded: ${results.guarded.verdict.headline}.${extra}`;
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
buildBreaker();
buildComposer();
window.addEventListener("hashchange", applyHash);
$("replay").addEventListener("click", replay);
$("showall").addEventListener("click", showAll);
$("seed-go").addEventListener("click", runSeed);
$("seed-reset").addEventListener("click", () => { shown = current; clearSeed(); render(); });
render();
if (parseStory(location.hash)) applyHash();
