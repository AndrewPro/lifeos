import { addDays, daysBetween, mondayOf, isSuccess } from "./score.js";

// Start all six habits at the first intentional check-in, not a virtual rest day.
export function summary(habits, maps, today, span) {
  const start = maps.flatMap(m => [...m].filter(([, e]) => !e.virtual && e.state !== "no").map(([d]) => d)).sort()[0];
  const rows = habits.map(() => ({hit:0, due:0}));
  let perfect = 0, days = 0, hit = 0, due = 0, todayDue = 0, todayHit = 0;
  for (let d = addDays(today, -span); d <= today; d = addDays(d, 1)) {
    if (d !== today && (!start || d < start)) continue;
    let count = 0, done = 0;
    habits.forEach((h,i) => {
      const e = maps[i].get(d);
      if (e?.state === "skip") return;
      const ok = isSuccess(h,e);
      if (d === today) { todayDue++; if (ok) todayHit++; return; }
      count++;
      if (ok) { done++; rows[i].hit++; hit++; }
      rows[i].due++; due++;
    });
    if (count) {
      days++;
      if (count === done) perfect++;
    }
  }
  return {rows, perfect, days, hit, due, start, todayDue, todayHit};
}

// Anchor nights at noon so 23:50 and 00:10 are only 20 minutes apart.
export function bedtimeStats(days) {
  const times = days.filter(d => /^([01]\d|2[0-3]):[0-5]\d$/.test(d.bed)).map(d => {
    const [h,m] = d.bed.split(":").map(Number);
    return ((h + 12) % 24) * 60 + m;
  });
  if (times.length < 2) return null;
  const mean = times.reduce((sum,t) => sum+t,0) / times.length;
  const variance = times.reduce((sum,t) => sum+(t-mean)**2,0) / times.length;
  return {count: times.length, spread: Math.round(Math.sqrt(variance))};
}

export function forecast(minutes, position, today, pace = 30) {
  const left = Math.max(0, minutes-position);
  const required = Math.ceil(left / (7-daysBetween(mondayOf(today),today)));
  return {left, required, finish:addDays(today, Math.max(0, Math.ceil(left/pace)-1))};
}
