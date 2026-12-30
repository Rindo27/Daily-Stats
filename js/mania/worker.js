/*
 * Web Worker wrapper around analyzeMap(): keeps heavy Rework estimation and
 * pattern analysis off the overlay's render thread.
 */
import { analyzeMap } from "./analyze.js";

self.onmessage = function (event) {
  const data = event.data || {};
  const id = data.id;
  if (!data.text) {
    self.postMessage({ id: id, ok: false, error: "Empty beatmap text" });
    return;
  }
  try {
    const result = analyzeMap(data.text);
    self.postMessage({ id: id, ok: true, result: result });
  } catch (error) {
    self.postMessage({ id: id, ok: false, error: String((error && error.message) || error) });
  }
};
