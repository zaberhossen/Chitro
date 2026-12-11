# Sketchbook-Style Web Drawing App: Project Plan

> Goal: A browser-based digital drawing app that matches **Sketchbook** in features, feel, performance, and output quality, tuned for **Wacom pen tablets** (pressure, tilt, eraser end, barrel buttons).
>
> Note: We copy the *features and the workflow*. We do **not** copy Autodesk/Sketchbook trademarks, logos, icon art, or bundled brush textures. We build our own name, icons, and brush assets. Everything else (tools, UX patterns, performance) can match.

---

## 1. What "Sketchbook-level" means (success criteria)

| Area | Target |
|---|---|
| **Pen latency** | Under 1 frame (~8–16 ms) from pen movement to ink on screen. No visible "rubber band" lag. |
| **Input fidelity** | Use every pen sample (coalesced events, 200+ Hz on Wacom), pressure 0–1 with a custom curve, tilt, azimuth, twist (Art Pen), eraser tip. |
| **Stroke quality** | Brush-stamp engine with texture, spacing, jitter, smoothing. No gaps or jaggies at any zoom. Anti-aliased. |
| **Canvas size** | Up to 8K × 8K (stretch goal 10K) with 50+ layers, still at 60–120 fps. |
| **Navigation** | Pan, zoom, rotate, and flip the canvas instantly at 60+ fps, even on large files. |
| **Undo** | 100+ steps, instant, memory-bounded. |
| **Output** | PNG, JPG, **PSD with layers**, TIFF, plus a time-lapse video of the drawing. |
| **Offline** | Works fully offline (PWA). Files saved locally (IndexedDB / File System Access API). |

---

## 2. Feature inventory (Sketchbook parity checklist)

