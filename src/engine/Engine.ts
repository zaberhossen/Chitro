import { jitterColor } from './brush/color';
import { type BrushSettings, type DocSample, isDirect, type RGB, type ToolId } from './brush/types';
import { type BlendMode, type DocGeometry, DocumentModel, type Layer, type LayerProps, type Tile, type TileChange, blendIndex } from './document/Document';
import { History, type HistoryEntry } from './history/History';
import { PressureCurve } from './input/pressure';
import { type RawSample, coalesced, isEraserTip, predicted, toRawSample } from './input/types';
import { type Affine, multiply, scale } from './math/affine';
import { type Rect, Renderer, type StrokeStyle } from './render/Renderer';
import { TILE_BYTES } from './render/TileAtlas';
import { Viewport } from './render/Viewport';
import { recognize, shapePoints, type Shape } from './stroke/predictive';
import { DabSink, StrokeBuilder } from './stroke/StrokeBuilder';
import { DEFAULT_TOOL_OPTIONS, type ToolOptions } from './tools/options';
import { Overlay } from './tools/Overlay';
import { type IRect, type MaskPatch, type SelectOp, SelectionMask } from './tools/SelectionMask';
import { SelectTool } from './tools/SelectTool';
import { FillTool } from './tools/FillTool';
import { TransformTool } from './tools/TransformTool';
import { Guides, type Snapper } from './tools/Guides';
import { ShapeTool } from './tools/ShapeTool';
import { TextTool } from './tools/TextTool';
import { pointsBBox, rasterize } from './tools/SelectionMask';
import { type M3, apply3, inv3 } from './math/homography';
import { FillClient, maskBounds } from './fill/FillClient';
import type { ToolHandler } from './tools/types';
import { TILE } from './document/Document';
import type { PatternKind } from './render/Renderer';

/** Infinite canvas growth: at least this many tiles per side at a time. */
const GROW_STEP = 4;
/** Infinite canvas limits: GPU memory grows with area (several canvas-size textures). */
const MAX_SIDE = 16384;
const MAX_AREA = 32 * 1024 * 1024;

export interface EngineStats {
  /** Pen samples per second while drawing (coalesced). */
  sampleHz: number;
  /** pointermove events per second while drawing. */
  eventHz: number;
  /** Average / worst JS frame time in ms over the last window. */
  frameMs: number;
  frameMaxMs: number;
  dabsPerFrame: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  pointerType: string;
  /** The tablet reports a constant 0.5 pressure (driver problem). */
  pressureStuck: boolean;
  historyMB: number;
  /** GPU memory held by tiles (live layers + undo). */
  tilesMB: number;
  strokeFormat: string;
}

export interface LayerInfo {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  locked: boolean;
  alphaLock: boolean;
  /** object URL of a small preview, if rendered yet */
  thumb?: string;
  empty: boolean;
}

export interface EngineEvents {
  view: { zoom: number; rotation: number; flipped: boolean };
  history: { canUndo: boolean; canRedo: boolean };
  color: RGB;
  stats: EngineStats;
  error: string;
  /** Layer stack, bottom → top. */
  layers: { layers: LayerInfo[]; activeId: string; selectedIds: string[]; paper: { color: RGB; visible: boolean } };
  /** Something the user should know (e.g. "layer is hidden"). */
  notice: string;
  /** The document changed in a way worth saving. */
  dirty: void;
  /** A tool change requested by the engine (e.g. after an eyedropper pick). */
  tool: ToolId;
  /** The canvas grew (infinite mode). */
  canvas: { width: number; height: number };
  selection: { active: boolean; bounds: IRect | null };
}

type Listener<K extends keyof EngineEvents> = (v: EngineEvents[K]) => void;

interface ActiveStroke {
  pointerId: number;
  mode: 'paint' | 'erase';
  style: StrokeStyle;
  pressures: Set<number>;
  pointerType: string;
  /** Smudge/blur/wet: writes straight into the layer instead of the stroke buffer. */
  direct: boolean;
  /** Centre of the last direct dab (smudge pulls paint from there). */
  prevDab: { x: number; y: number } | null;
  /** Document-space samples, kept for Predictive Stroke. */
  docPts: DocSample[];
}

type NavMode = 'pan' | 'zoom' | 'rotate';
interface NavDrag {
  pointerId: number;
  mode: NavMode;
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
}

export interface EngineOptions {
  width: number;
  height: number;
  /** Start without any layer (a loader will add them). */
  empty?: boolean;
}

export class Engine {
  readonly renderer: Renderer;
  readonly viewport: Viewport;
  readonly history: History;
  readonly doc: DocumentModel;
  private cachesDirty = true;
  private thumbs = new Map<string, string>();
  private thumbQueue = new Set<string>();
  private thumbTimer = 0;
  private thumbBusy = false;
  private thumbSrc: Rect | null = null;
  private destroyed = false;

  // settings
  tool: ToolId = 'brush';
  brush!: BrushSettings;
  eraser!: BrushSettings;
  color: RGB = [0.1, 0.1, 0.12];
  /** 0..100 */
  stabilizer = 0;
  /** Predictive Stroke: snap rough lines/circles/ellipses to clean shapes on pen-up. */
  predictive = false;
  private curve = new PressureCurve(1);

  // runtime
  private dpr = window.devicePixelRatio || 1;
  private raf = 0;
  private builder = new StrokeBuilder();
  private sink = new DabSink(8192);
  private predBuilder = new StrokeBuilder();
  private predSink = new DabSink(256);
  private pending: RawSample[] = [];
  private predictedSamples: RawSample[] = [];
  private stroke: ActiveStroke | null = null;
  private nav: NavDrag | null = null;
  private picking: number | null = null;
  private spaceDown = false;
  private altDown = false;
  private touches = new Map<number, { x: number; y: number }>();
  private touchTap: { start: number; count: number; moved: boolean } | null = null;
  private lastPenTime = -Infinity;
  /** What a finger does: 'auto' draws until a stylus shows up, then navigates. */
  private fingerMode: 'auto' | 'draw' | 'navigate' = 'auto';
  /** A finger that is drawing / using a tool like a pen (other fingers still navigate). */
  private finger: { id: number; start: number } | null = null;
  private rect: DOMRect;
  private cursorEl: HTMLDivElement;
  private hover: { x: number; y: number } | null = null;
  private listeners = new Map<keyof EngineEvents, Set<(v: never) => void>>();
  private ro: ResizeObserver;
  private disposers: (() => void)[] = [];

  // tools
  readonly overlay: Overlay;
  readonly selection: SelectionMask;
  toolOpts: ToolOptions = { ...DEFAULT_TOOL_OPTIONS };
  private handlers: Partial<Record<ToolId, ToolHandler>> = {};
  private toolPointer: number | null = null;
  private antsTimer = 0;
  private clipboard: { rect: Rect; data: Uint8Array } | null = null;
  private fills = new FillClient();
  /** A tool's live result sits in the stroke buffer (gradient drag, shape preview) inside this rect. */
  private preview: Rect | null = null;
  private busy = false;
  /** Transform in progress: pixels lifted from `src`, drawn into the stroke buffer inside `dest`. */
  private xf: { layer: Layer; src: Rect; dest: Rect | null; inv: M3 | null; group: Layer[] | null } | null = null;
  /** Multi-layer transform: these layers (bottom → top) are flattened into the active texture. */
  private xfGroup: Layer[] | null = null;
  /** Layers picked in the layer panel (always includes the active one). */
  private layerSel = new Set<string>();
  /** The active layer when `layerSel` was made: if the active layer changes any other way, the multi-selection lapses. */
  private layerSelFor = '';
  readonly guides: Guides;
  private guideDrag: { pointerId: number; fn: (p: [number, number]) => void } | null = null;
  /** The current stroke follows a ruler / ellipse / curve / perspective line. */
  private snap: Snapper | null = null;

  // stats
  private st = {
    samples: 0, events: 0, frames: 0, frameSum: 0, frameMax: 0, dabs: 0, since: performance.now(),
    pressure: 0, tiltX: 0, tiltY: 0, pointerType: '-', pressureStuck: false,
  };

