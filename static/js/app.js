import { scripture, bindScripture } from "./scripture.js";
import { Store } from "./store.js";
import { initUpdates } from "./updates.js";
import {
  TZ, todayStr, addDays, parse, weekday, mondayOf, daysBetween,
  scoreSeries, currentScore, streaks, sumRange, isSuccess,
} from "./score.js";
import { inPlan, weekOf, runFor, liftFor, isPlannedRest, daysToRace, phaseOf, weekDays, dayKey } from "./plan.js";
import { buildWorkout, workoutFor, doneSets, lastLine, lastPerformance, topSet, STEP_LB } from "./lifts.js";

import { summary, forecast, bedtimeStats } from "./progress.js";

const HOLD_MS = 450;
const DAYS_SHOWN = 5;
const store = new Store();
const $app = document.getElementById("app");
bindScripture($app, store, toast);
const WD = ["S", "M", "T", "W", "T", "F", "S"];
const WD_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => Math.round(x * 100);
const num = (v) => (Math.round(v * 10) / 10).toString();
const habitById = (id) => store.habits.find((h) => h.id === id);
// innerHTML safety: every free-text field goes through esc(); ids/colors are shape-checked
// in Store._ingest, days are generated locally; CSP blocks inline script as a second layer.

// Real entries plus plan-driven rest days ("/" without a tap) for Strength and Miles.
function habitEntries(h, today = todayStr()) {
  const m = store.byHabit(h.id);
  const plan = store.plan;
  if (!plan || (h.id !== "strength" && h.id !== "miles")) return m;
  const end = today < plan.race.date ? today : plan.race.date;
  for (let day = plan.start; day <= end; day = addDays(day, 1)) {
    if (!m.has(day) && isPlannedRest(plan, h.id, day)) m.set(day, { habit_id: h.id, day, state: "skip", value: null, virtual: true });
  }
  return m;
}
function entryFor(h, day) {
  return store.get(h.id, day) || (store.plan && day <= todayStr() && isPlannedRest(store.plan, h.id, day)
    ? { state: "skip", virtual: true } : undefined);
}

// ---- small renderers ----------------------------------------------------------------
function ring(score, color, size = 44, stroke = 5, label = true) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const off = c * (1 - Math.max(0, Math.min(1, score)));
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-label="Score ${pct(score)}%">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-track" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="${color}" stroke-width="${stroke}" fill="none"
      stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}"
      transform="rotate(-90 ${size / 2} ${size / 2})" class="ring-fill"/>
    ${label ? `<text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" class="ring-text" style="font-size:${size * 0.28}px">${pct(score)}</text>` : ""}
  </svg>`;
}

function cellInner(h, e, future = false, compact = false) {
  if (future) return "";
  if (e && e.state === "skip") return `<span class="mark skip${e.virtual ? " planned" : ""}">/</span>`;
  if (h.kind === "number") {
    const v = e && e.state === "yes" ? e.value : 0;
    if (!v) return `<span class="mark none">${compact ? "·" : "0"}</span>`;
    return `<span class="mark num ${v >= h.target ? "hit" : "part"}">${num(v)}</span>`;
  }
  if (e && e.state === "yes") return `<span class="mark yes">✓</span>`;
  return `<span class="mark none">✗</span>`;
}

function cell(h, day, cls = "cell") {
  const e = entryFor(h, day);
  const done = isSuccess(h, e);
  const future = day > todayStr();
  return `<button class="${cls}${done ? " done" : ""}${future ? " future" : ""}" ${future ? "disabled" : ""}
    data-hold data-habit="${h.id}" data-day="${day}" style="--c:${h.color}"
    aria-label="${esc(h.name)} ${day}">${cellInner(h, e, future, cls !== "cell")}</button>`;
}

function shortDate(day) {
  const d = parse(day);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;
}

// ---- views -----------------------------------------------------------------------
function viewToday() {
  const today = todayStr();
  const days = Array.from({ length: DAYS_SHOWN }, (_, i) => addDays(today, i - (DAYS_SHOWN - 1)));
  const d = parse(today);
  const doneToday = store.habits.filter((h) => isSuccess(h, entryFor(h, today)) || entryFor(h, today)?.state === "skip").length;
  const total = store.habits.length || 1;

  const head = days.map((day) => {
    const dd = parse(day);
    return `<div class="dh${day === today ? " today" : ""}"><span>${WD[dd.getUTCDay()]}</span><b>${dd.getUTCDate()}</b></div>`;
  }).join("");

  const cards = store.habits.map((h) => {
    const he = habitEntries(h, today);
    const score = currentScore(h, he, today);
    let extra = "";
    const goal = weeklyTarget(h, today);
    if (h.kind === "number" && goal) {
      const wk = sumRange(h, he, mondayOf(today), today).total;
      extra = `<div class="weekbar"><div style="width:${Math.min(100, (wk / goal) * 100)}%;background:${h.color}"></div></div>
        <div class="sub">${num(wk)} / ${num(goal)} ${esc(h.unit)} this week</div>`;
    } else {
      extra = h.time_label ? `<div class="sub">${esc(h.time_label)}</div>` : `<div class="sub">${h.allow_skip ? "tap: rest day" : ""}</div>`;
    }
    return `<article class="card" style="--c:${h.color}">
      <a class="card-main" href="#/habit/${h.id}">
        ${ring(score, h.color)}
        <div class="card-text"><div class="name">${esc(h.name)}</div>${extra}</div>
      </a>
      <div class="cells">${days.map((day) => cell(h, day)).join("")}</div>
    </article>`;
  }).join("");

  return `
    <header class="top">
      <div>
        <div class="eyebrow">LifeOS</div>
        <h1>${WD_LONG[d.getUTCDay()]}, ${shortDate(today)}</h1>
      </div>
      <div class="overview" title="Done today">${ring(doneToday / total, "var(--accent)", 54, 6, false)}
        <span class="overview-n">${doneToday}<small>/${total}</small></span></div>
    </header>
    <div class="habits">
      <div class="dayhead"><div class="dh-spacer"></div><div class="dh-days">${head}</div></div>
      <section class="cards">${cards}</section>
    </div>
    <p class="hint">Press and hold to check off. Tap a habit for details.</p>
    ${scripture(store,"today",today)}${trainingSection(today)}${reading("today",today)}`;
}

// ---- training plan --------------------------------------------------------------
const DOW = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DOW_SHORT = { mon: "M", tue: "T", wed: "W", thu: "T", fri: "F", sat: "S", sun: "S" };

function countdownCard(plan, today, big = false) {
  const left = daysToRace(plan, today);
  const total = daysToRace(plan, plan.start);
  const done = Math.min(1, Math.max(0, (total - left) / total));
  const w = weekOf(plan, today);
  const ph = w && phaseOf(plan, w);
  const race = plan.race;
  const status = left > 0 ? `${left}<small> days</small>` : left === 0 ? "Race day" : "Done";
  return `<div class="panel countdown${big ? " big" : ""}">
    <div class="cd-top">
      <div><div class="eyebrow">Race countdown</div>
        <div class="cd-n">${status}</div>
        <div class="sub">${esc(race.name)} · ${esc(race.weekday)}, ${shortDate(race.date)}, ${race.date.slice(0, 4)}</div></div>
      <div class="cd-week">${w ? `<b>Week ${w.n}</b><span>of ${plan.weeks.length}</span><em>${esc(ph ? ph.name : w.phase)}</em>` : ""}</div>
    </div>
    <div class="cd-bar"><div style="width:${(done * 100).toFixed(1)}%"></div></div>
    ${race.registered ? `<div class="chip ok">✓ Registered</div>` :
      `<a class="chip warn" href="${esc(race.url)}" target="_blank" rel="noopener noreferrer">Not registered yet · ${esc(race.price_now)} until ${shortDate(race.register_by)} · ${esc(race.price_late)} ›</a>`}
  </div>`;
}

function runLine(run, plan) {
  if (!run) return "";
  if (run.type === "RACE") return `<b>${run.mi} mi</b> · RACE DAY`;
  const hr = /easy|long/.test(run.type) ? ` · HR &lt; ${plan.easy_hr_cap}` : "";
  return `<b>${num(run.mi)} mi</b> · ${esc(run.type)}${hr}`;
}

// Template rows; with a day, loads come from the same prefill the logger uses (history + up 5).
function liftList(lift, day = null) {
  let rows = lift.items.map((it) => ({ ex: it.ex, sets: it.sets, reps: it.reps, load: it.load, up: false }));
  if (day && store.plan) {
    const w = weekOf(store.plan, day);
    const draft = buildWorkout({ day, letter: lift.letter, lift, workouts: store.workoutList(), aliases: store.plan.aliases,
      week: w, dayKey: dayKey(day) });
    rows = draft.exercises.map((ex) => ({ ex: ex.name, sets: ex.sets.length, reps: ex.target.reps,
      load: ex.sets[0].w == null ? "BW" : `${ex.sets[0].w} lb`, up: ex.hint.up }));
  }
  return `<ul class="lift-list">${rows.map((it) =>
    `<li><span>${esc(it.ex)}</span><b>${it.sets}×${esc(it.reps)}</b><em>${it.up ? `<i class="up">↑</i>` : ""}${esc(it.load)}</em></li>`).join("")}</ul>`;
}

function dayStatus(day, today) {
  const miles = habitById("miles"), strength = habitById("strength");
  const run = runFor(store.plan, day), lift = liftFor(store.plan, day);
  const me = miles && store.get("miles", day), se = strength && store.get("strength", day);
  const runDone = !!(run && me && me.state === "yes" && me.value >= Math.min(run.mi, miles.target));
  const liftDone = !!(lift && se && se.state === "yes");
  return { run, lift, runDone, liftDone };
}

const ICON = {
  run: `<svg viewBox="0 0 24 24"><circle cx="14" cy="4.5" r="2"/><path d="M8 21l3-6 3 2v5M6 11l3-4 4 1 2 4 3 1M11 15l-1-4"/></svg>`,
  lift: `<svg viewBox="0 0 24 24"><path d="M3 9v6M6 7v10M18 7v10M21 9v6M6 12h12"/></svg>`,
  rest: `<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>`,
  check: `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
};

