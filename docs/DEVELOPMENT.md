# Chitro: development notes

How each phase was built, in order. The [README](../README.md) has the overview; [PLAN.md](../PLAN.md) has the original plan.

## Phase 0 status
- Pen input: coalesced events (full tablet rate), predicted events drawn as a provisional tip, pressure curve, eraser tip, barrel button, palm rejection for touch.
- Renderer: `desynchronized` WebGL2 context, instanced dab stamping into an RGBA16F stroke buffer, then committed to the layer on pen-up. Stroke opacity cap gives marker behaviour, MAX build-up for pencils, canvas-space paper grain, mipmapped zoom-out.
- Steady Stroke (pulled string + time-based smoothing, independent of sample rate), quadratic midpoint curves, arc-length dab spacing.
- Undo: GPU-side region snapshots (no CPU readback), 768 MB budget.

## Phase 1 status
- **Layers**: add, duplicate, delete, drag to reorder, rename (double-click), visibility, opacity, clear. Background row: paper colour or transparent. Every layer op is undoable.
- **Tiles**: layers are sparse 256² tiles in GPU texture-array pages, so empty areas cost nothing. Layers under and above the active one are pre-flattened into two textures, so per-frame GPU cost is the same for 2 or 200 layers.
- **Undo**: copy-on-write tiles. A stroke copies only the tiles it touched, and undo swaps tile pointers back, which is instant at any canvas size. 1 GB budget, refcounted (covered by tests).
- **Brushes**: textured stamps (chalk, charcoal, bristle, spray, flat nib) with angle, follow-direction and jitter. New presets: Calligraphy, Dry Brush, Charcoal, Spray.
- **Colour**: HSV square + hue strip + hex, swatches, recent colours. Eyedropper tool (I) is one-shot, and Alt works too.
- **Saving**: IndexedDB autosave 1.5 s after a change. Incremental: only new tiles are read back (async PBO, no GPU stall), deflate-compressed, and orphaned tiles are garbage-collected. Includes a sketches dialog with thumbnails.
- **Export**: flattened PNG, with transparency if the background is hidden.

## Phase 2 status
- **Brush engines**: paint, plus direct-pixel engines Smudge, Blur, Sharpen, Wet Blend, Dodge and Burn. Each dab samples the layer under it, so smudge drags real colour. A cancelled stroke or an undo restores the exact tiles.
- **Dynamics**: pen tilt changes size, opacity and angle (the azimuth follows view rotation and mirroring). Speed changes size. Jitter for size, opacity, angle and colour (HSV), plus scatter, roundness and grain scale.
- **Library**: about 31 presets in categories (pencils, inks, markers, paint, airbrush, texture, blend, erasers). Watercolor and Wet Wash glaze with a darker rim.
- **Brush editor**: every setting, a pressure curve, reset, save as a new brush, delete, and export/import of brush sets (`.json`). Settings persist across reloads.
- **Colour**: Swatches and Library tabs. The Library is an OKLCH-generated marker-style palette with our own names.
- **Pucks**: brush puck (drag left/right for size, up/down for opacity, tap opens the editor) and colour puck (drag for saturation/value, tap for the picker). Move them with the grip.
- **Predictive Stroke (P)**: Lines, circles and ellipses are recognised and redrawn with the original pressure profile.
- **Banding**: stroke commit dithers from the 16-bit stroke buffer into 8-bit layers, so soft airbrush gradients don't band. Layers themselves are still 8-bit.

## Phase 3 status
- **Layers**: 17 blend modes (W3C formulas on premultiplied colour, applied live with no flattening), alpha lock, layer lock, merge down, merge visible, flatten. Layers above the active one are grouped into at most 6 blend segments, so per-frame cost stays flat.
- **Selection**: rectangle, ellipse, lasso, polygon lasso and magic wand, with replace/add/subtract/intersect and invert. Paint, fill, gradients and every brush engine are clipped to it. Marching ants are drawn on the GPU.
- **Transform**: move, uniform or free scale, rotate, perspective distort, flip and 90° turns, through a homography over mipmapped float pixels. Esc restores the exact tiles.
- **Fill**: flood fill (tolerance, gap closing, expand, sample layer or all) runs in Rust → WASM SIMD inside a worker, about 30–55 ms for 4000×3000. Also linear and radial gradients (dithered) and magic wand on the same code.
- **Guides**: symmetry (X, Y, XY, radial N), ruler, ellipse guide, 3 French curves and 1/2/3-point perspective. Handles can be dragged; strokes snap when they start near the guide.
- **Shapes and text**: line, rectangle, ellipse and polygon (outline in the current brush, or filled). Text is placed as its own layer. Image import goes through file, drag-drop or paste.
- **UI**: full-width top bar, contextual tool-options bar, left brush palette, right colour and layer panels, our own icon set.
- **Pencils**: the grain threshold was recentred and pressure→opacity now uses `p^0.6`. Pencil at 40% pressure measures 48% darkness (was 11%).
- **Not yet**: layer groups (folders), deferred.

