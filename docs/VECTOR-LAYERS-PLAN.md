# Plan: vector-first layers

Status: **planned, not started** (decided 2026-12-16; deferred for later).

## Goal

Make Chitro work the way Concepts and Adobe Fresco do:

- A new sketch starts on a **vector layer**. The canvas has no edge, and strokes stay sharp at any zoom.
- Brushes that need pixels work on **raster ("Paint") layers**, as they do today.
- Both kinds of layer sit in one document and composite together.

Non-goals: converting pixels back to vectors, vector boolean or path editing, and replacing the raster engine.

## Why this fits the current engine

- Strokes are already built from samples: `StrokeBuilder` ([src/engine/stroke/StrokeBuilder.ts](../src/engine/stroke/StrokeBuilder.ts)) turns input samples into dabs through a `DabSink`. Replaying the same samples with the same brush settings gives the same stroke.
- `Engine` already keeps each stroke's document-space points (`ActiveStroke.docPts`) for Predictive Stroke.
- Brushes already split into two groups. `isDirect(engine)` ([src/engine/brush/types.ts](../src/engine/brush/types.ts)) is true for `smudge | blur | sharpen | wet | dodge | burn`, which read existing pixels. Everything with `engine: 'normal'` only deposits paint.
- Layers are already sparse 256 × 256 tiles with copy-on-write undo, and tile keys are anchored to content.

## What a user sees

| Situation | Behaviour |
|---|---|
| New sketch | One vector layer, infinite canvas, "∞" in the gallery |
| Paint brush on a vector layer (pencil, ink, marker, airbrush, texture, halftone, Ink Studio) | Draws a vector stroke |
| Raster-only tool on a vector layer (smudge, blur, sharpen, wet, dodge/burn, fill, gradient, magic wand) | Creates a "Paint" layer above, switches to it, shows a notice: "Smudge works on paint layers, so Chitro made one." |
| Eraser on a vector layer | Erases (stored as an erase stroke, see below) |
| Select and transform on a vector layer | Moves or scales strokes with no quality loss |
| Layer list | A small badge per row: vector or pixel |
| Layer ⋯ menu | "Rasterize layer" (vector → pixel; one-way) |
| Import image | Always becomes a Paint layer |

## Design

### 1. Data model

```ts
type LayerKind = 'raster' | 'vector';

interface VectorStroke {
  id: string;
  op: 'paint' | 'erase';
  brush: BrushSettings;      // snapshot, so later brush edits don't change old strokes
  color: RGB;                // after per-stroke jitter
  seed: number;              // grain / scatter / halftone randomness, replayed identically
  samples: Float32Array;     // x, y, pressure, tiltX, tiltY, time … per sample, document space
  bounds: Rect;              // document-space bounding box including brush radius
  transform?: M3;            // set by the transform tool; applied when rendering
}

interface VectorLayer extends LayerBase {
  kind: 'vector';
  strokes: VectorStroke[];   // paint order; erase strokes remove paint drawn before them
}
```

- **Erase strokes are ordered operations**, not geometry edits: the layer renders by replaying every stroke in order, and an erase stroke uses destination-out. Partial erasing works without splitting paths. A later "stroke eraser" (delete whole strokes) can be added as a separate mode.
- **Determinism:** all randomness in `StrokeBuilder`/stamps must come from a seeded generator taken from `stroke.seed`. Audit `jitter*`, `scatter`, `speckle`, `edgeNoise` and grain offsets for `Math.random()` calls.
- **Spatial index:** a uniform grid (or R-tree) over `bounds`, so rendering a tile only replays the strokes that touch it.

### 2. Rendering

- A vector layer renders **per screen tile at the current zoom** into a cache (`zoomBucket × tileX × tileY → texture`). Zoom buckets are powers of √2, so small zoom changes reuse the cache.
- **During pinch or zoom:** draw the nearest cached bucket scaled (blurry for a moment). When input is idle for ~120 ms, re-render the visible tiles at the exact zoom. This is how Concepts and most map apps behave.
- **Stroke replay** reuses `StrokeBuilder` and the existing dab shaders, writing into the tile texture with a view transform instead of the document texture.
- **Live stroke:** the stroke being drawn renders through the current stroke buffer exactly as today. On pen-up it is appended to `strokes` and the affected cached tiles are invalidated (or the live result is copied in).
- **Brush size vs zoom:** brush size is in document units, so zooming out makes strokes thinner on screen, as with raster layers today. Very small results (< 0.3 screen px) can be skipped or drawn as hairlines.
- **Compositing:** cached vector tiles feed the same layer compositor as raster layers (blend modes, opacity, visibility, alpha lock does not apply to vector layers).

