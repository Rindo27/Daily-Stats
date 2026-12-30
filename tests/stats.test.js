const test = require('node:test');
const assert = require('node:assert/strict');
const DailyStats = require('../js/stats.js');

function session() {
  const stats = new DailyStats();
  let now = new Date(2026, 0, 5, 12).getTime();
  function feed(number, live = 0) {
    now += 100;
    stats.ingest({
      state: { number },
      beatmap: { checksum: 'a', time: { live } },
      play: { hitErrorArray: [5] },
      resultsScreen: { pp: { current: 100 } }
    }, now);
  }
  function counts(plays, retries, finished) {
    const d = stats.day;
    assert.deepEqual([d.plays, d.retries, d.finished, d.ppCount, d.ppSum],
      [plays, retries, finished, finished, finished * 100]);
  }
  return { stats, feed, counts, idle() { stats.markIdle(now += 1500); }, reset() { stats.resetDay(now); } };
}

test('ignore watched results, including transition frames and idle time', () => {
  for (const transition of ['direct', 'busy', 'idle']) {
    const s = session();
    s.stats.setWatchingReplay(true);
    s.feed(2);
    if (transition === 'busy') s.feed(9);
    if (transition === 'idle') s.idle();
    s.feed(7);
    s.feed(7);
    s.counts(0, 0, 0);
    assert.equal(s.stats.live.offsetMs, 0);
  }
});

test('only count a completed play once across an idle gap and reset', () => {
  const s = session();
  s.feed(5);
  s.feed(7);
  s.counts(0, 0, 0);
  s.feed(5);
  s.feed(2);
  s.feed(9);
  s.feed(7);
  s.idle();
  s.feed(7);
  s.counts(1, 0, 1);
  s.reset();
  s.feed(7);
  s.counts(0, 0, 0);
  s.feed(5);
  s.feed(2);
  s.feed(7);
  s.counts(1, 0, 1);
});

test('a negative lead-in is not a second run, a real rewind is', () => {
  const s = session();
  s.feed(2);
  s.feed(2, -1500);
  s.feed(2, 2000);
  s.counts(1, 0, 0);
  s.feed(2, -1500);
  s.counts(2, 1, 0);
});

test('lead-in preserves pending retry until replay detection settles', () => {
  for (const watching of [true, false]) {
    const s = session();
    s.feed(2);
    s.feed(7);
    s.feed(2);
    s.feed(2, -1500);
    s.stats.setWatchingReplay(watching);
    for (let i = 0; i < 10; i++) s.feed(2, i * 100);
    s.feed(7);
    if (watching) s.counts(1, 0, 1);
    else s.counts(2, 1, 2);
  }
});

test('tosu AT and AP are excluded even without SC detection', () => {
  for (const acronym of ['AT', 'AP']) {
    const s = session();
    s.stats.ingest({ state: { number: 2 }, play: { mods: { array: [{ acronym }] } } },
      new Date(2026, 0, 5, 12).getTime());
    s.feed(7);
    s.feed(7);
    s.counts(0, 0, 0);
  }
});

test('late result PP is counted once, without locking in the live estimate', () => {
  const stats = new DailyStats();
  let now = new Date(2026, 0, 5, 12).getTime();
  function frame(number, pp) {
    stats.ingest({
      state: { number }, play: { pp: { current: 125 } },
      resultsScreen: { pp: { current: pp } }
    }, now += 100);
  }
  frame(2, 0);
  frame(7, 0);
  assert.equal(stats.live.pp, 125);
  assert.equal(stats.day.ppCount, 0);
  frame(7, 100);
  frame(7, 100);
  assert.equal(stats.day.finished, 1);
  assert.equal(stats.day.ppSum, 100);
  assert.equal(stats.day.ppCount, 1);
  assert.equal(stats.day.bestPp, 100);

  frame(2, 0);
  frame(7, 0);
  stats.resetDay(now);
  frame(7, 150);
  assert.equal(stats.day.ppCount, 0);
  assert.equal(stats.day.finished, 0);
});

test('a result confirms a short retry once, including through busy', () => {
  for (const busy of [true, false]) {
    const s = session();
    for (const state of [2, 7, 2, 2]) s.feed(state);
    if (busy) s.feed(9);
    s.feed(7);
    s.feed(7);
    s.counts(2, 1, 2);
  }
});

test('a cancelled retry or a replay cannot earn a short retry credit', () => {
  for (const watching of [true, false]) {
    const s = session();
    for (const state of [2, 7, 2]) s.feed(state);
    if (watching) s.stats.setWatchingReplay(true);
    s.feed(watching ? 2 : 5);
    s.feed(7);
    s.counts(1, 0, 1);
  }
});
