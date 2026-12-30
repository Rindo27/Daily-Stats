/*
 * Live dan data for osu!mania (whole map + per-section segments).
 *
 * The algorithms, segmenter, dan label formatting and badge tables under
 * js/mld/lib, js/mld/app and assets/dan are copied from ManiaLiveDan by
 * MiraiFx (MIT). This file is the DOM-free glue that runs inside the overlay's
 * analysis worker and returns plain JSON:
 *
 *   {
 *     ok: true,
 *     keys, rcStar, lnStar, lnRatio, lnLabel, lnBadge, rcLabel, rcBadge,
 *     segments: [{ from, to, rcLabel, lnLabel, rcBadge, lnBadge }],
 *     start, end
 *   }
 */
import { calculate } from "./lib/rework/sunnyAlgorithm.js";
import { calculateLN } from "./lib/rework/sunnyWindowAlgorithm.js";
import { OsuFileParser } from "./lib/parser/osuFileParser.js";
import { parseRc, parseLn, formatRc, formatLn, lnMinStar } from "./app/dan.js";
import { getMode } from "./app/modes/index.js";
import { computeSegments } from "./app/segment.js";
import { APP } from "./app/config.js";

// Same rule as the Rework dan estimators: anything with less than 15% long
// notes counts as pure rice (ManiaMapAnalyser reworkEstimatorUtils.estDiff,
// mixedEstimator.composeDifficultyFromRcLn / modeTagFromLnRatio; ManiaLiveDan
// uses the same threshold). Its dan is RC only, so neither the LN dan label
// nor the LN badge is shown - for the whole map and for every section.
const LN_MIN_RATIO = 0.15;

function hasLnShare(ratio) {
  if (!Number.isFinite(ratio)) return true;
  return ratio >= LN_MIN_RATIO;
}

function safeParse(text) {
  try {
    const parser = new OsuFileParser(text);
    parser.process();
    return parser;
  } catch (error) {
    return null;
  }
}

function noteRange(parser) {
  const data = parser.getParsedData();
  const starts = data.noteStarts || [];
  const ends = data.noteEnds || [];
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < starts.length; i += 1) {
    const start = Number(starts[i]);
    if (Number.isFinite(start)) {
      if (start < first) first = start;
      if (start > last) last = start;
    }
    const end = Number(ends[i]);
    if (Number.isFinite(end) && end >= 0 && end > last) last = end;
  }
  return {
    first: Number.isFinite(first) ? first : null,
    last: Number.isFinite(last) ? last : null
  };
}

function normalizeMods(mods) {
  const value = mods || {};
  const rate = Number(value.rate);
  return {
    rate: Number.isFinite(rate) && rate > 0.1 ? rate : 1,
    odFlag: value.odFlag === "HR" || value.odFlag === "EZ" ? value.odFlag : null,
    cvtFlag: value.cvtFlag === "IN" || value.cvtFlag === "HO" ? value.cvtFlag : null
  };
}

/** Label -> badge image path (relative to the plugin root), "" when unavailable. */
export function badgeForLabel(kind, label, keys) {
  if (!label) return "";
  const mode = getMode(keys);
  if (!mode) return "";
  const parsed = kind === "ln" ? parseLn(label, keys) : parseRc(label, keys);
  if (!parsed) return "";
  return mode.badge(kind, parsed.tierKey, parsed.suffix) || "";
}

function badgeFor(parsed, kind, keys) {
  if (!parsed) return "";
  const mode = getMode(keys);
  if (!mode) return "";
  return mode.badge(kind, parsed.tierKey, parsed.suffix) || "";
}

/**
 * Whole-map dan + LN share + segmented (current section) dan for one beatmap.
 * Returns { ok:false, error } when the chart is not a supported mania map.
 */
