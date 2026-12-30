/*
 * Daily Stats - core state machine.
 *
 * Consumes filtered tosu v2 websocket payloads and converts them into the
 * daily counters shown by the overlay. No DOM / storage access happens here,
 * which keeps the logic testable outside of a browser.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.DailyStats = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var STATE_PLAY = 2;
  var STATE_RESULT = 7;

  // tosu GameState values (packages/common/enums/osu.ts):
  // 0 menu, 1 edit, 2 play, 3 exit, 4 selectEdit, 5 selectPlay, 6 selectDrawings,
  // 7 resultScreen, 8 update, 9 busy, 10 unknown, 11+ lobby / multiplayer / ...
  var STATE_UPDATE = 8;
  var STATE_BUSY = 9;
  var STATE_UNKNOWN = 10;
  // Song select variants: 4 selectEdit, 5 selectPlay, 6 selectDrawings.
  var SELECT_STATES = [4, 5, 6];

  var PAUSE_ASSERT_MS = 500;   // song time must stay frozen this long to count as a pause
  var INTRO_GUARD_MS = 800;    // ignore stalls / clock jumps right at map start
  var RETRY_LIVE_DROP = 300;   // song time jumping backwards by this much means a retry
  // Result screen -> play on the same map can be the Retry button or "Watch
  // Replay"; the replay is only reported by tosu's SC status a moment later, so
  // a retry from the result screen is confirmed after this grace period.
  var RETRY_CONFIRM_MS = 800;
  var NPS_WINDOW_MS = 1000;
  var SPARK_BUCKET_MS = 500;
  var SPARK_SPAN_MS = 30000;
  var MAX_TICK_DT = 1000;      // clamp wall-clock gaps so a frozen tab can not add minutes
  // Old saves counted the MAX during autoplay / replay playback, which could
  // leave a polluted value for the rest of the day. Saves written before this
  // marker existed get their stored MAX cleared once; the marker is then
  // stored with the snapshot so later saves keep the real MAX again.
  var PEAK_RESET_VERSION = 1;

  function pad2(value) {
    return value < 10 ? '0' + value : '' + value;
  }

  function dayKey(timestamp) {
    var date = new Date(timestamp);
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function shortDate(key) {
    var parts = String(key || '').split('-');
    return parts.length === 3 ? parts[1] + '.' + parts[2] : '';
  }

  function emptyDay(key) {
    return {
      date: key,
      hits: 0,
      playMs: 0,
      longestMs: 0,  // longest uninterrupted active playing stretch of the day
      sessionMs: 0,
      maxNps: 0,
      pauses: 0,
      pausedMs: 0,   // total time spent paused inside plays
      retries: 0,
      plays: 0,      // play runs started (a retry starts a new run)
      finished: 0,   // result screens of real (not watched) runs
      ppSum: 0,      // sum of result pp of finished runs (for the daily average)
      ppCount: 0,
      bestPp: 0,
      firstPlayAt: 0, // wall-clock stamps of the first / latest real play tick
      lastPlayAt: 0
    };
  }

  // Total judged objects of the current play.
  // Standard: 300/100/50/miss. Mania: 300/geki/katu/100/50/miss. Catch/Taiko follow the same idea.
  function sumJudgements(hits) {
    if (!hits) return 0;
    return (
      (hits['300'] || 0) +
      (hits['100'] || 0) +
      (hits['50'] || 0) +
      (hits.geki || 0) +
      (hits.katu || 0) +
      (hits['0'] || 0)
    );
  }

  function toNumber(value) {
    var number = Number(value);
    return isFinite(number) && number > 0 ? number : 0;
  }

  // First argument that is a real finite number (0 is allowed, unlike toNumber).
  function firstFiniteNumber() {
    for (var i = 0; i < arguments.length; i++) {
      var raw = arguments[i];
      if (raw === null || raw === undefined || raw === '') continue;
      var number = Number(raw);
      if (isFinite(number)) return number;
    }
    return 0;
  }

  function cleanText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function emptyMap() {
    return {
      checksum: '',
      artist: '',
      title: '',
      version: '',
      stars: 0,
      bpm: 0,
      od: 0,
      hp: 0
    };
  }

  // Active mod acronyms from play.mods (stable: [{acronym}], lazer: same shape).
  // CL (classic) is added internally by tosu's pp calculator, never a real mod here.
  function parseMods(mods) {
    if (!mods || typeof mods !== 'object') return [];

    var list = [];
    var push = function (value) {
      var acronym = String(value || '').toUpperCase();
      if (!acronym || acronym === 'CL' || acronym === 'NM') return;
      if (list.indexOf(acronym) === -1) list.push(acronym);
    };

    if (Array.isArray(mods.array)) {
      for (var i = 0; i < mods.array.length; i++) {
        var item = mods.array[i];
        push(typeof item === 'string' ? item : item && item.acronym);
      }
    }

    if (!list.length && typeof mods.name === 'string' && mods.name) {
      var parts = mods.name.toUpperCase().match(/[A-Z0-9]{1,2}/g) || [];
      for (var j = 0; j < parts.length; j++) push(parts[j]);
    }

    return list;
  }

  // Mean hit error of a play in ms: negative = early, positive = late.
  // Returns null when there is nothing usable (no hits / unsupported client).
  function averageHitError(list) {
    if (!Array.isArray(list) || !list.length) return null;

    var sum = 0;
    var count = 0;
    for (var i = 0; i < list.length; i++) {
      var value = Number(list[i]);
      if (!isFinite(value) || value < -1000 || value > 1000) continue;
      sum += value;
      count++;
    }
    return count ? sum / count : null;
  }

  function DailyStats(options) {
    options = options || {};

    this.day = emptyDay(dayKey(Date.now()));

    // Public, read-only-ish view of the live situation for the renderer.
    this.live = {
      hasData: false,
      state: -1,
      paused: false,
      nps: 0,
      // Shown MAX: today's max NPS, or 0 while autoplay / replay playback is
      // running (watched play must not move the MAX at all).
      peakNps: 0,
      buckets: [], // sparkline samples: { t: bucketStartMs, v: maxNpsInBucket }
      pp: 0,       // live pp while playing / 100% ss pp in song select / final pp on results
      ppKind: 'idle', // 'idle' | 'live' | 'max' | 'result'
      mods: [],    // active mod acronyms (already applied by tosu to pp)
      offsetMs: 0, // mean hit error of the last finished map (ms, - early / + late)
      map: emptyMap() // currently selected beatmap (name, stars, bpm, od, hp)
    };

    // Revision counters, increased whenever a displayed number changes.
    this.rev = {
      hits: 0,
      playMs: 0,
      pauses: 0,
      retries: 0,
      peak: 0
    };

    this.lastTickAt = 0;

    // Runtime state of the current play, never persisted.
    this.rt = {
      inPlay: false,
      hitsBaseline: null,
      live: null,
      liveChangedAt: 0,
      playStartLive: 0,
      streakMs: 0,   // current uninterrupted play stretch (reset on pause / retry / leaving play)
      paused: false,
      npsEvents: [],
      lastLivePp: 0,
      pendingRetry: null,
      // True while osu! is only watching: a replay playback (reported by tosu's
      // StreamCompanion status via setWatchingReplay) or an assisted run (AT or AP).
      watchingReplay: false,
      assisted: false,
      retryPending: null,
      // True from the end of the player's own run until another screen follows.
      // Results of watched plays or old scores opened from song select are not.
      ownResult: false,
      // Result screen payloads repeat every tick; count each result once per run.
      resultCounted: false,
      awaitingResultPp: false,
      // Whether the current run already counts in day.plays (see play start).
      playCredited: false,
      playCreditPending: false
    };

    if (typeof options.savedDay === 'object' && options.savedDay) {
      this.restore(options.savedDay, Date.now());
    }
  }

  DailyStats.prototype.restore = function (saved, now) {
    if (!saved || saved.date !== dayKey(now)) return false;

    this.day = {
      date: saved.date,
      hits: toNumber(saved.hits),
      playMs: toNumber(saved.playMs),
      longestMs: toNumber(saved.longestMs),
      sessionMs: toNumber(saved.sessionMs),
      maxNps: saved.peakVersion === PEAK_RESET_VERSION ? toNumber(saved.maxNps) : 0,
      pauses: toNumber(saved.pauses),
      pausedMs: toNumber(saved.pausedMs),
      retries: toNumber(saved.retries),
      plays: toNumber(saved.plays),
      finished: toNumber(saved.finished),
      ppSum: toNumber(saved.ppSum),
      ppCount: toNumber(saved.ppCount),
      bestPp: toNumber(saved.bestPp),
      firstPlayAt: toNumber(saved.firstPlayAt),
      lastPlayAt: toNumber(saved.lastPlayAt)
    };

    this.live.peakNps = this.day.maxNps;
    this.rev.hits++;
    this.rev.playMs++;
    this.rev.pauses++;
    this.rev.retries++;
    this.rev.peak++;

    return true;
  };

  DailyStats.prototype.snapshot = function () {
    return {
      date: this.day.date,
      hits: this.day.hits,
      playMs: Math.round(this.day.playMs),
      longestMs: Math.round(this.day.longestMs),
      sessionMs: Math.round(this.day.sessionMs),
      maxNps: this.day.maxNps,
      peakVersion: PEAK_RESET_VERSION,
      pauses: this.day.pauses,
      pausedMs: Math.round(this.day.pausedMs),
      retries: this.day.retries,
      plays: this.day.plays,
      finished: this.day.finished,
      ppSum: Math.round(this.day.ppSum * 100) / 100,
      ppCount: this.day.ppCount,
      bestPp: Math.round(this.day.bestPp * 100) / 100,
      firstPlayAt: this.day.firstPlayAt,
      lastPlayAt: this.day.lastPlayAt
    };
  };

  // Clears today's counters (used by the external "clear stats" script) while
  // keeping the state machine in sync with the ongoing play, if any.
  DailyStats.prototype.resetDay = function (now) {
    now = now || Date.now();
    this.day = emptyDay(dayKey(now));
    var rt = this.rt;
    rt.hitsBaseline = null;
    rt.paused = false;
    rt.streakMs = 0;
    rt.npsEvents = [];
    rt.pendingRetry = null;
    rt.retryPending = null;
    rt.awaitingResultPp = false;
    // resultCounted stays: a result still on screen must not be counted again.
    rt.playCredited = false;
    rt.playCreditPending = false;
    this.live.peakNps = 0;
    this.live.nps = 0;
    this.live.paused = false;
    this.live.offsetMs = 0;
    this.live.buckets = [];
    this.lastTickAt = 0;
    this.rev.hits++;
    this.rev.playMs++;
    this.rev.pauses++;
    this.rev.retries++;
    this.rev.peak++;
    return this.day;
  };

  DailyStats.prototype.dateLabel = function () {
    return shortDate(this.day.date);
  };

  // Average hits per second over today's counted play time.
  DailyStats.prototype.averageHitsPerSecond = function () {
    var seconds = this.day.playMs / 1000;
    return seconds > 0 ? this.day.hits / seconds : 0;
  };

  DailyStats.prototype._pushBucket = function (now, value) {
    var buckets = this.live.buckets;
    var bucketTime = Math.floor(now / SPARK_BUCKET_MS) * SPARK_BUCKET_MS;
    var last = buckets[buckets.length - 1];

    if (last && last.t === bucketTime) {
      if (value > last.v) last.v = value;
    } else {
      if (last && bucketTime - last.t > SPARK_BUCKET_MS) {
        // Fill skipped buckets with zeros (websocket hiccup, menu time, ...)
        var missing = Math.min(
          Math.floor((bucketTime - last.t) / SPARK_BUCKET_MS) - 1,
          Math.floor(SPARK_SPAN_MS / SPARK_BUCKET_MS)
        );
        for (var i = 1; i <= missing; i++) {
          buckets.push({ t: last.t + i * SPARK_BUCKET_MS, v: 0 });
        }
      }
      buckets.push({ t: bucketTime, v: value });
    }

    var oldest = now - SPARK_SPAN_MS;
    while (buckets.length && buckets[0].t < oldest) buckets.shift();
  };

  DailyStats.prototype._confirmRetry = function () {
    var rt = this.rt;
    if (!rt.retryPending) return;
    if (rt.retryPending.own) {
      this.day.retries++;
      this.rev.retries++;
    }
    if (rt.playCreditPending) {
      this.day.plays++;
      rt.playCredited = true;
    }
    rt.playCreditPending = false;
    rt.retryPending = null;
  };

  DailyStats.prototype._resetPlayRun = function (live, now) {
    var rt = this.rt;
    rt.hitsBaseline = null;
    rt.live = live;
    rt.liveChangedAt = now;
    rt.playStartLive = live;
    rt.streakMs = 0;
    rt.paused = false;
    rt.npsEvents = [];
    rt.lastLivePp = 0;
    rt.playCredited = false;
    rt.playCreditPending = false;
    rt.resultCounted = false;
    rt.awaitingResultPp = false;
    // A new run starts with no offset yet; the value is filled in once a map is finished.
    this.live.offsetMs = 0;
  };

  // Replay playback has no flag in tosu's v2 payload; the app derives it from
  // the StreamCompanion status (2 = playing, 8 = watching a replay) and feeds
  // it here. Assistance is also detected from AT and AP on each payload.
  DailyStats.prototype.setWatchingReplay = function (flag) {
    this.rt.watchingReplay = Boolean(flag);
  };

  // Called when nothing arrived for a while (osu! closed, tosu restarted, ...).
  DailyStats.prototype.markIdle = function (now) {
    // assisted / ownResult / resultCounted stay: the stream may resume on the
    // result screen of the same run.
    this.rt.watchingReplay = false;
    this.rt.retryPending = null;
    this.rt.playCredited = false;
    this.rt.playCreditPending = false;
    if (!this.live.hasData) {
      // Still append zero buckets so the sparkline keeps scrolling.
      this._pushBucket(now, 0);
      return;
    }

    var rt = this.rt;
    this.live.hasData = false;
    this.live.state = -1;
    this.live.nps = 0;
    this.live.peakNps = this.day.maxNps;
    this.live.pp = 0;
    this.live.ppKind = 'idle';
    this.live.mods = [];
    this.live.map = emptyMap();
    rt.npsEvents = [];
    rt.paused = false;
    rt.streakMs = 0;
    // Prevents a fake pause when payloads start flowing again.
    rt.liveChangedAt = now;
    this.lastTickAt = 0;
    this._pushBucket(now, 0);
  };

  DailyStats.prototype.ingest = function (data, now) {
    if (!data || typeof data !== 'object' || !data.state) return;

    var rt = this.rt;
    var day = this.day;

    var state = typeof data.state.number === 'number' ? data.state.number : -1;
    var beatmap = data.beatmap || {};
    var time = beatmap.time || {};
    var live = typeof time.live === 'number' ? time.live : 0;
    var checksum = beatmap.checksum || '';
    var play = data.play || {};
    var totalHits = sumJudgements(play.hits);
    this.live.mods = parseMods(play.mods);
    var autoplayOnScreen = this.live.mods.indexOf('AT') !== -1 || this.live.mods.indexOf('AP') !== -1;

    // Selected beatmap info + difficulty settings. tosu already applies the
    // active mods / clock rate to total stars, common bpm and converted od/hp.
    var mapStats = beatmap.stats || {};
    var starStats = mapStats.stars || {};
    var bpmStats = mapStats.bpm || {};
    var odStats = mapStats.od || {};
    var hpStats = mapStats.hp || {};
    this.live.map = {
      checksum: checksum,
      artist: cleanText(beatmap.artist) || cleanText(beatmap.artistUnicode),
      title: cleanText(beatmap.title) || cleanText(beatmap.titleUnicode),
      version: cleanText(beatmap.version),
      stars: firstFiniteNumber(starStats.total, starStats.live),
      bpm: firstFiniteNumber(bpmStats.common, bpmStats.realtime, bpmStats.max),
      od: firstFiniteNumber(odStats.converted, odStats.original),
      hp: firstFiniteNumber(hpStats.converted, hpStats.original)
    };

    // ---- midnight rollover ----
    var rolled = false;
    var key = dayKey(now);
    if (key !== day.date) {
      this.day = day = emptyDay(key);
      rolled = true;
      rt.awaitingResultPp = false;
      this.live.buckets = [];
      this.live.nps = 0;
      rt.npsEvents = [];
      rt.streakMs = 0;
      this.rev.hits++;
      this.rev.playMs++;
      this.rev.pauses++;
      this.rev.retries++;
      this.rev.peak++;
    }

    var dt = this.lastTickAt ? Math.max(0, Math.min(now - this.lastTickAt, MAX_TICK_DT)) : 0;
    this.lastTickAt = now;

    this.live.hasData = true;
    this.live.state = state;

    var nps = 0;
    var playingState = state === STATE_PLAY;
    var pp = 0;
    var ppKind = 'idle';

    // ---- "time osu! was running today": every payload with data flowing ----
    if (!rolled) day.sessionMs += dt;

    if (playingState) {
      // Assisted mods (AT or AP) and replay playback are watched, not played: NPS and
      // the sparkline still animate while the play runs, but hits, play time,
      // pauses, retries and offset are not credited to the player, and the MAX
      // stays at 0 for the whole playback (back to the daily MAX afterwards).
      var autoplay = autoplayOnScreen;
      var assisted = autoplay || rt.watchingReplay;
      rt.assisted = assisted;

      if (!assisted) {
        if (!day.firstPlayAt) day.firstPlayAt = now;
        day.lastPlayAt = now;
      }

      if (!rt.inPlay) {
        // Direct result screen -> play on the same beatmap: either the Retry
        // button or "Watch Replay". Hold the retry back until the replay flag
        // had a chance to arrive; it is committed below if this stays a play.
        rt.retryPending = null;
        var fromResult = !assisted && rt.pendingRetry && rt.pendingRetry.checksum === checksum;
        if (fromResult) {
          rt.retryPending = { checksum: checksum, at: now, own: rt.pendingRetry.own };
        }
        rt.pendingRetry = null;
        rt.inPlay = true;
        this._resetPlayRun(live, now);
        if (!assisted) {
          if (fromResult) {
            // Might be "Watch Replay": the play is only credited once the
            // grace period passed without the replay flag showing up.
            rt.playCreditPending = true;
          } else {
            day.plays++;
            rt.playCredited = true;
          }
        }
      } else if (!assisted && rt.live !== null && live < rt.live - RETRY_LIVE_DROP) {
        // Song time rewound while staying in play. Only a run that already moved
        // past its lead-in can be a retry: entering a map from song select first
        // reports the stale clock of the previous map (or 0) and then jumps back
        // to the new map's negative lead-in, which must not count as a retry.
        var progressed = rt.live > rt.playStartLive + INTRO_GUARD_MS;
        var credited = rt.playCredited;
        var creditPending = rt.playCreditPending;
        this._resetPlayRun(live, now);
        if (progressed) {
          day.retries++;
          this.rev.retries++;
          rt.retryPending = null;
          // A restart inside play is a fresh run too (played, not watched).
          day.plays++;
          rt.playCredited = true;
        } else {
          // Still the same run: only the clock was re-based.
          rt.playCredited = credited;
          rt.playCreditPending = creditPending;
        }
      }

      // Pending retry from the result screen: dropped as soon as the run turns
      // out to be a replay / autoplay, counted once the grace period passed.
      if (rt.retryPending) {
        if (assisted) {
          rt.retryPending = null;
          rt.playCreditPending = false;
        } else if (now - rt.retryPending.at >= RETRY_CONFIRM_MS) {
          this._confirmRetry();
        }
      }

      if (live !== rt.live) {
        rt.live = live;
        rt.liveChangedAt = now;
      }

      // ---- pause detection (song time stops advancing) ----
      var beyondIntro = live > rt.playStartLive + INTRO_GUARD_MS;
      var pausedNow = beyondIntro && now - rt.liveChangedAt >= PAUSE_ASSERT_MS;
      if (pausedNow && !rt.paused && !assisted) {
        day.pauses++;
        this.rev.pauses++;
      }
      if (pausedNow || assisted) rt.streakMs = 0;
      rt.paused = pausedNow;
      this.live.paused = pausedNow;

      // ---- total hits ----
      var deltaHits = 0;
      if (rt.hitsBaseline === null || rolled) {
        // First payload of a play is only used as baseline, so stale hits from the
        // previous play (or the part of the day before midnight) are never counted.
        rt.hitsBaseline = totalHits;
      } else {
        deltaHits = totalHits - rt.hitsBaseline;
        rt.hitsBaseline = totalHits;
        if (deltaHits < 0) deltaHits = 0; // statistics reset without a time jump
      }

      if (deltaHits > 0 && !assisted) {
        day.hits += deltaHits;
        this.rev.hits++;
      }

      // ---- realtime NPS (hits landed in the last second) ----
      if (deltaHits > 0 && !rt.paused) {
        rt.npsEvents.push({ t: now, n: deltaHits });
      }
      var cutoff = now - NPS_WINDOW_MS;
      var kept = [];
      var sum = 0;
      for (var i = 0; i < rt.npsEvents.length; i++) {
        var item = rt.npsEvents[i];
        if (item.t > cutoff) {
          kept.push(item);
          sum += item.n;
        }
      }
      rt.npsEvents = kept;
      nps = rt.paused ? 0 : sum;

      // Watched play (autoplay / replay) never touches the daily MAX.
      if (!assisted && nps > day.maxNps) {
        day.maxNps = nps;
        this.rev.peak++;
      }

      // ---- active play time (playing and not paused) ----
      if (!assisted && !rt.paused && dt > 0 && !rolled) {
        day.playMs += dt;
        rt.streakMs += dt;
        if (rt.streakMs > day.longestMs) day.longestMs = rt.streakMs;
        this.rev.playMs++;
      }

      // ---- time spent on the pause menu inside plays ----
      if (!assisted && rt.paused && dt > 0 && !rolled) {
        day.pausedMs += dt;
      }

      // ---- realtime pp (tosu already applies the active mods / rate) ----
      var currentPp = toNumber(play.pp && play.pp.current);
      if (currentPp > 0) {
        rt.lastLivePp = currentPp;
        pp = currentPp;
        ppKind = 'live';
      }
    } else {
      if (rt.inPlay) {
        rt.ownResult = !(rt.assisted || rt.watchingReplay || autoplayOnScreen);
        rt.inPlay = false;
        rt.hitsBaseline = null;
        rt.paused = false;
        rt.npsEvents = [];
        rt.live = null;
        rt.streakMs = 0;
        rt.playCredited = false;
      }
      rt.assisted = false;
      rt.watchingReplay = false;
      // Busy / update / unknown can sit between a run and its result screen.
      if (state !== STATE_RESULT && state !== STATE_BUSY && state !== STATE_UPDATE && state !== STATE_UNKNOWN) {
        rt.ownResult = false;
      }

      // A short retry can reach its own result before the grace period ends.
      if (!rt.ownResult) {
        rt.retryPending = null;
        rt.playCreditPending = false;
      } else if (state === STATE_RESULT) {
        this._confirmRetry();
      }

      this.live.paused = false;

      if (state === STATE_RESULT) {
        // Final pp of the finished play (fallback: last live pp seen in gameplay).
        var resultPp = toNumber(data.resultsScreen && data.resultsScreen.pp && data.resultsScreen.pp.current);
        var displayedPp = resultPp || toNumber(play.pp && play.pp.current) || toNumber(rt.lastLivePp);
        if (displayedPp > 0) {
          pp = displayedPp;
          ppKind = 'result';
        }

        // Result payloads repeat every tick: only count a result once, and
        // never for watched play (replay / autoplay) or a score being viewed.
        if (rt.ownResult && !rt.resultCounted) {
          rt.resultCounted = true;
          day.finished++;
          rt.awaitingResultPp = true;
        }
        // The result calculator can finish after the first result packet.
        // A live estimate is useful for display but must not lock in the daily PP.
        if (rt.ownResult && rt.awaitingResultPp && resultPp > 0) {
          rt.awaitingResultPp = false;
          day.ppSum += resultPp;
          day.ppCount++;
          if (resultPp > day.bestPp) day.bestPp = resultPp;
        }

        // Overall offset of the finished map: mean hit error, negative = early, positive = late.
        // Replay playback / autoplay runs do not overwrite the player's own offset.
        var avg = averageHitError(play.hitErrorArray);
        if (avg !== null && rt.ownResult) this.live.offsetMs = avg;

        // Stay armed while on the result screen; consumed when play starts.
        // Only the player's own result can be retried; other results still get
        // the grace period because "Watch Replay" can start from them too.
        rt.pendingRetry = { checksum: checksum, at: now, own: rt.ownResult };
      } else if (SELECT_STATES.indexOf(state) !== -1) {
        // 100% (SS) pp of the selected beatmap, mods included by tosu's calculator.
        var accTable = data.performance && data.performance.accuracy;
        var maxPp = toNumber(accTable && accTable['100']);
        if (maxPp > 0) {
          pp = maxPp;
          ppKind = 'max';
        }
        rt.pendingRetry = null;
      } else if (state !== STATE_BUSY && state !== STATE_UPDATE && state !== STATE_UNKNOWN) {
        // Any real screen in between (menu, song select, lobby, ...) means the next
        // play was started by hand, not by the Retry button.
        rt.pendingRetry = null;
      }
    }

    this.live.nps = nps;
    this.live.peakNps = playingState && rt.assisted ? 0 : day.maxNps;
    this.live.pp = pp;
    this.live.ppKind = ppKind;
    if (state === STATE_PLAY || state === STATE_RESULT) {
      this._pushBucket(now, nps);
    }
  };

  return DailyStats;
});
