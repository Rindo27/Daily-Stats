/*
 * Web Worker for ManiaLiveDan-style analysis (whole-map dan share + live segments).
 */
import { analyzeManiaLive } from "./analysis.js";

self.onmessage = function (event) {
  const data = event.data || {};
  const id = data.id;
  if (!data.text) {
    self.postMessage({ id: id, ok: false, error: "Empty beatmap text" });
    return;
  }
  try {
    const result = analyzeManiaLive(data.text, data.mods || {});
    self.postMessage({ id: id, ok: Boolean(result && result.ok), result: result });
  } catch (error) {
    self.postMessage({ id: id, ok: false, error: String((error && error.message) || error) });
  }
};
