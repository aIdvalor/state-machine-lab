import { SCENARIOS, perturb, type Scenario } from "./scenarios.ts";
import { impact, runBoth, type Impact, type RunResult, type TimelineEntry } from "./sim.ts";
import { usd, type BrokenGuard } from "./core.ts";
import { BREAKABLES, GUARD_INFO } from "./guards.ts";
import { MAX_STEPS, MIN_STEPS, PALETTE, compose, encodeStory, parseStory, validStory } from "./story.ts";
import { alignSteps, firstDifference, firstDivergence, guardAt, previewOf, type Lane, type Step } from "./steps.ts";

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
let original: RunResult;            // guarded with every guard on: the baseline a fork is compared against
let lanes: Lane[] = [];
let steps: Step[] = [];
let active = 0;                     // index of the active step
let divNG = -1;                     // divergence: naive vs guarded lane shown
let divFork = -1;                   // divergence: original vs fork
let hits: Impact[] = [];
let naiveOpen: boolean | null = null;   // mobile fork mode: remember whether the naive baseline is unfolded
const phone = window.matchMedia("(max-width: 640px)");
let story: string[] = [];
let custom = false;   // "Build your own" mode
let ran = false;      // a custom story has been run
const FB = "https://github.com/aIdvalor/state-machine-lab/issues/new?template=looks-wrong.yml";
const CUSTOM_LABEL = "Build your own failure scenario";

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
  sel.addEventListener("change", () => { const tick = steps[active]?.tick; broken = (sel.value || null) as BrokenGuard | null; render(tick); });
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

const TAG = { guard: "✓ Guard", harm: "✕ Problem", ok: "", info: "" } as const;
const OUTCOME_MARK = { Allowed: "✓", Blocked: "⊘", Held: "‖" } as const;

function laneOf(t: TimelineEntry, lane: Lane): number { return lane.timeline.indexOf(t); }

/** Plainer wording for "Books updated; state stays X": say what was recorded. */
function plainResult(t: TimelineEntry): string {
  const noun = /^Refund requested|^Refund settled/.test(t.event) ? "Refund recorded"
    : /^Chargeback/.test(t.event) ? "Dispute recorded"
    : "Recorded";
  return t.result.replace(/Books updated;/g, `${noun};`);
}

const GUARD_OFF_BADGE: Record<string, string> = {
  "refund-cap": "⚠ Guard off — over-refund allowed",
  "idempotency-key": "⚠ Guard off — duplicate refund allowed",
  "one-in-flight": "⚠ Guard off — second refund allowed",
  "terminal": "⚠ Guard off — finished order reopened",
  "hold-early": "⚠ Guard off — early event dropped",
  "reconcile": "⚠ Guard off — missing settlement not repaired",
  "evidence": "⚠ Guard off — dispute evidence not sent",
};

function record(t: TimelineEntry, lane: Lane, stepIdx: number): HTMLElement {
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
  line.append(el("span", { class: "pv-k", text: "State:" }), ` ${pv.before} → ${pv.after} · `);
  line.append(el("strong", { class: "pv-out", text: pv.problem ? "✕ Ran unguarded — broke a rule" : `${OUTCOME_MARK[pv.outcome]} ${pv.outcome}` }));
  box.append(line);
  void stepIdx;
  return box;
}

function renderScrubber() {
  const ol = $("scrub"); ol.replaceChildren();
  steps.forEach((st, i) => {
    const li = el("li");
    const marks: string[] = [];
    if (i === divNG) marks.push("Divergence");
    if (i === divFork && i !== divNG) marks.push("Fork splits");
    const b = el("button", { class: `step${i === divNG ? " divergence" : ""}${i === divFork ? " forksplit" : ""}`, attrs: { type: "button", "data-step": String(i), "aria-label": `Step ${i + 1} of ${steps.length}, time ${st.tick}${marks.length ? ", " + marks.join(", ") : ""}` } });
    b.append(el("span", { class: "sn", text: String(i + 1) }));
    if (marks.length) b.append(el("span", { class: "sm", text: marks.join(" · ") }));
    b.addEventListener("click", () => { stop(); goTo(i); });
    b.addEventListener("focus", () => { if (i === divNG || i === divFork) goTo(i); });
    li.append(b); ol.append(li);
  });
}

function goTo(i: number) {
  active = Math.max(0, Math.min(steps.length - 1, i));
  renderStep();
}

