# Third-party notices

`js/mania/` contains unmodified modules copied from **ManiaMapAnalyser** by Leo_Black
(https://github.com/LeoBlackMT/osumania_map_analyser, MIT):

- `rework/sunnyAlgorithm.js` — Sunny Rework star rating (Star-Rating-Rebirth by sunnyxxy,
  https://github.com/sunnyxxy/Star-Rating-Rebirth)
- `rework/danielAlgorithm.js` — Daniel estimator
- `estimator/*` — Rework estimator wrappers, difficulty labels and interval tables
- `parser/*`, `patterns/*` — osu!mania chart parser and pattern classifier

`js/mania/analyze.js` and `js/mania/worker.js` are original glue written for this overlay
that calls those modules inside a Web Worker. The analysis runs on the base beatmap
(no mods) and produces the dan label, Rework SR and the main pattern.
