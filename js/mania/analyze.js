/*
 * Map analysis for osu!mania beatmaps:
 *   - Dan / difficulty label + Rework SR  (from ManiaMapAnalyser's Rework estimators)
 *   - Main pattern (the pattern cluster covering the largest share of the map)
 *
 * The estimator and pattern modules under this folder are copied from
 * ManiaMapAnalyser by Leo_Black (MIT) so the numbers match that overlay.
 * Everything here is DOM-free and runs inside a Web Worker.
 */
import { runMixedEstimatorFromText } from "./estimator/mixedEstimator.js";
import { analyzePatternFromText } from "./patterns/service.js";

const MIXED_KEYS = [4, 6, 7];

function textOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

// "Reform 5 mid || LN 3 low" -> { rc: "Reform 5 mid", ln: "LN 3 low" }
function splitDan(text) {
  const parts = String(text || "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean);
  return { rc: parts[0] || "", ln: parts[1] || "" };
}

function cleanDan(label) {
  const text = textOf(label).replace(/\s+/g, " ");
  return /unknown/i.test(text) ? "" : text;
}

// Pick the cluster that covers the most time (Amount = merged milliseconds of
// chart covered by that pattern) and name it the way ManiaMapAnalyser does:
// the dominant specific subtype when it clearly leads, otherwise the core
// pattern itself ("Stream", "Jacks", "Chordstream", ...).
function pickMainPattern(report) {
  const clusters = Array.isArray(report && report.Clusters) ? report.Clusters : [];
  let top = null;
  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i];
    if (!cluster || !Number.isFinite(Number(cluster.Amount))) continue;
    if (!top || Number(cluster.Amount) > Number(top.Amount)) top = cluster;
  }
  if (top) {
    const specific = Array.isArray(top.SpecificTypes) ? top.SpecificTypes[0] : null;
    const subtype = specific && specific[0] ? String(specific[0]).trim() : "";
    const ratio = specific && Number.isFinite(Number(specific[1])) ? Number(specific[1]) : 0;
    const name = subtype && ratio >= 0.5 ? subtype : textOf(top.Pattern) || subtype;
    if (name) return { name, amount: Number(top.Amount), pattern: textOf(top.Pattern), subtype, ratio };
  }
  const category = textOf(report && report.Category);
  return category ? { name: category, amount: 0, pattern: category, subtype: "", ratio: 0 } : null;
}

/**
 * Analyze .osu beatmap text.
 * Returns plain JSON-safe data (worker postMessage friendly):
 * {
 *   ok: true,
 *   keys: 4|6|7|...,
 *   star: number,           // Rework SR (Mixed algorithm, same as ManiaMapAnalyser)
 *   algorithm: string,      // which sub estimator produced the label
 *   dan: string,            // RC difficulty label, e.g. "Reform 7 mid" / "Alpha Low"
 *   danLn: string,          // LN label when the map has LN difficulty (may be "")
 *   lnRatio: number,
 *   pattern: { name, pattern, subtype, ratio, amount } | null
 * }
 * or { ok: false, error }.
 */
export function analyzeMap(rawText) {
  const text = typeof rawText === "string" ? rawText : "";
  if (!text || text.indexOf("[HitObjects]") === -1) {
    return { ok: false, error: "Not a beatmap file" };
  }

  let rework = null;
  let reworkError = "";
  try {
    rework = runMixedEstimatorFromText(text, {});
  } catch (error) {
    reworkError = String((error && error.message) || error || "estimator failed");
  }

  if (!rework) {
    return { ok: false, error: reworkError };
  }

  const keys = Number(rework.columnCount) || 0;
  const star = Number(rework.star);
  const lnRatio = Number(rework.lnRatio) || 0;
  const labels = splitDan(rework.estDiff);
  const dan = cleanDan(labels.rc) || cleanDan(labels.ln);
  const danLn = cleanDan(labels.ln);

  let pattern = null;
  let patternError = "";
  try {
    const result = analyzePatternFromText(text);
    pattern = pickMainPattern(result && result.report);
  } catch (error) {
    patternError = String((error && error.message) || error || "pattern failed");
  }

  return {
    ok: true,
    keys,
    star: Number.isFinite(star) ? star : 0,
    algorithm: textOf(rework.actualEstimatorAlgorithm) || "Mixed",
    dan,
    danLn: danLn !== dan ? danLn : "",
    lnRatio,
    supportedKeys: MIXED_KEYS.indexOf(keys) !== -1 || keys === 10,
    pattern,
    patternError
  };
}
