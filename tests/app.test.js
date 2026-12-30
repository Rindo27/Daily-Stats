const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const DailyStats = require('../js/stats.js');

const source = fs.readFileSync(require.resolve('../js/app.js'), 'utf8');
const storageKey = /var STORAGE_KEY = '([^']+)'/.exec(source)[1];

function load({ search = '', path = 'Daily-Stats', status = 2, readFlag, report, clock = Date, warn = console.warn } = {}) {
  const pending = new Map();
  const intervals = new Map();
  const saved = new DailyStats().snapshot();
  saved.hits = 1234;
  const accesses = [];
  let receive, stats, ready;
  const element = () => ({
    classList: { toggle() {}, add() {}, remove() {} },
    style: { setProperty() {}, removeProperty() {} },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}
  });
  const page = {
    location: { protocol: 'http:', search }, performance, console: { ...console, warn }, Date: clock,
    document: {
      readyState: 'loading', body: element(), documentElement: element(),
      getElementById: element, addEventListener(_, callback) { ready = callback; }
    },
    DailyStats: class extends DailyStats {
      constructor(options) { super(options); stats = this; }
    },
    DailyDemo: { start(callback) { receive = callback; } },
    TosuSocket: { connect(url, handlers) { if (url.endsWith('/v2')) receive = handlers.onMessage; } },
    localStorage: {
      getItem(key) {
        if (key !== storageKey) return null;
        accesses.push('read');
        return JSON.stringify({ day: saved });
      },
      setItem(key) { if (key === storageKey) accesses.push('write'); },
      removeItem(key) { if (key === storageKey) accesses.push('remove'); }
    },
    fetch(url) {
      if (report && url.endsWith('/report')) return Promise.resolve({ ok: true, json: report });
      if (readFlag && url.startsWith('stats/reset.flag?')) {
        return Promise.resolve({ ok: true, text: readFlag });
      }
      if (url !== '/json/sc') return new Promise(() => {});
      return Promise.resolve({ ok: true, json: () => typeof status === 'function' ? status() : { status } });
    },
    setTimeout(fn, delay) { pending.set(fn, delay); return fn; },
    clearTimeout(fn) { pending.delete(fn); }, setInterval(fn, delay) { intervals.set(delay, fn); return delay; },
    clearInterval(delay) { intervals.delete(delay); }
  };
  page.window = page;
  vm.runInNewContext(source, page);
  page.COUNTER_PATH = path;
  ready();
  return {
    stats, accesses, intervals,
    feed(number) { receive({ state: { number }, beatmap: {}, play: {} }); },
    tick(ms) {
      for (const [fn, delay] of [...pending]) {
        if (delay <= ms && pending.delete(fn)) fn();
      }
    }
  };
}

test('neither explicit nor automatic demo touches the real snapshot', () => {
  for (const options of [{ search: '?demo=1' }, { path: '' }]) {
    const app = load(options);
    app.feed(5);
    app.tick(400);
    assert.deepEqual(app.accesses, []);
    assert.equal(app.stats.day.hits, 0);
  }
});

test('SC classifies the first play packet before it can affect the saved day', async () => {
  for (const status of [8, 2]) {
    const app = load({ status });
    app.feed(2);
    await new Promise(resolve => setImmediate(resolve));
    app.feed(7);
    app.feed(7);
    app.tick(400);
    assert.equal(app.stats.day.hits, 1234);
    assert.deepEqual(app.accesses, ['read', 'write']);
    assert.equal(app.stats.day.plays, status === 8 ? 0 : 1);
    assert.equal(app.stats.day.finished, status === 8 ? 0 : 1);
  }
});

test('a missing SC answer does not lose an ordinary run', () => {
  const app = load({ status: 0 });
  app.feed(2);
  app.tick(1000);
  assert.equal(app.stats.day.plays, 1);
});

test('a short replay can end before its first SC response', async () => {
  const app = load({ status: 8 });
  app.feed(2);
  app.feed(7);
  app.feed(7);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.stats.day.plays, 0);
  assert.equal(app.stats.day.finished, 0);
  assert.equal(app.stats.live.state, 7);
});

test('two quick replays stay isolated even with reversed SC responses', async () => {
  const replies = [];
  const app = load({ status: () => new Promise(resolve => replies.push(resolve)) });
  app.feed(2);
  app.feed(7);
  app.feed(2);
  app.feed(7);
  await new Promise(resolve => setImmediate(resolve));
  replies[1]({ status: 8 });
  replies[0]({ status: 8 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.stats.day.plays, 0);
  assert.equal(app.stats.day.finished, 0);
  assert.equal(app.stats.live.state, 7);
});

test('idle v2 stops SC polling and the next play packet restarts it', async () => {
  const app = load();
  app.feed(2);
  app.intervals.get(250)();
  assert.ok(app.intervals.has(300));
  await new Promise(resolve => setImmediate(resolve));
  app.intervals.get(300)();
  await new Promise(resolve => setImmediate(resolve));
  app.stats.lastTickAt -= 3000;
  app.intervals.get(250)();
  assert.equal(app.intervals.has(300), false);
  app.feed(2);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(app.intervals.has(300));
  assert.equal(app.stats.day.plays, 1);
});

test('an empty reset flag preserves the day and a new token clears it once', async () => {
  let flag = '';
  const app = load({ readFlag: () => flag });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.stats.day.hits, 1234);
  flag = 'r12345';
  app.intervals.get(2000)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.stats.day.hits, 0);
  app.intervals.get(2000)();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.accesses.filter(action => action === 'remove').length, 1);
});

test('SC play followed by watching never credits buffered frames', async () => {
  let status = 2;
  const app = load({ status: () => ({ status }) });
  app.feed(2);
  await new Promise(setImmediate);
  assert.equal(app.stats.day.plays, 0);
  status = 8;
  app.intervals.get(300)();
  app.feed(2);
  app.feed(7);
  await new Promise(setImmediate);
  assert.equal(app.stats.live.state, 7);
  assert.equal(app.stats.day.plays, 0);
  assert.equal(app.stats.day.finished, 0);
});

test('stale reports retry after backoff and warn only once', async () => {
  let sent = 0, warnings = 0, now = Date.now();
  const app = load({
    clock: class extends Date { static now() { return now; } },
    report() { sent++; return { ok: true, state: 'stale' }; },
    warn() { warnings++; }
  });
  await new Promise(setImmediate);
  app.intervals.get(4000)();
  await new Promise(setImmediate);
  assert.equal(sent, 1);
  now += 16000;
  app.intervals.get(4000)();
  await new Promise(setImmediate);
  assert.equal(sent, 2);
  assert.equal(warnings, 1);
});