function dayLabel(day, today) {
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  if (day === addDays(today, -1)) return "Yesterday";
  return `${WD_LONG[weekday(day)]}, ${shortDate(day)}`;
}

// The session for any plan day: run distance, lift with loads, or Rest.
function dayCard(plan, day, today) {
  const w = weekOf(plan, day);
  if (!w) return "";
  const { run, lift, runDone, liftDone } = dayStatus(day, today);
  const k = dayKey(day);
  let body = "";
  if (run) body += `<div class="tr-row${runDone ? " done" : ""}" style="--c:${habitById("miles")?.color || "var(--accent)"}">
      <span class="tr-ic">${runDone ? ICON.check : ICON.run}</span><div><div class="tr-t">Run</div><div>${runLine(run, plan)}</div></div></div>`;
  if (lift) {
    const wo = workoutFor(store.workoutList(), day);
    const btn = day > today ? "" : wo && wo.finished_at
      ? `<a class="btn ghost" href="#/lift/${day}">View log · ${doneSets(wo)} sets ✓</a>`
      : `<a class="btn primary" href="#/lift/${day}">${wo ? `Continue workout · ${doneSets(wo)} sets done` : "Start workout"}</a>`;
    body += `<div class="tr-row${liftDone ? " done" : ""}" style="--c:${habitById("strength")?.color || "var(--accent)"}">
      <span class="tr-ic">${liftDone ? ICON.check : ICON.lift}</span><div class="grow"><div class="tr-t">Lift ${esc(lift.letter)} · ${esc(lift.name)}</div>${liftList(lift, day)}
      <div class="sub">${esc(w.lift_note)}</div>${btn}</div></div>`;
  }
  const restLabel = plan.rest_labels?.[k];
  if (!run && !lift) body = `<div class="tr-row rest"><span class="tr-ic">${ICON.rest}</span><div><div class="tr-t">Rest${restLabel ? ` · ${esc(restLabel)}` : ""}</div>
      <div class="sub">${esc(plan.rest_note || "No run, no lift. Walk, stretch, sleep.")}</div></div></div>`;
  return `<div class="panel today-tr">
    <div class="sec-row"><h2>${esc(dayLabel(day, today))}</h2><span class="sub">${day === today ? WD_LONG[weekday(day)] + " · " : ""}week ${w.n}</span></div>
    ${body}
    ${w.note ? `<p class="tr-note">${esc(w.note)}</p>` : ""}
    ${run || lift ? `<p class="tr-floor">${esc(plan.floor)}</p>` : ""}
  </div>`;
}

function weekStrip(plan, sel, today) {
  const w = weekOf(plan, sel);
  if (!w) return "";
  const days = weekDays(w.start);
  const miles = habitById("miles");
  const logged = miles ? sumRange(miles, habitEntries(miles, today), w.start, today < days[6] ? today : days[6]).total : 0;
  const cols = days.map((day, i) => {
    const { run, lift, runDone, liftDone } = dayStatus(day, today);
    const past = day < today, isToday = day === today;
    const planned = !!(run || lift);
    const allDone = planned && (!run || runDone) && (!lift || liftDone);
    const missed = past && planned && !allDone;
    return `<button class="ws-day${isToday ? " today" : ""}${day === sel ? " sel" : ""}${allDone ? " done" : ""}${missed ? " missed" : ""}" data-selday="${day}"
      aria-label="${esc(dayLabel(day, today))}: ${planned ? `${run ? `${run.mi} mi` : ""} ${lift ? `lift ${lift.letter}` : ""}` : "rest"}">
      <span class="ws-d">${DOW_SHORT[DOW[i]]}</span><b>${parse(day).getUTCDate()}</b>
      ${planned ? `<span class="ws-run">${run ? (run.type === "RACE" ? "🏁" : `${num(run.mi)}<small>mi</small>`) : ""}</span>
      <span class="ws-lift">${lift ? `Lift ${esc(lift.letter)}` : ""}</span>` : `<span class="ws-rest">Rest</span><span class="ws-lift"></span>`}</button>`;
  }).join("");
  return `<div class="panel">
    <div class="sec-row"><h2>This week</h2><span class="sub"><b class="hi">${num(logged)}</b> / ${num(w.total)} mi</span></div>
    <div class="ws">${cols}</div>
    <div class="ws-legend"><span>Tap a day to see its session</span></div>
  </div>`;
}

let selDay = null;
function trainingSection(today, browsing = false) {
  const plan = store.plan;
  if (!plan) return "";
  const head = `<div class="sec-row"><h2 class="sec-title">Training</h2><a class="more" href="#/plan">Full plan ›</a></div>`;
  if (today > plan.race.date) return "";
  // Before the plan starts, preview its first day; otherwise default to today.
  const start = today < plan.start ? plan.start : today;
  const sel = browsing && selDay && inPlan(plan, selDay) ? selDay : start;
  const pre = today < plan.start
    ? `<p class="tr-note">Week 1 starts ${dayLabel(plan.start, today) === "Tomorrow" ? "tomorrow, " : ""}${WD_LONG[weekday(plan.start)]}, ${shortDate(plan.start)}.</p>` : "";
  return `<section class="training">
    ${browsing ? countdownCard(plan, today, true) : head}
    ${pre}
    ${dayCard(plan, sel, today)}
    ${browsing ? weekStrip(plan, sel, today) : ""}
  </section>`;
}

