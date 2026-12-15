// node --test tests/score.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  MULTIPLIER, todayStr, addDays, mondayOf, scoreSeries, currentScore, streaks, sumRange,
} from "../static/js/score.js";

const bool = { kind: "bool" };
const miles = { kind: "number", target: 2, weekly_target: 16 };
const E = (rows) => new Map(rows.map(([day, state, value = null]) => [day, { day, state, value }]));

test("multiplier matches Loop daily habits", () => {
  assert.ok(Math.abs(MULTIPLIER - 0.948078) < 1e-6);
});

test("timezone: day boundary is Pacific", () => {
  // 2026-12-15 05:00 UTC is still Dec 14 in Los Angeles
  assert.equal(todayStr(new Date("2026-12-15T05:00:00Z")), "2026-12-14");
  assert.equal(todayStr(new Date("2026-12-15T09:00:00Z")), "2026-12-15");
});

test("date math across DST and months", () => {
  assert.equal(addDays("2026-03-07", 2), "2026-03-09");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(mondayOf("2026-12-14"), "2026-12-14"); // Monday
  assert.equal(mondayOf("2026-12-20"), "2026-12-14"); // Sunday
});

test("score rises with yes, falls with miss, skip holds", () => {
  const he = E([["2026-12-01", "yes"], ["2026-12-02", "yes"], ["2026-12-04", "skip"], ["2026-12-05", "yes"]]);
  const s = scoreSeries(bool, he, "2026-12-05").map((x) => x.score);
  assert.equal(s.length, 5);
  assert.ok(s[1] > s[0]);
  assert.ok(s[2] < s[1]); // Dec 3 missing = miss
  assert.equal(s[3], s[2]); // Dec 4 skip = unchanged
  assert.ok(s[4] > s[3]);
});

test("30 straight days ≈ 80%, converges to 100%", () => {
  const rows = []; let d = "2026-01-01";
  for (let i = 0; i < 365; i++) { rows.push([d, "yes"]); d = addDays(d, 1); }
  const he = E(rows);
  const s30 = scoreSeries(bool, he, "2026-01-30").at(-1).score;
  assert.ok(s30 > 0.75 && s30 < 0.85, `30-day score ${s30}`);
  assert.ok(currentScore(bool, he, "2026-12-31") > 0.999);
});

test("today without an entry is not counted yet", () => {
  const he = E([["2026-12-13", "yes"]]);
  assert.equal(scoreSeries(bool, he, "2026-12-14").length, 1);
});

test("number habits score partial credit and sum weekly miles", () => {
  const he = E([["2026-12-14", "yes", 1], ["2026-12-15", "yes", 3]]);
  const s = scoreSeries(miles, he, "2026-12-15");
  assert.ok(Math.abs(s[0].score - 0.5 * (1 - MULTIPLIER)) < 1e-9);
  assert.equal(sumRange(miles, he, "2026-12-14", "2026-12-20").total, 4);
  assert.equal(sumRange(miles, he, "2026-12-14", "2026-12-20").count, 1); // only ≥ 2 counts as a hit
});

test("streaks: skip bridges, miss breaks, open today doesn't break", () => {
  const he = E([["2026-12-10", "yes"], ["2026-12-11", "yes"], ["2026-12-12", "skip"], ["2026-12-13", "yes"]]);
  assert.deepEqual(streaks(bool, he, "2026-12-14"), { current: 3, best: 3 });
  he.set("2026-12-15", { state: "yes" });
  assert.deepEqual(streaks(bool, he, "2026-12-16"), { current: 1, best: 3 }); // Dec 14 missed, Dec 15 restarts
});
