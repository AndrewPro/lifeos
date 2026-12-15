import test from 'node:test';
import assert from 'node:assert/strict';
import { summary, forecast, bedtimeStats } from '../static/js/progress.js';

test('only closed days drive consistency; rest does not count toward today', () => {
  const s = summary([{},{},{}],[new Map([['2026-12-14',{state:'yes'}]]),new Map(),new Map([['2026-12-14',{state:'skip'}]])],'2026-12-14',7);
  assert.deepEqual([s.due,s.days,s.todayHit,s.todayDue],[0,0,1,2]);
});

test('bedtime spread bridges midnight and excludes missing nights', () => {
  assert.deepEqual(bedtimeStats([{bed:'23:50'}, {}, {bed:'00:10'}]), {count:2, spread:10});
  assert.equal(bedtimeStats([{bed:'21:00'}]), null);
});

test('rest, untracked days and unfinished today are not misses', () => {
  const yes = {state:'yes'};
  const rows = [new Map([['2026-12-12', yes],['2026-12-13',yes]]), new Map([['2026-12-12',{state:'skip',virtual:true}],['2026-12-13',yes]])];
  const s = summary([{},{}],rows,'2026-12-14',7);
  assert.deepEqual([s.hit,s.due,s.perfect,s.days],[3,3,2,2]);
  assert.equal(summary([{},{}],rows,'2026-12-15',7).due,5);
  assert.equal(summary([{}],[new Map()],'2026-12-14',30).days,0);
});
test('ETA rolls past Sunday, rounds up, and respects completion', () => {
  assert.equal(forecast(220,0,'2026-12-14').finish,'2026-12-21');
  assert.equal(forecast(220,10,'2026-12-14').required,30);
  assert.equal(forecast(220,220,'2026-12-14').required,0);
});