function viewPlan() {
  const plan = store.plan;
  if (!plan) return `<p class="empty">Loading plan…</p>`;
  const today = todayStr();
  const cur = weekOf(plan, today);
  const miles = habitById("miles");
  const he = miles ? habitEntries(miles, today) : new Map();
  const max = Math.max(...plan.weeks.map((w) => w.total));
  const bars = plan.weeks.map((w) => {
    const end = addDays(w.start, 6);
    const actual = w.start <= today && miles ? sumRange(miles, he, w.start, end < today ? end : today).total : 0;
    const isCur = cur && cur.n === w.n;
    return `<div class="pb-col${isCur ? " cur" : ""}" title="Week ${w.n}: ${w.total} mi planned, ${num(actual)} logged">
      <div class="pb-bar"><div class="pb-plan" style="height:${(w.total / max) * 100}%"></div>
        <div class="pb-act" style="height:${(Math.min(actual, max) / max) * 100}%"></div></div>
      <div class="pb-l">${w.n}</div></div>`;
  }).join("");
  const phases = plan.phases.map((p) => {
    const active = cur && cur.n >= p.weeks[0] && cur.n <= p.weeks[1];
    const from = plan.weeks[p.weeks[0] - 1].start, to = addDays(plan.weeks[p.weeks[1] - 1].start, 6);
    return `<li class="${active ? "active" : ""}"><div><b>${esc(p.name)}</b><span>Weeks ${p.weeks[0]}–${p.weeks[1]} · ${shortDate(from)} – ${shortDate(to < plan.race.date ? to : plan.race.date)}</span></div>
      <p>${esc(p.focus)}</p></li>`;
  }).join("");
  const weeks = plan.weeks.map((w) => {
    const runs = weekDays(w.start).map((day) => {
      const run = runFor(plan, day), lift = liftFor(plan, day);
      const parts = [run ? runLine(run, plan) : "", lift ? `Lift ${esc(lift.letter)} · ${esc(lift.name)}` : ""].filter(Boolean);
      return `<li class="${parts.length ? "" : "rest"}"><span>${dayKey(day).toUpperCase()}</span>${parts.length ? parts.join(" + ") : "Rest"}</li>`;
    }).join("");
    const isCur = cur && cur.n === w.n;
    return `<details class="wk${isCur ? " cur" : ""}"${isCur ? " open" : ""}>
      <summary><b>W${w.n}</b><span>${shortDate(w.start)}</span><em>${esc(w.phase)}</em><strong>${num(w.total)} mi</strong></summary>
      <ul class="wk-runs">${runs}</ul>
      <div class="sub">${esc(w.lift_note)}</div>
      ${w.note ? `<p class="tr-note">${esc(w.note)}</p>` : ""}
    </details>`;
  }).join("");
  const lifts = Object.entries(plan.lifts).map(([k, l]) => {
    const day = Object.entries(plan.lift_by_day).find(([, v]) => v === k)?.[0] || "";
    const lasts = l.items.map((it) => {
      const lp = lastPerformance(store.workoutList(), it.ex, addDays(today, 1), plan.aliases);
      return lp ? `<li><span>${esc(it.ex)}</span><em>${esc(lastLine(lp))} · ${shortDate(lp.day)}</em></li>` : "";
    }).join("");
    return `<div class="panel"><div class="sec-row"><h2>Lift ${esc(k)} · ${esc(day.toUpperCase())}</h2><span class="sub">${esc(l.name)}</span></div>${liftList(l)}
      ${lasts ? `<div class="sub last-h">Last logged</div><ul class="last-list">${lasts}</ul>` : ""}</div>`;
  }).join("");

  return `
    <header class="top"><div><div class="eyebrow">LifeOS</div><h1>Plan</h1></div></header>
    ${scripture(store,"plan",today)}${reading("plan",today)}
    <h2 class="sec-title pad">Road to ${esc(String(plan.race.distance_mi ?? plan.race.name))}</h2>
    ${trainingSection(today,true) || countdownCard(plan,today,true)}
    <section class="panel">
      <div class="sec-row"><h2>Weekly miles</h2><span class="sub"><i class="lg plan"></i>plan <i class="lg act"></i>logged</span></div>
      <div class="pb">${bars}</div>
      <p class="sub center">${esc(plan.race.where)}</p>
    </section>
    <section class="panel"><h2>Phases</h2><ol class="phases">${phases}</ol></section>
    <section class="panel"><h2>Rules</h2><ul class="rules">${plan.rules.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="tr-floor">${esc(plan.floor)}</p><p class="sub">${esc(plan.morning)}</p></section>
    <h2 class="sec-title pad">Lifts</h2>${lifts}
    <h2 class="sec-title pad">All ${plan.weeks.length} weeks</h2><section class="weeks">${weeks}</section>
    <p class="hint">Goal: ${esc(plan.race.goal)}</p>
    <p class="hint"><a href="${esc(plan.race.url)}" target="_blank" rel="noopener noreferrer">Race site & registration</a> · plan updated ${esc(plan.updated)}</p>
    ${accountPanel()}`;
}

function calendar(h, monthStr) {
  const first = `${monthStr}-01`;
  const lead = (weekday(first) + 6) % 7; // Monday-first
  const len = daysInMonth(monthStr);
  let cells = "";
  for (let i = 0; i < lead; i++) cells += `<div class="cal-pad"></div>`;
  for (let i = 1; i <= len; i++) {
    const day = `${monthStr}-${String(i).padStart(2, "0")}`;
    cells += `<div class="cal-day">${cell(h, day, "cell cal-cell")}<span class="cal-n">${i}</span></div>`;
  }
  return `<div class="cal-head">${["M", "T", "W", "T", "F", "S", "S"].map((x) => `<span>${x}</span>`).join("")}</div>
    <div class="cal-grid">${cells}</div>`;
}

function scoreChart(series, color) {
  const pts = series.slice(-90);
  if (pts.length < 2) return `<div class="empty">The chart fills in once you have a few days logged.</div>`;
  const W = 320, H = 110, P = 6;
  const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P);
  const y = (s) => H - P - s * (H - 2 * P);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");
  const area = `${x(0)},${H - P} ${line} ${x(pts.length - 1)},${H - P}`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${[0.25, 0.5, 0.75].map((g) => `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" class="grid"/>`).join("")}
    <polygon points="${area}" fill="${color}" opacity="0.12"/>
    <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
  </svg>
  <div class="chart-x"><span>${shortDate(pts[0].day)}</span><span>${shortDate(pts[pts.length - 1].day)}</span></div>`;
}

// Weekly goal: the training plan's week total when the plan covers that week, else the habit default.
function weeklyTarget(h, day) {
  if (h.id === "miles" && store.plan) {
    const w = weekOf(store.plan, day);
    if (w) return w.total;
  }
  return h.weekly_target || 0;
}

function weekBars(h, he, today) {
  const weeks = [];
  let mon = mondayOf(today);
  for (let i = 0; i < 8; i++) { weeks.unshift(mon); mon = addDays(mon, -7); }
  const vals = weeks.map((m) => sumRange(h, he, m, addDays(m, 6) < today ? addDays(m, 6) : today).total);
  const goals = weeks.map((m) => weeklyTarget(h, m));
  const max = Math.max(1, ...goals.map((g) => g * 1.15), ...vals);
  return `<div class="bars">${weeks.map((m, i) => `
    <div class="bar-col"><div class="bar-v">${vals[i] ? num(vals[i]) : ""}</div>
      <div class="bar"><div style="height:${(vals[i] / max) * 100}%;background:${goals[i] && vals[i] >= goals[i] ? h.color : "var(--muted-2)"}"></div>
      ${goals[i] ? `<i style="bottom:${(goals[i] / max) * 100}%"></i>` : ""}</div>
      <div class="bar-l">${shortDate(m).split(" ")[1]}</div></div>`).join("")}</div>
    <div class="sub center">Weekly ${esc(h.unit)} · dashed line = that week's goal</div>`;
}