### 3. Brush and tool routing

- `canDrawOnVector(brush) = !isDirect(brush.engine)`. Fill, gradient, magic wand, smudge-type brushes and image import are raster-only.
- Routing lives in one function in `Engine` (e.g. `targetLayerFor(tool, brush)`), which returns the active layer or creates and activates a Paint layer above it. The UI only shows the notice.
- Shapes and text on a vector layer become vector strokes (shape outline = synthetic samples; text can stay raster in the first version).

### 4. Undo and history

- Vector edits are small records: `addStroke(layerId, stroke)`, `removeStrokes(layerId, ids)`, `transformStrokes(layerId, ids, before, after)`, `rasterize(layerId, tilesBefore)`.
- They go on the same `History` ([src/engine/history/History.ts](../src/engine/history/History.ts)) stack as tile swaps, so mixed undo across layer kinds stays in order.
- Memory: samples are ~24 bytes each. A heavy sketch of 10k strokes × 200 samples ≈ 48 MB, so samples should be quantised (x, y as float32; pressure and tilt as uint8) and old history trimmed as today.

### 5. Selection and transform

- Vector selection = a set of stroke ids picked by lasso or rectangle (strokes whose path crosses the area). The existing pixel selection mask stays for raster layers.
- Transform on vector strokes sets `stroke.transform`; samples are not rewritten until commit. Scaling keeps strokes sharp. Whether brush width scales with the transform should be an option (default: scales).

### 6. Persistence and file formats

- Bump the snapshot format ([src/engine/io/snapshot.ts](../src/engine/io/snapshot.ts)) with a `kind` per layer and a binary stroke block for vector layers. Old documents load as all-raster, unchanged.
- `DocStore` / `AutoSaver` save vector layers incrementally (append-only stroke log per layer, compacted on idle).
- **PSD export:** vector layers are rasterized at export resolution.
- **PNG export:** choose a scale (1×, 2×, 4×); vector layers render sharp at any of them.
- **SVG export (later):** solid brushes become filled outline paths; textured brushes are embedded as images or skipped, with a warning.

### 7. Infinite canvas

- Vector layers have no size: `doc.width/height` becomes the bounding box of the content, used only for "fit" and export.
- Raster layers keep the current size limit at first (one document-sized active texture, max 16384 px per side and ~33 M px, see `MAX_SIDE` / `MAX_AREA` in [Engine.ts](../src/engine/Engine.ts)). Removing that limit (tile-based active texture) is phase 6.

## Phases

Each phase ends with tests passing (`pnpm test`), `tools/smoke-ui.mjs` passing, and a demo.

1. **Vector layer prototype.** Data model, seeded replay, per-tile render cache at zoom buckets, live stroke → committed stroke, undo/redo, save/load. Only pencil and ink enabled.
   *Exit:* 5,000 strokes on an iPad-class device: pan at 60 fps, re-render after zoom < 150 ms, no visual difference between live and replayed strokes.
2. **Vector by default.** New sketches start with one vector layer and an infinite canvas. Gallery "∞" tag. Old sketches unaffected.
3. **Brush routing.** All `normal`-engine brushes on vector layers; raster-only tools auto-create a Paint layer; layer-kind badges; "Rasterize layer".
4. **Eraser on vector layers.** Ordered erase strokes; optional stroke-eraser mode.
5. **Vector selection and transform.** Lasso and rectangle pick strokes; move, scale and rotate with no loss; copy/paste strokes.
6. *(Optional)* **Unbounded raster layers.** Replace the document-sized active texture with tiles around the view.
7. *(Optional)* **SVG export.**

Rough effort: phases 1–4 ≈ 1–2 weeks, phases 5–7 ≈ another week. The estimate depends on phase 1's performance results.

## Risks

- **Re-render cost with many strokes.** Mitigation: spatial index, zoom-bucket cache, idle re-render, and merging very old strokes into a cached raster "base" per bucket.
- **Non-deterministic brushes.** Any unseeded randomness makes replayed strokes differ from what was drawn. Phase 1 must include a test that renders a stroke live and replayed and compares pixels.
- **Mobile GPU memory.** Cache textures need an LRU limit (e.g. 64–128 MB) tuned per device.
- **Format migration.** Keep old snapshot loading forever; add round-trip tests for mixed documents.

## Open questions

- Should brush width scale when strokes are transformed, or stay fixed (Concepts offers both)?
- Stroke eraser vs. partial eraser as the default on vector layers?
- Do we want Concepts-style automatic layers (one per tool family) or keep manual layers?
