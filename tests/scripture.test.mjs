import test from 'node:test';
import assert from 'node:assert/strict';
import { slot, tracks } from '../static/js/scripture.js';

test('Pacific boundaries including summer and UTC rollover', () => {
  for (const [iso, day, id] of [
    ['2026-07-01T18:59Z', '2026-07-01', 'bible-am'],
    ['2026-07-01T19:00Z', '2026-07-01', 'bible-pm'],
    ['2026-12-14T07:59Z', '2026-12-13', 'bible-pm'],
    ['2026-12-14T08:00Z', '2026-12-14', 'bible-am'],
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