### 2.1 Brushes & painting
- [ ] Brush library: Pencil, Hard/Soft Pencil, Ballpoint, Ink Pen, Technical Pen, Felt Marker, Chisel Marker, Airbrush, Paintbrush, Watercolor, Oil/Acrylic, Chalk/Pastel, Smudge, Blur, Sharpen, Dodge/Burn, Eraser (hard/soft)
- [ ] **Brush editor**: size min/max, opacity min/max, flow, spacing, hardness, stamp shape (texture), grain texture, rotation (fixed/tilt/direction), jitter (size, angle, position, color), pressure curve per brush, tilt mapping
- [ ] Custom brush sets, import/export brushes (our own format)
- [ ] **Brush puck / on-canvas size & opacity drag** (Sketchbook's drag-to-resize)
- [ ] **Predictive Stroke** (draw rough line/circle → auto-corrected to clean shape)
- [ ] **Steady Stroke** (stabilizer / lazy-nose with adjustable strength)
- [ ] Color blending / wet paint mixing (paintbrush & watercolor)

### 2.2 Drawing aids
- [ ] **Symmetry**: X, Y, X+Y, radial (N sectors), with movable center
- [ ] **Rulers**: straight ruler, ellipse guide, French curves
- [ ] **Perspective guides**: 1-point, 2-point, 3-point, fisheye, with snap
- [ ] **Shape tools**: line, polyline, rectangle, ellipse, filled/outline
- [ ] Grid overlay & snapping

### 2.3 Color
- [ ] Color wheel / HSV / RGB / hex editor
- [ ] Color puck (quick on-canvas color picker)
- [ ] Eyedropper (current layer / all layers), Alt-key shortcut
- [ ] Swatches & palette manager
- [ ] Copic-style marker color library (our own named palette, no trademark)
- [ ] Recent colors

### 2.4 Layers
- [ ] Add, delete, duplicate, reorder (drag), rename
- [ ] Opacity, visibility, lock, **alpha lock / preserve transparency**
- [ ] **Blend modes**: Normal, Multiply, Screen, Overlay, Add, Lighten, Darken, Color Dodge, Color Burn, Soft Light, Hard Light, Difference, Hue, Saturation, Color, Luminosity
- [ ] Layer groups
- [ ] Merge down, merge visible, flatten
- [ ] Background layer (color / transparent)
- [ ] Clipping masks, layer masks (stretch)

### 2.5 Selection & transform
- [ ] Rectangle, ellipse, lasso, polygon lasso, **magic wand**
- [ ] Add / subtract / invert, feather
- [ ] Transform: move, rotate, scale, free distort, perspective distort, flip H/V
- [ ] Cut / copy / paste, paste as new layer
- [ ] Crop & canvas resize, image resize

### 2.6 Fills
- [ ] Flood fill (tolerance, sample current/all layers, gap closing)
- [ ] Linear & radial gradient fill

### 2.7 Canvas & workspace
- [ ] Pan (Space+drag), zoom (wheel/pinch), rotate (Shift+Space / R), flip view (mirror check)
- [ ] Fit to screen, 100%, reset rotation
- [ ] **Marking menu / "Lagoon"-style radial menu** for quick tools
- [ ] Hide all UI (Tab), full-screen mode
- [ ] Customizable keyboard shortcuts
- [ ] Wacom ExpressKeys work through mapped keyboard shortcuts (set in the Wacom driver)
- [ ] Touch gestures (two-finger pan/zoom/rotate, two-finger tap = undo, three-finger tap = redo)

### 2.8 Media & extras
- [ ] Import image as layer (reference / tracing)
- [ ] Text tool
- [ ] **Time-lapse recording**, exported as MP4/WebM
- [ ] **FlipBook animation** (frames, onion skin, playback, GIF/MP4 export). Stretch, phase 5.
- [ ] Gallery / file browser with thumbnails

### 2.9 File I/O
- [ ] Native project format (layers + metadata, zipped, lossless)
- [ ] Export: PNG, JPG, **PSD (layered)**, TIFF, WebP
- [ ] Import: PSD (layered), PNG, JPG
- [ ] Autosave + crash recovery

---

## 3. Technical architecture

### 3.1 Why we can't just use Canvas 2D + p5
- Canvas 2D is too slow for stamping thousands of textured dabs per second on 4K+ canvases with 50 layers and blend modes.
- **p5.brush** looks great but sits on top of p5. It's built for generative art, not real-time pen input on huge canvases. **perfect-freehand** produces vector outlines (great for ink), not raster textured brushes.
- Sketchbook itself is a **GPU raster engine with brush stamping**. We do the same.

**Decision: custom WebGL2 raster engine (with WebGPU as a later upgrade path).**

### 3.2 Stack

| Layer | Choice | Reason |
|---|---|---|
| Language | **TypeScript** | Safety on a large engine codebase |
| Build | **Vite** | Fast HMR, worker/WASM support |
| UI | **React** + **Zustand** (UI state) + Radix primitives / custom | Panels, dialogs, menus. UI never touches the render loop. |
| Styling | Tailwind CSS (or CSS modules) | Fast iteration on a dark, minimal UI |
| Rendering engine | **Framework-agnostic TS + raw WebGL2** (later WebGPU) | Full control of shaders, tiles, blend modes |
| Heavy compute | **Web Workers** (+ optional **Rust→WASM** for flood fill, magic wand, PSD encode) | Keep main thread free for input |
| Storage | **IndexedDB** (via `idb`) + **File System Access API** | Offline, large binary blobs |
| PSD | **ag-psd** | Mature layered PSD read/write |
| Video | **WebCodecs** + mp4-muxer / webm-muxer | Time-lapse export without ffmpeg.wasm overhead |
| PWA | vite-plugin-pwa | Install + offline |
| Desktop (optional, later) | **Tauri** | Native window, file system, lower overhead than Electron |
| Testing | Vitest (logic), Playwright (UI + visual regression of strokes) | |

### 3.3 Engine module map

```
src/
  engine/
    input/          PenInput: PointerEvents, coalesced/predicted events, pressure curve, tilt, eraser detection
    stroke/         Stroke model, smoothing (Steady Stroke), predictive stroke, interpolation/resampling
    brush/          Brush presets, dab generator (spacing, jitter, dynamics), brush textures
    render/         WebGL2 context, shaders, dab renderer, compositor, blend modes, viewport (pan/zoom/rotate)
    document/       Document, Layer, LayerGroup, tile storage (256×256 tiles), selection mask
    history/        Undo/redo via tile snapshots (copy-on-write)
    tools/          Brush, Eraser, Smudge, Fill, Gradient, Select, Transform, Shape, Text, Eyedropper
    guides/         Symmetry, Ruler, Ellipse, French curve, Perspective
    io/             Native format, PSD, PNG/JPG/TIFF export, import
    timelapse/      Command recorder + video encoder
  workers/          fill.worker, export.worker, thumbnail.worker
  ui/               React app: toolbar, brush palette, color editor, layer panel, marking menu, puck
  app/              Bootstrap, shortcuts, settings, gallery
```

### 3.4 Pen input pipeline (the most important part for Wacom)

```
Wacom driver → OS → Browser PointerEvent (pointerType = "pen")
   │  pressure, tiltX/tiltY, altitudeAngle/azimuthAngle, twist, buttons
   ▼
PenInput
   - canvas.style.touchAction = "none"; setPointerCapture()
   - read event.getCoalescedEvents() → all high-frequency samples (not just 60 Hz)
   - read event.getPredictedEvents() → draw a provisional "ahead" segment to hide latency
   - eraser detection: buttons & 32 (eraser tip) → auto-switch to eraser tool
   - barrel button (buttons & 2) → mappable (eyedropper / pan / right-click menu)
   - pressure curve (user-editable Bezier, like Wacom/Sketchbook settings)
   - palm rejection: ignore "touch" while a pen is in proximity
   ▼
Stroke smoothing (Steady Stroke / lazy nose, Catmull-Rom resampling)
   ▼
Dab generator (spacing = % of brush size, pressure → size/opacity/flow, tilt → angle/shape)
   ▼
GPU: instanced dab rendering into a "stroke buffer" texture
   ▼
Compositor: layers + stroke buffer (with brush opacity cap) + blend modes → screen
```

**About the Wacom Device Kit for Web:** It's mostly samples showing Pointer Events with Wacom pens. Chrome/Edge/Firefox/Safari on macOS and Windows already expose pressure/tilt through standard Pointer Events when the Wacom driver is installed. **We use standard Pointer Events and need no proprietary SDK.** We'll use the kit's demos to check our values (pressure range, tilt, eraser) against your tablet.

**Low-latency tricks:**
- `canvas.getContext('webgl2', { desynchronized: true, alpha: false, antialias: false, preserveDrawingBuffer: false })`. `desynchronized` skips the compositor queue in Chromium.
- Render only dirty tiles. Never redraw the whole canvas on every pen move.
- One `requestAnimationFrame` loop; input events only push samples to a queue.
- Predicted-points overlay is drawn to a temporary layer and replaced on the next frame.

### 3.5 Rendering engine design
- **Tile-based layers**: each layer is a sparse grid of 256×256 GPU tiles (texture atlas). Empty tiles cost no memory. That makes 8K canvases with many layers possible.
- **Stroke buffer**: the active stroke paints into a separate texture, then gets composited with stroke-level opacity (stops "overlapping dab darkening" in markers, like Sketchbook's marker behavior). It's committed to the layer on pen-up.
- **Dab shader**: procedural round dab (hardness falloff) or textured stamp × grain texture (paper texture in canvas space). Instanced quads, thousands of dabs per frame.
- **Smudge/blur/wet mixing**: sample from the layer under the dab (ping-pong textures).
- **Blend modes**: implemented in the compositor fragment shader (separable + non-separable modes, matching PSD math so exports look identical).
- **Color precision**: RGBA8 premultiplied by default. Optional RGBA16F for smooth airbrush gradients without banding. Sketchbook-like soft airbrush needs this.
- **Viewport**: one view matrix (pan/zoom/rotate/flip). Mipmapped tile textures for smooth zoom-out. Nearest filtering at high zoom for a pixel view.
- **Display**: render at `devicePixelRatio` for crisp Retina display.

### 3.6 Where the reference libraries fit
| Library | Use |
|---|---|
| **perfect-freehand** | Algorithms for (a) the "Ink Pen" vector-like style (smooth pressure-tapered outlines, rasterized into the layer) and (b) smoothing/streamline ideas for Steady Stroke. Optional; it doesn't replace the stamp engine. |
| **p5.brush** | **Design reference only.** We study how it simulates natural media (watercolor bleed, hatch, pencil grain) and port those ideas into our WebGL shaders. We do not ship p5 itself. |
| **wacom-device-kit-web** | Testing/validation of pen data on your tablet. Reference for eraser and button handling. |

### 3.7 Undo/redo
- Every operation records the **tiles it changed** (before-snapshot, copy-on-write).
- Undo swaps tiles back, so it's instant regardless of canvas size.
- Memory budget (e.g. 1–2 GB). Old history spills to IndexedDB or is dropped.
- Non-pixel ops (layer reorder, opacity, rename) are small command objects.

### 3.8 Time-lapse
- Record the **compositor output at intervals** (e.g. every N strokes), or record the command stream and replay it at export time.
- Encode with WebCodecs (H.264/VP9) → MP4/WebM.

### 3.9 Performance budgets
| Metric | Budget |
|---|---|
| Input → pixels | ≤ 1 frame |
| Frame time while drawing | ≤ 8 ms (120 Hz displays) |
| Stroke commit on pen-up | ≤ 4 ms |
| Undo | ≤ 16 ms |
| Open 4K / 20-layer file | ≤ 1.5 s |
| PSD export 4K / 20 layers | ≤ 3 s (in worker) |
| Main-thread long tasks while drawing | 0 |

We'll build a **benchmark page** early: replay a recorded Wacom stroke file and measure frame times so we catch regressions.

---

## 4. UI/UX plan (Sketchbook-style, our own visual identity)
- **Full-bleed canvas**, minimal floating UI that can hide entirely.
- **Top toolbar**: undo/redo, selection, transform, crop, symmetry, rulers, perspective, predictive/steady stroke, fill, text, layers/brush/color toggles.
- **Left floating brush palette** (scrollable brush set).
- **Color puck + brush puck** floating near the canvas (drag on the puck to change size/opacity; tap to open the editor).
- **Right layer panel** with thumbnails, blend mode, and opacity.
- **Marking menu / radial "lagoon" menu**: press-and-hold or a hotkey opens a radial menu at the cursor for pen-only workflows.
- Dark theme by default, high contrast, large hit targets for pen use.
- All keyboard shortcuts remappable, with Sketchbook-like defaults: `B` brush, `E` eraser, `I`/Alt eyedropper, `Space` pan, `Ctrl+Space` zoom, `Shift+Space` rotate, `Tab` hide UI, `[`/`]` size, `Ctrl+Z`/`Ctrl+Shift+Z`.

---

## 5. Development phases & milestones

### Phase 0: Spike & validation (≈1 week)
- Pen-input test page: show live pressure, tilt, azimuth, twist, buttons, event rate (coalesced) from **your Wacom** in Chrome, Safari, and Firefox.
- Minimal WebGL2 dab renderer: round pressure-sensitive brush, measure latency.
- **Exit criteria:** you draw on it and it already *feels* close to Sketchbook's pencil.

### Phase 1: Core engine MVP (≈3–4 weeks)
- Tile-based document, layers (add/delete/reorder/opacity/visibility), Normal blend
- Brush engine v1: round + textured stamps, spacing, pressure → size/opacity, pressure curve
- Eraser (including the pen's eraser tip), eyedropper
- Pan/zoom/rotate/flip viewport
- Undo/redo (tile snapshots)
- Basic color picker
- Save/load locally (IndexedDB), PNG export
- **Exit criteria:** you can make a complete sketch and line-art drawing.

### Phase 2: Sketchbook brush feel (≈3–4 weeks)
- Full default brush set (pencil, inks, markers, airbrush, paintbrush, watercolor, chalk, smudge, blur)
- Brush editor with all dynamics + tilt
- Stroke buffer (marker behavior), grain/paper texture, 16-bit airbrush mode
- Steady Stroke + Predictive Stroke
- Brush puck, color puck, swatches, color library
- **Exit criteria:** side-by-side with Sketchbook, the brushes look and feel comparable.

### Phase 3: Pro tools (≈4 weeks)
- All blend modes, alpha lock, layer groups, merge/flatten
- Selection (rect/ellipse/lasso/magic wand) + transform (move/rotate/scale/distort/flip)
- Flood fill + gradients (in a worker)
- Symmetry, rulers, ellipse guide, French curves, perspective guides
- Shape tools, text tool, image import
- **Exit criteria:** Sketchbook feature parity for illustration work.

### Phase 4: Files, workspace & polish (≈2–3 weeks)
- PSD import/export (layered), TIFF/JPG/WebP export
- Gallery with thumbnails, autosave, crash recovery
- Marking menu, customizable shortcuts, hide-UI mode, touch gestures
- Time-lapse recording/export
- PWA offline install
- Performance pass with the benchmark suite

### Phase 5: Stretch
- FlipBook animation (frames, onion skin, export GIF/MP4)
- WebGPU renderer
- Tauri desktop build
- Cloud sync / accounts (optional backend)
- Scan Sketch (photo → clean line art)

**Rough total to Sketchbook parity (phases 0–4): ~3–4 months for one focused developer working with AI assistance.**

---

## 6. Risks & mitigations
| Risk | Mitigation |
|---|---|
| Browser differences in pen data (e.g. Firefox tilt, Safari coalesced events) | Phase 0 test page on all browsers. Treat **Chrome/Edge as primary**, others as best effort. |
| GPU memory limits with huge canvases | Sparse tiles, layer count/size warnings, spill to CPU/IndexedDB |
| Brush "feel" is subjective | Iterate with your tablet every week. Record stroke files and replay them for consistent A/B tests. |
| Blend-mode mismatch with Photoshop on PSD export | Use PSD-standard blend formulas, plus visual regression tests against reference PSDs |
| Main-thread jank from React | React renders panels only. The engine runs outside React with an imperative API. |
| macOS Wacom driver quirks (e.g. Windows Ink equivalent, pressure stuck at 0.5) | Detect `pressure === 0.5` constant-pressure devices and warn. Document driver settings. |

---

## 7. Decisions needed before we start building

1. **Platform target**: browser-only PWA first (recommended), or Tauri desktop from day one?
2. **Primary browser**: Chrome/Edge (recommended: best pen + WebGL + `desynchronized` support), or must Safari be first-class?
3. **Renderer**: WebGL2 now with WebGPU later (recommended, broad support), or WebGPU-only (more modern, but less mature on Safari/Firefox)?
4. **Accounts / cloud**: local-only to start (recommended), or do you want login + cloud gallery (would add a backend, e.g. Postgres + object storage)?
5. **Animation (FlipBook)**: needed in v1, or later?
6. **App name & branding**: we need our own name (can't ship as "Sketchbook").
7. **Your setup**: which Wacom model (Intuos / Cintiq / One) and OS? That affects testing of tilt and Art Pen twist.

---

## 8. Proposed next step
Once the decisions above are confirmed, start **Phase 0**: scaffold Vite + React + TS, build the **pen diagnostics page** and the **first WebGL2 pressure brush**, and test it on your Wacom tablet.