let calMonth = null;
function viewHabit(id) {
  const h = habitById(id);
  if (!h) return `<p class="empty">Habit not found. <a href="#/">Back</a></p>`;
  const today = todayStr();
  const he = habitEntries(h, today);
  const series = scoreSeries(h, he, today);
  const score = series.length ? series[series.length - 1].score : 0;
  const st = streaks(h, he, today);
  const month = calMonth || today.slice(0, 7);
  const mSum = sumRange(h, he, `${month}-01`, `${month}-${daysInMonth(month)}` < today ? `${month}-${daysInMonth(month)}` : today);
  const monthStat = h.kind === "number" ? `${num(mSum.total)} <small>${esc(h.unit)}</small>` : `${mSum.count}<small> days</small>`;
  const d = parse(`${month}-01`);

  return `
    <header class="top detail-top">
      <a href="#/" class="back" aria-label="Back">‹</a>
      <div><div class="eyebrow">${esc(h.time_label || (h.kind === "number" ? `≥ ${num(h.target)} ${h.unit} / day` : "Daily"))}</div>
      <h1>${esc(h.name)}</h1></div>
    </header>
    <section class="panel hero" style="--c:${h.color}">
      ${ring(score, h.color, 112, 10)}
      <div class="stats">
        <div><b>${st.current}</b><span>Current streak</span></div>
        <div><b>${st.best}</b><span>Best streak</span></div>
        <div><b>${monthStat}</b><span>${MONTHS[d.getUTCMonth()].slice(0, 3)}</span></div>
      </div>
    </section>
    <p class="desc">${esc(h.description)}</p>
    ${h.kind === "number" && weeklyTarget(h, today) ? `<section class="panel"><h2>Weekly total</h2>${weekBars(h, he, today)}</section>` : ""}
    ${h.id === "strength" ? `<section class="panel"><div class="sec-row"><h2>Recent workouts</h2><a class="more" href="#/lift/${today}">Log ›</a></div>${recentWorkouts()}
      <p class="hint"><a href="/api/export-lifts.csv">Export every set (CSV)</a></p></section>` : ""}
    <section class="panel"><h2>Score</h2>${scoreChart(series, h.color)}</section>
    <section class="panel">
      <div class="cal-nav"><button class="icon" data-cal="-1" aria-label="Previous month">‹</button>
        <h2>${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}</h2>
        <button class="icon" data-cal="1" aria-label="Next month" ${month >= today.slice(0, 7) ? "disabled" : ""}>›</button></div>
      ${calendar(h, month)}
    </section>`;
}

// ---- lift logger ----------------------------------------------------------------
let liftDraft = null; // unsaved session (becomes real on the first edit)

function getLiftDoc(day) {
  return workoutFor(store.workoutList(), day) || (liftDraft && liftDraft.day === day ? liftDraft : null);
}

function draftFor(day, letter) {
  const plan = store.plan;
  const lift = { letter, ...plan.lifts[letter] };
  return buildWorkout({ day, letter, lift, workouts: store.workoutList(), aliases: plan.aliases,
    week: weekOf(plan, day), dayKey: dayKey(day) });
}

function hintLine(ex) {
  const h = ex.hint || {};
  const last = h.last ? `last ${lastLine(h.last)} (${shortDate(h.last.day)})` : "";
  if (h.basis === "up") return `<div class="ex-hint up">↑ Up ${STEP_LB} lb · ${esc(last)}</div>`;
  if (h.basis === "repeat") return `<div class="ex-hint">Same weight · ${esc(last)}</div>`;
  if (h.basis === "add-rep") return `<div class="ex-hint up">↑ Add a rep · ${esc(last)}</div>`;
  if (h.basis === "taper") return `<div class="ex-hint">Taper: ~80% · ${esc(last)}</div>`;
  if (h.basis === "plan") return `<div class="ex-hint">Starting weight from the plan</div>`;
  if (h.basis === "reset") return `<div class="ex-hint">Restart weight after ${h.gap || "14+"} days off · ${esc(last)}</div>`;
  return "";
}

function exCard(ex, i) {
  const bw = ex.sets.every((s) => s.w == null);
  const rows = ex.sets.map((s, j) => `
    <div class="set-row${s.done ? " done" : ""}" data-set="${j}">
      <span class="set-n">${j + 1}</span>
      <input class="set-w" type="number" inputmode="decimal" step="2.5" min="0" max="2000" data-f="w"
        value="${s.w ?? ""}" placeholder="${bw ? "BW" : "lb"}" aria-label="Set ${j + 1} weight">
      <span class="set-x">×</span>
      <input class="set-r" type="number" inputmode="numeric" step="1" min="0" max="1000" data-f="r"
        value="${s.r ?? ""}" placeholder="reps" aria-label="Set ${j + 1} reps">
      <button class="set-ok" data-done aria-label="Set ${j + 1} done">${ICON.check}</button>
    </div>`).join("");
  const t = ex.target || {};
  return `<section class="panel ex" data-ex="${i}">
    <div class="sec-row"><h2 class="ex-name">${esc(ex.name)}</h2><span class="sub">${t.sets ? `${t.sets} × ${esc(t.reps)}` : ""}</span></div>
    ${hintLine(ex)}
    <div class="set-head"><span>Set</span><span>${bw ? "Weight" : "lb"}</span><span></span><span>Reps</span><span></span></div>
    ${rows}
    <div class="ex-tools"><button class="link" data-addset>+ Add set</button>${ex.sets.length > 1 ? `<button class="link" data-rmset>Remove last set</button>` : ""}</div>
  </section>`;
}

function viewLift(day) {
  const plan = store.plan;
  const today = todayStr();
  const back = `<a href="#/" class="back" aria-label="Back">‹</a>`;
  if (!plan) return `<p class="empty">Loading…</p>`;
  if (day > today) return `<header class="top detail-top">${back}<div><h1>Not yet</h1></div></header>
    <p class="empty">You can log ${esc(dayLabel(day, today).toLowerCase())} when it comes.</p>`;
  let doc = getLiftDoc(day);
  if (!doc) {
    const planned = liftFor(plan, day);
    if (planned) doc = liftDraft = draftFor(day, planned.letter);
  }
  if (!doc) {
    return `<header class="top detail-top">${back}<div><div class="eyebrow">${esc(dayLabel(day, today))}</div><h1>Log a lift</h1></div></header>
      <p class="desc">No lift is planned ${day === today ? "today" : "that day"}. Pick a template to log an extra session.</p>
      <div class="pick">${Object.entries(plan.lifts).map(([k, l]) =>
        `<button class="panel pick-btn" data-pick="${esc(k)}"><b>Lift ${esc(k)}</b><span>${esc(l.name)}</span></button>`).join("")}</div>`;
  }
  const w = weekOf(plan, day);
  const finished = !!doc.finished_at;
  const n = doneSets(doc);
  return `
    <header class="top detail-top">${back}
      <div><div class="eyebrow">${doc.template ? `Lift ${esc(doc.template)} · ` : ""}${esc(dayLabel(day, today))}</div>
      <h1>${esc(doc.name || "Workout")}</h1></div>
    </header>
    ${w && !imported(doc) ? `<p class="tr-note">${esc(w.lift_note)}</p>` : ""}
    ${imported(doc) ? `<p class="tr-note">Imported session.</p>` : ""}
    <div class="lift">${doc.exercises.map(exCard).join("")}</div>
    <section class="panel"><h2>Notes</h2><textarea class="note" data-note rows="2" maxlength="2000" placeholder="How did it feel?">${esc(doc.note || "")}</textarea></section>
    <div class="lift-actions">
      <button class="btn primary big" data-finish ${n ? "" : "disabled"}>${finished ? `Saved · ${n} sets ✓ · Back` : n ? `Finish workout · ${n} sets` : "Check off a set to finish"}</button>
      ${workoutFor(store.workoutList(), day) ? `<button class="link danger" data-delete>Delete this workout</button>` : ""}
    </div>`;
}

