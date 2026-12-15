// node --test tests/lifts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addDays } from "../static/js/score.js";
import { canon, parseReps, parseLoad, suggest, lastPerformance, buildWorkout, workoutFor, doneSets, lastLine, topSet } from "../static/js/lifts.js";

const plan = JSON.parse(readFileSync(new URL("../config/plan.example.json", import.meta.url)));
const A = { letter: "A", ...plan.lifts.A };
const squat = plan.lifts.A.items[0]; // Back Squat 3x5 @ 135
const pullups = plan.lifts.B.items[2]; // Pull-ups 3x5–8 BW
const W = (day, name, sets, extra = {}) => ({ id: `w${day}${name}`.replace(/\W/g, "").padEnd(8, "x"), day, deleted: false,
  exercises: [{ name, sets: sets.map(([w, r, done = true]) => ({ w, r, done })) }], ...extra });

test("aliases map other apps' exercise names onto plan names", () => {
  assert.equal(canon("barbell back squat", plan.aliases), "Back Squat");
  assert.equal(canon("Barbell Bench Press", plan.aliases), "Bench Press");
  assert.equal(canon("pull-up", plan.aliases), "Pull-ups");
  assert.equal(canon("Lunges", plan.aliases), "Lunges");
});

test("rep and load parsing", () => {
  assert.deepEqual(parseReps("5"), { min: 5, max: 5 });
  assert.deepEqual(parseReps("5–8"), { min: 5, max: 8 });
  assert.equal(parseLoad("160 lb"), 160);
  assert.equal(parseLoad("BW"), null);
});

test("no history → plan starting weight", () => {
  const s = suggest(squat, null);
  assert.deepEqual([s.weight, s.basis, s.up, s.sets], [135, "plan", false, 3]);
});

test("all sets hit the target → up 5", () => {
  const last = { day: "2026-12-14", sets: [{ w: 135, r: 5 }, { w: 135, r: 5 }, { w: 135, r: 5 }] };
  const s = suggest(squat, last);
  assert.deepEqual([s.weight, s.basis, s.up], [140, "up", true]);
});

test("a missed rep → repeat the weight", () => {
  const last = { day: "2026-12-14", sets: [{ w: 135, r: 5 }, { w: 135, r: 5 }, { w: 135, r: 4 }] };
  assert.deepEqual([suggest(squat, last).weight, suggest(squat, last).basis], [135, "repeat"]);
});

test("warm-up ramp: working weight is the heaviest done set", () => {
  const last = { day: "2026-11-26", sets: [{ w: 95, r: 12 }, { w: 115, r: 8 }, { w: 145, r: 4 }] };
  const s = suggest(squat, last);
  assert.deepEqual([s.weight, s.up], [145, false]);
});

test("rep ranges need the top of the range on every set (double progression)", () => {
  const bench = plan.lifts.C.items[1]; // Incline 3x8
  assert.equal(suggest(bench, { day: "d", sets: [{ w: 85, r: 8 }, { w: 85, r: 8 }, { w: 85, r: 8 }] }).weight, 90);
  const pu = suggest(pullups, { day: "d", sets: [{ w: 0, r: 8 }, { w: 0, r: 8 }, { w: 0, r: 8 }] });
  assert.deepEqual([pu.weight, pu.basis, pu.bodyweight], [null, "add-rep", true]);
});

test("back after a layoff (>14 days): lower of plan load and 90% of last", () => {
  const bench = plan.lifts.A.items[1]; // Bench 3x5 @ 95
  const last = { day: "2026-11-26", sets: [{ w: 95, r: 12 }, { w: 115, r: 8 }, { w: 145, r: 4 }] };
  const s = suggest(bench, last, { gapDays: 18 });
  assert.deepEqual([s.weight, s.basis, s.up], [95, "reset", false]);            // 145*.9=130.5 > plan 95
  const light = { day: "d", sets: [{ w: 100, r: 5 }, { w: 100, r: 5 }, { w: 100, r: 5 }] };
  assert.equal(suggest(bench, light, { gapDays: 30 }).weight, 90);              // 90% of 100 < plan
  assert.equal(suggest(bench, light, { gapDays: 7 }).weight, 105);              // normal progression inside 14 days
});

test("taper scales to ~80% and never progresses", () => {
  const s = suggest(squat, { day: "d", sets: [{ w: 200, r: 5 }, { w: 200, r: 5 }, { w: 200, r: 5 }] }, { sets: 2, pct: 0.8 });
  assert.deepEqual([s.weight, s.up, s.sets, s.basis], [160, false, 2, "taper"]);
});

test("lastPerformance: newest earlier session with done sets, via aliases, ignoring same day + deleted", () => {
  const ws = [
    W("2026-11-26", "barbell back squat", [[145, 4]]),
    W("2026-12-07", "Back Squat", [[135, 5], [135, 5]]),
    W("2026-12-10", "Back Squat", [[300, 1]], { deleted: true }),
    W("2026-12-12", "Back Squat", [[140, 5, false]]),   // nothing done
    W("2026-12-14", "Back Squat", [[145, 5]]),          // same day as the target
  ];
  const lp = lastPerformance(ws, "Back Squat", "2026-12-14", plan.aliases);
  assert.equal(lp.day, "2026-12-07");
  assert.equal(lastLine(lp), "135×5,5");
});

test("buildWorkout prefills every set and applies peak-week rules", () => {
  const hist = [W("2026-12-14", "Back Squat", [[135, 5], [135, 5], [135, 5]])];
  const d = buildWorkout({ day: "2026-12-21", letter: "A", lift: A, workouts: hist, aliases: plan.aliases, week: plan.weeks[1], dayKey: "mon" });
  assert.equal(d.exercises.length, 4);
  assert.deepEqual(d.exercises[0].sets.map((s) => [s.w, s.r, s.done]), [[140, 5, false], [140, 5, false], [140, 5, false]]);
  assert.equal(d.exercises[0].hint.up, true);
  assert.equal(d.exercises[1].sets[0].w, 95); // bench from plan
  assert.equal(d.exercises[3].sets[0].w, null); // hanging leg raise BW
  const C = { letter: "C", ...plan.lifts.C };
  const peakWeek = plan.weeks.find((w) => w.skip?.fri);
  const peak = buildWorkout({ day: addDays(peakWeek.start, 4), letter: "C", lift: C, workouts: [], aliases: plan.aliases, week: peakWeek, dayKey: "fri" });
  assert.ok(!peak.exercises.some((e) => e.name === "Front Squat"), "front squat skipped on peak Fridays");
  assert.ok(peak.exercises.every((e) => e.sets.length === 2), "2 sets in peak weeks");
  assert.match(d.id, /^w[a-z0-9]{6,}$/);
});

test("helpers: workoutFor / doneSets / topSet", () => {
  const a = W("2026-12-14", "Back Squat", [[135, 5], [140, 3], [125, 8, false]], { updated_at: 5 });
  assert.equal(workoutFor([a, { ...a, id: "zzzzzzzz", deleted: true, updated_at: 9 }], "2026-12-14").id, a.id);
  assert.equal(doneSets(a), 2);
  assert.deepEqual(topSet(a.exercises[0]), { w: 140, r: 3, done: true });
});