/** Step count of the same story with all guards on, when a fork is showing. */
function forkModeSteps(): number | null {
  if (!lanes.some(l => l.id === "fork")) return null;
  return alignSteps(lanes.filter(l => l.id !== "fork")).length;
}

function renderStep() {
  const st = steps[active];
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#scrub button")];
  buttons.forEach((b, i) => { b.classList.toggle("done", i < active); b.classList.toggle("active", i === active); if (i === active) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current"); });
  const range = $("scrub-range") as HTMLInputElement;
  range.max = String(Math.max(0, steps.length - 1)); range.value = String(active);
  range.setAttribute("aria-valuetext", st ? `Step ${active + 1} of ${steps.length}, time ${st.tick}` : "No steps");
  const base = forkModeSteps();
  const extra = base !== null ? steps.length - base : 0;
  $("step-label").textContent = st ? `Step ${active + 1} of ${steps.length}${extra > 0 ? ` · Fork adds ${extra} step${extra === 1 ? "" : "s"}` : ""}` : "";
  ($("prev") as HTMLButtonElement).disabled = active <= 0;
  ($("next") as HTMLButtonElement).disabled = active >= steps.length - 1;

  const grid = $("lanes"); grid.replaceChildren();
  grid.style.setProperty("--lanes", String(lanes.length));
  grid.classList.toggle("three", lanes.length === 3);
  const forkMode = lanes.some(l => l.id === "fork");
  const cols = lanes.map((lane, k) => {
    const col = el("div", { class: `lane lane-${lane.id}`, attrs: { "data-lane": lane.id } });
    col.append(el("h3", { text: lane.label }));
    const cell = st?.cells[k] ?? [];
    if (lane.id === "fork" && active === divFork && broken) col.append(el("p", { class: "offbadge", text: GUARD_OFF_BADGE[broken] ?? "⚠ Guard off — bad step allowed" }));
    if (!cell.length) col.append(el("p", { class: "muted none", text: lane.id === "fork" && active === divFork ? "The guard that would step in here is off, so nothing stops it." : "Nothing happens at this step." }));
    for (const t of cell) col.append(record(t, lane, active));
    return col;
  });
  if (forkMode) {
    // Mobile fork mode: Original and Fork first; the naive baseline folds away behind a disclosure.
    const naiveIdx = lanes.findIndex(l => l.id === "naive");
    lanes.forEach((lane, k) => { if (lane.id !== "naive") grid.append(cols[k]!); });
    const d = el("details", { class: "naive-d" });
    d.open = naiveOpen ?? !phone.matches;
    d.addEventListener("toggle", () => { if (phone.matches) naiveOpen = d.open; });
    d.append(el("summary", { text: "Show naïve baseline" }));
    cols[naiveIdx]!.querySelector("h3")?.remove();
    d.append(cols[naiveIdx]!);
    grid.append(d);
  } else grid.append(...cols);
  renderNote();
  renderHistory();
}

function renderNote() {
  const note = $("step-note"); note.replaceChildren(); note.hidden = true;
  const st = steps[active]; if (!st) return;
  const guardedIdx = lanes.findIndex(l => l.id === "guarded");
  const forkIdx = lanes.findIndex(l => l.id === "fork");
  if (active === divNG) {
    const g = guardAt(st, guardedIdx);
    note.hidden = false;
    note.append(el("strong", { text: "Divergence. " }));
    if (g) note.append(`The guarded side steps in here: ${g.name}. ${g.plain}`);
    else {
      const later = steps.slice(active).map(s => guardAt(s, guardedIdx)).find(Boolean);
      note.append(later ? `The two sides part ways here. The guarded side answers with ${later.name}: ${later.plain}` : "The two sides part ways here.");
    }
  }
  if (forkIdx >= 0 && active === divFork) {
    note.hidden = false;
    const name = brokenName();
    const f = lanes[forkIdx]!;
    const bad = f.timeline.some(t => t.verdict === "harm");
    if (note.childNodes.length > 1) note.append(el("br"));
    note.append(el("strong", { text: "Fork splits. " }));
    note.append(`From here the fork without ${name.toLowerCase()} behaves differently from the original.${bad ? " The fork shows a problem the original avoided." : ""}`);
  }
}

function renderHistory() {
  const box = $("history"); box.replaceChildren();
  const table = el("table", { class: "hist" });
  const thead = el("thead"); const hr = el("tr");
  hr.append(el("th", { text: "Step", attrs: { scope: "col" } }));
  for (const l of lanes) hr.append(el("th", { text: l.label, attrs: { scope: "col" } }));
  thead.append(hr); table.append(thead);
  const tb = el("tbody");
  steps.forEach((st, i) => {
    if (i > active) return;
    const tr = el("tr", { class: i === active ? "active" : "" });
    const th = el("th", { attrs: { scope: "row" } });
    const b = el("button", { class: "hstep", text: `${i + 1}`, attrs: { type: "button", "aria-label": `Go to step ${i + 1}` } });
    b.addEventListener("click", () => { stop(); goTo(i); });
    th.append(b);
    if (i === divNG) th.append(el("span", { class: "hmark", text: "Divergence" }));
    tr.append(th);
    st.cells.forEach((cell, k) => {
      const td = el("td");
      if (!cell.length) td.append(el("span", { class: "muted", text: "—" }));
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
  table.append(tb); box.append(table);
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
    return { text: `${brokenName()} is off. This run now ${failPhrase(here)}.${extra}`, suggest: others.length > 0 };
  }
  if (hits.length) {
    const list = hits.map(h => `“${h.title}” (${failPhrase(h)})`).join("; ");
    return { text: `${brokenName()} is off. This run still holds. It is what fails ${list}.`, suggest: true };
  }
  return { text: `${brokenName()} is off. Every scripted scenario still holds.`, suggest: false };
}

function renderBreak() {
  hits = broken ? impact(broken, SCENARIOS) : [];
  const { text, suggest } = breakCopy();
  const out = $("break-out");
  out.textContent = text;
  const go = $("break-go") as HTMLButtonElement;
  go.hidden = !suggest;
}

function render(anchorTick?: number) {
  stop();
  const show = !custom || ran;
  $("composer").hidden = !custom;
  $("summary").hidden = !show; $("timeline").hidden = !show;
  if (!show) { $("sum-h").textContent = ""; return; }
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
  ($("fb-link") as HTMLAnchorElement).href = `${FB}&where=${encodeURIComponent(where)}`;
  $("sum-h").textContent = shown.blurb;
  const cards = [card(results.naive, "Naive state machine")];
  if (broken) cards.push(card(original, "Original (all guards)"), card(results.guarded, `Fork (without ${brokenName().toLowerCase()})`));
  else cards.push(card(results.guarded, "Guarded state machine"));
  $("cards").replaceChildren(...cards);
  $("cards").classList.toggle("three", !!broken);
  renderScrubber();
  // Land on the step where the sides part ways, so the guard that stepped in is visible without hunting.
  const land = broken && divFork >= 0 ? divFork : divNG;
  active = land >= 0 ? land : steps.length - 1;
  // Toggling Break-a-guard keeps the same event (tick) in view instead of jumping to another step.
  if (anchorTick !== undefined && steps.length) {
    let best = 0;
    steps.forEach((x, i) => { if (Math.abs(x.tick - anchorTick) < Math.abs(steps[best]!.tick - anchorTick)) best = i; });
    // At the end of the timeline there is no event to hold on to: land on the split so the fork is visible.
    const atEnd = anchorTick >= Math.max(...steps.map(x => x.tick));
    active = atEnd && broken && divFork >= 0 ? divFork : best;
  }
  renderStep();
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
  if (reduce || steps.length === 0) { finish(); return; }
  goTo(0);
  $("status").textContent = "Replaying…";
  timer = window.setInterval(() => {
    if (active >= steps.length - 1) return finish();
    goTo(active + 1);
    if (active >= steps.length - 1) finish();
  }, 900);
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
$("prev").addEventListener("click", () => { stop(); goTo(active - 1); });
$("next").addEventListener("click", () => { stop(); goTo(active + 1); });
$("scrub-range").addEventListener("input", () => { stop(); goTo(Number(($("scrub-range") as HTMLInputElement).value)); });
$("scrub-range").addEventListener("keydown", e => {
  const k = (e as KeyboardEvent).key;
  if (k === "Home") { e.preventDefault(); stop(); goTo(0); }
  if (k === "End") { e.preventDefault(); stop(); goTo(steps.length - 1); }
});
$("showall").addEventListener("click", showAll);
phone.addEventListener("change", () => { naiveOpen = null; if (steps.length) renderStep(); });
$("seed-go").addEventListener("click", runSeed);
$("seed-reset").addEventListener("click", () => { shown = current; clearSeed(); render(); });
render();
if (parseStory(location.hash)) applyHash();
import "./playground-ui.ts";