// Apply an edit to the day's session. The UI updates immediately; the IndexedDB write and
// sync finish in the background (saveWorkout updates the in-memory map synchronously).
function mutateLift(day, fn, { rerender = false } = {}) {
  const cur = getLiftDoc(day);
  if (!cur) return null;
  const doc = JSON.parse(JSON.stringify(cur));
  fn(doc);
  if (!doc.started_at) doc.started_at = Date.now();
  liftDraft = null;
  store.saveWorkout(doc).catch(() => toast("Couldn't save on this device"));
  if (rerender) render();
  return doc;
}

function liftDay() {
  const [view, arg] = route();
  return view === "lift" ? arg : null;
}

document.addEventListener("change", (ev) => {
  const day = liftDay();
  if (!day) return;
  if (ev.target.matches("[data-note]")) return mutateLift(day, (d) => { d.note = ev.target.value.slice(0, 2000); });
  const inp = ev.target.closest(".set-row input");
  if (!inp) return;
  const i = +inp.closest("[data-ex]").dataset.ex, j = +inp.closest("[data-set]").dataset.set, f = inp.dataset.f;
  const raw = inp.value.trim();
  const val = raw === "" ? null : f === "r" ? Math.max(0, Math.round(+raw)) : Math.max(0, Math.round(+raw * 4) / 4);
  if (raw !== "" && !Number.isFinite(val)) return;
  mutateLift(day, (d) => {
    const sets = d.exercises[i].sets;
    const old = sets[j][f];
    sets[j][f] = val;
    // Changing a weight carries forward to the later sets that still had the old weight.
    if (f === "w") sets.forEach((s, k) => {
      if (k > j && !s.done && s.w === old) {
        s.w = val;
        const el = document.querySelector(`[data-ex="${i}"] [data-set="${k}"] .set-w`);
        if (el) el.value = val ?? "";
      }
    });
  });
});

document.addEventListener("click", async (ev) => {
  const day = liftDay();
  if (!day) return;
  const t = ev.target;
  const pick = t.closest("[data-pick]");
  if (pick) { liftDraft = draftFor(day, pick.dataset.pick); return render(); }
  const ok = t.closest("[data-done]");
  if (ok) {
    const row = ok.closest("[data-set]");
    const i = +ok.closest("[data-ex]").dataset.ex, j = +row.dataset.set;
    let nowDone = false;
    const doc = mutateLift(day, (d) => {
      const s = d.exercises[i].sets[j];
      s.done = !s.done; nowDone = s.done;
      if (s.done && (s.r == null || s.r === 0)) s.r = parseInt(d.exercises[i].target?.reps, 10) || null;
    });
    if (!doc) return;
    row.classList.toggle("done", nowDone);
    const rInput = row.querySelector(".set-r");
    if (rInput && !rInput.value && doc.exercises[i].sets[j].r) rInput.value = doc.exercises[i].sets[j].r;
    buzz(nowDone ? 20 : 8);
    if (nowDone) startRest(); else stopRest();
    updateFinish(doc);
    const all = doc.exercises.every((ex) => ex.sets.every((s) => s.done));
    if (nowDone && all) toast("All sets done. Tap Finish.");
    return;
  }
  if (t.closest("[data-addset]")) {
    const i = +t.closest("[data-ex]").dataset.ex;
    return mutateLift(day, (d) => { const s = d.exercises[i].sets; const last = s[s.length - 1] || { w: null, r: null };
      if (s.length < 30) s.push({ w: last.w, r: last.r, done: false }); }, { rerender: true });
  }
  if (t.closest("[data-rmset]")) {
    const i = +t.closest("[data-ex]").dataset.ex;
    return mutateLift(day, (d) => { if (d.exercises[i].sets.length > 1) d.exercises[i].sets.pop(); }, { rerender: true });
  }
  if (t.closest("[data-finish]")) {
    const doc = mutateLift(day, (d) => { if (!d.finished_at) d.finished_at = Date.now(); });
    if (!doc) return;
    if (store.get("strength", day)?.state !== "yes") store.set("strength", day, "yes");
    stopRest();
    toast(`Lift ${doc.template || ""} logged · ${doneSets(doc)} sets ✓`);
    location.hash = "#/";
    return;
  }
  if (t.closest("[data-delete]")) {
    if (!confirm("Delete this workout? The sets you logged will be removed.")) return;
    mutateLift(day, (d) => { d.deleted = true; });
    if (store.get("strength", day)?.state === "yes") store.set("strength", day, "no");
    stopRest();
    toast("Workout deleted");
    location.hash = "#/";
  }
});

function updateFinish(doc) {
  const b = document.querySelector("[data-finish]");
  if (!b) return;
  const n = doneSets(doc);
  b.disabled = !n;
  b.textContent = doc.finished_at ? `Saved · ${n} sets ✓ · Back` : n ? `Finish workout · ${n} sets` : "Check off a set to finish";
}

