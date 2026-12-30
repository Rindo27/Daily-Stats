/*
 * Daily Stats - UI glue: sockets, persistence, rendering, backdrop art and animations.
 */
(function () {
  'use strict';

  // Demo feed when opened outside of tosu (file://, a plain static server or ?demo=1).
  // tosu injects window.COUNTER_PATH into the served HTML; without it there is no tosu to talk to.
  var FORCE_DEMO = location.protocol === 'file:' || /[?&]demo\b/.test(location.search);
  var STORAGE_KEY = 'tosu-daily-stats/v1';
  var ANALYSIS_CACHE_KEY = 'tosu-daily-stats/analysis/v1';
  var ANALYSIS_CACHE_LIMIT = 40;
  // v2: live data now applies the 15% LN-share rule (no LN dan / LN badge on
  // pure rice charts). Bumping the key drops stale v1 entries that still
  // carried LN labels and badges, so those maps are analysed again.
  var LIVE_CACHE_KEY = 'tosu-daily-stats/live/v2';
  var LIVE_CACHE_LIMIT = 24;
  var BASE_MOD_SIG = '1|-|-';
  var ANALYSIS_FETCH_DELAY_MS = 250;
  var ANALYSIS_FETCH_RETRIES = 5;
  var ANALYSIS_FETCH_RETRY_MS = 400;
  var SPARK_W = 154;
  var SPARK_H = 40;
  var SPARK_PAD = 4;
  var SPARK_SPAN_MS = 30000;
  var SPARK_BUCKET_MS = 500;
  var IDLE_AFTER_MS = 1200;

  var isDemo = FORCE_DEMO;

  // Only the fields this overlay needs; tosu strips everything else server-side.
  var WS_FILTERS = [
    'state',
    {
      field: 'play',
      keys: ['hits', 'hitErrorArray', 'pp', 'mods']
    },
    {
      field: 'beatmap',
      keys: [
        'checksum',
        'time',
        'artist',
        'artistUnicode',
        'title',
        'titleUnicode',
        'version',
        {
          field: 'stats',
          keys: [
            { field: 'stars', keys: ['total', 'live'] },
            { field: 'bpm', keys: ['common', 'realtime', 'max'] },
            { field: 'od', keys: ['converted', 'original'] },
            { field: 'hp', keys: ['converted', 'original'] }
          ]
        }
      ]
    },
    {
      field: 'performance',
      keys: ['accuracy']
    },
    {
      field: 'resultsScreen',
      keys: ['pp']
    }
  ];

  var settings = {
    accent: '#ff66aa',
    background: true,
    sparkline: true,
    hidePlaying: false
  };

  var el = {
    card: document.getElementById('card'),
    backdropImage: document.getElementById('backdropImageA'),
    backdropImageB: document.getElementById('backdropImageB'),
    clockLabel: document.getElementById('clockLabel'),
    hits: document.getElementById('hits'),
    playtime: document.getElementById('playtime'),
    sessionTime: document.getElementById('sessionTime'),
    avgHits: document.getElementById('avgHits'),
    npsNow: document.getElementById('npsNow'),
    npsPeak: document.getElementById('npsPeak'),
    pauses: document.getElementById('pauses'),
    retries: document.getElementById('retries'),
    status: document.getElementById('status'),
    statusText: document.getElementById('statusText'),
    sparkLine: document.getElementById('sparkLine'),
    sparkArea: document.getElementById('sparkArea'),
    sparkDot: document.getElementById('sparkDot'),
    tilePause: document.getElementById('tilePause'),
    tileRetry: document.getElementById('tileRetry'),
    ppRow: document.getElementById('ppRow'),
    pp: document.getElementById('ppValue'),
    ppTag: document.getElementById('ppTag'),
    ppMods: document.getElementById('ppMods'),
    starVal: document.getElementById('starVal'),
    bpmVal: document.getElementById('bpmVal'),
    odVal: document.getElementById('odVal'),
    hpVal: document.getElementById('hpVal'),
    mapRow: document.getElementById('mapRow'),
    mapName: document.getElementById('mapName'),
    mapMeta: document.getElementById('mapMeta'),
    danVal: document.getElementById('danVal'),
    srVal: document.getElementById('srVal'),
    lnRatioLabel: document.getElementById('lnRatioLabel'),
    lnVal: document.getElementById('lnVal'),
    liveRcBadge: document.getElementById('liveRcBadge'),
    liveLnBadge: document.getElementById('liveLnBadge'),
    metaPattern: document.getElementById('metaPattern'),
    patternView: document.getElementById('patternView'),
    patternVal: document.getElementById('patternVal'),
    offset: document.getElementById('offsetValue'),
    tileOffset: document.getElementById('tileOffset')
  };

  // Today's save is restored in boot(), once demo mode is ruled out.
  var stats = new window.DailyStats();

  var cache = {};
  var lastRev = snapshotRevs();
  var lastHitsBumpAt = 0;
  var lastPpSnap = null;
  var lastOffsetText = null;

  // Backdrop state (selected beatmap artwork). Two stacked layers let a new
  // artwork cross-fade in while the previous one fades out.
  var bgLayers = [el.backdropImage, el.backdropImageB];
  var bgActive = -1;
  var bgKey = null;
  var bgToken = 0;
  var bgTimer = 0;

  // Map analysis state (dan / Rework SR / main pattern), computed per checksum.
  var analysisCache = loadAnalysisCache();
  var analysisKey = null;
  var analysisToken = 0;
  var analysisTimer = 0;
  var analysisCurrent = null; // { dan, star, pattern } or null while unknown
  var analysisWorker = null;
  var analysisWorkerBroken = false;
  var analysisJobs = {};
  var analysisJobSeq = 0;

  // ManiaLiveDan-style data (LN label/share, badges and per-section live dan).
  // The base entry (no mods) feeds the map rows; modded entries feed live icons.
  var liveCache = loadLiveCache();
  var liveBase = null;
  var liveModData = null;
  var liveModSig = '';
  var liveModKey = '';
  var liveModFetchToken = 0;
  var liveWorker = null;
  var liveWorkerBroken = false;
  var liveJobs = {};
  var liveJobSeq = 0;
  var mapTextKey = '';
  var mapText = '';
  var mapExpect = { title: '', version: '' };
  var currentMods = { rate: 1, odFlag: null, cvtFlag: null, sig: BASE_MOD_SIG };
  var lastBadgeSrc = { rc: null, ln: null };

  // ---------------------------------------------------------------- storage

  function loadSavedDay() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.day ? parsed.day : null;
    } catch (error) {
      return null;
    }
  }

  var saveTimer = 0;
  function scheduleSave() {
    // Demo numbers must never replace the real save of the same origin.
    if (isDemo || saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = 0;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ day: stats.snapshot() }));
      } catch (error) {
        /* storage unavailable (private mode / disabled) - keep running in memory */
      }
    }, 400);
  }

  function restoreSavedDay() {
    var savedDay = loadSavedDay();
    if (!savedDay) return;
    stats.restore(savedDay, Date.now());
    lastRev = snapshotRevs();
    // Persist the migrated snapshot right away (old saves carry a MAX polluted
    // by autoplay / replay; restore() clears it once and marks the save).
    scheduleSave();
  }

  // ------------------------------------------------- daily report / reset sync
  // The overlay runs inside OBS' browser source and cannot write files itself.
  // A tiny local writer (tools/stats-writer.ps1, started by Start Stats
  // Writer.bat next to the overlay) listens on 127.0.0.1:24051; the overlay
  // POSTs the day's numbers there and the writer turns them into
  // stats/<date>.md inside the plugin folder. "Clear Daily Stats.bat" drops a
  // new token into stats/reset.flag; the overlay notices it on the next poll,
  // wipes today's numbers (and localStorage) and lets the writer reset the doc's numbers to zero (the document itself is kept).
  var RESET_TOKEN_KEY = 'tosu-daily-stats/reset/v1';
  var RESET_FLAG_PATH = 'stats/reset.flag';
  var RESET_POLL_MS = 2000;
  var WRITER_URL = 'http://127.0.0.1:24051';
  var WRITER_PUSH_MS = 4000;
  var WRITER_RETRY_MS = 15000;
  var resetToken = loadResetToken();
  var writerLastSig = '';
  var writerDownUntil = 0;
  var writerBusy = false;
  var writerStale = false;

  function loadResetToken() {
    try {
      return localStorage.getItem(RESET_TOKEN_KEY) || '';
    } catch (error) {
      return '';
    }
  }

  function storeResetToken(token) {
    try {
      localStorage.setItem(RESET_TOKEN_KEY, token);
    } catch (error) {
      /* storage unavailable */
    }
  }

  // Numbers sent to the writer; the writer formats the document.
  function reportPayload() {
    var snap = stats.snapshot();
    return {
      date: snap.date,
      resetToken: resetToken,
      updatedAt: Date.now(),
      hits: snap.hits,
      playMs: snap.playMs,
      longestMs: snap.longestMs,
      sessionMs: snap.sessionMs,
      avg: Math.round(stats.averageHitsPerSecond() * 100) / 100,
      maxNps: snap.maxNps,
      pauses: snap.pauses,
      pausedMs: snap.pausedMs,
      retries: snap.retries,
      plays: snap.plays,
      finished: snap.finished,
      ppAvg: snap.ppCount ? Math.round((snap.ppSum / snap.ppCount) * 100) / 100 : 0,
      ppCount: snap.ppCount,
      bestPp: snap.bestPp,
      firstPlayAt: snap.firstPlayAt,
      lastPlayAt: snap.lastPlayAt
    };
  }

  function pushDailyReport(force) {
    if (isDemo || typeof fetch !== 'function' || writerBusy) return;
    var now = Date.now();
    if (!force && now < writerDownUntil) return;

    var payload = reportPayload();
    var sig = JSON.stringify([
      payload.date, payload.hits, payload.playMs, payload.longestMs, payload.sessionMs, payload.avg,
      payload.maxNps, payload.pauses, payload.pausedMs, payload.retries, payload.plays,
      payload.finished, payload.ppAvg, payload.ppCount, payload.bestPp,
      payload.firstPlayAt, payload.lastPlayAt
    ]);
    if (!force && sig === writerLastSig) return;

    writerBusy = true;
    writerLastSig = sig;
    var done = function (ok) {
      writerBusy = false;
      if (!ok) {
        // writer not running (yet): retry later instead of spamming every tick
        writerLastSig = '';
        writerDownUntil = Date.now() + WRITER_RETRY_MS;
      }
    };
    try {
      fetch(WRITER_URL + '/report', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(payload)
      })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (data) {
          if (data && data.state === 'stale') {
            if (!writerStale) console.warn('Daily Stats: writer rejected an older snapshot. Retrying later.');
            writerStale = true;
            done(false);
            return;
          }
          if (data && data.ok) writerStale = false;
          done(Boolean(data && data.ok));
        }, function () { done(false); });
    } catch (error) {
      done(false);
    }
  }

  function pollResetFlag() {
    if (isDemo || typeof fetch !== 'function') return;
    fetch(RESET_FLAG_PATH + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.text() : null; })
      .then(function (text) {
        if (typeof text !== 'string') return;
        var token = text.trim();
        // tosu may answer with HTML for a missing file; only accept a real token
        if (!/^[A-Za-z0-9._-]{4,64}$/.test(token) || token === resetToken) return;

        resetToken = token;
        storeResetToken(token);
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch (error) {
          /* storage unavailable */
        }
        // Frames captured before the explicit reset must not be replayed.
        frameQueue = [];
        stats.resetDay(Date.now());
        cache = {};
        writerLastSig = '';
        writerDownUntil = 0;
        render();
        scheduleSave();
        pushDailyReport(true);
      })
      .catch(function () {});
  }

  function startDailyReportSync() {
    pollResetFlag();
    setInterval(pollResetFlag, RESET_POLL_MS);
    pushDailyReport(false);
    setInterval(function () {
      pushDailyReport(false);
    }, WRITER_PUSH_MS);
  }

  // ---------------------------------------------------------------- settings

  function normalizeHex(value) {
    if (typeof value !== 'string') return null;
    var hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(hex)) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    return /^[0-9a-f]{6}$/i.test(hex) ? '#' + hex.toLowerCase() : null;
  }

  function hexToRgba(hex, alpha) {
    var value = parseInt(hex.slice(1), 16);
    var r = (value >> 16) & 255;
    var g = (value >> 8) & 255;
    var b = value & 255;
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  function applyVisuals() {
    var accent = normalizeHex(settings.accent) || '#ff66aa';
    var rootStyle = document.documentElement.style;
    rootStyle.setProperty('--accent', accent);
    rootStyle.setProperty('--accent-soft', hexToRgba(accent, 0.16));
    rootStyle.setProperty('--accent-glow', hexToRgba(accent, 0.45));
    document.body.classList.toggle('no-card', !settings.background);
    document.body.classList.toggle('no-spark', !settings.sparkline);
    document.body.classList.toggle('hide-on-play', settings.hidePlaying);
  }

  function applySettingsValues(values) {
    if (!values || typeof values !== 'object') return;

    if (typeof values.accent === 'string') settings.accent = values.accent;
    if (typeof values.background === 'boolean') settings.background = values.background;
    if (typeof values.sparkline === 'boolean') settings.sparkline = values.sparkline;
    if (typeof values.hidePlaying === 'boolean') settings.hidePlaying = values.hidePlaying;

    applyVisuals();
    cache = {};
    render();
  }

  // ---------------------------------------------------------------- helpers

  function snapshotRevs() {
    return {
      hits: stats.rev.hits,
      pauses: stats.rev.pauses,
      retries: stats.rev.retries,
      peak: stats.rev.peak
    };
  }

  function setText(node, key, text) {
    if (cache[key] === text) return;
    cache[key] = text;
    node.textContent = text;
  }

  function formatHits(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function pad2(value) {
    return value < 10 ? '0' + value : '' + value;
  }

  function formatDuration(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
  }

  function formatPp(value) {
    return (Math.round(value * 100) / 100).toFixed(2);
  }

  // Local date + time without the year: "12.30 16:39".
  function formatClock(now) {
    var date = new Date(now);
    return (
      pad2(date.getMonth() + 1) + '.' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes())
    );
  }

  // Average hits per second today: "avg:9.4".
  function formatAvg(value) {
    var rounded = Math.round(value * 10) / 10;
    return (rounded > 0 ? rounded : 0).toFixed(1);
  }

  function formatBpm(value) {
    return Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1);
  }

  function formatMapName(map) {
    if (!map || (!map.title && !map.artist)) return 'No beatmap selected';
    var text = (map.artist ? map.artist + ' - ' : '') + (map.title || '');
    if (map.version) text += ' [' + map.version + ']';
    return text;
  }

  // Mean hit error of the last finished map: "2.4 ms late" / "3.1 ms early",
  // "0.0 ms" when centred or no data.
  function formatOffset(ms) {
    var rounded = Math.round(ms * 10) / 10;
    if (Math.abs(rounded) < 0.05) return '0.0 ms';
    return Math.abs(rounded).toFixed(1) + ' ms ' + (rounded > 0 ? 'late' : 'early');
  }

  function offsetSign(ms) {
    var rounded = Math.round(ms * 10) / 10;
    if (Math.abs(rounded) < 0.05) return 'zero';
    return rounded > 0 ? 'late' : 'early';
  }

  function retrigger(node, className) {
    node.classList.remove(className);
    void node.offsetWidth; // restart the CSS animation
    node.classList.add(className);
    clearTimeout(node._animTimer);
    node._animTimer = setTimeout(function () {
      node.classList.remove(className);
    }, 900);
  }

  function describeStatus(live) {
    if (!live.hasData) return { kind: 'idle', text: 'Waiting for osu!' };

    switch (live.state) {
      case 2:
        return live.paused ? { kind: 'paused', text: 'Paused' } : { kind: 'playing', text: 'Playing' };
      case 7:
        return { kind: 'result', text: 'Results' };
      case 0:
        return { kind: 'idle', text: 'Main Menu' };
      case 1:
        return { kind: 'menu', text: 'Editor' };
      case 4:
      case 5:
      case 6:
        return { kind: 'menu', text: 'Song Select' };
      case 8:
      case 9:
      case 10:
        return { kind: 'menu', text: 'Loading' };
      case 11:
      case 12:
      case 13:
        return { kind: 'menu', text: 'Multiplayer' };
      default:
        return { kind: 'menu', text: 'Idle' };
    }
  }

  // ---------------------------------------------------------------- backdrop

  // Scrim strength for the selected artwork: watched art behind the panels can
  // be nearly white, so sample its average luminance (lower rows weigh more,
  // because the top of the art is masked out behind the header anyway) and turn
  // it into the opacity of the dark scrim layer. Dark art ~0.06, white ~0.5.
  function artScrimFor(img) {
    var luma = 0.3;
    try {
      var size = 16;
      var canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, size, size);
      var data = ctx.getImageData(0, 0, size, size).data;
      var sum = 0;
      var weight = 0;
      for (var y = 0; y < size; y++) {
        var rowWeight = y < 5 ? 0.25 : 1;
        for (var x = 0; x < size; x++) {
          var i = (y * size + x) * 4;
          var lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          sum += lum * rowWeight;
          weight += rowWeight;
        }
      }
      if (weight > 0) luma = sum / weight;
    } catch (error) {
      // Cross-origin or file:// art taints the canvas; keep the default scrim.
      luma = 0.3;
    }
    var scrim = 0.06 + Math.max(0, luma - 0.22) * 0.75;
    return Math.min(0.5, Math.max(0.06, scrim));
  }

  function clearBackground() {
    for (var i = 0; i < bgLayers.length; i++) {
      bgLayers[i].classList.remove('show');
      bgLayers[i].style.backgroundImage = '';
      bgLayers[i].style.zIndex = '';
    }
    bgActive = -1;
    el.card.classList.remove('has-bg');
    el.card.style.removeProperty('--scrim');
  }

  function showBackground(url) {
    var next = bgActive === 0 ? 1 : 0;
    var prev = bgActive;
    var incoming = bgLayers[next];

    // The incoming layer is still at opacity 0 (no .show), so swapping its
    // artwork is invisible; the fade starts on the next frame.
    incoming.style.backgroundImage = 'url("' + url.replace(/"/g, '%22') + '")';
    incoming.style.zIndex = '2';
    if (prev !== -1) {
      bgLayers[prev].style.zIndex = '1';
      bgLayers[prev].classList.remove('show');
    }
    void incoming.offsetWidth;
    incoming.classList.add('show');
    bgActive = next;
    el.card.classList.add('has-bg');
  }

  // Preload the artwork, then cross-fade it in. On failure fall back to the
  // pink translucent layer; retry once because tosu may still be refreshing
  // the selected background file right after a map change.
  function loadBackground(urls, attempt, retry, token) {
    var url = urls[attempt];
    if (retry > 0) url += (url.indexOf('?') === -1 ? '?' : '&') + 'r=' + retry;

    var img = new Image();
    img.onload = function () {
      if (token !== bgToken) return;
      el.card.style.setProperty('--scrim', artScrimFor(img).toFixed(3));
      showBackground(url);
    };
    img.onerror = function () {
      if (token !== bgToken) return;
      var nextAttempt = attempt + 1;
      var nextRetry = retry;
      var delay = 250;
      if (nextAttempt >= urls.length) {
        nextAttempt = attempt;
        nextRetry = retry + 1;
        delay = 600;
      }
      if (nextRetry > 1) {
        clearBackground();
        return;
      }
      bgTimer = setTimeout(function () {
        if (token === bgToken) loadBackground(urls, nextAttempt, nextRetry, token);
      }, delay);
    };
    img.src = url;
  }

  function applyBackground(map) {
    var key = map && map.checksum ? map.checksum : '';
    if (key === bgKey) return;
    bgKey = key;

    bgToken++;
    var token = bgToken;
    clearTimeout(bgTimer);

    if (!key) {
      clearBackground();
      return;
    }

    var urls = [];
    var delay = 0;
    if (isDemo && window.DailyDemo && window.DailyDemo.backgroundFor) {
      var demoUrl = window.DailyDemo.backgroundFor(key);
      if (demoUrl) urls.push(demoUrl);
    }
    if (!urls.length) {
      var query = 'k=' + encodeURIComponent(key);
      // /backgroundImage is the long-standing tosu shortcut; the /files route is
      // the v2 equivalent and serves as a fallback on newer builds.
      urls = ['/backgroundImage?' + query, '/files/beatmap/background?' + query];
      // Give tosu a beat to refresh the selected background file after a map change.
      delay = 140;
    }

    if (delay > 0) {
      bgTimer = setTimeout(function () {
        if (token === bgToken) loadBackground(urls, 0, 0, token);
      }, delay);
    } else {
      loadBackground(urls, 0, 0, token);
    }
  }

  // ---------------------------------------------------------------- map analysis
  // Map rows: Dan / Rework SR / main pattern come from the Rework estimators and
  // pattern classifier (js/mania/, sourced from ManiaMapAnalyser by Leo_Black,
  // MIT). LN share / LN dan plus the two live dan badges come from the
  // ManiaLiveDan analysis (js/mld/, by MiraiFx, MIT). Both run in module
  // workers and results are cached by checksum.

  function loadAnalysisCache() {
    try {
      var raw = localStorage.getItem(ANALYSIS_CACHE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  var analysisSaveTimer = 0;
  function saveAnalysisCache() {
    if (analysisSaveTimer) return;
    analysisSaveTimer = setTimeout(function () {
      analysisSaveTimer = 0;
      try {
        var keys = Object.keys(analysisCache);
        if (keys.length > ANALYSIS_CACHE_LIMIT) {
          var trimmed = {};
          for (var i = keys.length - ANALYSIS_CACHE_LIMIT; i < keys.length; i++) {
            trimmed[keys[i]] = analysisCache[keys[i]];
          }
          analysisCache = trimmed;
        }
        localStorage.setItem(ANALYSIS_CACHE_KEY, JSON.stringify(analysisCache));
      } catch (error) {
        /* storage unavailable */
      }
    }, 300);
  }

  function loadLiveCache() {
    try {
      var raw = localStorage.getItem(LIVE_CACHE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  var liveSaveTimer = 0;
  function saveLiveCache() {
    if (liveSaveTimer) return;
    liveSaveTimer = setTimeout(function () {
      liveSaveTimer = 0;
      try {
        var keys = Object.keys(liveCache);
        if (keys.length > LIVE_CACHE_LIMIT) {
          var trimmed = {};
          for (var i = keys.length - LIVE_CACHE_LIMIT; i < keys.length; i++) {
            trimmed[keys[i]] = liveCache[keys[i]];
          }
          liveCache = trimmed;
        }
        localStorage.setItem(LIVE_CACHE_KEY, JSON.stringify(liveCache));
      } catch (error) {
        /* storage unavailable */
      }
    }, 300);
  }

  function compactAnalysis(result) {
    if (!result || result.ok === false) return null;
    var star = Number(result.star);
    return {
      dan: typeof result.dan === 'string' ? result.dan : '',
      star: Number.isFinite(star) && star > 0 ? star : 0,
      pattern: result.pattern && result.pattern.name ? String(result.pattern.name) : ''
    };
  }

  function compactLive(result) {
    if (!result || result.ok === false) return null;
    var ratio = Number(result.lnRatio);
    var segments = [];
    var list = Array.isArray(result.segments) ? result.segments : [];
    for (var i = 0; i < list.length; i++) {
      var seg = list[i];
      if (!seg) continue;
      segments.push({
        from: Number(seg.from) || 0,
        to: Number(seg.to) || 0,
        rcLabel: String(seg.rcLabel || ''),
        lnLabel: String(seg.lnLabel || ''),
        rcBadge: String(seg.rcBadge || ''),
        lnBadge: String(seg.lnBadge || '')
      });
    }
    return {
      lnRatio: Number.isFinite(ratio) && ratio > 0 ? ratio : 0,
      rcLabel: String(result.rcLabel || ''),
      danLn: String(result.danLn || ''),
      rcBadge: String(result.rcBadge || ''),
      lnBadge: String(result.lnBadge || ''),
      segments: segments
    };
  }

  function usableLive(data) {
    return data && !data.empty ? data : null;
  }

  // Measure the pattern value and enable a slow back-and-forth scroll when it
  // does not fit (the PATTERN column shrinks to whatever space is left).
  function updatePatternScroll() {
    var view = el.patternView;
    var track = el.patternVal;
    view.classList.remove('scrolling');
    track.style.removeProperty('--pan-x');
    track.style.removeProperty('--pan-dur');
    var overflow = track.scrollWidth - view.clientWidth;
    if (overflow > 1) {
      track.style.setProperty('--pan-x', (-overflow).toFixed(1) + 'px');
      var duration = Math.max(2.6, Math.min(8, 1.4 + overflow * 0.032));
      track.style.setProperty('--pan-dur', duration.toFixed(2) + 's');
      view.classList.add('scrolling');
    }
  }

  function renderAnalysis() {
    var a = analysisCurrent;
    var dan = a && a.dan ? a.dan : '--';
    var sr = a && a.star > 0 ? formatPp(a.star) : '--';
    var pattern = a && a.pattern ? a.pattern : '--';
    var patternChanged = cache.pattern !== pattern;
    setText(el.danVal, 'dan', dan);
    setText(el.srVal, 'srValue', sr);
    setText(el.patternVal, 'pattern', pattern);
    if (cache.danTitle !== dan) {
      cache.danTitle = dan;
      el.danVal.title = dan;
    }
    if (cache.patternTitle !== pattern) {
      cache.patternTitle = pattern;
      el.patternVal.title = pattern;
    }
    if (patternChanged) updatePatternScroll();
  }

  function setAnalysis(data) {
    var changed = analysisCurrent !== data;
    analysisCurrent = data;
    renderAnalysis();
    if (data && changed) retrigger(el.mapMeta, 'flash');
  }

  function handleAnalysisMessage(event) {
    var msg = event.data || {};
    var job = analysisJobs[msg.id];
    if (!job) return;
    delete analysisJobs[msg.id];
    if (job.token !== analysisToken) return;

    var compact = msg.ok ? compactAnalysis(msg.result) : null;
    if (compact) {
      analysisCache[job.key] = compact;
      saveAnalysisCache();
    }
    setAnalysis(compact);
  }

  function getAnalysisWorker() {
    if (analysisWorker || analysisWorkerBroken) return analysisWorker;
    try {
      var workerUrl = new URL('js/mania/worker.js', document.baseURI).toString();
      analysisWorker = new Worker(workerUrl, { type: 'module' });
      analysisWorker.onmessage = handleAnalysisMessage;
      analysisWorker.onerror = function () {
        analysisWorkerBroken = true;
        analysisWorker = null;
        analysisJobs = {};
        if (analysisKey) setAnalysis(null);
      };
    } catch (error) {
      analysisWorkerBroken = true;
      analysisWorker = null;
    }
    return analysisWorker;
  }

  // ---- live dan worker (ManiaLiveDan whole-map + per-section analysis) ----

  function getLiveWorker() {
    if (liveWorker || liveWorkerBroken) return liveWorker;
    try {
      var workerUrl = new URL('js/mld/worker.js', document.baseURI).toString();
      liveWorker = new Worker(workerUrl, { type: 'module' });
      liveWorker.onmessage = handleLiveMessage;
      liveWorker.onerror = function () {
        liveWorkerBroken = true;
        liveWorker = null;
        liveJobs = {};
        renderLiveData();
      };
    } catch (error) {
      liveWorkerBroken = true;
      liveWorker = null;
    }
    return liveWorker;
  }

  function postLiveJob(key, text, mods, sig, token) {
    if (liveWorkerBroken) {
      renderLiveData();
      return false;
    }
    var worker = getLiveWorker();
    if (!worker) {
      renderLiveData();
      return false;
    }
    var id = ++liveJobSeq;
    liveJobs[id] = {
      key: key,
      cacheKey: sig === BASE_MOD_SIG ? key : key + '|' + sig,
      sig: sig,
      token: token
    };
    try {
      worker.postMessage({ id: id, text: text, mods: mods });
    } catch (error) {
      delete liveJobs[id];
      renderLiveData();
      return false;
    }
    return true;
  }

  function handleLiveMessage(event) {
    var msg = event.data || {};
    var job = liveJobs[msg.id];
    if (!job) return;
    delete liveJobs[msg.id];
    if (job.token !== analysisToken) return;

    var compact = msg.ok ? compactLive(msg.result) : null;
    if (!compact) {
      if (job.sig === BASE_MOD_SIG) {
        liveCache[job.cacheKey] = { empty: true };
        saveLiveCache();
        if (job.key === analysisKey) {
          liveBase = liveCache[job.cacheKey];
          renderLiveData();
        }
      }
      return;
    }

    liveCache[job.cacheKey] = compact;
    saveLiveCache();
    if (job.sig === BASE_MOD_SIG) {
      if (job.key === analysisKey) {
        liveBase = compact;
        renderLiveData();
      }
    } else if (job.key === analysisKey && currentMods.sig === job.sig) {
      liveModData = compact;
      liveModSig = job.sig;
      renderLiveData();
    }
  }

  function findSegment(segments, position) {
    if (!segments || !segments.length) return null;
    if (position <= segments[0].from) return segments[0];
    var lo = 0;
    var hi = segments.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      var seg = segments[mid];
      if (position < seg.from) hi = mid - 1;
      else if (position >= seg.to) lo = mid + 1;
      else return seg;
    }
    return segments[Math.max(0, Math.min(segments.length - 1, lo))];
  }

  function setBadge(img, key, src, label) {
    if (lastBadgeSrc[key] !== src) {
      lastBadgeSrc[key] = src;
      if (src) {
        img.src = src;
        img.hidden = false;
      } else {
        img.hidden = true;
        img.removeAttribute('src');
      }
    }
    if (img.alt !== (label || '')) img.alt = label || '';
    if (img.title !== (label || '')) img.title = label || '';
  }

  function renderLiveData() {
    var base = usableLive(liveBase);

    // ---- LN share + LN dan (below DAN / REWORK SR) ----
    var ratioText = base ? 'LN:' + (base.lnRatio * 100).toFixed(2) + '%' : 'LN:--';
    setText(el.lnRatioLabel, 'lnRatio', ratioText);
    var lnLabel = base && base.danLn ? base.danLn : '--';
    setText(el.lnVal, 'lnDan', lnLabel);
    if (cache.lnTitle !== lnLabel) {
      cache.lnTitle = lnLabel;
      el.lnVal.title = lnLabel;
    }

    // ---- live dan badges: current section while playing, whole map otherwise ----
    var playing = stats.live.hasData && stats.live.state === 2;
    var active = base;
    if (
      playing &&
      currentMods.sig !== BASE_MOD_SIG &&
      liveModData &&
      liveModSig === currentMods.sig
    ) {
      active = liveModData;
    }

    var rcSrc = '';
    var lnSrc = '';
    var rcTitle = '';
    var lnTitle = '';
    if (active) {
      var seg = playing ? findSegment(active.segments, Number(stats.rt.live) || 0) : null;
      if (seg) {
        rcSrc = seg.rcBadge || '';
        lnSrc = seg.lnBadge || '';
        rcTitle = seg.rcLabel ? 'Live RC: ' + seg.rcLabel : '';
        lnTitle = seg.lnLabel ? 'Live LN: ' + seg.lnLabel : '';
      } else {
        rcSrc = active.rcBadge || '';
        lnSrc = active.lnBadge || '';
        rcTitle = active.rcLabel ? 'Map RC: ' + active.rcLabel : '';
        lnTitle = active.danLn ? 'Map LN: ' + active.danLn : '';
      }
    }
    setBadge(el.liveRcBadge, 'rc', rcSrc, rcTitle);
    setBadge(el.liveLnBadge, 'ln', lnSrc, lnTitle);
  }

  // For modded plays the live segments must be recalculated with the active
  // rate / OD / conversion so the current-section badges match ManiaLiveDan.
  function ensureLiveForPlay() {
    if (isDemo || !analysisKey || liveWorkerBroken) return;
    if (!stats.live.hasData || stats.live.state !== 2) return;
    var sig = currentMods.sig;
    if (sig === BASE_MOD_SIG) return;
    if (liveModSig === sig && liveModData) return;

    var key = analysisKey;
    var cacheKey = key + '|' + sig;
    if (liveModKey === cacheKey) return;
    liveModKey = cacheKey;

    var cached = liveCache[cacheKey];
    if (cached) {
      liveModData = cached.empty ? null : cached;
      liveModSig = cached.empty ? '' : sig;
      renderLiveData();
      return;
    }

    var token = analysisToken;
    var fetchToken = ++liveModFetchToken;
    var mods = { rate: currentMods.rate, odFlag: currentMods.odFlag, cvtFlag: currentMods.cvtFlag };
    var expected = mapExpect;

    function send() {
      if (token !== analysisToken || fetchToken !== liveModFetchToken) return;
      if (currentMods.sig !== sig) return;
      var text = mapTextKey === key ? mapText : '';
      if (text) {
        postLiveJob(key, text, mods, sig, token);
        return;
      }
      fetchBeatmapText(expected).then(function (fetched) {
        if (token !== analysisToken || fetchToken !== liveModFetchToken) return;
        if (currentMods.sig !== sig) return;
        if (!fetched) {
          if (liveModKey === cacheKey) liveModKey = '';
          return;
        }
        rememberMapText(key, fetched);
        postLiveJob(key, fetched, mods, sig, token);
      });
    }
    setTimeout(send, 60);
  }

  function rememberMapText(key, text) {
    mapTextKey = key;
    mapText = text;
  }

  function matchesBeatmap(text, expected) {
    var title = (expected && expected.title) || '';
    var version = (expected && expected.version) || '';
    if (!title && !version) return true;
    var header = text.split('[HitObjects]')[0];
    var titleMatch = /^Title:(.*)$/m.exec(header);
    var versionMatch = /^Version:(.*)$/m.exec(header);
    var actualTitle = titleMatch ? titleMatch[1].trim().toLowerCase() : '';
    var actualVersion = versionMatch ? versionMatch[1].trim().toLowerCase() : '';
    if (title && actualTitle && actualTitle !== title.toLowerCase()) return false;
    if (version && actualVersion && actualVersion !== version.toLowerCase()) return false;
    return true;
  }

  // tosu exposes the currently selected beatmap's .osu text at /files/beatmap/file.
  function fetchBeatmapText(expected) {
    return fetch('/files/beatmap/file', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) return null;
        return response.text();
      })
      .then(function (text) {
        if (typeof text !== 'string' || text.length < 200 || text.indexOf('[HitObjects]') === -1) return null;
        if (!matchesBeatmap(text, expected)) return null;
        return text;
      })
      .catch(function () {
        return null;
      });
  }

  function postMapJob(key, token, text) {
    if (analysisWorkerBroken) {
      renderAnalysis();
      return;
    }
    var worker = getAnalysisWorker();
    if (!worker) {
      renderAnalysis();
      return;
    }
    var id = ++analysisJobSeq;
    analysisJobs[id] = { key: key, token: token };
    try {
      worker.postMessage({ id: id, text: text });
    } catch (error) {
      delete analysisJobs[id];
      renderAnalysis();
    }
  }

  function applyAnalysis(map) {
    var key = map && map.checksum ? map.checksum : '';
    if (key === analysisKey) return;
    analysisKey = key;
    analysisToken++;
    liveModFetchToken++;
    clearTimeout(analysisTimer);
    analysisCurrent = null;
    liveBase = null;
    liveModData = null;
    liveModSig = '';
    liveModKey = '';

    if (!key) {
      renderAnalysis();
      renderLiveData();
      return;
    }

    if (isDemo) {
      var demo = window.DailyDemo && window.DailyDemo.analysisFor ? window.DailyDemo.analysisFor(key) : null;
      analysisCurrent = demo ? compactAnalysis(demo) : null;
      liveBase = demo ? compactLive(demo) : null;
      renderAnalysis();
      renderLiveData();
      return;
    }

    var cachedMap = analysisCache[key] || null;
    var cachedLive = liveCache[key] || null;
    analysisCurrent = cachedMap;
    liveBase = cachedLive;
    var needMap = !cachedMap && !analysisWorkerBroken;
    var needLive = !cachedLive && !liveWorkerBroken;

    renderAnalysis();
    renderLiveData();
    if (!needMap && !needLive) return;

    var token = analysisToken;
    var expected = { title: map.title, version: map.version };
    mapExpect = expected;
    var attempt = 0;

    function fetchText() {
      if (token !== analysisToken) return;
      fetchBeatmapText(expected).then(function (text) {
        if (token !== analysisToken) return;
        if (!text) {
          attempt++;
          if (attempt < ANALYSIS_FETCH_RETRIES) analysisTimer = setTimeout(fetchText, ANALYSIS_FETCH_RETRY_MS);
          return;
        }
        rememberMapText(key, text);
        if (needMap) postMapJob(key, token, text);
        if (needLive) {
          postLiveJob(key, text, { rate: 1, odFlag: null, cvtFlag: null }, BASE_MOD_SIG, token);
        }
      });
    }

    // Give tosu a beat to refresh /files/beatmap/file after a map change.
    analysisTimer = setTimeout(fetchText, ANALYSIS_FETCH_DELAY_MS);
  }

  // ---------------------------------------------------------------- sparkline

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function smoothPath(points) {
    var line = 'M' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
    for (var i = 1; i < points.length; i++) {
      var prev = points[i - 1];
      var cur = points[i];
      var midX = (prev.x + cur.x) / 2;
      line +=
        ' C' +
        midX.toFixed(1) + ' ' + prev.y.toFixed(1) + ',' +
        midX.toFixed(1) + ' ' + cur.y.toFixed(1) + ',' +
        cur.x.toFixed(1) + ' ' + cur.y.toFixed(1);
    }
    return line;
  }

  function renderSparkline(live, now) {
    if (!settings.sparkline) return;

    var buckets = live.buckets;
    var end = Math.floor(now / SPARK_BUCKET_MS) * SPARK_BUCKET_MS + SPARK_BUCKET_MS;
    var start = end - SPARK_SPAN_MS;
    var baseY = SPARK_H - SPARK_PAD;

    var maxValue = 0;
    var i;
    for (i = 0; i < buckets.length; i++) {
      if (buckets[i].t >= start - SPARK_BUCKET_MS && buckets[i].v > maxValue) {
        maxValue = buckets[i].v;
      }
    }

    var scale = Math.max(4, Math.ceil(maxValue * 1.12));
    var points = [{ x: 0, y: baseY }];
    var lastX = 0;
    var lastY = baseY;

    for (i = 0; i < buckets.length; i++) {
      var bucket = buckets[i];
      if (bucket.t < start - SPARK_BUCKET_MS) continue;
      var x = clamp((bucket.t + SPARK_BUCKET_MS / 2 - start) / SPARK_SPAN_MS, 0, 1) * SPARK_W;
      var y = baseY - (bucket.v / scale) * (SPARK_H - SPARK_PAD * 2);
      points.push({ x: x, y: y });
      lastX = x;
      lastY = y;
    }

    points.push({ x: SPARK_W, y: lastY });

    var line = smoothPath(points);
    var area = line + ' L' + SPARK_W + ' ' + SPARK_H + ' L0 ' + SPARK_H + ' Z';

    if (cache.sparkLine !== line) {
      cache.sparkLine = line;
      el.sparkLine.setAttribute('d', line);
      el.sparkArea.setAttribute('d', area);
    }

    if (live.nps > 0) {
      el.sparkDot.setAttribute('cx', lastX.toFixed(1));
      el.sparkDot.setAttribute('cy', lastY.toFixed(1));
    }
    var dotVisible = live.nps > 0 ? '1' : '0';
    if (cache.sparkDot !== dotVisible) {
      cache.sparkDot = dotVisible;
      el.sparkDot.style.opacity = dotVisible;
    }
  }

  // ---------------------------------------------------------------- render

  function render() {
    var day = stats.day;
    var live = stats.live;
    var now = Date.now();

    // ---- clock (date + time, no year) ----
    setText(el.clockLabel, 'clock', formatClock(now));

    // ---- hits / playtime / avg ----
    var hitsText = formatHits(day.hits);
    setText(el.hits, 'hits', hitsText);
    var compact = hitsText.length > 6;
    if (cache.hitsCompact !== compact) {
      cache.hitsCompact = compact;
      el.hits.classList.toggle('compact', compact);
    }

    setText(el.playtime, 'playtime', formatDuration(day.playMs));
    setText(el.sessionTime, 'sessionTime', formatDuration(day.sessionMs));
    setText(el.avgHits, 'avg', formatAvg(stats.averageHitsPerSecond()));
    setText(el.npsNow, 'npsNow', String(Math.round(live.nps)));
    setText(el.npsPeak, 'npsPeak', String(Math.round(live.peakNps)));
    setText(el.pauses, 'pauses', String(day.pauses));
    setText(el.retries, 'retries', String(day.retries));

    // ---- PP row ----
    setText(el.pp, 'pp', formatPp(live.pp));
    if (cache.ppMode !== live.ppKind) {
      cache.ppMode = live.ppKind;
      el.ppRow.setAttribute('data-mode', live.ppKind);
    }
    var showMaxTag = live.ppKind === 'max';
    if (cache.ppTag !== showMaxTag) {
      cache.ppTag = showMaxTag;
      el.ppTag.classList.toggle('hidden', !showMaxTag);
    }
    var modsText = live.mods.join(' ');
    var showMods = live.mods.length > 0 && live.ppKind !== 'idle';
    if (cache.ppMods !== modsText || cache.ppModsShown !== showMods) {
      cache.ppMods = modsText;
      cache.ppModsShown = showMods;
      el.ppMods.textContent = modsText;
      el.ppMods.classList.toggle('hidden', !showMods);
    }

    // ---- selected beatmap: stats + name ----
    var map = live.map;
    var hasMap = !!(map.title || map.artist || map.checksum);
    setText(el.starVal, 'stars', map.stars > 0 ? map.stars.toFixed(2) : '--');
    setText(el.bpmVal, 'bpm', map.bpm > 0 ? formatBpm(map.bpm) : '--');
    setText(el.odVal, 'od', hasMap ? map.od.toFixed(1) : '--');
    setText(el.hpVal, 'hp', hasMap ? map.hp.toFixed(1) : '--');

    var mapText = formatMapName(map);
    setText(el.mapName, 'mapName', mapText);
    if (cache.mapNameTitle !== mapText) {
      cache.mapNameTitle = mapText;
      el.mapName.title = mapText;
    }
    var mapEmpty = !hasMap;
    if (cache.mapEmpty !== mapEmpty) {
      cache.mapEmpty = mapEmpty;
      el.mapRow.classList.toggle('empty', mapEmpty);
    }

    applyBackground(map);
    applyAnalysis(map);
    renderLiveData();

    // ---- hit offset ----
    var offsetText = formatOffset(live.offsetMs);
    setText(el.offset, 'offset', offsetText);
    var sign = offsetSign(live.offsetMs);
    if (cache.offsetSign !== sign) {
      cache.offsetSign = sign;
      el.tileOffset.setAttribute('data-sign', sign);
    }

    if (lastOffsetText !== null && offsetText !== lastOffsetText && sign !== 'zero') {
      retrigger(el.tileOffset, 'flash');
    }
    lastOffsetText = offsetText;

    if (lastPpSnap !== null && live.pp > 0) {
      if (live.ppKind === 'result' && (lastPpSnap.kind !== 'result' || lastPpSnap.pp !== live.pp)) {
        retrigger(el.ppRow, 'flash');
      } else if (live.ppKind === 'max' && lastPpSnap.kind !== 'max') {
        retrigger(el.ppRow, 'flash');
      }
    }
    lastPpSnap = { kind: live.ppKind, pp: live.pp };

    var status = describeStatus(live);
    var hideNow = settings.hidePlaying && status.kind === 'playing';
    if (cache.hideNow !== hideNow) {
      cache.hideNow = hideNow;
      document.body.classList.toggle('playing-hidden', hideNow);
    }
    if (cache.statusText !== status.text) {
      cache.statusText = status.text;
      el.statusText.textContent = status.text;
    }
    if (cache.statusKind !== status.kind) {
      cache.statusKind = status.kind;
      el.status.setAttribute('data-kind', status.kind);
    }

    renderSparkline(live, now);
  }

  function handleRevisionChanges() {
    var rev = stats.rev;
    var now = performance.now();

    if (rev.hits !== lastRev.hits && now - lastHitsBumpAt > 600) {
      lastHitsBumpAt = now;
      retrigger(el.hits, 'bump');
    }
    if (rev.pauses !== lastRev.pauses) retrigger(el.tilePause, 'flash');
    if (rev.retries !== lastRev.retries) retrigger(el.tileRetry, 'flash');
    if (rev.peak !== lastRev.peak) retrigger(el.npsPeak, 'bump');

    lastRev.hits = rev.hits;
    lastRev.pauses = rev.pauses;
    lastRev.retries = rev.retries;
    lastRev.peak = rev.peak;
  }

  // Mods that change how hard the chart is (clock rate / OD / key conversion).
  // HD and other cosmetic mods collapse to the base signature.
  function parseModInfo(data) {
    var mods = data && data.play && data.play.mods;
    var codes = [];
    function push(value) {
      var code = String(value || '').toUpperCase();
      if (!code || code === 'CL' || code === 'NM') return;
      if (codes.indexOf(code) === -1) codes.push(code);
    }
    if (mods && typeof mods === 'object') {
      if (Array.isArray(mods.array)) {
        for (var i = 0; i < mods.array.length; i++) {
          var item = mods.array[i];
          if (typeof item === 'string') push(item);
          else if (item) {
            push(item.acronym);
            if (!item.acronym) push(item.name);
          }
        }
      }
      if (typeof mods.name === 'string' && mods.name) {
        var parts = mods.name.toUpperCase().match(/[A-Z0-9]{1,2}/g) || [];
        for (var j = 0; j < parts.length; j++) push(parts[j]);
      }
    }
    function has(code) {
      return codes.indexOf(code) !== -1;
    }
    var reported = mods && typeof mods.rate === 'number' && isFinite(mods.rate) && mods.rate > 0.1
      ? mods.rate
      : 0;
    var rate = reported || (has('NC') || has('DT') ? 1.5 : has('HT') || has('DC') ? 0.75 : 1);
    var odFlag = has('HR') ? 'HR' : has('EZ') ? 'EZ' : null;
    var cvtFlag = has('IN') ? 'IN' : has('HO') ? 'HO' : null;
    var sig = rate.toFixed(5) + '|' + (odFlag || '-') + '|' + (cvtFlag || '-');
    if (rate === 1 && !odFlag && !cvtFlag) sig = BASE_MOD_SIG;
    return { rate: rate, odFlag: odFlag, cvtFlag: cvtFlag, sig: sig };
  }

  // The v2 stream and SC requests can arrive in either order. Each play
  // keeps its own classification, even when a second play starts immediately.
  var frameQueue = [];
  var activeRun = null;

  function stopReplayCheck() {
    if (activeRun) {
      clearInterval(activeRun.poll);
      activeRun.closed = true;
      if (!activeRun.busy && activeRun.sawPlay) activeRun.confirm(false);
    }
    activeRun = null;
  }

  function onData(data) {
    var playing = data && data.state && data.state.number === 2;
    if (!isDemo && playing && !activeRun) activeRun = startReplayCheck();
    if (!playing) stopReplayCheck();
    frameQueue.push({ data: data, now: Date.now(), run: activeRun });
    drainFrames();
  }

  function drainFrames() {
    var last;
    while (frameQueue.length) {
      var frame = frameQueue[0];
      if (frame.run && frame.run.watching === null) break;
      frameQueue.shift();
      if (frame.run) stats.setWatchingReplay(frame.run.watching);
      stats.ingest(frame.data, frame.now);
      last = frame.data;
    }
    if (last) updateDisplay(last);
  }

  function updateDisplay(data) {
    currentMods = parseModInfo(data);
    handleRevisionChanges();
    render();
    ensureLiveForPlay();
    scheduleSave();
  }

  // ------------------------------------------------- replay playback detection

  // SC reports playing (2) or watching (8). A closed run may still have
  // an in-flight response. Never apply it to another run.
  function startReplayCheck() {
    var run = { watching: null, busy: false, sawPlay: false, closed: false };
    run.confirm = function (watching) {
      if (run.watching === true) return;
      clearTimeout(timeout);
      run.watching = watching;
      if (watching) clearInterval(run.poll);
      drainFrames();
    };
    var timeout = setTimeout(function () {
      // Preserve ordinary play when SC is unavailable.
      run.confirm(false);
    }, 1000);

    function poll() {
      if (run.busy) return;
      run.busy = true;
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var abortTimer = controller ? setTimeout(function () { controller.abort(); }, 1000) : 0;
      function finish(data) {
        clearTimeout(abortTimer);
        run.busy = false;
        if (!data || (data.status !== 2 && data.status !== 8)) return;
        // SC may still report play on the first poll of a replay.
        if (data.status === 8) run.confirm(true);
        else if (run.sawPlay || run.closed) run.confirm(false);
        else run.sawPlay = true;
      }
      try {
        fetch('/json/sc', { cache: 'no-store', signal: controller ? controller.signal : undefined })
          .then(function (res) { return res.ok ? res.json() : null; })
          .then(finish, function () { finish(null); });
      } catch (error) {
        finish(null);
      }
    }
    run.poll = setInterval(poll, 300);
    poll();
    return run;
  }

  // ---------------------------------------------------------------- boot

  // tosu appends `<script>window.COUNTER_PATH=...</script>` at the very end of
  // the served HTML, i.e. after this file has started executing. Waiting for
  // DOMContentLoaded guarantees the overlay path is known before sockets open.
  function boot() {
    var hasOverlayPath = typeof window.COUNTER_PATH === 'string' && window.COUNTER_PATH.length > 0;
    isDemo = FORCE_DEMO || !hasOverlayPath;
    if (!isDemo) restoreSavedDay();

    applyVisuals();
    render();

    if (isDemo) {
      document.documentElement.classList.add('demo');
      if (window.DailyDemo) window.DailyDemo.start(onData);
      return;
    }

    startDailyReportSync();

    window.TosuSocket.connect('/websocket/v2', {
      onOpen: function (socket) {
        socket.send('applyFilters:' + JSON.stringify(WS_FILTERS));
      },
      onMessage: onData
    });

    window.TosuSocket.connect('/websocket/commands', {
      onOpen: function (socket) {
        socket.send('getSettings:' + encodeURI((window.COUNTER_PATH || '').toString()));
      },
      onMessage: function (data) {
        if (data && data.command === 'getSettings') {
          applySettingsValues(data.message);
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // Watchdog: clears the live NPS when tosu stops sending data (osu! closed)
  // and keeps the clock / sparkline / average ticking while idle.
  setInterval(function () {
    var now = Date.now();
    if (!stats.live.hasData || (stats.lastTickAt && now - stats.lastTickAt > IDLE_AFTER_MS)) {
      // No instance means tosu stops sending v2 packets without disconnecting.
      // Do not stop the first SC check while its v2 frames are still buffered.
      if (!frameQueue.length) stopReplayCheck();
      stats.markIdle(now);
      render();
    }
  }, 250);
})();
