# Third-party notices

`js/mld/`, `js/mld/worker.js` and `assets/dan/` contain modules and badge artwork
copied from **ManiaLiveDan** by MiraiFx (MIT License, Copyright (c) 2026 MiraiFx):

- `js/mld/app/dan.js`, `js/mld/app/segment.js`, `js/mld/app/config.js`, `js/mld/app/modes/*`
- `js/mld/lib/rework/*`, `js/mld/lib/parser/*`, `js/mld/lib/estimator/*`
- `assets/dan/{4k,6k,7k}/{rc,ln}/*` — dan badge images

Those libraries in turn include work copied from **ManiaMapAnalyser** by Leo_Black
(MIT) and the Sunny Rework algorithm from **Star-Rating-Rebirth** by sunnyxxy;
see `js/mania/NOTICE.md` for the upstream list.

`js/mld/analysis.js` and `js/mld/worker.js` are original glue written for this
overlay. They run ManiaLiveDan's whole-map estimator (RC star, LN star, LN share,
LN label), its graph-based segmenter (current-section RC/LN labels) and map the
labels to the ManiaLiveDan badge artwork, all inside a Web Worker. The formula
outputs match ManiaLiveDan's own analysis; the overlay additionally exposes the
LN share / LN label and the current-section badges in its map analysis panel.
