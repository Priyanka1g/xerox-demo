# Xerox Type Degrader — prototype

Live demo: https://priyanka1g.github.io/xerox-demo/

A browser tool that turns clean type into photocopy-worn type by **editing the vector outlines themselves**.
Every artifact is real path geometry, so the export opens in Adobe Illustrator as normal editable paths:
no rasters, no SVG filters, no CSS effects.

## Approach

1. **Outlines in.** A typed title is converted to glyph outlines with opentype.js (bundled font:
   Old Standard TT Bold, SIL OFL). You can also upload an already-outlined SVG.
2. **Seeded, per-glyph variation.** One seed drives a deterministic random generator. Each glyph
   *occurrence* gets its own sub-seed (seed + position), so two identical letters in one word never get
   the same damage, and the same seed and settings always reproduce the same result.
3. **Effects on the contours** (Paper.js):
   - **Edge roughness**: the outline is resampled and every point is pushed along its normal by
     simplex noise. A second, slow "envelope" noise turns the roughness on and off along the contour,
     giving smooth stretches broken by rough clusters instead of a uniform wobble.
   - **Toner erosion**: clusters of irregular noise-shaped blobs, anchored on the outline, are
     subtracted with boolean operations, plus a few pinholes inside the solid areas.
   - **Toner accumulation**: smaller blob clusters on the edges are united into the glyph.
   - **Fragmentation**: the tool measures stroke thickness from the outline inwards and cuts jagged gaps
     or nicks only where a stroke is thin (hairlines, serifs).
   - **Speckle / dust**: tiny irregular specks in clustered (not uniform) groups around each letter.
   Each effect draws a fixed number of random values, so moving a slider grows or shrinks the same
   artifacts instead of reshuffling them.
4. **Layout preserved.** Glyph positions and spacing are never moved; only their contours change.
5. **Clean export.** Paths are simplified, coordinates rounded to 2 decimals, and holes kept as compound
   paths (non-zero winding). Each export is checked to contain no `<filter>`, `<image>` or `<pattern>`.
   The UI shows path count, anchor points and file size.
6. **Studio UI.** Presets (light copy, 3rd-generation copy, worn archive), a wipe slider to compare
   original and degraded on one sheet, stacked / side-by-side views, and a loupe that redraws the real
   vector paths with their anchor points.
7. **Batch.** Paste titles one per line and export a ZIP of SVGs (JSZip). The status line extrapolates
   the time for 5,000 titles.

Every boolean operation is wrapped in try/catch. If one fails, that glyph keeps its previous shape instead
of breaking the title.

## Run locally

Any static server works, for example:

```
python -m http.server 8000
```

Then open http://localhost:8000/. It is plain HTML + JavaScript; Paper.js, opentype.js and JSZip are
loaded from cdnjs.

## Files

- `index.html`, `style.css`: UI
- `app.js`: noise, effects, export, batch
- `fonts/OldStandard-Bold.ttf` + `fonts/OFL.txt`: bundled open-licensed font and its licence

Proof-of-concept built for evaluation. All output is editable vector geometry.