## Phase 4 status
- **Files**: export PNG, JPG, WebP, TIFF (deflate + predictor) and layered **PSD**: blend modes, opacity, visibility, locks, Unicode names, paper becomes a Background layer. The project format **.graphite** is lossless and deflated. Open PSD (RGB or grey, 8/16-bit, groups flattened with their visibility and opacity, masks applied), .graphite, or any image as a new canvas. Encoding runs in a worker; our own PSD, TIFF and WebM code, no dependencies.
- **Canvas**: crop to selection, canvas size (with anchor), image size (resample). Each opens the result in place of the sketch (undo history resets).
- **Gallery / recovery**: autosave also flushes on tab hide, page hide and close (with a warning if a save is still pending). The app asks for persistent storage so the browser won't evict sketches.
- **Workspace**: marking menu (hold Q), every shortcut rebindable (persisted), full screen, Tab hides the UI. Touch: one finger pans, two fingers pan/zoom/rotate, 2-finger tap undoes, 3-finger tap redoes.
- **Time-lapse**: per-sketch recording (Menu → Time-lapse). One frame per change, encoded live with WebCodecs (VP9, VP8 fallback) at ≤1280 px and 30 fps, stored in IndexedDB so it survives reloads, exported as WebM with our own muxer.
- **PWA**: manifest and icons. The service worker precaches every build file, so the app installs and works offline. "Open with" for .psd and .graphite.
- **Benchmarks** (`tools/bench.mjs`, 4000×3000, retina): JS frame ≤ 1.5 ms worst, stroke commit ≤ 2 ms, undo < 1 ms, zero long tasks while drawing. 20-layer open from .graphite ≈ 0.9 s, save ≈ 2.1 s, PSD export ≈ 2.3 s. All within PLAN §3.9.

## Phase 5: infinite canvas, patterns, new UI
- **Infinite canvas**: tile keys are anchored to the content (an origin moves when the canvas grows left or up), so growing never rewrites tiles or undo history. The canvas grows in steps of at least 4 tiles (1024 px) when the view nears an edge, after a pan settles or when the pen goes down. Canvas-sized textures are reallocated and the selection, guides and clipboard shift with the content. Limits: 16384 px per side and 32 MP in total (GPU memory). One growth step at 12 layers costs about 30 ms, including the next frame.
- **Exports** of an infinite canvas (PNG, JPG, WebP, TIFF, PSD) are cropped to the drawing plus a 48 px margin. The project file keeps the whole canvas and the infinite flag.
- **Patterns**: dots, grid (every 4th line stronger) and ruled lines, drawn in the composite shader at a constant on-screen thickness. When zoomed out they step to every 4th line or dot and cross-fade. They show on bare paper, fade under paint, and are never exported.
- **UI**: three floating toolbar islands, glass panels, light and dark themes that follow the system (or are picked in the menu), and the performance HUD hidden by default (Menu → Performance HUD).
- **Name**: Graphite → Chitro. Saved sketches and settings carry over (same storage keys), and `.graphite` project files still open.

## Ink Studio brushes
- Four new brush settings, all in canvas space so overlapping dabs agree:
  - **print screen**: halftone dots or line screen. The dab's ink amount sets the dot area, round dots up to 50% and round paper holes past it, anti-aliased per pixel.
  - **ragged edge**: noise erodes the dab rim. Thin dabs are spared, so tapers stay sharp.
  - **worn speckle**: small paper-white holes.
  - screen size.
- New procedural stamps: chisel tip, ink splat (power-law drop sizes), fine bristles, ink specks. Stamp sampling is biased half a mip level sharper.
- 14 presets in the "Ink Studio" set. They are our own settings and textures, tuned against a reference sheet of ink-brush strokes. `tools/ink-sheet.mjs` redraws the sample sheet.
