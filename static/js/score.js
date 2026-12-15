// LifeOS scoring: Loop Habit Tracker's habit-strength formula + streaks/totals.
// Pure functions over plain data so they can be unit-tested in Node.

// The server sets <html data-tz> from LIFEOS_TZ; Node tests can set globalThis.LIFEOS_TZ.
export const TZ = globalThis.LIFEOS_TZ || globalThis.document?.documentElement?.dataset?.tz || "UTC";

// ---- dates (all YYYY-MM-DD strings, arithmetic in UTC to dodge DST) ----------
export function todayStr(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function parse(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function fmt(date) {
  return date.toISOString().slice(0, 10);
}
export function addDays(day, n) {
  const d = parse(day);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
export function daysBetween(a, b) {
  return Math.round((parse(b) - parse(a)) / 86400000);
}
export function weekday(day) {
  return parse(day).getUTCDay(); // 0 = Sun
}
export function mondayOf(day) {
  return addDays(day, -((weekday(day) + 6) % 7));
}

// ---- Loop score -----------------------------------------------------------------
// score_t = score_{t-1} * m + v_t * (1 - m),  m = 0.5 ^ (sqrt(freq) / 13)
// freq = 1 for daily habits, so m ≈ 0.9481 (one miss costs ~5% of the score).
export const MULTIPLIER = Math.pow(0.5, Math.sqrt(1) / 13);

// Value of one day in [0, 1], or null for "skip" (score carries over unchanged).
export function dayValue(habit, entry) {
  if (!entry) return 0;
  if (entry.state === "skip") return null;
  if (habit.kind === "number") {
    if (entry.state !== "yes" || !(entry.value > 0)) return 0;
    return Math.min(entry.value / habit.target, 1);
  }
  return entry.state === "yes" ? 1 : 0;
}

export function isSuccess(habit, entry) {
  if (!entry) return false;
  if (habit.kind === "number") return entry.state === "yes" && entry.value >= habit.target;
  return entry.state === "yes";
}

function firstDay(habitEntries) {
  let min = null;
  for (const [day, e] of habitEntries) {
    if (e.state === "no" && !e.value) continue; // a bare "no" doesn't start history
    if (min === null || day < min) min = day;
  }
  return min;
}

// Daily score series from the first recorded day through `today`.
// Today counts only once it has an entry, so an unchecked morning doesn't drag the ring down.
export function scoreSeries(habit, habitEntries, today) {
  const start = firstDay(habitEntries);
  if (!start || start > today) return [];
  const out = [];
  let score = 0;
  for (let day = start; day <= today; day = addDays(day, 1)) {
    const entry = habitEntries.get(day);
    if (day === today && !entry) break;
    const v = dayValue(habit, entry);
    if (v !== null) score = score * MULTIPLIER + v * (1 - MULTIPLIER);
    out.push({ day, score });
  }
  return out;
}

export function currentScore(habit, habitEntries, today) {
  const s = scoreSeries(habit, habitEntries, today);
  return s.length ? s[s.length - 1].score : 0;
}

// Streaks: successes in a row; skip days bridge a streak without adding to it.
export function streaks(habit, habitEntries, today) {
  const start = firstDay(habitEntries);
  if (!start) return { current: 0, best: 0 };
  let run = 0, best = 0;
  for (let day = start; day <= today; day = addDays(day, 1)) {
    const e = habitEntries.get(day);
    if (e && e.state === "skip") continue;
    if (isSuccess(habit, e)) { run++; best = Math.max(best, run); }
    else if (day !== today) run = 0; // today still open: don't break the streak yet
  }
  return { current: run, best };
}

export function sumRange(habit, habitEntries, from, to) {
  let total = 0, count = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const e = habitEntries.get(day);
    if (habit.kind === "number") total += e && e.state === "yes" && e.value > 0 ? e.value : 0;
    if (isSuccess(habit, e)) count++;
  }
  return { total: Math.round(total * 100) / 100, count };
}