let restTimer = null, restStart = 0;
function startRest() {
  const el = document.getElementById("rest");
  restStart = Date.now();
  el.hidden = false;
  clearInterval(restTimer);
  const tick = () => {
    const s = Math.floor((Date.now() - restStart) / 1000);
    el.querySelector("b").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  tick();
  restTimer = setInterval(tick, 1000);
}
function stopRest() {
  clearInterval(restTimer);
  const el = document.getElementById("rest");
  if (el) el.hidden = true;
}
document.getElementById("rest")?.addEventListener("click", stopRest);

function recentWorkouts() {
  const list = store.workoutList().sort((a, b) => (b.day + (b.started_at || 0)).localeCompare(a.day + (a.started_at || 0))).slice(0, 8);
  if (!list.length) return `<p class="empty">No workouts logged yet.</p>`;
  return `<ul class="recent">${list.map((w) => {
    const tops = w.exercises.map((ex) => { const t = topSet(ex); return t ? `${esc(ex.name)} ${t.w ? t.w + "×" : ""}${t.r}` : ""; })
      .filter(Boolean).slice(0, 3).join(" · ");
    return `<li><a href="#/lift/${w.day}"><b>${shortDate(w.day)}</b><span>${esc(w.template ? "Lift " + w.template : w.name)}${imported(w) ? " · Imported" : ""}</span>
      <em>${doneSets(w)} sets</em><small>${tops}</small></a></li>`;
  }).join("")}</ul>`;
}

// Sessions brought in by an import script rather than logged in LifeOS.
function imported(w) { return !!w.source && w.source !== "lifeos"; }

let gridMonth = null;
let insights = {};
async function refreshInsights() {
  try {
    const r = await fetch("/api/insights", {cache:"no-store", signal:AbortSignal.timeout(10000)});
    if (!r.ok) return;
    const next = await r.json();
    if (JSON.stringify(next) === JSON.stringify(insights)) return;
    insights = next;
    if (["today", "plan", "progress"].includes(route()[0])) safeRender();
  } catch { /* Offline: checkoffs and the saved book still work. */ }
}
const syncLabel = stamp => stamp ? `Synced ${esc(new Date(stamp).toLocaleString("en-US", {timeZone:TZ, month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}))}` : "Not synced";
const bookKey = day => `lifeos:book:${mondayOf(day)}`;
function reading(view, today) {
  const books = insights.books || [];
  const pick = JSON.parse(localStorage.getItem(bookKey(today)) || "null");
  const book = books.find(b => b.id === pick?.id) || pick;
  // The audiobook section needs a books.json feed (see README, "Insights"); hide it when there is none.
  if (!insights.books && !pick) return "";
  if (!book && view !== "plan") return view === "today" ? `<p class="hint"><a href="#/plan">Choose this week’s audiobook ›</a></p>` : "";
  const current = insights.synced && mondayOf(todayStr(new Date(insights.synced))) === mondayOf(today);
  const weekly = current && Number.isFinite(book?.weekMinutes) ? book.weekMinutes : null;
  const elapsed = daysBetween(mondayOf(today),today);
  const measured = weekly > 0 && elapsed >= 2;
  const pace = measured ? weekly / (elapsed+1) : 30;
  const eta = book?.minutes > 0 && Number.isFinite(book.position) ? forecast(book.minutes, book.position, today, pace) : null;
  const resume = /^https:\/\//i.test(book?.url) ? `<a class="more" href="${esc(book.url)}" rel="noreferrer" target="_blank">Resume ›</a>` : "";
  if (view === "today" && eta?.left === 0) return "";
  const title = book ? `<h2>${esc(book.title)}</h2>` : "";
  const stats = eta ? `<div class="reading-meter"><i style="width:${Math.min(100,pct(book.position/book.minutes))}%"></i></div>
    <b>${num(book.position)} / ${num(book.minutes)} min</b> · ${eta.left ? `${num(eta.left)} left` : "Finished"}
    ${eta.left ? `<p>Finish ${shortDate(eta.finish)} · ${measured ? "at this week’s pace" : "at 30 min/day, 1×"}<br>${eta.required} min/day to finish by Sunday</p>` : ""}` : "";
  return `<section class="panel reading"><div class="sec-row"><div class="eyebrow">${view === "today" ? `Listen · ${Math.min(30, Math.ceil(eta?.left ?? 30))} min` : "This week’s audiobook"}</div>${resume}</div>${title}
    ${view !== "today" ? `${stats}${book ? `<p>${weekly === null ? "Weekly progress unavailable" : `${num(weekly)} min advanced this week`}</p>` : ""}
    ${insights.books ? `<div class="sub">Library · ${syncStatus(insights,15)}</div>` : ""}` : ""}
    ${view === "plan" ? `<form id="reading-form"><label>Choose on this device · week of ${shortDate(mondayOf(today))}
    <select name="book"><option value="">Enter a title manually</option>${books.map(b => `<option value="${esc(b.id)}" ${b.id === pick?.id ? "selected" : ""}>${esc(b.title)} · ${esc(b.author)}</option>`).join("")}</select></label>
    <input name="title" maxlength="160" placeholder="Book title" aria-label="Book title" value="${esc(pick && !pick.id ? pick.title : "")}">
    <input name="apply" maxlength="180" placeholder="What will I try from this book?" aria-label="One idea to try" value="${esc(pick?.apply)}">
    <button class="primary">Save this week</button></form>` : book?.apply ? `<p>${esc(book.apply)}</p>` : ""}</section>`;
}
$app.addEventListener("submit", ev => {
  if (ev.target.id !== "reading-form") return;
  ev.preventDefault();
  const data = new FormData(ev.target);
  const id = data.get("book");
  const title = insights.books?.find(b => b.id === id)?.title || data.get("title").trim();
  if (!title) return toast("Choose a book or enter a title");
  localStorage.setItem(bookKey(todayStr()), JSON.stringify({id,title,apply:data.get("apply").trim()}));
  render(); toast("Book saved for this week");
});

function healthCard(label, source, fields, today) {
  if (!source) return "";  // no activity data source configured
  const days = (source?.days || []).filter(d => d.day <= today && d.day >= addDays(today,-29)).sort((a,b) => a.day.localeCompare(b.day));
  const metrics = fields.map(([key,name,unit]) => {
    const samples = days.filter(d => Number.isFinite(d[key]));
    if (!samples.length) return `<div class="metric sub">${name}<span>No data</span></div>`;
    const last = samples.at(-1);
    const values = samples.map(d => d[key]);
    const max = Math.max(1,...values);
    const bars = Array.from({length:30}, (_,i) => {
      const day = addDays(today,i-29);
      const v = samples.find(d => d.day === day)?.[key];
      return `<i title="${day}: ${v ?? '-'}" style="height:${v == null ? 0 : 100*v/max}%"></i>`;
    }).join("");
    return `<div class="metric"><div>${name}<br><b>${num(last[key])} ${unit}</b> <small>${shortDate(last.day)}</small></div><div class="trend">${bars}</div></div>`;
  }).join("");
  return `<section class="panel"><div class="sec-row"><h2>${label}</h2><span class="sub">30 days</span></div>${metrics}
    <div class="sub sync-note">${syncStatus(source,360)}</div></section>`;
}

function syncStatus(source, minutes) {
  const late = source?.synced && Date.now() - Date.parse(source.synced) > (minutes + 5) * 60000;
  const warning = source?.failed ? "Refresh failed" : late ? "Refresh overdue" : "";
  return `${warning ? `<strong class="sync-warning">${warning} · </strong>` : ""}${syncLabel(source?.synced)}`;
}

function durationText(minutes) {
  const n = Math.round(minutes);
  return `${Math.floor(n/60)}h ${String(n%60).padStart(2,"0")}m`;
}

function sleepPanel(today) {
  const source = insights.sleep;
  if (!source) return "";  // no sleep data source configured
  const nights = (source?.days || []).filter(d => d.day <= today && d.day >= addDays(today,-29))
    .sort((a,b) => a.day.localeCompare(b.day));
  const latest = nights.filter(d => d.minutes > 0).at(-1);
  const end = latest?.day === today ? today : addDays(today,-1);
  const windowDays = Array.from({length:14}, (_,i) => addDays(end,i-13));
  const values = windowDays.map(day => nights.find(n => n.day === day)?.minutes);
  const recorded = values.filter(v => v > 0);
  const avg = recorded.length ? recorded.reduce((a,b) => a+b,0) / recorded.length : null;
  const max = Math.max(1,...recorded);
  const bars = values.map((v,i) => `<i title="${windowDays[i]}: ${v ? durationText(v) : "No data"}" style="height:${v ? 100*v/max : 0}%"></i>`).join("");
  const stats = bedtimeStats(nights);
  return `<section class="panel sleep-panel"><div class="sec-row"><h2>Sleep</h2><span class="sub">14 days</span></div>
    ${avg ? `<div class="sleep-avg">${durationText(avg)} <small>avg · ${recorded.length} nights</small></div>
      <div class="trend sleep-bars">${bars}</div><div class="sec-row sub"><span>${shortDate(windowDays[0])}</span><span>${shortDate(end)}</span></div>` : `<p>No complete nights in the last 14 days.</p>`}
    ${latest ? `<p>Latest · ${durationText(latest.minutes)} on ${shortDate(latest.day)}${latest.bed ? ` · Bed ${esc(latest.bed)}` : ""}</p>` : ""}
    ${stats ? `<details><summary>Bedtime variation · ${stats.spread} min</summary><p class="sub">Standard deviation over ${stats.count} recorded nights in the past 30 days. Lower means more consistent.</p></details>` : ""}
    <div class="sub sync-note">${syncStatus(source,360)}</div></section>`;
}

function viewProgress() {
  const today = todayStr();
  const maps = store.habits.map(h => habitEntries(h,today));
  const week = summary(store.habits,maps,today,7), month = summary(store.habits,maps,today,30);
  const {todayHit:done, todayDue:total} = week;
  const left = total - done;
  const rate = s => s.due ? `${pct(s.hit/s.due)}% · ${s.hit}/${s.due}` : "No data";
  const length = n => n ? `${n} day${n === 1 ? "" : "s"}` : "-";
  const rows = store.habits.map((h,i) => ({h,i,...streaks(h,maps[i],today)})).sort((a,b) => b.current-a.current);
  return `<div class="progress-view"><header class="top"><div><div class="eyebrow">LifeOS · ${shortDate(today)}</div><h1>Progress</h1></div><a class="more" href="#/month">View month ›</a></header>
    <section class="panel rates"><div><div class="eyebrow">Today</div><b>${done} of ${total}</b>
      <span class="sub">${left ? `${left} left. Today is still open.` : total ? "Everything due is done." : "Nothing due today."}</span></div>
      ${total ? `<div class="day-ring">${ring(done/total,"var(--accent)",80,7,false)}<strong>${pct(done/total)}%</strong></div>` : ""}</section>
    <section class="panel streaks"><div class="streak-row sub"><h2>Habit streaks</h2><span>Now</span><span>Best</span></div>
    ${rows.map(({h,current,best}) => `<a class="streak-row" href="#/habit/${h.id}"><div><i style="background:${h.color}"></i>${esc(h.name)}${h.time_label ? `<small> · ${esc(h.time_label)}</small>` : ""}</div><b>${length(current)}</b><span>${length(best)}</span></a>`).join("")}
    ${month.days ? `<details><summary>Consistency · last 7 days: ${rate(week)}</summary>
      <p>30 days · ${rate(month)} · All done on ${month.perfect} of ${month.days} days.</p>
      <div class="breakdown sub"><span>Closed days only</span><span>7 days</span><span>30 days</span></div>
      ${rows.map(({h,i}) => `<div class="breakdown"><span>${esc(h.name)} ${esc(h.time_label)}</span><span>${rate(week.rows[i])}</span><span>${rate(month.rows[i])}</span></div>`).join("")}</details>` : `<p class="sub">Consistency starts after your first tracked day closes.</p>`}</section>
    ${sleepPanel(today)}
    ${healthCard("Activity",insights.activity,[["rhr","Resting HR","bpm"],["hrv","HRV","ms"],["miles","Running","mi"],["weight","Weight","lb"]],today)}
    ${scripture(store,"progress",today)}${reading("progress",today)}</div>`;
}

function viewMonth() {
  const today = todayStr();
  const month = gridMonth || today.slice(0, 7);
  const len = daysInMonth(month);
  const days = Array.from({ length: len }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const d = parse(`${month}-01`);
  const head1 = days.map((day) => `<th class="${day === today ? "today" : ""}">${parse(day).getUTCDate()}</th>`).join("");
  const head2 = days.map((day) => `<th class="wd${day === today ? " today" : ""}">${WD[weekday(day)]}</th>`).join("");
  const rows = store.habits.map((h) => {
    const he = habitEntries(h, today);
    const s = sumRange(h, he, days[0], days[len - 1]);
    const tot = h.kind === "number" ? num(s.total) : s.count;
    return `<tr style="--c:${h.color}"><th class="hname"><a href="#/habit/${h.id}">${esc(h.name)}</a><small>${esc(h.time_label)}</small></th>
      ${days.map((day) => `<td class="${weekday(day) === 0 ? "wk-end" : ""}">${cell(h, day, "gcell")}</td>`).join("")}
      <td class="tot">${tot}</td></tr>`;
  }).join("");
  return `
    <header class="top month-top">
      <div class="cal-nav">
        <button class="icon" data-grid="-1" aria-label="Previous month">‹</button>
        <h1 class="classic-title">${MONTHS[d.getUTCMonth()].toUpperCase()} <span>${d.getUTCFullYear()}</span></h1>
        <button class="icon" data-grid="1" aria-label="Next month" ${month >= today.slice(0, 7) ? "disabled" : ""}>›</button>
      </div>
      <a class="more" href="#/progress">‹ Progress</a>
    </header>
    <div class="grid-wrap"><table class="classic">
      <thead><tr><th class="hname corner" rowspan="2">Habit</th>${head1}<th class="tot" rowspan="2">Total</th></tr><tr>${head2}</tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="hint">Scroll sideways for the whole month. Press and hold any cell.</p>
    <p class="hint"><a href="/api/export.csv">Export CSV</a> · <a href="/api/export.json">Export JSON</a></p>`;
}

function daysInMonth(monthStr) {
  const [y, m] = monthStr.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function shiftMonth(monthStr, n) {
  const [y, m] = monthStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return dt.toISOString().slice(0, 7);
}

// ---- router + render -------------------------------------------------------------
function route() {
  const h = location.hash || "#/";
  if (h.startsWith("#/habit/")) return ["habit", decodeURIComponent(h.slice(8))];
  if (h.startsWith("#/progress")) return ["progress"];
  if (h.startsWith("#/month")) return ["month"];
  if (h.startsWith("#/plan")) return ["plan"];
  if (h.startsWith("#/lift/")) return ["lift", decodeURIComponent(h.slice(7)).slice(0, 10)];
  return ["today"];
}

function render() {
  const [view, arg] = route();
  if (!store.habits.length) {
    $app.innerHTML = `<p class="empty">Loading…</p>`;
  } else {
    const openMap = [...$app.querySelectorAll('.scripture details')].map(el => el.open);
    const scrollX = document.querySelector(".grid-wrap")?.scrollLeft;
    $app.innerHTML = view === "habit" ? viewHabit(arg) : view === "progress" ? viewProgress() : view === "month" ? viewMonth() : view === "plan" ? viewPlan()
      : view === "lift" ? viewLift(arg) : viewToday();
    $app.querySelectorAll('.scripture details').forEach((el,i) => { el.open = !!openMap[i]; });
    const gw = document.querySelector(".grid-wrap");
    if (gw && scrollX != null) gw.scrollLeft = scrollX;
    else if (gw && !gridMonth) scrollToToday(gw);
  }
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.view === (view === "habit" || view === "lift" ? "today" : view === "month" ? "progress" : view)));
}
function scrollToToday(gw) {
  const t = gw.querySelector("th.today");
  if (t) gw.scrollLeft = Math.max(0, t.offsetLeft - gw.clientWidth / 2);
}

// ---- interactions ---------------------------------------------------------------
let hold = null;
function startHold(el, ev) {
  cancelHold();
  el.classList.add("holding");
  hold = { el, x: ev.clientX, y: ev.clientY, fired: false,
    timer: setTimeout(() => { hold.fired = true; el.classList.remove("holding"); onHold(el); }, HOLD_MS) };
}
function cancelHold() {
  if (!hold) return;
  clearTimeout(hold.timer);
  hold.el.classList.remove("holding");
  hold = null;
}

document.addEventListener("pointerdown", (ev) => {
  const el = ev.target.closest("[data-hold]");
  if (!el || el.disabled) return;
  startHold(el, ev);
});
document.addEventListener("pointermove", (ev) => {
  if (hold && Math.hypot(ev.clientX - hold.x, ev.clientY - hold.y) > 12) cancelHold();
});
document.addEventListener("pointerup", (ev) => {
  if (!hold) return;
  const { el, fired } = hold;
  cancelHold();
  if (!fired && ev.target.closest("[data-hold]") === el) onTap(el);
});
document.addEventListener("pointercancel", cancelHold);
document.addEventListener("contextmenu", (ev) => { if (ev.target.closest("[data-hold]")) ev.preventDefault(); });

function buzz(ms = 18) { try { navigator.vibrate?.(ms); } catch { /* not supported */ } }

function onHold(el) {
  const h = habitById(el.dataset.habit), day = el.dataset.day;
  if (!h) return;
  if (h.kind === "number") return openNumberSheet(h, day);
  const cur = store.get(h.id, day);
  buzz();
  store.set(h.id, day, cur && cur.state === "yes" ? "no" : "yes");
}
function onTap(el) {
  const h = habitById(el.dataset.habit), day = el.dataset.day;
  if (!h) return;
  if (h.allow_skip) {
    const cur = store.get(h.id, day);
    buzz(8);
    store.set(h.id, day, cur && cur.state === "skip" ? "no" : "skip");
    return toast(cur && cur.state === "skip" ? "Rest day cleared" : "Rest day ( / )");
  }
  toast(h.kind === "number" ? `Press and hold to log ${h.unit}` : "Press and hold to check off");
}

document.addEventListener("click", (ev) => {
  const sd = ev.target.closest("[data-selday]");
  if (sd) { selDay = sd.dataset.selday === todayStr() ? null : sd.dataset.selday; return render(); }
  const c = ev.target.closest("[data-cal]");
  if (c) { calMonth = shiftMonth(calMonth || todayStr().slice(0, 7), +c.dataset.cal); return render(); }
  const g = ev.target.closest("[data-grid]");
  if (g) { gridMonth = shiftMonth(gridMonth || todayStr().slice(0, 7), +g.dataset.grid); return render(); }
});

// ---- number sheet ------------------------------------------------------------------
const sheet = document.getElementById("numsheet");
const sheetInput = document.getElementById("num-input");
let sheetTarget = null;
function openNumberSheet(h, day) {
  sheetTarget = { h, day };
  const cur = store.get(h.id, day);
  document.getElementById("num-title").textContent = h.name;
  document.getElementById("num-day").textContent = `${WD_LONG[weekday(day)]}, ${shortDate(day)} · goal ≥ ${num(h.target)} ${h.unit}`;
  sheetInput.value = cur && cur.state === "yes" && cur.value ? cur.value : "";
  sheet.style.setProperty("--c", h.color);
  buzz();
  sheet.showModal();
  setTimeout(() => sheetInput.focus(), 50);
}
sheet.addEventListener("click", (ev) => {
  if (ev.target === sheet) return sheet.close();
  const chip = ev.target.closest("[data-v]");
  if (chip) sheetInput.value = chip.dataset.v;
  const step = ev.target.closest("[data-step]");
  if (step) sheetInput.value = Math.max(0, Math.round(((parseFloat(sheetInput.value) || 0) + +step.dataset.step) * 10) / 10);
});
document.getElementById("num-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const action = ev.submitter?.value;
  if (!sheetTarget || action === "cancel") return sheet.close();
  const { h, day } = sheetTarget;
  const v = action === "clear" ? 0 : parseFloat(sheetInput.value);
  if (action !== "clear" && !(v >= 0 && v <= 500)) return toast("Enter a number of miles");
  store.set(h.id, day, v > 0 ? "yes" : "no", v > 0 ? Math.round(v * 100) / 100 : null);
  sheet.close();
  if (v >= h.target) toast(`${num(v)} ${h.unit} ✓`);
});

