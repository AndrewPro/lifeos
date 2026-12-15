// Lift logging logic: name aliases, last performance, the "up 5" rule, session prefill.
// Pure functions so they can be unit-tested in Node.

import { daysBetween } from "./score.js";

export const STEP_LB = 5;
export const LAYOFF_DAYS = 14; // longer gap than this → restart lighter

export function canon(name, aliases = {}) {
  const key = String(name || "").trim().toLowerCase();
  for (const [from, to] of Object.entries(aliases)) if (from.toLowerCase() === key) return to;
  return String(name || "").trim();
}
const same = (a, b, aliases) => canon(a, aliases).toLowerCase() === canon(b, aliases).toLowerCase();

export function parseReps(reps) {
  const m = String(reps).match(/(\d+)\s*[–-]\s*(\d+)/);
  if (m) return { min: +m[1], max: +m[2] };
  const n = parseInt(reps, 10);
  return { min: n || 0, max: n || 0 };
}

export function parseLoad(load) {
  const m = String(load || "").match(/(\d+(?:\.\d+)?)/);
  return m ? +m[1] : null; // null = bodyweight
}

export const roundTo = (w, step = STEP_LB) => Math.round(w / step) * step;

// Most recent earlier session of this exercise with at least one completed set.
export function lastPerformance(workouts, exName, beforeDay, aliases) {
  let best = null;
  for (const w of workouts) {
    if (w.deleted || w.day >= beforeDay) continue;
    for (const ex of w.exercises || []) {
      if (!same(ex.name, exName, aliases)) continue;
      const done = (ex.sets || []).filter((s) => s.done && s.r > 0);
      if (!done.length) continue;
      if (!best || w.day > best.day || (w.day === best.day && (w.started_at || 0) > (best.started_at || 0))) {
        best = { day: w.day, started_at: w.started_at, sets: done.map((s) => ({ w: s.w ?? null, r: s.r })) };
      }
    }
  }
  return best;
}

// What to load today. Double progression: once every target set reached the top of the
// rep range at the working weight, add 5 lb. Taper weeks scale by pct and never progress.
export function suggest(item, last, { sets = item.sets, pct = null, gapDays = 0 } = {}) {
  const reps = parseReps(item.reps);
  const planLoad = parseLoad(item.load);
  const bodyweight = planLoad === null && !(last && last.sets.some((s) => s.w > 0));
  if (!last) {
    const w = planLoad === null ? null : roundTo(pct ? planLoad * pct : planLoad);
    return { weight: w, sets, reps, up: false, basis: "plan", bodyweight };
  }
  const working = Math.max(0, ...last.sets.map((s) => s.w || 0));
  const atWorking = last.sets.filter((s) => (s.w || 0) === working);
  const hitAll = atWorking.filter((s) => s.r >= reps.max).length >= (item.sets || sets);
  if (pct) return { weight: working ? roundTo(working * pct) : null, sets, reps, up: false, basis: "taper", bodyweight, last };
  // Back after a layoff: never jump straight to old numbers. Lower of the plan load and 90% of last time.
  if (gapDays > LAYOFF_DAYS && working) {
    const w = Math.min(planLoad ?? Infinity, roundTo(working * 0.9));
    return { weight: w, sets, reps, up: false, basis: "reset", bodyweight: false, last, gapDays };
  }
  if (bodyweight || !working) return { weight: null, sets, reps, up: false, basis: hitAll ? "add-rep" : "repeat", bodyweight: true, last };
  return { weight: hitAll ? working + STEP_LB : working, sets, reps, up: hitAll, basis: hitAll ? "up" : "repeat", bodyweight: false, last };
}

export function newId() {
  const a = new Uint8Array(9);
  globalThis.crypto.getRandomValues(a);
  return "w" + Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 15);
}

// A fresh, unsaved session for a lift template, pre-filled from history or the plan.
export function buildWorkout({ day, letter, lift, workouts, aliases, week = null, dayKey = null }) {
  const skip = (week && week.skip && dayKey && week.skip[dayKey]) || [];
  const exercises = lift.items
    .filter((it) => !skip.some((s) => same(s, it.ex, aliases)))
    .map((it) => {
      const last = lastPerformance(workouts, it.ex, day, aliases);
      const s = suggest(it, last, { sets: (week && week.lift_sets) || it.sets, pct: week && week.lift_pct,
        gapDays: last ? daysBetween(last.day, day) : 0 });
      return {
        name: it.ex,
        target: { sets: s.sets, reps: String(it.reps), load: it.load },
        hint: { basis: s.basis, up: s.up, last: last ? { day: last.day, sets: last.sets } : null, gap: s.gapDays || null },
        sets: Array.from({ length: s.sets }, () => ({ w: s.weight, r: s.reps.min, done: false })),
      };
    });
  return { id: newId(), day, template: letter, name: lift.name, exercises, started_at: null, finished_at: null,
    note: "", source: "lifeos", deleted: false, updated_at: 0 };
}

export function workoutFor(workouts, day) {
  const list = workouts.filter((w) => w.day === day && !w.deleted);
  return list.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0] || null;
}

export function doneSets(w) {
  return (w.exercises || []).reduce((n, ex) => n + (ex.sets || []).filter((s) => s.done).length, 0);
}

export function lastLine(last) {
  if (!last) return "";
  const ws = [...new Set(last.sets.map((s) => s.w || 0))];
  if (ws.length === 1) return `${ws[0] ? ws[0] + "×" : ""}${last.sets.map((s) => s.r).join(",")}`;
  return last.sets.map((s) => `${s.w ? s.w + "×" : ""}${s.r}`).join(", ");
}

export function topSet(ex) {
  const done = (ex.sets || []).filter((s) => s.done);
  if (!done.length) return null;
  return done.reduce((a, s) => ((s.w || 0) > (a.w || 0) || ((s.w || 0) === (a.w || 0) && s.r > a.r) ? s : a));
}
