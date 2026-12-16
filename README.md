<p align="center">
  <img src="public/icon-512.png" width="112" alt="Chitro app icon">
</p>

<h1 align="center">Chitro</h1>

<p align="center">
  A fast, pressure-sensitive drawing app for pen tablets that runs in the browser.<br>
  Infinite canvas, layers, real brushes, and PSD in and out. It works offline and installs as an app.
</p>

<p align="center">
  <a href="https://zaberhossen.github.io/Chitro/"><b>Open the live demo →</b></a>
</p>

<p align="center">
  <img src="docs/screenshot-dark.png" alt="Chitro in dark mode: an infinite canvas with a dot pattern, the tool rail, tool wheel and layers">
</p>

<p align="center">
  <img src="docs/screenshot-light.png" width="49%" alt="Chitro in light mode with a grid pattern">
  <img src="docs/screenshot-paper.png" width="49%" alt="The Precision pop-up: guides, symmetry, steady stroke, background pattern and the infinite canvas switch">
</p>

*Chitro* (চিত্র) is Bangla for "picture" or "drawing".

## Features

- **Infinite canvas.** There is no page edge: the canvas grows as you pan or draw past it, and undo still works across growth. Fixed sizes (A4, 4K, custom) are available too.
- **Dot, grid and ruled-line backgrounds.** These are drawing guides with adjustable spacing. They stay crisp at any zoom and never end up in exports.
- **Light and dark themes.** They follow the system setting, or you can pick one.
- **A quiet, Concepts-style interface.** A thin status bar, a tool rail, and a tool wheel: brushes around the edge, size, opacity and steady stroke inside, colour in the centre. Tap the brush you're using to open the brush library. Pop-ups close when you tap the canvas.
- **Works on tablets and phones.** Phones get a bottom bar and bottom sheets instead of the wheel. Fingers draw until you use a stylus, then they pan and zoom (Menu → Finger on canvas). Two fingers pinch, a two-finger tap undoes and a three-finger tap redoes.
- **Brushes for pen tablets.** About 31 presets: pencils with paper grain, inks, markers, watercolour, airbrush, smudge, blur and dodge/burn. Pressure, tilt and speed dynamics, a full brush editor, and import/export of brush sets.
- **Ink Studio brushes.** 14 print and brush-ink textures: halftone and line screens (pressure sets the dot size), riso ink with worn speckle, sumi and brush pens with ragged edges, chisel and flat markers, dry ink, ink wash, hairline flat, splatter and spray. Screens and edges are fixed to the canvas, so overlapping strokes read as one print.
- **Layers.** 17 blend modes, opacity, alpha lock, merge and flatten. Per-frame cost stays the same with 2 layers or 200.
- **Drawing aids.** Symmetry (including radial), ruler, ellipse, French curves, 1/2/3-point perspective, Steady Stroke and Predictive Stroke (rough lines and circles snap clean).
- **Selection and editing.** Rectangle, ellipse, lasso, polygon and magic wand. Transform with perspective distort, flood fill (Rust → WebAssembly), gradients, shapes and text.
- **Files.** Layered PSD in and out, PNG, JPG, WebP, TIFF, and a lossless `.chitro` project file. Exports from an infinite canvas are cropped to the drawing.
- **Your work is safe.** Autosave to the browser, a sketch gallery, and crash recovery. Time-lapse recording is exported as WebM.
- **Workspace.** A marking menu (hold <kbd>Q</kbd>), rebindable shortcuts (so you can map your tablet's ExpressKeys), touch gestures, full screen, and <kbd>Tab</kbd> to hide the UI.
- **Installable PWA.** Works offline and opens `.psd` / `.chitro` files from your desktop.

<p align="center">
  <img src="docs/ink-studio.png" width="80%" alt="The Ink Studio brush set: halftone, fine screen, line screen, riso ink, bold brush pen, sumi brush, dry marker, chisel brush, flat marker, dry ink, ink wash, hairline flat, ink splatter and ink spray">
</p>

## Quick start

```sh
pnpm install
pnpm dev        # http://localhost:5173
```

The last sketch reopens automatically. Add `?new` to the URL to start fresh, `?new&infinite` for an infinite canvas, or `?new&w=6000&h=4000` for a fixed size.

To install the app: run `pnpm build && pnpm preview`, then use your browser's install button.

## Shortcuts

| Key | Action |
|---|---|
| <kbd>B</kbd> / <kbd>E</kbd> / <kbd>I</kbd> | Brush / eraser / eyedropper (the pen's eraser tip switches automatically) |
| <kbd>Q</kbd> (hold) | Marking menu: flick toward a tool and release |
| <kbd>S</kbd> <kbd>V</kbd> <kbd>G</kbd> <kbd>U</kbd> <kbd>T</kbd> | Select · transform · fill · shape · text |
| <kbd>[</kbd> / <kbd>]</kbd> | Brush size |
| <kbd>Space</kbd> + drag | Pan (also middle mouse, right mouse, pen barrel button) |
| <kbd>Space</kbd> + <kbd>Shift</kbd> + drag | Rotate view |
| Wheel / pinch | Zoom (two-finger trackpad scroll pans) |
| <kbd>F</kbd> / <kbd>1</kbd> / <kbd>R</kbd> / <kbd>M</kbd> | Fit (frames the drawing on an infinite canvas) · 100% · reset rotation · mirror |
| <kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd> | Undo / redo (touch: two-finger / three-finger tap) |
| <kbd>Shift</kbd>+<kbd>N</kbd> | New layer |
| <kbd>⌘S</kbd> · <kbd>⌘E</kbd> · <kbd>⇧⌘E</kbd> | Save now · quick PNG · export dialog |
| <kbd>P</kbd> | Predictive Stroke |
| <kbd>Tab</kbd> · <kbd>⌃⌘F</kbd> | Hide UI · full screen |

Every shortcut can be changed in Menu → Keyboard shortcuts.

## How it works

- **Engine.** TypeScript and raw WebGL2, with no canvas library. Pen input uses coalesced and predicted pointer events. Dabs are stamped (instanced) into a 16-bit stroke buffer, which is committed and dithered into 8-bit layers when the pen lifts.
- **Tiles.** Layers are sparse 256 × 256 copy-on-write tiles in texture-array pages. Undo swaps tile references, so it is instant at any canvas size. Tile keys are anchored to the content, so an infinite canvas can grow in any direction without touching tiles or undo history.
- **Composite.** Layers below and above the active one are pre-flattened into blend segments. One full-screen shader draws paper, layers, the live stroke, the selection's marching ants and the background pattern.
- **Off the main thread.** Flood fill runs in Rust → WASM SIMD inside a worker. PSD, TIFF and project files are encoded in a codec worker. Time-lapse uses WebCodecs.
- **No runtime dependencies** besides React and Zustand. The PSD, TIFF and WebM writers are our own.

Performance budgets (`tools/bench.mjs`, 4000 × 3000 on a retina screen):

| Metric | Result |
|---|---|
| JS frame time, worst | ≤ 1.5 ms |
| Stroke commit | ≤ 2 ms |
| Undo | < 1 ms |
| Long tasks while drawing | none |
| Open a 20-layer 4K project | ≈ 0.8 s |
| PSD export, same project | ≈ 2 s |

## Development

```sh
pnpm test                                   # engine unit tests (vitest)
pnpm typecheck
node tools/smoke-infinite.mjs <dev-url>     # infinite canvas, patterns, themes
node tools/smoke-phase4.mjs <dev-url>       # export/re-open every format, size, crop, marking menu, time-lapse
node tools/bench.mjs <dev-url>              # performance budgets
node tools/screenshots.mjs <dev-url>        # regenerate the README screenshots
node tools/smoke-ui.mjs <dev-url>           # UI smoke test: desktop + phone (touch)
node tools/ink-sheet.mjs <dev-url>          # Ink Studio sample sheet (docs/ink-studio.png)
node tools/make-icons.mjs                   # render public/icon.svg to the PWA icons
pnpm build:wasm                             # rebuild the Rust flood fill (needs wasm-pack)
```

The browser tools use `playwright-core` with a local Chrome. Notes for each build phase are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
