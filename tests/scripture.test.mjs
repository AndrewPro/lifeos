import test from 'node:test';
import assert from 'node:assert/strict';
// The zone is read when the modules load, so set it first (the browser gets it from <html data-tz>).
globalThis.LIFEOS_TZ = 'America/New_York';
const { slot, tracks } = await import('../static/js/scripture.js');

test('local noon and midnight boundaries, including summer time and UTC rollover', () => {
  for (const [iso, day, id] of [
    ['2026-07-01T15:59Z', '2026-07-01', 'bible-am'],
    ['2026-07-01T16:00Z', '2026-07-01', 'bible-pm'],
    ['2026-12-14T04:59Z', '2026-12-13', 'bible-pm'],
    ['2026-12-14T05:00Z', '2026-12-14', 'bible-am'],
  ]) assert.deepEqual(slot(Date.parse(iso)), {day, habit_id:id});
});

test('first gap, finish and reread are independent', () => {
  const books = {Matthew:28, Mark:16, Luke:24, John:21, Jude:1};
  const rows = [0,1,3].map(chapter => ({book:'Matthew', run:'original', chapter, updated_at:1}));
  rows.push(...[0,1].map(chapter => ({book:'Jude', run:'short', chapter, updated_at:2})));
  assert.deepEqual(tracks(rows, books).map(t=>t.next), [null,2]);
  rows.push({book:'Jude',run:'again',chapter:0,updated_at:3});
  assert.deepEqual(tracks(rows, books).map(t=>t.next), [1,2]);
});
