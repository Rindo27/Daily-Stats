/*
 * Demo feed, active only when the page is opened from disk (file://), from a
 * plain static server or with ?demo=1. It replays a scripted osu! session so
 * the overlay can be previewed without running tosu.
 */
(function (root) {
  'use strict';

  var TICK_MS = 150;

  // Static info of the demo beatmaps. `stars/bpm/od/hp` are what tosu reports
  // after applying the entry's mods (HR raises OD/HP, DT raises BPM, ...).
  var MAPS = {
    a: { artist: 'dj TAKA', title: 'Electric Emotion', version: 'Insane', stars: 4.62, bpm: 172, od: 8.0, hp: 6.0 },
    b: { artist: 'xi', title: 'Blue Zenith', version: 'FOUR DIMENSIONS', stars: 6.75, bpm: 200, od: 10.0, hp: 7.7 },
    c: { artist: 'Camellia', title: 'Ghost', version: 'Extra', stars: 6.38, bpm: 330, od: 9.8, hp: 6.5 }
  };

  // One lap of the demo session. `after: 'retry'` starts the next entry directly
  // from the result screen (same map, counts as retry); `after: 'menu'` goes
  // back to song select first. `pp` is the 100% SS pp for that entry (already
  // mod-adjusted, just like tosu reports it), `offset` is the mean hit error in
  // ms (negative = early, positive = late).
  var PLAN = [
    { map: 'a', total: 260, nps: 10.2, pp: 118.4, offset: 2.6, spread: 38, pauseAt: 7000, pauseFor: 2400, pauseAction: 'retry' },
    { map: 'a', total: 260, nps: 9.4, pp: 118.4, offset: 1.4, spread: 34, after: 'retry' },
    { map: 'a', total: 260, nps: 11.3, pp: 118.4, offset: -0.8, spread: 30, after: 'menu' },
    { map: 'b', total: 340, nps: 12.8, pp: 263.7, mods: ['HD', 'HR'], offset: -2.9, spread: 24, after: 'retry' },
    { map: 'b', total: 340, nps: 11.5, pp: 263.7, mods: ['HD', 'HR'], offset: 1.1, spread: 26, pauseAt: 15000, pauseFor: 1600, pauseAction: 'resume', after: 'menu' },
    { map: 'c', total: 300, nps: 12.0, pp: 201.5, mods: ['DT'], offset: -4.2, spread: 44, after: 'menu' }
  ];

  // Abstract stand-ins for the beatmap artwork, drawn as inline SVG so the demo
  // works offline. Real tosu builds load the actual .jpg/.png via HTTP.
  var ART = {
    a:
      '<svg xmlns="http://www.w3.org/2000/svg" width="920" height="480" viewBox="0 0 920 480">' +
      '<defs>' +
      '<linearGradient id="a-sky" x1="0" y1="0" x2="0.6" y2="1">' +
      '<stop offset="0" stop-color="#1b0b3a"/><stop offset="0.38" stop-color="#7a2380"/>' +
      '<stop offset="0.66" stop-color="#ff4f8b"/><stop offset="0.86" stop-color="#ff9a5c"/>' +
      '<stop offset="1" stop-color="#ffd98a"/></linearGradient>' +
      '<radialGradient id="a-sun" cx="0.5" cy="0.5" r="0.5">' +
      '<stop offset="0" stop-color="#fff6cf" stop-opacity="0.95"/>' +
      '<stop offset="0.5" stop-color="#ffd27a" stop-opacity="0.55"/>' +
      '<stop offset="1" stop-color="#ff8a5b" stop-opacity="0"/></radialGradient>' +
      '</defs>' +
      '<rect width="920" height="480" fill="url(#a-sky)"/>' +
      '<circle cx="650" cy="228" r="200" fill="url(#a-sun)"/>' +
      '<circle cx="650" cy="228" r="94" fill="#ffe9b0" opacity="0.94"/>' +
      '<g fill="#fff" opacity="0.55"><circle cx="120" cy="66" r="2.2"/><circle cx="236" cy="132" r="1.4"/>' +
      '<circle cx="330" cy="58" r="1.8"/><circle cx="470" cy="110" r="1.4"/><circle cx="760" cy="60" r="2"/>' +
      '<circle cx="860" cy="140" r="1.4"/><circle cx="60" cy="190" r="1.3"/></g>' +
      '<g fill="none" stroke="#ffd6e8" stroke-width="1.4" opacity="0.5">' +
      '<path d="M0 318 C 150 272, 300 350, 460 314 S 760 262, 920 320"/>' +
      '<path d="M0 348 C 170 306, 320 380, 500 344 S 780 300, 920 354"/>' +
      '<path d="M0 292 C 140 252, 280 318, 430 288 S 740 238, 920 290"/></g>' +
      '<path d="M0 398 L110 346 L210 386 L310 330 L420 392 L520 354 L640 404 L760 348 L860 392 L920 364 L920 480 L0 480 Z" fill="#2b1039" opacity="0.93"/>' +
      '<path d="M0 436 L140 398 L260 430 L390 388 L520 438 L660 404 L800 440 L920 410 L920 480 L0 480 Z" fill="#150720"/>' +
      '</svg>',
    b:
      '<svg xmlns="http://www.w3.org/2000/svg" width="920" height="480" viewBox="0 0 920 480">' +
      '<defs>' +
      '<linearGradient id="b-sky" x1="0" y1="0" x2="0.9" y2="1">' +
      '<stop offset="0" stop-color="#040a24"/><stop offset="0.42" stop-color="#102a9c"/>' +
      '<stop offset="0.76" stop-color="#2f7dff"/><stop offset="1" stop-color="#6fe9ff"/></linearGradient>' +
      '<radialGradient id="b-glow" cx="0.5" cy="0.5" r="0.5">' +
      '<stop offset="0" stop-color="#d8f6ff" stop-opacity="0.95"/>' +
      '<stop offset="0.35" stop-color="#7fd0ff" stop-opacity="0.5"/>' +
      '<stop offset="1" stop-color="#2f7dff" stop-opacity="0"/></radialGradient>' +
      '</defs>' +
      '<rect width="920" height="480" fill="url(#b-sky)"/>' +
      '<circle cx="660" cy="160" r="200" fill="url(#b-glow)"/>' +
      '<g fill="#fff" opacity="0.6"><circle cx="90" cy="70" r="1.8"/><circle cx="200" cy="150" r="1.3"/>' +
      '<circle cx="320" cy="64" r="2"/><circle cx="440" cy="112" r="1.4"/><circle cx="120" cy="220" r="1.2"/>' +
      '<circle cx="820" cy="92" r="1.6"/><circle cx="540" cy="48" r="1.4"/></g>' +
      '<g fill="none" stroke="#9fdcff" stroke-width="1.2" opacity="0.32">' +
      '<path d="M460 170 L50 480 M460 170 L180 480 M460 170 L315 480 M460 170 L600 480 M460 170 L740 480 M460 170 L875 480"/>' +
      '<path d="M120 250 H800 M60 292 H860 M0 344 H920 M0 406 H920 M0 480 H920"/></g>' +
      '<g fill="none" stroke="#c8f2ff">' +
      '<circle cx="660" cy="160" r="52" stroke-width="2.4" opacity="0.9"/>' +
      '<circle cx="660" cy="160" r="86" stroke-width="1.4" opacity="0.45"/>' +
      '<circle cx="660" cy="160" r="122" stroke-width="1" opacity="0.25"/></g>' +
      '<path d="M0 420 C 180 388, 330 448, 520 414 S 800 384, 920 420 L920 480 L0 480 Z" fill="#061438" opacity="0.85"/>' +
      '</svg>',
    c:
      '<svg xmlns="http://www.w3.org/2000/svg" width="920" height="480" viewBox="0 0 920 480">' +
      '<defs>' +
      '<linearGradient id="c-sky" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#04131a"/><stop offset="0.44" stop-color="#0b4b5e"/>' +
      '<stop offset="0.76" stop-color="#12a08d"/><stop offset="1" stop-color="#f2c05b"/></linearGradient>' +
      '<radialGradient id="c-orb" cx="0.5" cy="0.5" r="0.5">' +
      '<stop offset="0" stop-color="#fff3c8" stop-opacity="0.9"/>' +
      '<stop offset="0.45" stop-color="#ffd166" stop-opacity="0.4"/>' +
      '<stop offset="1" stop-color="#ffd166" stop-opacity="0"/></radialGradient>' +
      '</defs>' +
      '<rect width="920" height="480" fill="url(#c-sky)"/>' +
      '<g fill="#ffe6a8" opacity="0.2"><path d="M520 0 L650 0 L320 480 L150 480 Z"/>' +
      '<path d="M710 0 L770 0 L480 480 L390 480 Z"/></g>' +
      '<circle cx="230" cy="170" r="170" fill="url(#c-orb)"/>' +
      '<g fill="none" stroke="#bff5e8" opacity="0.6">' +
      '<circle cx="230" cy="170" r="58" stroke-width="2"/>' +
      '<circle cx="230" cy="170" r="96" stroke-width="1.3" opacity="0.5"/>' +
      '<circle cx="230" cy="170" r="138" stroke-width="1" opacity="0.3"/></g>' +
      '<g fill="#fff" opacity="0.5"><circle cx="700" cy="78" r="2"/><circle cx="820" cy="140" r="1.3"/>' +
      '<circle cx="600" cy="120" r="1.4"/><circle cx="540" cy="60" r="1.6"/><circle cx="860" cy="60" r="1.2"/></g>' +
      '<g fill="none" stroke="#d8fff3" stroke-width="1.4" opacity="0.42">' +
      '<path d="M0 340 C 170 300, 310 380, 500 342 S 790 296, 920 344"/>' +
      '<path d="M0 376 C 190 340, 340 412, 540 374 S 800 336, 920 380"/></g>' +
      '<path d="M0 424 L130 386 L250 424 L390 380 L530 430 L680 392 L810 432 L920 400 L920 480 L0 480 Z" fill="#03171c" opacity="0.9"/>' +
      '</svg>'
  };

  var artUrls = {};
  function backgroundFor(checksum) {
    var id = String(checksum || '').replace(/^demo-/, '');
    if (!ART[id]) return '';
    if (!artUrls[id]) {
      artUrls[id] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ART[id]);
    }
    return artUrls[id];
  }

  // Placeholder map + live-dan data shown in demo mode (the real overlay computes
  // these from the .osu file with the bundled Rework / ManiaLiveDan estimators).
  var ANALYSIS = {
    a: {
      dan: 'Reform 4 mid',
      star: 4.62,
      pattern: 'Stream',
      rcLabel: 'Reform 4 mid',
      rcBadge: 'assets/dan/4k/rc/4.svg',
      lnRatio: 0.33,
      danLn: 'LN 3 mid',
      lnBadge: 'assets/dan/4k/ln/3.svg',
      segments: [
        { from: 0, to: 5000, rcLabel: 'Reform 3 high', lnLabel: '', rcBadge: 'assets/dan/4k/rc/3-high.svg', lnBadge: '' },
        { from: 5000, to: 12000, rcLabel: 'Reform 4 mid', lnLabel: 'LN 3 mid', rcBadge: 'assets/dan/4k/rc/4.svg', lnBadge: 'assets/dan/4k/ln/3.svg' },
        { from: 12000, to: 40000, rcLabel: 'Reform 5 low', lnLabel: 'LN 4 low', rcBadge: 'assets/dan/4k/rc/5-low.svg', lnBadge: 'assets/dan/4k/ln/4-low.svg' }
      ]
    },
    b: {
      dan: 'Alpha High',
      star: 6.75,
      pattern: 'Jumpstream',
      rcLabel: 'Alpha High',
      rcBadge: 'assets/dan/4k/rc/alpha-high.webp',
      lnRatio: 0.7615,
      danLn: 'LN 10 low',
      lnBadge: 'assets/dan/4k/ln/10-low.svg',
      segments: [
        { from: 0, to: 4500, rcLabel: 'Reform 9 low', lnLabel: '', rcBadge: 'assets/dan/4k/rc/9-low.svg', lnBadge: '' },
        { from: 4500, to: 14000, rcLabel: 'Alpha Low', lnLabel: 'LN 9 mid', rcBadge: 'assets/dan/4k/rc/alpha-low.webp', lnBadge: 'assets/dan/4k/ln/9-mid-high.svg' },
        { from: 14000, to: 40000, rcLabel: 'Alpha High', lnLabel: 'LN 10 low', rcBadge: 'assets/dan/4k/rc/alpha-high.webp', lnBadge: 'assets/dan/4k/ln/10-low.svg' }
      ]
    },
    c: {
      dan: 'Alpha Low',
      star: 6.38,
      pattern: 'Chordjacks',
      rcLabel: 'Alpha Low',
      rcBadge: 'assets/dan/4k/rc/alpha-low.webp',
      lnRatio: 0.1842,
      danLn: 'LN 5 mid',
      lnBadge: 'assets/dan/4k/ln/5-mid-high.svg',
      segments: [
        { from: 0, to: 7000, rcLabel: 'Reform 8 mid', lnLabel: '', rcBadge: 'assets/dan/4k/rc/8.svg', lnBadge: '' },
        { from: 7000, to: 40000, rcLabel: 'Alpha Low', lnLabel: 'LN 5 mid', rcBadge: 'assets/dan/4k/rc/alpha-low.webp', lnBadge: 'assets/dan/4k/ln/5-mid-high.svg' }
      ]
    }
  };
  function analysisFor(checksum) {
    var id = String(checksum || '').replace(/^demo-/, '');
    var entry = ANALYSIS[id];
    if (!entry) return null;
    var out = {};
    for (var key in entry) out[key] = entry[key];
    out.ok = true;
    out.star = entry.star;
    out.pattern = { name: entry.pattern };
    return out;
  }

  function freshHits() {
    return { '300': 0, '100': 0, '50': 0, '0': 0, geki: 0, katu: 0, sliderBreaks: 0, sliderEndHits: 0, smallTickHits: 0, largeTickHits: 0 };
  }

  function addHit(hits) {
    var roll = Math.random();
    if (roll < 0.9) hits['300'] += 1;
    else if (roll < 0.97) hits['100'] += 1;
    else if (roll < 0.99) hits['50'] += 1;
    else hits['0'] += 1;
  }

  function modsPayload(list) {
    var array = (list || []).map(function (acronym) {
      return { acronym: acronym };
    });
    return {
      checksum: 'demo-mods-' + array.map(function (m) { return m.acronym; }).join(''),
      number: 0,
      name: array.map(function (m) { return m.acronym; }).join(''),
      array: array,
      rate: (list || []).indexOf('DT') !== -1 ? 1.5 : 1
    };
  }

  function accuracyTable(ppMax) {
    var table = {};
    var factors = { 100: 1, 99: 0.93, 98: 0.875, 97: 0.825, 96: 0.78, 95: 0.738, 94: 0.698, 93: 0.66, 92: 0.624, 91: 0.59, 90: 0.557 };
    for (var acc in factors) table[acc] = Math.round(ppMax * factors[acc] * 100) / 100;
    return table;
  }

  function buildRun(entry) {
    var meta = MAPS[entry.map] || {};
    return {
      checksum: 'demo-' + entry.map,
      artist: meta.artist || '',
      title: meta.title || '',
      version: meta.version || '',
      stars: meta.stars || 0,
      bpm: meta.bpm || 0,
      od: meta.od || 0,
      hp: meta.hp || 0,
      total: entry.total,
      nps: entry.nps,
      ppMax: entry.pp,
      mods: entry.mods || [],
      offset: entry.offset,
      spread: entry.spread,
      duration: Math.round((entry.total * 1000) / entry.nps) + 2600,
      lastObject: Math.round(entry.total * 150) + 1200,
      live: -1400,
      elapsed: 0,
      hits: freshHits(),
      hitCredit: 0,
      counted: 0,
      errors: [],
      livePp: 0,
      paused: false,
      pauseLeft: 0,
      pauseDone: false,
      finishing: false
    };
  }

  // Deterministic pseudo-random hit error around the entry's mean offset.
  function pushError(run) {
    var n = run.errors.length + 1;
    var jitter = Math.sin(n * 1.7) * Math.sin(n * 0.37 + 1.3) * run.spread;
    run.errors.push(Math.round((run.offset + jitter) * 10) / 10);
  }

  function updateLivePp(run) {
    if (run.counted <= 0) {
      run.livePp = 0;
      return;
    }
    var progress = Math.min(1, run.counted / run.total);
    run.livePp = Math.round(run.ppMax * (0.04 + 0.96 * Math.pow(progress, 1.1)) * 100) / 100;
  }

  function start(onData) {
    var index = 0;
    var mode = 'select';
    var modeTicks = 4;
    var run = null;

    function emit(state) {
      var ended = state === 7 && run;
      onData({
        state: { number: state, name: '' },
        play: {
          hits: run ? run.hits : freshHits(),
          pp: { current: run ? run.livePp : 0, fc: 0, maxAchieved: 0, maxAchievable: 0 },
          mods: modsPayload(run ? run.mods : []),
          hitErrorArray: run ? run.errors : []
        },
        beatmap: {
          checksum: run ? run.checksum : '',
          time: {
            live: run ? run.live : 0,
            firstObject: 1200,
            lastObject: run ? run.lastObject : 0
          },
          artist: run ? run.artist : '',
          title: run ? run.title : '',
          version: run ? run.version : '',
          stats: {
            stars: { total: run ? run.stars : 0, live: run ? run.stars : 0 },
            bpm: { common: run ? run.bpm : 0, realtime: run ? run.bpm : 0, max: run ? run.bpm : 0 },
            od: { converted: run ? run.od : 0, original: run ? run.od : 0 },
            hp: { converted: run ? run.hp : 0, original: run ? run.hp : 0 }
          }
        },
        performance: {
          accuracy: accuracyTable(run ? run.ppMax : 0)
        },
        resultsScreen: {
          pp: { current: ended ? run.ppMax : 0, fc: ended ? run.ppMax : 0 }
        }
      });
    }

    function countHit(run) {
      run.hitCredit -= 1;
      run.counted += 1;
      addHit(run.hits);
      pushError(run);
      updateLivePp(run);
    }

    function playTick() {
      var entry = PLAN[index];

      if (run.paused) {
        run.pauseLeft -= TICK_MS;
        if (run.pauseLeft <= 0) {
          if (entry.pauseAction === 'retry') {
            index = index + 1 < PLAN.length ? index + 1 : 0;
            run = buildRun(PLAN[index]);
            emit(2);
            return;
          }
          run.paused = false;
        }
        emit(2);
        return;
      }

      run.live += TICK_MS;
      run.elapsed += TICK_MS;

      if (!run.finishing) {
        run.hitCredit += (run.nps * TICK_MS) / 1000;
        while (run.hitCredit >= 1 && run.counted < run.total) {
          countHit(run);
        }
      }

      if (entry.pauseAt && !run.pauseDone && !run.finishing && run.elapsed >= entry.pauseAt) {
        run.pauseDone = true;
        run.paused = true;
        run.pauseLeft = entry.pauseFor;
        emit(2);
        return;
      }

      if (!run.finishing && run.elapsed >= run.duration) {
        while (run.counted < run.total) {
          run.hitCredit = 1;
          countHit(run);
        }
        run.finishing = true;
        emit(2);
        return;
      }

      if (run.finishing) {
        run.livePp = run.ppMax;
        mode = 'result';
        modeTicks = 9;
        emit(7);
        return;
      }

      emit(2);
    }

    function selectRun(entry) {
      var ghost = buildRun(entry);
      ghost.live = 0;
      return ghost;
    }

    function tick() {
      if (mode === 'select') {
        if (modeTicks-- <= 0) {
          run = buildRun(PLAN[index]);
          mode = 'play';
          emit(2);
          return;
        }
        run = selectRun(PLAN[index]);
        emit(5);
        return;
      }

      if (mode === 'result') {
        if (modeTicks-- <= 0) {
          var finished = run;
          var entry = PLAN[index];
          var next = index + 1 < PLAN.length ? index + 1 : 0;

          if ((entry.after || '') === 'retry' && 'demo-' + PLAN[next].map === finished.checksum) {
            index = next;
            run = buildRun(PLAN[next]);
            mode = 'play';
            emit(2);
          } else {
            index = next;
            run = finished;
            mode = 'select';
            modeTicks = 5;
            emit(5);
          }
          return;
        }
        emit(7);
        return;
      }

      playTick();
    }

    setInterval(tick, TICK_MS);
  }

  root.DailyDemo = { start: start, backgroundFor: backgroundFor, analysisFor: analysisFor };
})(typeof window !== 'undefined' ? window : this);
