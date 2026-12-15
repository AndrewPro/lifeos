// node --test tests/plan.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { weekOf, runFor, liftFor, isPlannedRest, daysToRace, phaseOf, inPlan } from "../static/js/plan.js";
import { addDays } from "../static/js/score.js";

// The committed sample plan; your own config/plan.json follows the same schema.
const plan = JSON.parse(readFileSync(new URL("../config/plan.example.json", import.meta.url)));

test("8 Monday-start weeks ending on race Sunday", () => {
  assert.equal(plan.weeks.length, 8);
  plan.weeks.forEach((w, i) => assert.equal(w.start, addDays(plan.start, 7 * i)));
  assert.equal(addDays(plan.weeks[7].start, 6), plan.race.date);
  assert.equal(plan.race.date, "2027-02-07");
});

test("week 1: 4 x 2 mi = 8", () => {
  const w = plan.weeks[0];
  assert.equal(w.total, 8);
  assert.deepEqual(w.runs.map((r) => [r.day, r.mi]), [["mon", 2], ["tue", 2], ["thu", 2], ["sat", 2]]);
});

test("week totals match their runs (race excluded); ramps ≤ 4 mi over the last full week", () => {
  const totals = [];
  for (const w of plan.weeks) {
    const sum = w.runs.filter((r) => r.type !== "RACE").reduce((a, r) => a + r.mi, 0);
    assert.equal(sum, w.total, `week ${w.n}`);
    // compare to the best of the previous 2 weeks, so coming back from a cutback week isn't flagged
    const ref = Math.max(...totals.slice(-2), 0);
    if (ref) assert.ok(w.total - ref <= 4, `week ${w.n} ramps ${w.total - ref} over ${ref}`);
    totals.push(w.total);
  }
  assert.equal(Math.max(...plan.weeks.map((w) => Math.max(...w.runs.filter((r) => r.type !== "RACE").map((r) => r.mi)))), 8);
});

test("every phase covers its weeks with no gaps", () => {
  const covered = plan.phases.flatMap((p) => Array.from({ length: p.weeks[1] - p.weeks[0] + 1 }, (_, i) => p.weeks[0] + i));
  assert.deepEqual(covered, plan.weeks.map((w) => w.n));
  for (const w of plan.weeks) assert.equal(phaseOf(plan, w).name, w.phase);
});

test("day lookups: Mon run+lift A, Wed lift B only, Sun rest", () => {
  assert.deepEqual([runFor(plan, "2026-12-14").mi, liftFor(plan, "2026-12-14").letter], [2, "A"]);
  assert.equal(runFor(plan, "2026-12-16"), null);
  assert.equal(liftFor(plan, "2026-12-16").letter, "B");
  assert.equal(liftFor(plan, "2026-12-18").letter, "C");
  assert.equal(runFor(plan, "2026-12-20"), null);
  assert.equal(liftFor(plan, "2026-12-20"), null);
});

test("planned rest days drive Strength and Miles only", () => {
  assert.equal(isPlannedRest(plan, "strength", "2026-12-15"), true);   // Tue: no lift
  assert.equal(isPlannedRest(plan, "strength", "2026-12-14"), false);  // Mon: lift A
  assert.equal(isPlannedRest(plan, "miles", "2026-12-16"), true);      // Wed: no run
  assert.equal(isPlannedRest(plan, "miles", "2026-12-17"), false);     // Thu: run
  assert.equal(isPlannedRest(plan, "wake-up", "2026-12-16"), false);
  assert.equal(isPlannedRest(plan, "miles", "2026-12-10"), false);     // before the plan
});

test("race week: Monday lift only, race on Sunday", () => {
  assert.equal(liftFor(plan, "2027-02-01").letter, "A");
  assert.equal(liftFor(plan, "2027-02-03"), null);
  assert.equal(runFor(plan, "2027-02-07").type, "RACE");
  assert.equal(weekOf(plan, "2027-02-07").n, 8);
  assert.equal(inPlan(plan, "2027-02-08"), false);
});

test("countdown", () => {
  assert.equal(daysToRace(plan, "2026-12-14"), 55);
  assert.equal(daysToRace(plan, "2027-02-07"), 0);
});