// ---- toast + status ---------------------------------------------------------------
let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 1600);
}
function renderStatus() {
  const s = store.status, pending = store.outbox.length + store.woutbox.length + store.soutbox.length;
  const el = document.getElementById("sync");
  el.dataset.state = s;
  el.title = { syncing: "Syncing…", synced: "Synced", offline: "Offline: changes saved on this device", auth: "Signed out", error: "Sync error: will retry" }[s] || "";
  el.querySelector("span").textContent = pending && s !== "syncing" ? pending : "";
  document.getElementById("authbar").hidden = s !== "auth";
  if (s === "auth") autoSignIn();
}

// Sign-in: the first "signed out" answer goes straight to the sign-in page (the identity provider sends
// you right back while its own session is alive). Never mid-task, and at most once a
// minute so a broken provider can't cause a redirect loop; otherwise the banner link does it.
const signInURL = () => "/auth/login?next=" + encodeURIComponent("/" + location.search + location.hash);
function autoSignIn() {
  document.getElementById("signin").href = signInURL();
  if (appBusy()) return;
  try {
    if (Date.now() - Number(sessionStorage.getItem("autosignin") || 0) < 60000) return;
    sessionStorage.setItem("autosignin", String(Date.now()));
  } catch { return; }
  location.href = signInURL();
}
const appBusy = () => route()[0] === "lift" || !!document.querySelector("dialog[open]")
  || !!document.activeElement?.matches("input, textarea, select");