  constructor(public canvas: HTMLCanvasElement, opts: EngineOptions) {
    this.renderer = new Renderer(canvas, opts.width, opts.height);
    this.viewport = new Viewport(opts.width, opts.height);
    this.history = new History(1024 * 1024 * 1024, 300, () => {
      this.emit('history', { canUndo: this.history.canUndo, canRedo: this.history.canRedo });
      this.emit('dirty', undefined);
    });
    this.doc = new DocumentModel(opts.width, opts.height, this.renderer.atlas);
    if (!opts.empty) {
      const first = this.doc.createLayer('Layer 1');
      this.doc.insertLayer(first, 0);
      this.doc.activeId = first.id;
    }

    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';
    this.rect = canvas.getBoundingClientRect();

    this.cursorEl = document.createElement('div');
    Object.assign(this.cursorEl.style, {
      position: 'absolute', left: '0', top: '0', pointerEvents: 'none', borderRadius: '50%',
      border: '1px solid rgba(255,255,255,0.9)', boxShadow: '0 0 0 1px rgba(0,0,0,0.6)',
      display: 'none', willChange: 'transform', zIndex: '1',
    } satisfies Partial<CSSStyleDeclaration>);
    canvas.parentElement?.appendChild(this.cursorEl);
    this.overlay = new Overlay(canvas.parentElement ?? document.body);
    this.selection = new SelectionMask(opts.width, opts.height);
    this.handlers = {
      select: new SelectTool(this), fill: new FillTool(this), transform: new TransformTool(this),
      shape: new ShapeTool(this), text: new TextTool(this),
    };
    this.guides = new Guides(this);

    this.ro = new ResizeObserver((entries) => this.onResize(entries[0]));
    try {
      this.ro.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      this.ro.observe(canvas);
    }

    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opt?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn as EventListener, opt);
      this.disposers.push(() => el.removeEventListener(type, fn as EventListener, opt));
    };
    on(canvas, 'pointerdown', (e) => this.onPointerDown(e));
    on(canvas, 'pointermove', (e) => this.onPointerMove(e));
    on(canvas, 'pointerup', (e) => this.onPointerUp(e));
    on(canvas, 'pointercancel', (e) => this.onPointerUp(e, true));
    on(canvas, 'pointerleave', () => { this.hover = null; this.updateCursor(); });
    on(canvas, 'lostpointercapture', (e) => this.onPointerUp(e, true));
    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(canvas, 'wheel', (e) => this.onWheel(e), { passive: false });
    // Safari: trackpad two-finger rotate arrives only as gesture events (Chrome sends nothing).
    // Zoom still comes through ctrl+wheel, so only the rotation is used here.
    let gestureRot = 0;
    const gesture = (e: Event, start: boolean) => {
      e.preventDefault();
      if (this.touches.size) return; // touch screens rotate through pointer events
      const deg = (e as Event & { rotation?: number }).rotation ?? 0;
      if (start) { gestureRot = 0; return; }
      const d = deg - gestureRot;
      gestureRot = deg;
      if (!d) return;
      this.rect = this.canvas.getBoundingClientRect();
      const ge = e as Event & { clientX?: number; clientY?: number };
      const x = ge.clientX !== undefined ? ge.clientX - this.rect.left : this.viewport.screenW / 2;
      const y = ge.clientY !== undefined ? ge.clientY - this.rect.top : this.viewport.screenH / 2;
      this.viewport.rotateAt((d * Math.PI) / 180, x, y);
      this.viewChanged();
    };
    on(canvas, 'gesturestart' as keyof HTMLElementEventMap, (e) => gesture(e, true), { passive: false });
    on(canvas, 'gesturechange' as keyof HTMLElementEventMap, (e) => gesture(e, false), { passive: false });
    on(window, 'keydown', (e) => this.onKey(e, true));
    on(window, 'keyup', (e) => this.onKey(e, false));
    on(window, 'blur', () => { this.spaceDown = false; this.altDown = false; this.updateCursor(); });
    on(canvas, 'webglcontextlost' as keyof HTMLElementEventMap, (e) => {
      e.preventDefault();
      this.emit('error', 'The GPU context was lost. Save your work and reload the page.');
    });

    this.statsTimer = window.setInterval(() => this.flushStats(), 250);
  }

  private statsTimer: number;

  // ───────────────────────────── infinite canvas & pattern ─────────────────────────────

  /** Infinite canvas: grows when you pan or draw past its edge. */
  infinite = false;
  private growTimer = 0;
  private growLimitShown = false;

  setInfinite(v: boolean) {
    this.infinite = v;
    this.renderer.infinite = v;
    if (v) this.ensureCanvasCovers();
    this.requestRender();
  }

  /** Colour behind the canvas (follows the UI theme). */
  setBackdrop(c: RGB) {
    this.renderer.backdrop = c;
    this.requestRender();
  }

  setPattern(kind: PatternKind, spacing = this.renderer.pattern.spacing) {
    this.renderer.pattern = { kind, spacing };
    this.requestRender();
  }

  /**
   * Infinite mode: grow the canvas so it covers the view plus a margin.
   * Zoomed far out, only what you'd see at 35% counts, so zooming out alone
   * doesn't balloon the canvas. Returns true if it grew.
   */
  ensureCanvasCovers(): boolean {
    clearTimeout(this.growTimer);
    if (!this.infinite || this.destroyed || this.viewport.screenW <= 1) return false; // no view yet
    if (this.stroke || this.toolPointer !== null || this.busy || this.xf || this.preview || this.nav || this.touches.size) {
      this.growTimer = window.setTimeout(() => this.ensureCanvasCovers(), 300); // try again when idle
      return false;
    }
    const vp = this.viewport;
    const k = Math.min(1, vp.zoom / 0.35);
    const cx = vp.screenW / 2, cy = vp.screenH / 2;
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => vp.screenToDoc(cx + a * cx * k, cy + b * cy * k));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const W = this.doc.width, H = this.doc.height;
    const need = (n: number) => (n <= 0 ? 0 : Math.max(GROW_STEP, Math.ceil(n / TILE)));
    const want = [need(TILE - Math.min(...xs)), need(TILE - Math.min(...ys)), need(Math.max(...xs) + TILE - W), need(Math.max(...ys) + TILE - H)];
    if (!want.some(Boolean)) return false;
    const g = want.slice(); // left, top, right, bottom
    const maxSide = Math.min(this.renderer.maxTex, MAX_SIDE);
    const trim = (i: number, j: number, size: number) => {
      while (size + (g[i] + g[j]) * TILE > maxSide && (g[i] || g[j])) g[g[i] >= g[j] ? i : j]--;
    };
    trim(0, 2, W);
    trim(1, 3, H);
    while ((W + (g[0] + g[2]) * TILE) * (H + (g[1] + g[3]) * TILE) > MAX_AREA && g.some(Boolean)) {
      g[g.indexOf(Math.max(...g))]--;
    }
    const limited = g.some((v, i) => v < want[i] && want[i] - v >= GROW_STEP - 1 && v === 0);
    if (limited && !this.growLimitShown) {
      this.growLimitShown = true;
      this.emit('notice', `The infinite canvas reached its size limit (${W}×${H}).`);
    }
    if (!g.some(Boolean)) return false;
    this.growCanvas(g[0], g[1], g[2], g[3]);
    return true;
  }

  private growCanvas(l: number, t: number, r: number, b: number) {
    const dx = l * TILE, dy = t * TILE;
    this.doc.grow(l, t, r, b);
    const { width: W, height: H } = this.doc;
    this.renderer.resizeDoc(W, H);
    this.viewport.shiftDoc(dx, dy, W, H);
    this.selection.resize(W, H, dx, dy);
    this.renderer.setSelection(this.selection.data);
    this.guides.shift(dx, dy);
    if (this.clipboard) this.clipboard.rect = { ...this.clipboard.rect, x: this.clipboard.rect.x + dx, y: this.clipboard.rect.y + dy };
    this.renderer.patternOrigin = [this.doc.originX * TILE, this.doc.originY * TILE];
    this.cachesDirty = true;
    this.emit('canvas', { width: W, height: H });
    this.emit('dirty', undefined);
    this.viewChanged();
  }

  /** A canvas-size mask saved at `geo`, placed into the current (possibly grown) canvas. */
  private fitMask(d: Uint8Array | null, geo: DocGeometry): Uint8Array | null {
    const { width: W, height: H, originX, originY } = this.doc;
    if (!d || (geo.width === W && geo.height === H)) return d;
    return SelectionMask.remap(d, geo.width, geo.height, W, H, (geo.originX - originX) * TILE, (geo.originY - originY) * TILE);
  }

  /** Bounds of everything visible (canvas px), padded; null when blank. Pixel-tight. */
  async contentRect(pad = 48): Promise<Rect | null> {
    const box = this.tileBounds();
    if (!box) return null;
    this.ensureCaches();
    const img = await this.renderer.flatten(box.w, box.h, this.activeState(), false, box);
    const d = img.data;
    let a0 = box.w, b0 = box.h, a1 = -1, b1 = -1;
    for (let y = 0; y < box.h; y++) {
      for (let x = 0; x < box.w; x++) {
        if (d[(y * box.w + x) * 4 + 3] > 2) {
          if (x < a0) a0 = x; if (x > a1) a1 = x;
          if (y < b0) b0 = y; if (y > b1) b1 = y;
        }
      }
    }
    if (a1 < 0) return null;
    const X0 = Math.max(0, box.x + a0 - pad), Y0 = Math.max(0, box.y + b0 - pad);
    const X1 = Math.min(this.doc.width, box.x + a1 + 1 + pad), Y1 = Math.min(this.doc.height, box.y + b1 + 1 + pad);
    return { x: X0, y: Y0, w: X1 - X0, h: Y1 - Y0 };
  }

  // ───────────────────────────── public API ─────────────────────────────

  on<K extends keyof EngineEvents>(type: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn as (v: never) => void);
    return () => set.delete(fn as (v: never) => void);
  }

  setBrush(b: BrushSettings) { this.brush = { ...b }; this.updateCursor(); }
  setEraser(b: BrushSettings) { this.eraser = { ...b }; this.updateCursor(); }
  setTool(t: ToolId) {
    if (t === this.tool) return;
    this.handler()?.deactivate?.();
    this.tool = t;
    if (t === 'transform') void this.xfTool.activate();
    this.updateCursor();
  }
  private get xfTool() {
    return this.handlers.transform as TransformTool;
  }
  setToolOptions(o: Partial<ToolOptions>) {
    const kindChanged = o.selectKind !== undefined && o.selectKind !== this.toolOpts.selectKind;
    if (kindChanged) this.handlers.select?.cancel();
    this.toolOpts = { ...this.toolOpts, ...o };
    this.handler()?.redraw?.();
    this.guides.draw();
  }
  private handler(): ToolHandler | undefined {
    return this.handlers[this.tool];
  }
  setColor(c: RGB) { this.color = c; }
  setStabilizer(v: number) { this.stabilizer = v; }
  setPredictive(v: boolean) { this.predictive = v; }
  setFingerMode(m: 'auto' | 'draw' | 'navigate') { this.fingerMode = m; }

  private fingerDraws() {
    return this.fingerMode === 'draw' || (this.fingerMode === 'auto' && this.lastPenTime === -Infinity);
  }

  /** A second finger landed early in a finger stroke: drop the stroke, it's a pinch / two-finger tap. */
  private abortFinger() {
    const f = this.finger;
    if (!f) return;
    this.finger = null;
    if (this.stroke?.pointerId === f.id) this.endStroke(true);
    if (this.toolPointer === f.id) { this.toolPointer = null; this.handler()?.cancel(); }
    if (this.picking === f.id) this.picking = null;
    if (this.guideDrag?.pointerId === f.id) this.guideDrag = null;
    if (this.nav?.pointerId === f.id) this.nav = null;
  }
  setPressureCurve(firmness: number, minPressure = 0) { this.curve.set(firmness, minPressure); }
  setPaper(c: RGB, visible = this.renderer.paperVisible) {
    this.renderer.paper = c;
    this.renderer.paperVisible = visible;
    this.cachesDirty = true; // the paper is the bottom of the blend chain
    this.requestRender();
    this.emitLayers();
    this.emit('dirty', undefined);
  }

  get paper() {
    return { color: this.renderer.paper, visible: this.renderer.paperVisible };
  }

  undo() {
    // Undo while transforming = cancel the transform.
    if (this.xf) { this.xfTool.finish(false); return; }
    if (!this.stroke && this.history.undo()) this.requestRender();
  }
  redo() { if (!this.stroke && this.history.redo()) this.requestRender(); }

  /** Clear the active layer (undoable). */
  clear() {
    const l = this.doc.active;
    if (!l || this.refuseLocked(l) || this.stroke) return;
    if (this.selection.active) {
      const r = this.selection.bounds!;
      this.ensureCaches();
      this.renderer.clearSelected(r);
      this.writeBackRect(l, r, (before) => !!before);
      return;
    }
    const changes: TileChange[] = [...l.tiles.entries()].map(([key, before]) => ({ key, before, after: null }));
    if (changes.length) this.pushTileEdit(l, changes);
  }

  // ───────────────────────────── layers ─────────────────────────────

  get layers(): readonly Layer[] {
    return this.doc.layers;
  }

  setActiveLayer(id: string) {
    if (this.stroke || !this.doc.byId(id)) return;
    if (id === this.doc.activeId) {
      if (this.layerSel.size > 1) { this.layerSel.clear(); this.emitLayers(); }
      return;
    }
    if (this.xf) this.xfTool.finish(true);
    this.layerSel.clear();
    this.doc.activeId = id;
    this.structureChanged(false);
  }

  /** Selected layers, bottom → top (the active layer is always one of them). */
  get selectedLayers(): Layer[] {
    const multi = this.layerSelFor === this.doc.activeId;
    return this.doc.layers.filter((l) => l.id === this.doc.activeId || (multi && this.layerSel.has(l.id)));
  }

  /**
   * Add or remove a layer from the multi-selection (⌘/Ctrl-click). An added
   * layer becomes active; removing the active one hands that to the top remaining one.
   */
  toggleLayerSelected(id: string) {
    if (this.stroke || !this.doc.byId(id)) return;
    if (this.xf) this.xfTool.finish(true);
    const sel = new Set(this.selectedLayers.map((l) => l.id));
    if (sel.has(id)) {
      if (sel.size === 1) return;
      sel.delete(id);
      if (id === this.doc.activeId) this.doc.activeId = this.doc.layers.filter((l) => sel.has(l.id)).at(-1)!.id;
    } else {
      sel.add(id);
      this.doc.activeId = id;
    }
    this.layerSel = sel;
    this.layerSelFor = this.doc.activeId;
    this.structureChanged(false);
  }

  /** Select every layer between the active one and `id` (Shift-click). */
  selectLayerRange(id: string) {
    if (this.stroke || !this.doc.byId(id)) return;
    if (this.xf) this.xfTool.finish(true);
    const a = this.doc.activeIndex, b = this.doc.indexOf(id);
    const [i0, i1] = a < b ? [a, b] : [b, a];
    this.layerSel = new Set(this.doc.layers.slice(i0, i1 + 1).map((l) => l.id));
    this.layerSelFor = this.doc.activeId;
    this.emitLayers();
  }

  addLayer(): Layer {
    const l = this.doc.createLayer();
    this.insertLayerUndoable(l, this.doc.activeIndex + 1);
    return l;
  }

  duplicateLayer(id = this.doc.activeId) {
    const src = this.doc.byId(id);
    if (!src) return;
    this.insertLayerUndoable(this.doc.duplicateLayer(src), this.doc.indexOf(id) + 1);
  }

  deleteLayer(id = this.doc.activeId) {
    const l = this.doc.byId(id);
    if (!l || this.stroke) return;
    const index = this.doc.indexOf(id);
    const prevActive = this.doc.activeId;
    const apply = () => {
      this.doc.removeLayer(l);
      if (!this.doc.layers.length) {
        // Never leave the document without a layer.
        const blank = this.doc.createLayer('Layer 1');
        this.doc.insertLayer(blank, 0);
        replacement = blank;
      }
      if (this.doc.activeId === l.id) this.doc.activeId = this.doc.layers[Math.max(0, index - 1)].id;
      this.structureChanged(true);
    };
    let replacement: Layer | null = null;
    apply();
    this.history.push({
      bytes: l.tiles.size * TILE_BYTES,
      undo: () => {
        if (replacement) this.doc.removeLayer(replacement);
        this.doc.insertLayer(l, index);
        this.doc.activeId = prevActive;
        this.structureChanged(true);
      },
      redo: () => { replacement = null; apply(); },
      dispose: (applied) => { if (applied) this.doc.releaseLayer(l); },
    });
  }

  /** Move a layer to a new index in the bottom → top stack. */
  moveLayer(id: string, to: number) {
    const from = this.doc.indexOf(id);
    to = Math.max(0, Math.min(this.doc.layers.length - 1, to));
    if (from < 0 || from === to || this.stroke) return;
    const run = (a: number, b: number) => { this.doc.moveLayer(a, b); this.structureChanged(true); };
    run(from, to);
    this.history.push({ bytes: 64, undo: () => run(to, from), redo: () => run(from, to), dispose: () => {} });
  }

  /** Change name / visibility / opacity. Rapid changes to the same prop merge into one undo step. */
  setLayerProps(id: string, patch: Partial<LayerProps>) {
    const l = this.doc.byId(id);
    if (!l) return;
    const before: Partial<LayerProps> = {};
    for (const k of Object.keys(patch) as (keyof LayerProps)[]) (before as Record<string, unknown>)[k] = l[k];
    const set = (v: Partial<LayerProps>) => { Object.assign(l, v); this.structureChanged(true); };
    set(patch);
    const entry: HistoryEntry & { after: Partial<LayerProps> } = {
      bytes: 64,
      after: patch,
      undo: () => set(before),
      redo: () => set(entry.after),
      dispose: () => {},
      mergeKey: `props:${id}:${Object.keys(patch).sort().join(',')}`,
      merge: (next) => { entry.after = (next as typeof entry).after; },
    };
    this.history.push(entry);
  }

  /** Merge a layer into the one below it (blend mode and opacity baked in). */
  mergeDown(id = this.doc.activeId) {
    const i = this.doc.indexOf(id);
    if (this.stroke || i < 0) return;
    if (i === 0) return this.emit('notice', 'There is no layer below to merge into.');
    const upper = this.doc.layers[i];
    const lower = this.doc.layers[i - 1];
    if (this.refuseLocked(lower) || this.refuseLocked(upper)) return;
    const merged = this.bake([lower, upper], lower);
    const next = this.doc.layers.slice();
    next.splice(i - 1, 2, merged);
    this.replaceStack(next, merged.id);
  }

  /** Merge every visible layer into one (hidden layers stay as they are). */
  mergeVisible() {
    const vis = this.doc.layers.filter((l) => l.visible);
    if (this.stroke || vis.length < 2) return;
    const merged = this.bake(vis, vis[0]);
    const top = this.doc.layers.indexOf(vis[vis.length - 1]);
    const next = this.doc.layers.filter((l, i) => !vis.includes(l) || i === top).map((l) => (l === vis[vis.length - 1] ? merged : l));
    this.replaceStack(next, merged.id);
  }

  /** One layer from everything visible; hidden layers are discarded. */
  flattenImage() {
    const vis = this.doc.layers.filter((l) => l.visible);
    if (this.stroke || !vis.length || (vis.length === 1 && this.doc.layers.length === 1)) return;
    const merged = this.bake(vis, vis[0]);
    this.replaceStack([merged], merged.id);
  }

  /** Render `layers` (with their opacity and blend modes) into one new layer. */
  private bake(layers: Layer[], like: Layer): Layer {
    const R = this.renderer;
    const target = R.composeLayers(layers, this.doc);
    const out: Layer = { ...this.doc.createLayer(like.name), visible: like.visible, blend: like.blend, alphaLock: like.alphaLock };
    const keys = new Set<number>();
    for (const l of layers) for (const k of l.tiles.keys()) keys.add(k);
    for (const key of keys) {
      const [tx, ty] = this.doc.tileXY(key);
      this.doc.setTile(out, key, { uid: this.doc.nextUid(), slice: R.writeBackTile(tx, ty, target) });
    }
    return out;
  }

  /** Swap the whole layer stack in one undo step (merge / flatten). */
  private replaceStack(next: Layer[], activeId: string) {
    const prev = this.doc.layers.slice();
    const prevActive = this.doc.activeId;
    const removed = prev.filter((l) => !next.includes(l));
    const added = next.filter((l) => !prev.includes(l));
    const apply = (arr: Layer[], act: string) => {
      this.doc.layers = arr.slice();
      this.doc.activeId = act;
      for (const l of arr) this.thumbQueue.add(l.id);
      this.structureChanged(true);
      this.layerPixelsChanged(arr[0]);
    };
    apply(next, activeId);
    this.history.push({
      bytes: added.reduce((n, l) => n + l.tiles.size * TILE_BYTES, 0),
      undo: () => apply(prev, prevActive),
      redo: () => apply(next, activeId),
      dispose: (applied) => { for (const l of applied ? removed : added) this.doc.releaseLayer(l); },
    });
  }

  // ───────────────────────────── selection ─────────────────────────────

  /** Change the selection as one undo step. */
  private changeSelection(mutate: () => void) {
    if (this.stroke) return;
    const before = this.selection.clone();
    mutate();
    const after = this.selection.clone();
    const geo = this.doc.geometry;
    const show = (d: Uint8Array | null) => {
      this.selection.restore(this.fitMask(d, geo));
      this.selectionChanged();
    };
    show(after);
    this.history.push({
      bytes: (before?.length ?? 0) + (after?.length ?? 0),
      undo: () => show(before),
      redo: () => show(after),
      dispose: () => {},
    });
  }

  private selectionChanged() {
    this.renderer.setSelection(this.selection.data);
    clearInterval(this.antsTimer);
    if (this.selection.active) {
      this.antsTimer = window.setInterval(() => { this.renderer.antsPhase = (this.renderer.antsPhase + 1) % 2; this.requestRender(); }, 160);
    }
    this.emit('selection', { active: this.selection.active, bounds: this.selection.bounds });
    this.requestRender();
  }

  /** Pixels a fill / wand looks at: the active layer, or everything visible. */
  private async samplePixels(all: boolean): Promise<Uint8Array> {
    this.ensureCaches();
    const R = this.renderer;
    return all
      ? R.readComposite(this.activeState())
      : R.readRegion(R.active, { x: 0, y: 0, w: this.doc.width, h: this.doc.height });
  }

  /** Run the WASM flood fill from a document point. */
  private async regionAt(p: [number, number], tolerance: number, all: boolean, gap = 0, expand = 0) {
    const x = Math.floor(p[0]), y = Math.floor(p[1]);
    const { width, height } = this.doc;
    if (x < 0 || y < 0 || x >= width || y >= height || this.busy) return null;
    this.busy = true;
    try {
      const rgba = await this.samplePixels(all);
      const { mask } = await this.fills.fill({ rgba, width, height, x, y, tolerance: tolerance / 100, gap, expand, contiguous: true });
      return mask;
    } catch (err) {
      this.emit('notice', `Fill failed: ${(err as Error).message}`);
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** Magic wand: select the similar-coloured region around `p`. */
  async magicWand(p: [number, number], op: SelectOp) {
    const o = this.toolOpts;
    const mask = await this.regionAt(p, o.wandTolerance, o.wandSampleAll);
    if (!mask) return;
    this.applySelection({ rect: { x: 0, y: 0, w: this.doc.width, h: this.doc.height }, data: mask }, op);
  }

  /** Bucket fill with the current colour at `p`. */
  async floodFill(p: [number, number]) {
    const l = this.doc.active;
    if (!l || this.stroke || this.refuseLocked(l)) return;
    if (!l.visible) return this.emit('notice', 'This layer is hidden. Show it to fill on it.');
    const o = this.toolOpts;
    const mask = await this.regionAt(p, o.fillTolerance, o.fillSampleAll, o.fillGap, o.fillExpand);
    if (!mask) return;
    const b = maskBounds(mask, this.doc.width, this.doc.height);
    if (!b) return;
    const crop = new Uint8Array(b.w * b.h);
    for (let y = 0; y < b.h; y++) crop.set(mask.subarray((b.y + y) * this.doc.width + b.x, (b.y + y) * this.doc.width + b.x + b.w), y * b.w);
    this.renderer.drawIntoStroke(b, crop, this.color);
    this.commitBuffer(b);
    this.renderer.clearStroke(b);
  }

  /** Live gradient preview in the stroke buffer. */
  previewGradient(a: [number, number], b: [number, number], radial: boolean) {
    const l = this.doc.active;
    if (!l || this.stroke) return;
    if (!this.preview && this.refuseLocked(l)) return;
    const r = this.selection.bounds ?? { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
    this.preview = r;
    this.renderer.drawGradient(r, a, b, radial, this.color);
    this.requestRender();
  }

  /** Commit (or throw away) whatever a tool previewed in the stroke buffer. */
  endPreview(commit: boolean) {
    const r = this.preview;
    if (!r) return;
    this.preview = null;
    if (commit) this.commitBuffer(r);
    this.renderer.clearStroke(r);
    this.requestRender();
  }

  applySelection(patch: MaskPatch, op: SelectOp) { this.changeSelection(() => this.selection.apply(patch, op)); }
  selectAll() { this.changeSelection(() => this.selection.selectAll()); }
  deselect() { if (this.selection.active) this.changeSelection(() => this.selection.clear()); }
  invertSelection() { this.changeSelection(() => this.selection.invert()); }

  /** Bounding box of the active layer's painted tiles. */
  private layerBounds(l: Layer): Rect | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const key of l.tiles.keys()) {
      const [tx, ty] = this.doc.tileXY(key);
      x0 = Math.min(x0, tx * TILE); y0 = Math.min(y0, ty * TILE);
      x1 = Math.max(x1, (tx + 1) * TILE); y1 = Math.max(y1, (ty + 1) * TILE);
    }
    return x1 < 0 ? null : this.clampRect(x0, y0, x1, y1);
  }

  /** Copy the selected pixels of the active layer (the whole layer with no selection). */
  async copy(): Promise<boolean> {
    const l = this.doc.active;
    const r = this.selection.bounds ?? (l && this.layerBounds(l));
    if (!l || !r || this.stroke) return false;
    this.ensureCaches();
    const data = await this.renderer.readRegion(this.renderer.extractSelected(r), r);
    this.clipboard = { rect: { ...r }, data };
    this.emit('notice', 'Copied');
    return true;
  }

  async cut() {
    const l = this.doc.active;
    if (!l || this.refuseLocked(l)) return;
    if (await this.copy()) this.clear();
  }

  /** Paste as a new layer, in place. */
  paste(): boolean {
    if (!this.clipboard) return false;
    this.addImageLayer('Pasted', this.clipboard.rect, this.clipboard.data);
    return true;
  }

  get hasClipboard() {
    return !!this.clipboard;
  }

  /**
   * Import an image as a new layer, centred in the view and scaled down to
   * fit the document if needed. Then switch to Transform to place it.
   */
  importImage(img: ImageBitmap | HTMLImageElement, name = 'Image') {
    const { width: W, height: H } = this.doc;
    const iw = img.width, ih = img.height;
    const k = Math.min(1, (W * 0.9) / iw, (H * 0.9) / ih);
    const w = Math.max(1, Math.round(iw * k)), h = Math.max(1, Math.round(ih * k));
    const [cx, cy] = this.viewport.screenToDoc(this.viewport.screenW / 2, this.viewport.screenH / 2);
    const x = Math.round(Math.min(W - w, Math.max(0, cx - w / 2)));
    const y = Math.round(Math.min(H - h, Math.max(0, cy - h / 2)));
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    this.addImageLayer(name, { x, y, w, h }, premultiply(px));
  }

  /** New layer holding `data` (premultiplied RGBA, rect-sized, top row first) at `rect`. */
  addImageLayer(name: string, rect: Rect, data: Uint8Array) {
    if (this.stroke) return;
    const l = this.doc.createLayer(name);
    for (const key of this.doc.tilesInRect(rect.x, rect.y, rect.w, rect.h)) {
      const [tx, ty] = this.doc.tileXY(key);
      const buf = new Uint8Array(TILE * TILE * 4);
      let any = false;
      const x0 = Math.max(rect.x, tx * TILE), x1 = Math.min(rect.x + rect.w, (tx + 1) * TILE);
      const y0 = Math.max(rect.y, ty * TILE), y1 = Math.min(rect.y + rect.h, (ty + 1) * TILE);
      for (let y = y0; y < y1; y++) {
        const src = ((y - rect.y) * rect.w + (x0 - rect.x)) * 4;
        const row = data.subarray(src, src + (x1 - x0) * 4);
        buf.set(row, ((y - ty * TILE) * TILE + (x0 - tx * TILE)) * 4);
        if (!any) for (let i = 3; i < row.length; i += 4) if (row[i]) { any = true; break; }
      }
      if (!any) continue;
      this.doc.setTile(l, key, { uid: this.doc.nextUid(), slice: this.renderer.uploadTile(buf) });
    }
    this.insertLayerUndoable(l, this.doc.activeIndex + 1);
    this.layerPixelsChanged(l);
  }

  /**
   * The active texture already holds new pixels inside `r`: copy those tiles
   * into fresh slices and record one undo step. `include` filters tiles by
   * their previous content (e.g. skip tiles that were empty for erasing).
   */
  private writeBackRect(l: Layer, r: Rect, include: (before: Tile | null) => boolean = () => true) {
    const R = this.renderer;
    const changes: TileChange[] = [];
    for (const key of this.doc.tilesInRect(r.x, r.y, r.w, r.h)) {
      const before = l.tiles.get(key) ?? null;
      if (!include(before)) continue;
      const [tx, ty] = this.doc.tileXY(key);
      changes.push({ key, before, after: { uid: this.doc.nextUid(), slice: R.writeBackTile(tx, ty) } });
    }
    if (!changes.length) return;
    // The active texture already holds the result; skip reloading tiles into it.
    const wasDirty = this.cachesDirty;
    this.cachesDirty = true;
    this.pushTileEdit(l, changes);
    this.cachesDirty = wasDirty;
  }

  /** Transform tool buttons (flip / rotate / commit / cancel). */
  transformAction(a: 'flipH' | 'flipV' | 'rot90' | 'commit' | 'cancel') {
    this.xfTool.action(a);
  }

  /** Lift the selection (or the whole layer) for transforming. Returns the lifted rect. */
  async transformBegin(): Promise<Rect | null> {
    const l = this.doc.active;
    const back = (msg: string) => { this.emit('notice', msg); this.emit('tool', 'brush'); return null; };
    if (!l || this.stroke || this.xf) return null;
    const group = this.selectedLayers.filter((x) => x.visible);
    if (group.length > 1) return this.transformBeginGroup(group, back);
    if (l.locked) return back(`“${l.name}” is locked.`);
    if (!l.visible) return back('This layer is hidden.');
    const r0 = this.selection.bounds ?? this.layerBounds(l);
    if (!r0) return back('Nothing to transform on this layer.');
    this.ensureCaches();
    const R = this.renderer;
    const px = await R.readRegion(R.extractSelected(r0), r0);
    if (this.doc.active !== l || this.tool !== 'transform') return null;
    // Tight bounds of what's actually there.
    let x0 = r0.w, y0 = r0.h, x1 = -1, y1 = -1;
    for (let y = 0; y < r0.h; y++) for (let x = 0; x < r0.w; x++) {
      if (px[(y * r0.w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
    if (x1 < 0) return back('Nothing to transform here.');
    const r = { x: r0.x + x0, y: r0.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    R.liftFloat(r);
    R.hasSelection = false; // the box replaces the ants while transforming
    this.xf = { layer: l, src: r, dest: null, inv: null, group: null };
    this.requestRender();
    return r;
  }

  /** Lift several layers at once: they preview as one flattened group and commit layer by layer. */
  private async transformBeginGroup(group: Layer[], back: (msg: string) => null): Promise<Rect | null> {
    const locked = group.find((x) => x.locked);
    if (locked) return back(`“${locked.name}” is locked.`);
    let r0: Rect | null = null;
    for (const x of group) r0 = unionRect(r0, this.layerBounds(x));
    if (this.selection.bounds) r0 = r0 && intersectRect(r0, this.selection.bounds);
    if (!r0) return back('Nothing to transform on these layers.');
    const R = this.renderer;
    this.xfGroup = group;
    this.cachesDirty = true;
    this.ensureCaches();
    const px = await R.readRegion(R.extractSelected(r0), r0);
    if (this.tool !== 'transform' || this.xf || this.xfGroup !== group) {
      if (this.xfGroup === group && !this.xf) { this.xfGroup = null; this.cachesDirty = true; this.requestRender(); }
      return null;
    }
    let x0 = r0.w, y0 = r0.h, x1 = -1, y1 = -1;
    for (let y = 0; y < r0.h; y++) for (let x = 0; x < r0.w; x++) {
      if (px[(y * r0.w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
    if (x1 < 0) {
      this.xfGroup = null;
      this.cachesDirty = true;
      this.requestRender();
      return back('Nothing to transform here.');
    }
    const r = { x: r0.x + x0, y: r0.y + y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    R.liftFloat(r);
    R.hasSelection = false;
    this.xf = { layer: group[group.length - 1], src: r, dest: null, inv: null, group };
    this.requestRender();
    return r;
  }

  /** Redraw the lifted pixels through `inv` (document px → float px) inside `dest`. */
  transformUpdate(inv: M3, dest: Rect | null) {
    if (!this.xf) return;
    this.renderer.drawFloat(inv, dest, this.xf.dest);
    this.xf.dest = dest;
    this.xf.inv = inv;
    this.requestRender();
  }

  transformEnd(commit: boolean) {
    const xf = this.xf;
    if (!xf) return;
    if (xf.group) return this.transformEndGroup(xf as typeof xf & { group: Layer[] }, commit);
    this.xf = null;
    const R = this.renderer;
    if (commit && xf.dest) {
      R.commitStroke(xf.dest, 'paint', 1, false);
      const u = xf.src, d = xf.dest;
      const x0 = Math.min(u.x, d.x), y0 = Math.min(u.y, d.y);
      const all = { x: x0, y: y0, w: Math.max(u.x + u.w, d.x + d.w) - x0, h: Math.max(u.y + u.h, d.y + d.h) - y0 };
      this.writeBackRect(xf.layer, all);
      // The selection described the old place: drop it.
      this.selection.clear();
      this.selectionChanged();
    } else {
      if (xf.dest) R.clearStroke(xf.dest);
      // The layer's tiles never changed: reload the lifted area from them.
      for (const key of this.doc.tilesInRect(xf.src.x, xf.src.y, xf.src.w, xf.src.h)) {
        const [tx, ty] = this.doc.tileXY(key);
        R.loadTileIntoActive(tx, ty, xf.layer.tiles.get(key)?.slice ?? null);
      }
      R.setSelection(this.selection.data);
    }
    R.dropFloat();
    this.emit('tool', 'brush');
    this.requestRender();
  }

  /**
   * Finish a group transform. Commit replays the same transform on each layer
   * on its own (so blend modes and opacity stay per layer) and records one undo step.
   */
  private transformEndGroup(xf: { src: Rect; dest: Rect | null; inv: M3 | null; group: Layer[] }, commit: boolean) {
    this.xf = null;
    const R = this.renderer;
    if (xf.dest) R.clearStroke(xf.dest);
    R.dropFloat();
    if (commit && xf.dest && xf.inv) {
      const fwd = inv3(xf.inv); // float px → document px
      const sel = this.selection.bounds !== null;
      const edits: { l: Layer; changes: TileChange[] }[] = [];
      for (const l of xf.group) {
        const part = intersectRect(xf.src, this.layerBounds(l));
        if (!part) continue;
        // Where this layer's pixels land: its part of the box, transformed.
        const pts = [[part.x, part.y], [part.x + part.w, part.y], [part.x + part.w, part.y + part.h], [part.x, part.y + part.h]]
          .map(([x, y]) => apply3(fwd, x - xf.src.x, y - xf.src.y));
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const dest = intersectRect(xf.dest, this.clampRect(Math.floor(Math.min(...xs)) - 1, Math.floor(Math.min(...ys)) - 1, Math.ceil(Math.max(...xs)) + 1, Math.ceil(Math.max(...ys)) + 1));
        R.loadLayerIntoActive(l, this.doc);
        R.hasSelection = sel;
        R.liftFloat(xf.src);
        R.hasSelection = false;
        if (dest) {
          R.drawFloat(xf.inv, dest, null);
          R.commitStroke(dest, 'paint', 1, false);
        }
        R.dropFloat();
        const all = unionRect(part, dest)!;
        const changes: TileChange[] = [];
        for (const key of this.doc.tilesInRect(all.x, all.y, all.w, all.h)) {
          const [tx, ty] = this.doc.tileXY(key);
          changes.push({ key, before: l.tiles.get(key) ?? null, after: { uid: this.doc.nextUid(), slice: R.writeBackTile(tx, ty) } });
        }
        if (changes.length) edits.push({ l, changes });
      }
      this.xfGroup = null;
      this.cachesDirty = true; // the active texture holds the last layer worked on
      if (edits.length) this.pushTileEdits(edits);
      this.selection.clear();
      this.selectionChanged();
    } else {
      this.xfGroup = null;
      this.cachesDirty = true;
      R.setSelection(this.selection.data);
    }
    this.emit('tool', 'brush');
    this.requestRender();
  }

  /** Can the active layer take paint right now? Emits the reason when not. */
  private canPaint(): Layer | null {
    const l = this.doc.active;
    if (!l || this.stroke || this.xf) return null;
    if (!l.visible) { this.emit('notice', 'This layer is hidden. Show it to draw on it.'); return null; }
    if (this.refuseLocked(l)) return null;
    return l;
  }

  /** Stroke a path (document px) with the current brush, as one undoable stroke. */
  drawPath(pts: [number, number][], closed: boolean) {
    const l = this.canPaint();
    if (!l || pts.length < 2) return;
    const brush = this.brush;
    const s: ActiveStroke = {
      pointerId: -1, mode: 'paint',
      style: { color: jitterColor(this.color, brush.hueJitter, brush.satJitter, brush.valJitter), brush: { ...brush }, alphaLock: l.alphaLock },
      pressures: new Set(), pointerType: 'pen', direct: isDirect(brush.engine), prevDab: null, docPts: [],
    };
    this.stroke = s;
    this.sink.drain();
    this.sink.resetBounds();
    this.sink.mirrors = s.direct ? [] : this.guides.mirrors();
    // Densify so the builder sees a steady, slow pen (no speed thinning).
    const path = closed ? [...pts, pts[0]] : pts;
    const dense: [number, number][] = [path[0]];
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = path[i - 1], [bx, by] = path[i];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let k = 1; k <= n; k++) dense.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    const sample = (p: [number, number], i: number): DocSample => ({ x: p[0], y: p[1], pressure: 1, t: i * 20, tilt: 0, azimuth: 0 });
    this.builder.begin(sample(dense[0], 0), s.style.brush, { stringLength: 0, tau: 0, zoom: this.viewport.zoom }, this.sink);
    for (let i = 1; i < dense.length; i++) this.builder.add(sample(dense[i], i), this.sink);
    this.builder.end(this.sink);
    this.drawSink(s);
    this.stroke = null;
    const r = this.clampRect(this.sink.minX, this.sink.minY, this.sink.maxX, this.sink.maxY);
    if (r) this.commitToTiles(r, s);
    this.requestRender();
  }

  /** Fill a polygon (document px) with the current colour. */
  fillPolygon(pts: [number, number][]) {
    if (!this.canPaint()) return;
    const patch = rasterize(this.doc.width, this.doc.height, pointsBBox(pts), (ctx) => {
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
      ctx.closePath();
    });
    if (!patch) return;
    this.renderer.drawIntoStroke(patch.rect, patch.data, this.color);
    this.commitBuffer(patch.rect);
  }

  /** Render text (CSS font at document scale) into a new layer at `at`, then hand it to Transform. */
  addTextLayer(text: string, at: [number, number], font: string, size: number) {
    if (this.stroke || this.xf) return;
    const lines = text.split('\n');
    const lineH = Math.ceil(size * 1.2);
    const m = new OffscreenCanvas(1, 1).getContext('2d')!;
    m.font = font;
    const pad = Math.ceil(size * 0.25);
    const w = Math.ceil(Math.max(...lines.map((l) => m.measureText(l).width))) + pad * 2;
    const h = lineH * lines.length + pad * 2;
    const c = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    const g = c.getContext('2d')!;
    g.font = font;
    g.textBaseline = 'top';
    const [r, gg, b] = this.color;
    g.fillStyle = `rgb(${r * 255}, ${gg * 255}, ${b * 255})`;
    lines.forEach((l, i) => g.fillText(l, pad, pad + i * lineH + (lineH - size) / 2));
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const x = Math.round(at[0]) - pad, y = Math.round(at[1]) - pad;
    this.addImageLayer(`Text: ${lines[0].slice(0, 24)}`, { x, y, w: c.width, h: c.height }, premultiply(px));
  }

  /** Cycle the French curve template. */
  nextFrenchCurve() {
    this.guides.nextCurve();
  }

  /** Locked layers refuse edits, with a notice. */
  private refuseLocked(l: Layer): boolean {
    if (!l.locked) return false;
    this.emit('notice', `“${l.name}” is locked.`);
    return true;
  }

  private insertLayerUndoable(l: Layer, index: number) {
    if (this.stroke) return;
    const prevActive = this.doc.activeId;
    const apply = () => {
      this.doc.insertLayer(l, index);
      this.doc.activeId = l.id;
      this.structureChanged(true);
    };
    apply();
    this.history.push({
      bytes: 64 + l.tiles.size * 64,
      undo: () => {
        this.doc.removeLayer(l);
        this.doc.activeId = prevActive;
        this.structureChanged(true);
      },
      redo: apply,
      // Not applied = the layer is out of the document for good.
      dispose: (applied) => { if (!applied) this.doc.releaseLayer(l); },
    });
  }

  /**
   * Record and apply tile replacements on a layer. The history entry holds a
   * reference to both versions of every tile; the layer map holds the current one.
   */
  private pushTileEdit(l: Layer, changes: TileChange[]) {
    this.pushTileEdits([{ l, changes }]);
  }

  /** Same as pushTileEdit, for several layers in one undo step. */
  private pushTileEdits(edits: { l: Layer; changes: TileChange[] }[]) {
    const atlas = this.renderer.atlas;
    const each = (fn: (c: TileChange) => void) => { for (const e of edits) for (const c of e.changes) fn(c); };
    each((c) => {
      if (c.before) atlas.retain(c.before.slice);
      if (c.after) atlas.retain(c.after.slice);
    });
    const apply = (useAfter: boolean) => {
      for (const { l, changes } of edits) {
        for (const c of changes) {
          const t = useAfter ? c.after : c.before;
          this.doc.setTile(l, c.key, t);
          if (l.id === this.doc.activeId && !this.cachesDirty) {
            const [tx, ty] = this.doc.tileXY(c.key);
            this.renderer.loadTileIntoActive(tx, ty, t ? t.slice : null);
          }
        }
        if (l.id !== this.doc.activeId) this.cachesDirty = true;
        this.layerPixelsChanged(l);
      }
    };
    apply(true);
    let bytes = 0;
    each((c) => { bytes += ((c.before ? TILE_BYTES : 0) + (c.after ? TILE_BYTES : 0)) / 2; });
    this.history.push({
      bytes,
      undo: () => apply(false),
      redo: () => apply(true),
      dispose: () => each((c) => {
        if (c.before) atlas.release(c.before.slice);
        if (c.after) atlas.release(c.after.slice);
      }),
    });
  }

  /** Layer order/visibility/opacity/active changed. */
  private structureChanged(dirty: boolean) {
    // Order, visibility, opacity and the active layer all feed the flattened caches.
    this.cachesDirty = true;
    this.emitLayers();
    if (dirty) this.emit('dirty', undefined);
    this.requestRender();
  }

  private layerPixelsChanged(l: Layer) {
    this.thumbQueue.add(l.id);
    clearTimeout(this.thumbTimer);
    this.thumbTimer = window.setTimeout(() => void this.renderThumbs(), 350);
    this.requestRender();
  }

  emitLayers() {
    this.emit('layers', {
      layers: this.doc.layers.map((l) => ({
        id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, alphaLock: l.alphaLock,
        thumb: this.thumbs.get(l.id), empty: l.tiles.size === 0,
      })),
      activeId: this.doc.activeId,
      selectedIds: this.selectedLayers.map((l) => l.id),
      paper: { color: this.renderer.paper, visible: this.renderer.paperVisible },
    });
  }

  private async renderThumbs() {
    if (this.thumbBusy || this.destroyed) return;
    this.thumbBusy = true;
    try {
      // Infinite canvas: thumbnails show the drawing, not the whole mostly-empty canvas.
      const src = (this.infinite && this.tileBounds()) || { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
      if (this.infinite && (src.w !== this.thumbSrc?.w || src.h !== this.thumbSrc?.h || src.x !== this.thumbSrc?.x || src.y !== this.thumbSrc?.y)) {
        for (const l of this.doc.layers) this.thumbQueue.add(l.id); // the frame moved: redo all
      }
      this.thumbSrc = src;
      const k = Math.min(72 / src.w, 54 / src.h);
      const w = Math.max(1, Math.round(src.w * k));
      const h = Math.max(1, Math.round(src.h * k));
      while (this.thumbQueue.size && !this.destroyed) {
        const id = this.thumbQueue.values().next().value as string;
        this.thumbQueue.delete(id);
        const l = this.doc.byId(id);
        if (!l) continue;
        const img = await this.renderer.layerThumbnail(l, this.doc, w, h, src);
        if (this.destroyed) return;
        const big = await createImageBitmap(img);
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d')!;
        g.imageSmoothingQuality = 'high';
        g.drawImage(big, 0, 0, w, h);
        big.close();
        const url = URL.createObjectURL(await c.convertToBlob({ type: 'image/png' }));
        const old = this.thumbs.get(id);
        if (old) URL.revokeObjectURL(old);
        this.thumbs.set(id, url);
        this.emitLayers();
      }
    } finally {
      this.thumbBusy = false;
    }
  }

  /** Queue thumbnails for every layer (after load). */
  refreshAllThumbs() {
    for (const l of this.doc.layers) this.thumbQueue.add(l.id);
    void this.renderThumbs();
  }

  /** Make sure there's at least one layer (e.g. after a failed load). */
  ensureLayer() {
    if (this.doc.layers.length) return;
    const l = this.doc.createLayer('Layer 1');
    this.doc.insertLayer(l, 0);
    this.doc.activeId = l.id;
    this.documentReplaced();
  }

  /** Called by loaders after filling `doc.layers` directly. */
  documentReplaced() {
    this.history.clear();
    this.structureChanged(false);
    this.refreshAllThumbs();
  }

  private activeOpacity(): number {
    const a = this.doc.active;
    return a && a.visible ? a.opacity : 0;
  }

  /** Active-layer state the compositor needs (opacity, blend mode, alpha lock). */
  private activeState() {
    // Group transform: the active texture is the flattened group, already with its opacities and modes.
    if (this.xfGroup) return { activeOpacity: 1, activeMode: 0, alphaLock: false };
    const a = this.doc.active;
    return { activeOpacity: this.activeOpacity(), activeMode: a ? blendIndex(a.blend) : 0, alphaLock: !!a?.alphaLock };
  }

  fit() {
    if (this.infinite) this.fitInfinite();
    else this.viewport.fit();
    this.viewChanged();
  }
  actualPixels() { this.viewport.actualPixels(); this.viewChanged(); }
  resetRotation() { this.viewport.setRotation(0); this.viewChanged(); }
  /** Rotate the view by `deg` around the screen centre (keys / Wacom touch ring). */
  rotateBy(deg: number) { this.viewport.rotateAt((deg * Math.PI) / 180, this.viewport.screenW / 2, this.viewport.screenH / 2); this.viewChanged(); }
  flip() { this.viewport.flip(); this.viewChanged(); }
  zoomBy(f: number) { this.viewport.zoomAt(f, this.viewport.screenW / 2, this.viewport.screenH / 2); this.viewChanged(); }

  /** Full-size flattened image (straight RGBA), paper included when visible. `rect` limits it to part of the canvas. */
  async compositeImage(withPaper = this.renderer.paperVisible, rect?: Rect): Promise<ImageData> {
    this.ensureCaches();
    const r = rect ?? { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
    return this.renderer.flatten(r.w, r.h, this.activeState(), withPaper, r);
  }

  async exportPNG(): Promise<Blob> {
    const img = await this.compositeImage();
    const c = new OffscreenCanvas(img.width, img.height);
    c.getContext('2d')!.putImageData(img, 0, 0);
    return c.convertToBlob({ type: 'image/png' });
  }

  /**
   * Flattened, downscaled image on paper (time-lapse frames). Letterboxed with
   * paper if the canvas aspect no longer matches (an infinite canvas grew).
   */
  async previewImage(w: number, h: number): Promise<ImageData> {
    this.ensureCaches();
    const { width: W, height: H } = this.doc;
    const s = Math.max(W / w, H / h);
    const src = { x: (W - w * s) / 2, y: (H - h * s) / 2, w: w * s, h: h * s };
    return this.renderer.flatten(w, h, this.activeState(), true, src);
  }

  /** Flattened preview for the gallery (fits in `max`×`max`). */
  async documentThumbnail(max = 320): Promise<Blob> {
    this.ensureCaches();
    // Infinite canvas: the drawing, not the whole (mostly empty) canvas.
    const src = (this.infinite && this.tileBounds()) || { x: 0, y: 0, w: this.doc.width, h: this.doc.height };
    const k = Math.min(max / src.w, max / src.h, 1);
    const w = Math.max(1, Math.round(src.w * k));
    const h = Math.max(1, Math.round(src.h * k));
    const img = await this.renderer.flatten(w, h, this.activeState(), true, src);
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d')!.putImageData(img, 0, 0);
    return c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  }

  get isDrawing() {
    return this.stroke !== null;
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.thumbTimer);
    clearTimeout(this.growTimer);
    for (const u of this.thumbs.values()) URL.revokeObjectURL(u);
    cancelAnimationFrame(this.raf);
    clearInterval(this.statsTimer);
    clearInterval(this.antsTimer);
    this.overlay.dispose();
    this.fills.dispose();
    this.ro.disconnect();
    for (const d of this.disposers) d();
    this.cursorEl.remove();
    this.history.clear();
    this.renderer.dispose();
    // Free GPU memory now, but only if the canvas is gone: a canvas still in the
    // page may already belong to a new engine (getContext returns the same context).
    if (!this.canvas.isConnected) this.renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  // ───────────────────────────── rendering ─────────────────────────────

  requestRender() {
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  private deviceView(): { m: Affine; inv: Affine; zoom: number } {
    const d = this.dpr;
    return {
      m: multiply(scale(d), this.viewport.m),
      inv: multiply(this.viewport.inverse, scale(1 / d)),
      zoom: this.viewport.zoom * d,
    };
  }

  private ensureCaches() {
    if (!this.cachesDirty) return;
    this.cachesDirty = false;
    const g = this.xfGroup;
    if (!g) {
      this.renderer.rebuildCaches(this.doc.layers, this.doc.activeIndex, this.doc);
      return;
    }
    // Group transform: the group sits in the active slot at its top layer's place.
    const R = this.renderer;
    const anchor = g[g.length - 1];
    const rest = this.doc.layers.filter((l) => l === anchor || !g.includes(l));
    R.rebuildCaches(rest, rest.indexOf(anchor), this.doc);
    R.loadGroupIntoActive(g, this.doc);
    if (this.xf) {
      // Rebuilt mid-transform: take the lifted pixels out again.
      const had = R.hasSelection;
      R.hasSelection = this.selection.bounds !== null;
      R.clearSelected(this.xf.src);
      R.hasSelection = had;
    }
  }

  private frame = () => {
    this.raf = 0;
    if (this.destroyed) return;
    const t0 = performance.now();
    this.ensureCaches();
    const s = this.stroke;
    if (s) this.flushPending(s);

    const view = this.deviceView();
    const as = this.activeState();
    const activeOpacity = as.activeOpacity;
    this.renderer.present(view.inv, view.zoom, {
      ...as,
      mode: s && !s.direct ? s.mode : this.preview || this.xf ? 'paint' : 'none',
      strokeOpacity: s ? s.style.brush.opacity : 1,
      activeLive: !!s?.direct,
    });

    if (s && s.mode === 'paint' && !s.direct && this.stabilizer === 0 && this.predictedSamples.length) {
      this.buildPredicted(s);
      this.renderer.drawPredicted(this.predSink.data, this.predSink.count, s.style, view.m, view.zoom, s.style.brush.opacity * activeOpacity);
    }

    const dt = performance.now() - t0;
    this.st.frames++;
    this.st.frameSum += dt;
    if (dt > this.st.frameMax) this.st.frameMax = dt;
  };

  private flushPending(s: ActiveStroke) {
    if (this.pending.length) {
      for (const r of this.pending) {
        const d = this.toDoc(r, s);
        s.docPts.push(d);
        this.builder.add(d, this.sink);
      }
      this.pending.length = 0;
    }
    this.drawSink(s);
  }

  private drawSink(s: ActiveStroke) {
    if (this.sink.count) {
      if (s.direct) s.prevDab = this.renderer.drawDirectDabs(this.sink.data, this.sink.count, s.style, s.prevDab);
      else this.renderer.drawDabs(this.sink.data, this.sink.count, s.style);
      this.st.dabs += this.sink.count;
      this.sink.drain();
    }
  }

  private buildPredicted(s: ActiveStroke) {
    const nib = this.builder.nibPoint;
    this.predSink.drain();
    this.predSink.resetBounds();
    this.predBuilder.begin({ x: nib.x, y: nib.y, pressure: nib.p, t: 0 }, s.style.brush, { stringLength: 0, tau: 0 }, this.predSink);
    this.predSink.drain(); // the nib dab is already in the stroke buffer
    for (const r of this.predictedSamples) this.predBuilder.add(this.toDoc(r, s), this.predSink);
    this.predBuilder.end(this.predSink);
  }

  /** Screen sample → document sample (position, curved pressure, tilt, doc-space azimuth). */
  private toDoc(r: RawSample, s: ActiveStroke): DocSample {
    let [x, y] = this.viewport.screenToDoc(r.x, r.y);
    if (this.snap) [x, y] = this.snap(x, y);
    // Azimuth is a screen direction: map it through the view's inverse linear
    // part so it stays correct when the canvas is rotated or mirrored.
    const inv = this.viewport.inverse;
    const cx = Math.cos(r.azimuth), cy = Math.sin(r.azimuth);
    const azimuth = Math.atan2(inv[1] * cx + inv[3] * cy, inv[0] * cx + inv[2] * cy);
    return { x, y, pressure: this.mapPressure(r, s), t: r.t, tilt: r.tilt, azimuth };
  }

  private mapPressure(r: RawSample, s: ActiveStroke): number {
    if (s.pointerType === 'mouse' && r.pressure > 0 && r.pressure !== 0.5) {
      // Chromium on macOS sometimes reports a Wacom pen as a mouse after trackpad
      // input (e.g. a pinch-zoom). A real mouse is always exactly 0.5, so real
      // pressure values mean it's a pen: treat the rest of the stroke as one.
      s.pointerType = 'pen';
    }
    if (s.pointerType !== 'pen') return 1; // mouse reports a flat 0.5 while pressed
    return this.curve.map(r.pressure);
  }

  // ───────────────────────────── strokes ─────────────────────────────

  private beginStroke(e: PointerEvent) {
    const layer = this.doc.active;
    if (!layer || !layer.visible) {
      this.emit('notice', 'This layer is hidden. Show it to draw on it.');
      return;
    }
    if (this.refuseLocked(layer) || this.xf) return;
    const erase = this.tool === 'eraser' || isEraserTip(e);
    if (erase && layer.alphaLock) {
      this.emit('notice', 'Transparency is locked on this layer, so the eraser can’t remove paint.');
      return;
    }
    const brush = erase ? this.eraser : this.brush;
    const color = erase ? [1, 1, 1] as RGB : jitterColor(this.color, brush.hueJitter, brush.satJitter, brush.valJitter);
    const s: ActiveStroke = {
      pointerId: e.pointerId,
      mode: erase ? 'erase' : 'paint',
      style: { color, brush: { ...brush }, alphaLock: layer.alphaLock },
      pressures: new Set(),
      pointerType: e.pointerType,
      direct: !erase && isDirect(brush.engine),
      prevDab: null,
      docPts: [],
    };
    this.stroke = s;
    this.sink.drain();
    this.sink.resetBounds();
    // Symmetry copies every dab (not for smudge-type brushes: they read their own trail).
    this.sink.mirrors = s.direct ? [] : this.guides.mirrors();
    this.snap = null;
    const first = this.toDoc(toRawSample(e, this.rect), s);
    this.snap = this.guides.beginStroke(first.x, first.y);
    if (this.snap) [first.x, first.y] = this.snap(first.x, first.y);
    s.docPts.push(first);
    this.builder.begin(first, s.style.brush, this.strokeOptions(), this.sink);
    this.requestRender();
  }

  private strokeOptions() {
    const zoom = this.viewport.zoom;
    const k = this.stabilizer / 100;
    return { stringLength: (k ** 1.5 * 60) / zoom, tau: k * 25, zoom };
  }

  private endStroke(cancel = false) {
    const s = this.stroke;
    if (!s) return;
    this.flushPending(s);
    this.builder.end(this.sink);
    this.drawSink(s);
    this.predictedSamples.length = 0;
    if (!cancel && this.predictive && !s.direct) {
      const shape = recognize(s.docPts, this.viewport.zoom);
      if (shape) this.redrawAsShape(s, shape);
    }
    this.stroke = null;
    this.snap = null;

    if (s.pointerType === 'pen' && s.pressures.size === 1 && s.pressures.has(0.5)) this.st.pressureStuck = true;
    else if (s.pointerType === 'pen' && s.pressures.size > 2) this.st.pressureStuck = false;

    const r = this.clampRect(this.sink.minX, this.sink.minY, this.sink.maxX, this.sink.maxY);
    if (!r) return this.requestRender();
    if (cancel) {
      if (s.direct) {
        // Direct strokes already changed the layer: restore its tiles from the atlas.
        for (const key of this.doc.tilesInRect(r.x, r.y, r.w, r.h)) {
          const [tx, ty] = this.doc.tileXY(key);
          this.renderer.loadTileIntoActive(tx, ty, this.doc.active.tiles.get(key)?.slice ?? null);
        }
      } else {
        this.renderer.clearStroke(r);
      }
    } else {
      this.commitToTiles(r, s);
    }
    this.requestRender();
  }

  /**
   * Merge the stroke into the active texture, then copy the touched tiles
   * into fresh atlas slices (copy-on-write) and record them as one undo step.
   */
  private commitToTiles(r: Rect, s: ActiveStroke) {
    const l = this.doc.active;
    const R = this.renderer;
    // Direct strokes are already in the active texture.
    if (!s.direct) R.commitStroke(r, s.mode, s.style.brush.opacity, s.style.alphaLock);
    const noCreate = s.mode === 'erase' || s.style.alphaLock
      // Blur/sharpen/dodge/burn can't create paint on an empty tile.
      || (s.direct && ['blur', 'sharpen', 'dodge', 'burn'].includes(s.style.brush.engine));
    this.writeBackRect(l, r, (before) => !noCreate || !!before);
  }

  /**
   * Merge whatever a tool put into the stroke buffer (fill, gradient, shape)
   * into the active layer inside `r`, honouring selection and alpha lock.
   */
  commitBuffer(r: Rect, opacity = 1) {
    const l = this.doc.active;
    if (!l) return;
    this.renderer.commitStroke(r, 'paint', opacity, l.alphaLock);
    this.writeBackRect(l, r, (before) => !l.alphaLock || !!before);
    this.requestRender();
  }

  /**
   * Predictive Stroke: throw away the hand-drawn dabs and redraw the stroke
   * as the recognised shape, keeping the user's pressure profile.
   */
  private redrawAsShape(s: ActiveStroke, shape: Shape) {
    const old = this.clampRect(this.sink.minX, this.sink.minY, this.sink.maxX, this.sink.maxY);
    if (old) this.renderer.clearStroke(old);
    const pts = s.docPts;
    // Cumulative arc length → pressure lookup by fraction of the way along.
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const total = cum[cum.length - 1] || 1;
    let j = 0;
    const at = (f: number) => {
      const target = f * total;
      while (j < cum.length - 2 && cum[j + 1] < target) j++;
      const seg = cum[j + 1] - cum[j] || 1;
      const t = Math.min(1, Math.max(0, (target - cum[j]) / seg));
      const a = pts[j], b = pts[Math.min(pts.length - 1, j + 1)];
      return { p: a.pressure + (b.pressure - a.pressure) * t, tilt: (a.tilt ?? 0) + ((b.tilt ?? 0) - (a.tilt ?? 0)) * t, az: a.azimuth };
    };
    const t0 = pts[0].t;
    const dur = Math.max(1, pts[pts.length - 1].t - t0);
    const path = shapePoints(shape, 2);
    const sample = (q: (typeof path)[number]): DocSample => {
      const d = at(q.f);
      return { x: q.x, y: q.y, pressure: d.p, tilt: d.tilt, azimuth: d.az, t: t0 + q.f * dur };
    };
    this.builder.begin(sample(path[0]), s.style.brush, { stringLength: 0, tau: 0, zoom: this.viewport.zoom }, this.sink);
    for (let i = 1; i < path.length; i++) this.builder.add(sample(path[i]), this.sink);
    this.builder.end(this.sink);
    this.drawSink(s);
    this.emit('notice', shape.kind === 'line' ? 'Predictive Stroke: line' : shape.rx === shape.ry ? 'Predictive Stroke: circle' : 'Predictive Stroke: ellipse');
  }

  private clampRect(x0: number, y0: number, x1: number, y1: number): Rect | null {
    const W = this.renderer.docW;
    const H = this.renderer.docH;
    const ax = Math.max(0, Math.floor(x0));
    const ay = Math.max(0, Math.floor(y0));
    const bx = Math.min(W, Math.ceil(x1));
    const by = Math.min(H, Math.ceil(y1));
    if (bx <= ax || by <= ay) return null;
    return { x: ax, y: ay, w: bx - ax, h: by - ay };
  }

  // ───────────────────────────── input ─────────────────────────────

  private onPointerDown(e: PointerEvent) {
    this.rect = this.canvas.getBoundingClientRect();
    if (e.pointerType === 'touch') {
      const f = this.finger;
      if (f) {
        // Mid-stroke: a stray touch (palm) is ignored. Early on, it turns into a gesture.
        if (performance.now() - f.start > 300) return;
        this.abortFinger();
        return this.onTouchDown(e);
      }
      const canDraw = this.touches.size === 0 && this.fingerDraws() && !this.stroke && !this.nav
        && performance.now() - this.lastPenTime >= 400;
      if (!canDraw) return this.onTouchDown(e);
      // Draw with this finger, but keep it in the touch set so a second finger can start a pinch.
      this.onTouchDown(e);
      this.finger = { id: e.pointerId, start: performance.now() };
    }
    if (e.pointerType === 'pen') this.lastPenTime = performance.now();
    if (this.stroke || this.nav) return;

    const barrel = e.pointerType === 'pen' && (e.buttons & 2) !== 0;
    const navButton = e.button === 1 || (e.button === 2 && e.pointerType === 'mouse') || barrel;
    this.canvas.setPointerCapture(e.pointerId);

    if (this.spaceDown || navButton) {
      const mode: NavMode = e.shiftKey ? 'rotate' : e.ctrlKey || e.metaKey ? 'zoom' : 'pan';
      const x = e.clientX - this.rect.left;
      const y = e.clientY - this.rect.top;
      this.nav = { pointerId: e.pointerId, mode, lastX: x, lastY: y, startX: x, startY: y };
      this.updateCursor();
      return;
    }
    if (e.button !== 0 && !isEraserTip(e)) return;
    // Infinite canvas: make sure there is canvas under the pen before anything starts.
    if (this.infinite) this.ensureCanvasCovers();

    // Guide / symmetry handles take precedence over tools.
    const g = this.guides.hit(e.clientX - this.rect.left, e.clientY - this.rect.top);
    if (g) {
      this.guideDrag = { pointerId: e.pointerId, fn: g };
      return;
    }

    const h = this.handler();
    if (h && !isEraserTip(e)) {
      this.toolPointer = e.pointerId;
      h.down(e, this.docPoint(e));
      return;
    }
    if (e.altKey || this.tool === 'eyedropper') {
      this.picking = e.pointerId;
      this.pick(e);
      return;
    }
    this.beginStroke(e);
  }

  private onPointerMove(e: PointerEvent) {
    if (e.pointerType === 'touch') {
      if (e.pointerId !== this.finger?.id) return this.onTouchMove(e);
      const x = e.clientX - this.rect.left, y = e.clientY - this.rect.top;
      const prev = this.touches.get(e.pointerId);
      if (this.touchTap && prev && Math.hypot(x - prev.x, y - prev.y) > 2) this.touchTap.moved = true;
      this.touches.set(e.pointerId, { x, y });
    }
    if (e.pointerType === 'pen') this.lastPenTime = performance.now();

    const x = e.clientX - this.rect.left;
    const y = e.clientY - this.rect.top;
    this.hover = { x, y };
    this.st.pressure = e.pressure;
    this.st.tiltX = e.tiltX;
    this.st.tiltY = e.tiltY;
    this.st.pointerType = e.pointerType;
    this.altDown = e.altKey;

    const s = this.stroke;
    if (s && e.pointerId === s.pointerId) {
      const list = coalesced(e);
      // Chromium on macOS can report a Wacom pen as a mouse (after trackpad input).
      // The event itself still has real pressure, but its coalesced samples may be a
      // flat 0.5: switch the stroke to pen and take the pressure from the event.
      const fakeMouse = e.pointerType === 'mouse' && e.pressure > 0 && e.pressure !== 0.5;
      if (fakeMouse) s.pointerType = 'pen';
      for (const ce of list) {
        const raw = toRawSample(ce, this.rect);
        if (fakeMouse && (raw.pressure === 0.5 || raw.pressure === 0)) raw.pressure = e.pressure;
        s.pressures.add(raw.pressure);
        this.pending.push(raw);
      }
      this.predictedSamples = predicted(e).map((pe) => toRawSample(pe, this.rect));
      this.st.samples += list.length;
      this.st.events++;
      this.requestRender();
    } else if (this.nav && e.pointerId === this.nav.pointerId) {
      this.navMove(x, y);
    } else if (this.guideDrag?.pointerId === e.pointerId) {
      this.guideDrag.fn(this.docPoint(e));
    } else if (this.picking === e.pointerId) {
      this.pick(e);
    } else if (this.handler()) {
      if (this.toolPointer === e.pointerId) this.handler()!.move(e, this.docPoint(e));
      else this.handler()!.hover?.(this.docPoint(e));
    }
    this.updateCursor();
  }

  private docPoint(e: PointerEvent): [number, number] {
    return this.viewport.screenToDoc(e.clientX - this.rect.left, e.clientY - this.rect.top);
  }

  /** Keys for the active tool (Enter / Escape / Backspace …). True = handled. */
  toolKey(e: KeyboardEvent): boolean {
    return this.handler()?.key?.(e) ?? false;
  }

  private onPointerUp(e: PointerEvent, cancel = false) {
    if (e.pointerType === 'touch') {
      if (e.pointerId !== this.finger?.id) return this.onTouchUp(e);
      this.finger = null;
      this.touches.delete(e.pointerId);
      this.touchTap = null; // a finger stroke is never an undo tap
    }
    if (this.stroke && e.pointerId === this.stroke.pointerId) {
      // Don't add the pointerup sample: pen pressure is already 0 there, which would
      // draw a fake taper. The last pointermove already had the real final samples.
      this.endStroke(cancel && e.type === 'pointercancel');
    }
    if (this.nav && e.pointerId === this.nav.pointerId) this.nav = null;
    if (this.guideDrag?.pointerId === e.pointerId) this.guideDrag = null;
    if (this.toolPointer === e.pointerId) {
      this.toolPointer = null;
      if (cancel) this.handler()?.cancel();
      else this.handler()?.up(e, this.docPoint(e));
    }
    if (this.picking === e.pointerId) {
      this.picking = null;
      // The eyedropper tool is one-shot, like Sketchbook: go back to painting.
      if (this.tool === 'eyedropper' && !e.altKey) this.emit('tool', 'brush');
    }
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    this.updateCursor();
  }

  private navMove(x: number, y: number) {
    const n = this.nav!;
    const v = this.viewport;
    const dx = x - n.lastX;
    const dy = y - n.lastY;
    if (n.mode === 'pan') v.pan(dx, dy);
    else if (n.mode === 'zoom') v.zoomAt(Math.exp((dx - dy) * 0.006), n.startX, n.startY);
    else {
      const cx = v.screenW / 2;
      const cy = v.screenH / 2;
      const a = Math.atan2(y - cy, x - cx) - Math.atan2(n.lastY - cy, n.lastX - cx);
      v.rotateAt(a, cx, cy);
    }
    n.lastX = x;
    n.lastY = y;
    this.viewChanged();
  }

  private pick(e: PointerEvent) {
    const [x, y] = this.viewport.screenToDoc(e.clientX - this.rect.left, e.clientY - this.rect.top);
    if (x < 0 || y < 0 || x >= this.renderer.docW || y >= this.renderer.docH) return;
    this.ensureCaches();
    this.color = this.renderer.pickColor(x, y, this.activeState());
    this.emit('color', this.color);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - this.rect.left;
    const y = e.clientY - this.rect.top;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (e.ctrlKey || e.metaKey) {
      // Trackpad pinch arrives as ctrl+wheel with small deltas.
      this.viewport.zoomAt(Math.exp(-dy * 0.01), x, y);
    } else if (e.altKey) {
      this.viewport.rotateAt(dy * 0.003, this.viewport.screenW / 2, this.viewport.screenH / 2);
    } else if (dx !== 0 || !Number.isInteger(dy) || Math.abs(dy) < 40) {
      // Two-finger trackpad scroll: pan.
      this.viewport.pan(-dx, -dy);
    } else {
      // Notched mouse wheel: zoom at cursor.
      this.viewport.zoomAt(Math.exp(-dy * 0.0015), x, y);
    }
    this.viewChanged();
  }

  // Touch: navigation only (pen is for drawing; palm rejection while the pen is near).
  private onTouchDown(e: PointerEvent) {
    if (this.stroke || performance.now() - this.lastPenTime < 400) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top });
    const now = performance.now();
    if (!this.touchTap || now - this.touchTap.start > 250) this.touchTap = { start: now, count: 0, moved: false };
    this.touchTap.count = Math.max(this.touchTap.count, this.touches.size);
  }

  private onTouchMove(e: PointerEvent) {
    const prev = this.touches.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top };
    if (this.touchTap && Math.hypot(next.x - prev.x, next.y - prev.y) > 2) this.touchTap.moved = true;

    if (this.touches.size === 1) {
      this.viewport.pan(next.x - prev.x, next.y - prev.y);
    } else {
      // Use the first two touches: centroid → translate, distance → zoom, angle → rotate.
      const others = [...this.touches.entries()].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
      const o = others[0];
      const c0x = (prev.x + o.x) / 2, c0y = (prev.y + o.y) / 2;
      const c1x = (next.x + o.x) / 2, c1y = (next.y + o.y) / 2;
      const d0 = Math.hypot(prev.x - o.x, prev.y - o.y) || 1;
      const d1 = Math.hypot(next.x - o.x, next.y - o.y) || 1;
      const a0 = Math.atan2(prev.y - o.y, prev.x - o.x);
      const a1 = Math.atan2(next.y - o.y, next.x - o.x);
      this.viewport.gesture(c0x, c0y, c1x, c1y, d1 / d0, a1 - a0);
    }
    this.touches.set(e.pointerId, next);
    this.viewChanged();
  }

  private onTouchUp(e: PointerEvent) {
    if (!this.touches.delete(e.pointerId)) return;
    if (this.touches.size === 0 && this.touchTap) {
      const t = this.touchTap;
      this.touchTap = null;
      if (!t.moved && performance.now() - t.start < 300) {
        if (t.count === 2) this.undo();
        else if (t.count === 3) this.redo();
      }
    }
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    this.altDown = e.altKey;
    const target = e.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (e.code === 'Space' && !typing) {
      e.preventDefault();
      this.spaceDown = down;
    }
    this.updateCursor();
  }

  private onResize(entry: ResizeObserverEntry) {
    const cssW = entry.contentRect.width;
    const cssH = entry.contentRect.height;
    this.dpr = window.devicePixelRatio || 1;
    const dev = entry.devicePixelContentBoxSize?.[0];
    this.canvas.width = dev ? dev.inlineSize : Math.round(cssW * this.dpr);
    this.canvas.height = dev ? dev.blockSize : Math.round(cssH * this.dpr);
    if (dev) this.dpr = this.canvas.width / cssW;
    this.rect = this.canvas.getBoundingClientRect();
    this.renderer.dpr = this.dpr;
    const first = this.viewport.screenW <= 1;
    this.viewport.resize(cssW, cssH);
    // Infinite canvas: start at 100% (there's no page to fit), or on the drawing if there is one.
    if (first && this.infinite) this.fitInfinite();
    this.viewChanged();
  }

  /** Infinite canvas "fit": frame the drawing (at most 100%), or 100% on the canvas centre when blank. */
  private fitInfinite() {
    const b = this.tileBounds();
    if (b) this.viewport.fit(b, 1);
    else {
      this.viewport.fit();
      this.viewport.actualPixels();
    }
  }

  /** Union of visible layers' tiles (canvas px, tile-granular), or null when blank. */
  tileBounds(): Rect | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of this.doc.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      for (const key of l.tiles.keys()) {
        const [tx, ty] = this.doc.tileXY(key);
        x0 = Math.min(x0, tx * TILE); y0 = Math.min(y0, ty * TILE);
        x1 = Math.max(x1, (tx + 1) * TILE); y1 = Math.max(y1, (ty + 1) * TILE);
      }
    }
    if (x0 === Infinity) return null;
    x1 = Math.min(x1, this.doc.width); y1 = Math.min(y1, this.doc.height);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  // ───────────────────────────── misc ─────────────────────────────

  private viewChanged() {
    if (this.infinite) {
      clearTimeout(this.growTimer);
      this.growTimer = window.setTimeout(() => this.ensureCanvasCovers(), 160);
    }
    this.emit('view', {
      zoom: this.viewport.zoom,
      rotation: this.viewport.rotation,
      flipped: this.viewport.flipped,
    });
    this.updateCursor();
    this.handler()?.redraw?.();
    this.guides.draw();
    this.requestRender();
  }

  private updateCursor() {
    const c = this.canvas;
    const el = this.cursorEl;
    const navigating = this.nav || this.spaceDown;
    if (navigating) {
      c.style.cursor = this.nav ? 'grabbing' : 'grab';
      el.style.display = 'none';
      return;
    }
    const h = this.handler();
    if (h) {
      c.style.cursor = h.cursor?.() ?? 'crosshair';
      el.style.display = 'none';
      return;
    }
    if (this.altDown || this.picking !== null || this.tool === 'eyedropper') {
      c.style.cursor = 'crosshair';
      el.style.display = 'none';
      return;
    }
    const b = this.tool === 'eraser' ? this.eraser : this.brush;
    if (!this.hover || !b || !this.doc.active?.visible) {
      if (this.hover) c.style.cursor = 'not-allowed';
      el.style.display = 'none';
      return;
    }
    const d = b.size * this.viewport.zoom;
    if (d < 4) {
      c.style.cursor = 'crosshair';
      el.style.display = 'none';
      return;
    }
    c.style.cursor = 'none';
    el.style.display = 'block';
    el.style.width = el.style.height = `${d}px`;
    el.style.transform = `translate(${this.hover.x - d / 2}px, ${this.hover.y - d / 2}px)`;
  }

  emit<K extends keyof EngineEvents>(type: K, v: EngineEvents[K]) {
    this.listeners.get(type)?.forEach((fn) => (fn as Listener<K>)(v));
  }

  private flushStats() {
    const st = this.st;
    const now = performance.now();
    const secs = (now - st.since) / 1000;
    this.emit('stats', {
      sampleHz: Math.round(st.samples / secs),
      eventHz: Math.round(st.events / secs),
      frameMs: st.frames ? st.frameSum / st.frames : 0,
      frameMaxMs: st.frameMax,
      dabsPerFrame: st.frames ? Math.round(st.dabs / st.frames) : 0,
      pressure: st.pressure,
      tiltX: st.tiltX,
      tiltY: st.tiltY,
      pointerType: st.pointerType,
      pressureStuck: st.pressureStuck,
      historyMB: this.history.usedBytes / 1048576,
      tilesMB: this.renderer.atlas.bytes / 1048576,
      strokeFormat: this.renderer.strokeFormat,
    });
    st.samples = st.events = st.frames = st.frameSum = st.frameMax = st.dabs = 0;
    st.since = now;
  }
}

/** Straight → premultiplied alpha (new array). */
export function premultiply(px: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    out[i] = (px[i] * a + 127) / 255;
    out[i + 1] = (px[i + 1] * a + 127) / 255;
    out[i + 2] = (px[i + 2] * a + 127) / 255;
    out[i + 3] = a;
  }
  return out;
}

function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function intersectRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return null;
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x && y1 > y ? { x, y, w: x1 - x, h: y1 - y } : null;
}
