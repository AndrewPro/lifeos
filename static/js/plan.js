// Training plan helpers: pure functions over plan.json (served inside /api/state).
import { addDays, daysBetween, weekday, mondayOf } from "./score.js";

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const dayKey = (day) => DAY_KEYS[weekday(day)];

export function inPlan(plan, day) {
  return !!plan && day >= plan.start && day <= plan.race.date;
}

export function weekOf(plan, day) {
  if (!inPlan(plan, day)) return null;
  const mon = mondayOf(day);
  return plan.weeks.find((w) => w.start === mon) || null;
}

export function runFor(plan, day) {
  const w = weekOf(plan, day);
  if (!w) return null;
  return w.runs.find((r) => r.day === dayKey(day)) || null;
}

export function liftFor(plan, day) {
  const w = weekOf(plan, day);
  if (!w) return null;
  const days = w.lift_days || plan.lift_days;
  const k = dayKey(day);
  if (!days.includes(k)) return null;
  const letter = plan.lift_by_day[k];
  return letter ? { letter, ...plan.lifts[letter] } : null;
}

// Plan-driven rest days: no run planned → Miles Ran rests; no lift planned → Strength rests.
export function isPlannedRest(plan, habitId, day) {
  if (!inPlan(plan, day)) return false;
  if (habitId === "miles") return !runFor(plan, day);
  if (habitId === "strength") return !liftFor(plan, day);
  return false;
}

export function daysToRace(plan, today) {
  return daysBetween(today, plan.race.date);
}

export function phaseOf(plan, week) {
  return plan.phases.find((p) => week.n >= p.weeks[0] && week.n <= p.weeks[1]) || null;
}

export function weekDays(weekStart) {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}