let account = null;
async function loadAccount() {
  try {
    const r = await fetch("/api/me", { cache: "no-store", redirect: "error" });
    if (r.ok) { account = await r.json(); render(); }
  } catch { /* offline */ }
}
function accountPanel() {
  if (!account || !account.can_logout) return "";
  return `<form class="account" method="post" action="/auth/logout">
    <span>Signed in as <b>${esc(account.user)}</b></span><button type="submit">Sign out</button></form>`;
}

// Background syncs must not re-render the logger while you're typing a weight.
let pendingRender = false;
function safeRender() {
  const a = document.activeElement;
  if (a?.closest("#reading-form, .pick-script")) return;
  if (route()[0] === "lift" && a && $app.contains(a) && a.matches("input, textarea")) { pendingRender = true; return; }
  pendingRender = false;
  render();
}
document.addEventListener("focusout", () => setTimeout(() => {
  if (pendingRender && !(document.activeElement && document.activeElement.matches("input, textarea"))) safeRender();
}, 50));
store.addEventListener("change", safeRender);
store.addEventListener("workouts", () => { if (route()[0] !== "lift") safeRender(); });
store.addEventListener("status", renderStatus);
window.addEventListener("hashchange", () => {
  calMonth = null;
  if (route()[0] !== "lift") { liftDraft = null; stopRest(); }
  render(); window.scrollTo(0, 0);
});
window.addEventListener("online", () => store.sync());
document.addEventListener("visibilitychange", () => { if (!document.hidden) { store.sync(); render(); } });
setInterval(() => { if (!document.hidden) store.sync(); }, 60000);

// A new web release reloads the page only when that can't interrupt anything: not in the lift logger
// (live set + rest timer), not with a field focused, not with a sheet open. Leaving the logger,
// closing the sheet or blurring the field applies it.
initUpdates({ store, busy: appBusy });
loadAccount();
render();
store.load();
refreshInsights();
setInterval(() => { if (!document.hidden) refreshInsights(); }, 300000);
window.__lifeos = { store }; // debug handle