export function analyzeManiaLive(rawText, mods) {
  const text = typeof rawText === "string" ? rawText : "";
  if (!text || text.indexOf("[HitObjects]") === -1) {
    return { ok: false, error: "Not a beatmap file" };
  }

  const parser = safeParse(text);
  if (!parser) return { ok: false, error: "parse-failed" };

  const m = normalizeMods(mods);
  let rc;
  try {
    rc = calculate(text, m.rate, m.odFlag, m.cvtFlag, { withMeta: true, withGraph: true }, parser);
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error || "estimator failed") };
  }
  if (rc === -1 || rc === -2 || !rc) {
    return { ok: false, error: rc === -2 ? "not-mania" : "parse-failed" };
  }

  let ln = null;
  try {
    ln = calculateLN(text, m.rate, m.odFlag, m.cvtFlag, {}, parser);
  } catch (error) {
    ln = null;
  }

  const keys = Number(rc.columnCount) || 0;
  const rcStar = Number(rc.star);
  const rcTotal = Number(rc.totalNotes) || 0;
  const rcFactor = rcTotal > 0 ? rcTotal / (rcTotal + 60) : 1;

  let lnStar = 0;
  let lnTotal = 0;
  if (ln && typeof ln === "object" && Number.isFinite(ln.star)) {
    lnStar = Number(ln.star);
    lnTotal = Number(ln.totalNotes) || 0;
  }
  const lnFactor = lnTotal > 0 ? lnTotal / (lnTotal + 60) : rcFactor;
  const lnRatio = Number(rc.lnRatio) || 0;
  const riceOnly = !hasLnShare(lnRatio);
  const lnMin = lnMinStar(keys, APP.showLnMinStar);
  const lnVisible = lnStar >= lnMin && !riceOnly;
  const lnLabelRaw = lnVisible ? formatLn(lnStar, keys, APP.extendedRange) : "";
  const lnLabel = lnLabelRaw.startsWith("<") ? "" : lnLabelRaw;

  const range = noteRange(parser);
  const start = range.first;
  const end = range.last;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { ok: false, error: "empty-chart" };
  }

  const count = Math.max(1, Math.floor((end - start) / APP.stepMs) + 1);
  const rcLabel = formatRc(rcStar, keys, APP.extendedRange);
  const analysis = {
    error: null,
    text,
    mods: m,
    keys,
    rcStar,
    lnStar,
    lnRatio,
    rcTotal,
    lnTotal,
    rcFactor,
    lnFactor,
    lnMinStar: lnMin,
    rcLabel,
    lnLabel,
    hasLnDan: Boolean(lnLabel),
    start,
    end,
    stepMs: APP.stepMs,
    windowMs: APP.windowMs,
    futureMs: Number(APP.futureMs) || 0,
    count,
    sections: new Array(count).fill(null),
    graph: rc.graph || null,
    segments: null
  };

  try {
    analysis.segments = computeSegments(analysis);
  } catch (error) {
    analysis.segments = null;
  }

  const segments = [];
  if (Array.isArray(analysis.segments)) {
    for (let i = 0; i < analysis.segments.length; i += 1) {
      const seg = analysis.segments[i];
      if (!seg) continue;
      const segRc = seg.rcLabel ? String(seg.rcLabel) : "";
      const segLnAllowed = !riceOnly && hasLnShare(Number(seg.lnRatio));
      const segLn = segLnAllowed && seg.lnLabel ? String(seg.lnLabel) : "";
      segments.push({
        from: Math.round(Number(seg.from) || 0),
        to: Math.round(Number(seg.to) || 0),
        rcLabel: segRc,
        lnLabel: segLn,
        rcBadge: badgeForLabel("rc", segRc, keys),
        lnBadge: badgeForLabel("ln", segLn, keys)
      });
    }
  }

  return {
    ok: true,
    keys,
    rcStar: Number.isFinite(rcStar) ? rcStar : 0,
    lnStar: Number.isFinite(lnStar) ? lnStar : 0,
    lnRatio,
    rcLabel,
    rcBadge: badgeForLabel("rc", rcLabel, keys),
    danLn: lnLabel,
    lnBadge: badgeForLabel("ln", lnLabel, keys),
    start: Math.round(start),
    end: Math.round(end),
    segments
  };
}
