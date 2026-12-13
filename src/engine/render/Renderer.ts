import { screenCell, type BrushEngine, type BrushSettings, type RGB } from '../brush/types';
import { STAMP_SIZE, generateStamps, stampIndex } from '../brush/stamps';
import { TILE, type Layer, blendIndex } from '../document/Document';
import { type Affine, multiply, toMat3 } from '../math/affine';
import { DAB_FLOATS } from '../stroke/StrokeBuilder';
import {
  type Program, type RenderTarget, createProgram, createSampler, createTarget, deleteTarget,
} from './gl';
import {
  BLEND_PASS_FS, COMMIT_FS, COMPOSITE_FS, DAB_FS, DAB_VS, DIRECT_FS, EXTRACT_FS, FLOAT_FS, FULLSCREEN_VS, GRADIENT_FS, IMAGE_FS, MAX_ABOVE,
  TILE_FS, TILE_VS,
} from './shaders';

/** Scratch copy for direct (smudge/blur/wet) dabs. Bounds the largest direct dab + its travel. */
const SCRATCH = 1024;
const DIRECT_MODE: Record<Exclude<BrushEngine, 'normal'>, number> = {
  smudge: 1, blur: 2, sharpen: 3, wet: 4, dodge: 5, burn: 6,
};
import { PAGE_SLICES, TileAtlas, readPixelsAsync } from './TileAtlas';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type StrokeMode = 'none' | 'paint' | 'erase';

export interface StrokeStyle {
  color: RGB;
  brush: BrushSettings;
  /** The layer's transparency is locked: paint only where it already has paint. */
  alphaLock?: boolean;
}

export interface PresentState {
  mode: StrokeMode;
  strokeOpacity: number;
  /** Active layer opacity, 0 if hidden. */
  activeOpacity: number;
  /** The active texture is being edited every frame (direct brush): skip its mipmaps. */
  activeLive?: boolean;
  /** Active layer blend mode index (BLEND_MODES). */
  activeMode?: number;
  alphaLock?: boolean;
}

interface AboveSegment {
  target: RenderTarget;
  mode: number;
}

/**
 * Owns every GL resource. Knows nothing about input, tools or React; the
 * Engine drives it imperatively.
 *
 * Memory model:
 *  - Layers live as sparse 256² tiles in a TileAtlas (only painted tiles exist).
 *  - Three full-size working textures: `below` (flattened layers under the
 *    active one), `active` (the layer being painted), `above` (flattened
 *    layers on top). The GPU cost per frame doesn't depend on layer count.
 *  - One stroke buffer (RGBA16F when available) for the stroke in progress.
 */
/** Maps a layer's tile key to canvas tile coordinates (see DocumentModel.tileXY). */
export type PatternKind = 'none' | 'dots' | 'grid' | 'lines';
const PATTERN_ID: Record<PatternKind, number> = { none: 0, dots: 1, grid: 2, lines: 3 };

export interface TileGrid {
  tileXY(key: number): [number, number];
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  readonly atlas: TileAtlas;
  active: RenderTarget;
  /** Paper + every visible layer under the active one, blend modes applied. */
  below: RenderTarget;
  /**
   * Layers above the active one, as up to MAX_ABOVE segments: each run of
   * normal layers is pre-flattened into one texture; a layer with another
   * blend mode gets its own, blended at composite time.
   */
  private aboveSegs: AboveSegment[] = [];
  private segPool: RenderTarget[] = [];
  /** Lazily created doc-size scratch targets (all mipmapped so they can swap with caches). */
  private tmps: { fold?: RenderTarget; layer?: RenderTarget; work?: RenderTarget } = {};
  private blendProg: Program;
  private imageProg: Program;
  private extractProg: Program;
  private gradientProg: Program;
  private floatProg: Program;
  /** Pixels lifted by the transform tool (rect-sized, mipmapped). */
  private float: RenderTarget | null = null;
  private pickTarget: RenderTarget | null = null;
  /** Selection mask (R8, document size), created on first use. */
  private selTex: WebGLTexture | null = null;
  hasSelection = false;
  /** 1×1 stand-in bound to samplers that are declared but unused (never a render target: no feedback loops). */
  private dummyTex: WebGLTexture;
  /** Marching-ants animation phase. */
  antsPhase = 0;
  stroke: RenderTarget;
  /** GPU MAX_TEXTURE_SIZE: the largest canvas side. */
  readonly maxTex: number;
  readonly strokeFormat: 'rgba16f' | 'rgba8';

  private dabProg: Program;
  private directProg: Program;
  private scratch: RenderTarget;
  private compProg: Program;
  private commitProg: Program;
  private tileProg: Program;
  private dabVao: WebGLVertexArrayObject;
  private dabBuf: WebGLBuffer;
  private dabBufCap = 0;
  private tileVao: WebGLVertexArrayObject;
  private tileBuf: WebGLBuffer;
  private tileBufCap = 0;
  private emptyVao: WebGLVertexArrayObject;
  private stamps: WebGLTexture;
  private sLinear: WebGLSampler;
  private sNearest: WebGLSampler;
  private sMip: WebGLSampler;
  private mat = new Float32Array(9);
  private dirtyMips = new Set<RenderTarget>();
  private readFbo: WebGLFramebuffer;

  paper: RGB = [1, 1, 1];
  /** false = transparent background (checkerboard on screen, alpha in PNG). */
  paperVisible = true;
  backdrop: RGB = [0.17, 0.17, 0.19];
  /** Paper continues past the canvas edge on screen. */
  infinite = false;
  /** Guide pattern drawn on the paper (screen only, never exported). */
  pattern: { kind: PatternKind; spacing: number } = { kind: 'none', spacing: 32 };
  /** Canvas px offset that anchors the pattern to the content. */
  patternOrigin: [number, number] = [0, 0];
  dpr = 1;

  constructor(public canvas: HTMLCanvasElement, public docW: number, public docH: number) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      desynchronized: true, // low-latency path in Chromium: skip the compositor queue
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    if (gl.isContextLost()) {
      throw new Error('The GPU context is unavailable (the browser reset the GPU). Reload the page; if this keeps happening, restart the browser.');
    }

    const maxTex = (this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    if (docW > maxTex || docH > maxTex) {
      throw new Error(`Canvas ${docW}×${docH} exceeds this GPU's texture limit (${maxTex}).`);
    }

    const hasFloat = !!gl.getExtension('EXT_color_buffer_float');
    this.strokeFormat = hasFloat ? 'rgba16f' : 'rgba8';

    this.atlas = new TileAtlas(gl);
    this.active = createTarget(gl, docW, docH, { mipmaps: true });
    this.below = createTarget(gl, docW, docH, { mipmaps: true });
    this.segPool.push(createTarget(gl, docW, docH, { mipmaps: true }));
    this.stroke = createTarget(gl, docW, docH, { format: this.strokeFormat });
    this.readFbo = gl.createFramebuffer()!;

    this.dabProg = createProgram(gl, DAB_VS, DAB_FS);
    this.directProg = createProgram(gl, DAB_VS, DIRECT_FS);
    this.scratch = createTarget(gl, SCRATCH, SCRATCH);
    this.compProg = createProgram(gl, FULLSCREEN_VS, COMPOSITE_FS);
    this.commitProg = createProgram(gl, FULLSCREEN_VS, COMMIT_FS);
    this.tileProg = createProgram(gl, TILE_VS, TILE_FS);
    this.blendProg = createProgram(gl, FULLSCREEN_VS, BLEND_PASS_FS);
    this.imageProg = createProgram(gl, FULLSCREEN_VS, IMAGE_FS);
    this.extractProg = createProgram(gl, FULLSCREEN_VS, EXTRACT_FS);
    this.gradientProg = createProgram(gl, FULLSCREEN_VS, GRADIENT_FS);
    this.floatProg = createProgram(gl, FULLSCREEN_VS, FLOAT_FS);

    this.sLinear = createSampler(gl, gl.LINEAR, gl.LINEAR);
    this.sNearest = createSampler(gl, gl.NEAREST, gl.NEAREST);
    this.sMip = createSampler(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);

    // Dab geometry: a unit quad (triangle strip) + per-instance (x, y, r, a) + angle.
    this.dabVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.dabVao);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.dabBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dabBuf);
    this.dabBufCap = 8192;
    gl.bufferData(gl.ARRAY_BUFFER, this.dabBufCap * DAB_FLOATS * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, DAB_FLOATS * 4, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, DAB_FLOATS * 4, 16);
    gl.vertexAttribDivisor(2, 1);

    // Tile geometry: unit quad 0..1 + per-instance (tx, ty, layer).
    this.tileVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.tileVao);
    const quad01 = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad01);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.tileBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tileBuf);
    this.tileBufCap = 1024;
    gl.bufferData(gl.ARRAY_BUFFER, this.tileBufCap * 12, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    this.emptyVao = gl.createVertexArray()!;
    this.stamps = this.createStamps();
    this.dummyTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
  }

  private createStamps(): WebGLTexture {
    const gl = this.gl;
    const masks = generateStamps();
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    const levels = Math.log2(STAMP_SIZE) + 1;
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.R8, STAMP_SIZE, STAMP_SIZE, masks.length);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    masks.forEach((m, i) => {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, STAMP_SIZE, STAMP_SIZE, 1, gl.RED, gl.UNSIGNED_BYTE, m);
    });
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  // ───────────────────────────── dabs ─────────────────────────────

  private uploadDabs(data: Float32Array, count: number) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dabBuf);
    if (count > this.dabBufCap) {
      while (this.dabBufCap < count) this.dabBufCap *= 2;
      gl.bufferData(gl.ARRAY_BUFFER, this.dabBufCap * DAB_FLOATS * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * DAB_FLOATS);
  }

  /** Uniforms of the shared brushMask() (shape, roundness, grain). */
  private setMaskUniforms(p: Program, b: BrushSettings, docToClip: Affine, pxScale: number) {
    const gl = this.gl;
    const u = p.u;
    gl.useProgram(p.prog);
    gl.uniformMatrix3fv(u.uDocToClip, false, toMat3(docToClip, this.mat));
    gl.uniform1f(u.uHardness, b.hardness);
    gl.uniform1f(u.uRoundness, Math.max(0.05, Math.min(1, b.roundness)));
    gl.uniform1f(u.uGrain, b.grain);
    gl.uniform1f(u.uGrainScale, Math.max(0.1, b.grainScale));
    gl.uniform1f(u.uEdgeNoise ?? null, b.edgeNoise ?? 0);
    gl.uniform1f(u.uSpeckle ?? null, b.speckle ?? 0);
    gl.uniform1f(u.uPxScale, pxScale);
    gl.uniform1i(u.uStamp, stampIndex(b.stamp));
    gl.uniform1i(u.uStamps, 2);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.stamps);
    gl.bindSampler(2, null);
  }

  private setDabUniforms(style: StrokeStyle, docToClip: Affine, pxScale: number, alphaScale: number) {
    const gl = this.gl;
    this.setMaskUniforms(this.dabProg, style.brush, docToClip, pxScale);
    gl.uniform3fv(this.dabProg.u.uColor, style.color);
    gl.uniform1f(this.dabProg.u.uAlphaScale, alphaScale);
    const scr = style.brush.screen ?? 'none';
    gl.uniform1i(this.dabProg.u.uScreen ?? null, scr === 'dots' ? 1 : scr === 'lines' ? 2 : 0);
    gl.uniform1f(this.dabProg.u.uScreenSize ?? null, screenCell(style.brush));
  }

  /**
   * Direct dabs: smudge / blur / sharpen / wet paint / dodge / burn, straight
   * into the active texture. Each dab: copy the layer around it (and around
   * the previous dab, for smudge) into a scratch texture, then draw the dab
   * reading from that copy. Sequential by nature (each dab sees the last
   * one's result), which is exactly how real smudging behaves.
   * Returns the centre of the last dab (the next call's "previous").
   */
  drawDirectDabs(data: Float32Array, count: number, style: StrokeStyle, prev: { x: number; y: number } | null) {
    if (count === 0) return prev;
    const gl = this.gl;
    const b = style.brush;
    const mode = DIRECT_MODE[b.engine as Exclude<BrushEngine, 'normal'>];
    this.uploadDabs(data, count);
    const docToClip: Affine = [2 / this.docW, 0, 0, 2 / this.docH, -1, -1];
    const p = this.directProg;
    this.setMaskUniforms(p, b, docToClip, 1);
    gl.uniform3fv(p.u.uColor, style.color);
    gl.uniform1f(p.u.uWet, b.wetness);
    gl.uniform1f(p.u.uStrength, b.opacity);
    gl.uniform1i(p.u.uMode, mode);
    gl.uniform1i(p.u.uAlphaLock, style.alphaLock ? 1 : 0);
    this.bindSelection(p, 7);
    gl.uniform1i(p.u.uScratch, 5);
    gl.uniform2f(p.u.uScratchSize, SCRATCH, SCRATCH);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.scratch.tex);
    gl.bindSampler(5, this.sLinear);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.dabVao);

    for (let i = 0; i < count; i++) {
      const o = i * DAB_FLOATS;
      const x = data[o], y = data[o + 1], r = data[o + 2] + 2;
      // Smudge needs a previous position; the very first dab only primes it.
      if (mode === 1 && !prev) { prev = { x, y }; continue; }
      const px = prev?.x ?? x, py = prev?.y ?? y;
      // Region = this dab ∪ previous dab, clamped to the document and the scratch size.
      let x0 = Math.floor(Math.min(x, px) - r), y0 = Math.floor(Math.min(y, py) - r);
      let x1 = Math.ceil(Math.max(x, px) + r), y1 = Math.ceil(Math.max(y, py) + r);
      x0 = Math.max(0, x0); y0 = Math.max(0, y0);
      x1 = Math.min(this.docW, x1, x0 + SCRATCH); y1 = Math.min(this.docH, y1, y0 + SCRATCH);
      prev = { x, y };
      if (x1 <= x0 || y1 <= y0) continue;

      // 1) copy layer region → scratch
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.active.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.scratch.fbo);
      gl.blitFramebuffer(x0, y0, x1, y1, 0, 0, x1 - x0, y1 - y0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      // 2) draw the dab into the layer, sampling the scratch
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.active.fbo);
      gl.viewport(0, 0, this.docW, this.docH);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x0, y0, x1 - x0, y1 - y0); // never write outside what we copied
      gl.uniform2f(p.u.uRegion, x0, y0);
      gl.uniform2f(p.u.uDelta, px - x, py - y);
      // WebGL2 has no base-instance draw: point the instance attributes at dab i.
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dabBuf);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, DAB_FLOATS * 4, o * 4);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, DAB_FLOATS * 4, o * 4 + 16);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
      gl.disable(gl.SCISSOR_TEST);
    }
    // Restore the VAO's instance pointers for the batched dab path.
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dabBuf);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, DAB_FLOATS * 4, 0);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, DAB_FLOATS * 4, 16);
    gl.bindVertexArray(null);
    this.dirtyMips.add(this.active);
    return prev;
  }

  /** Paint dabs into the stroke buffer. */
  drawDabs(data: Float32Array, count: number, style: StrokeStyle) {
    if (count === 0) return;
    const gl = this.gl;
    this.uploadDabs(data, count);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stroke.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    if (style.brush.buildup === 'max') {
      // Premultiplied colour is constant across a stroke, so per-channel MAX
      // equals "max of alphas": stroke opacity never exceeds the strongest dab.
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
    } else {
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    const docToClip: Affine = [2 / this.docW, 0, 0, 2 / this.docH, -1, -1];
    this.setDabUniforms(style, docToClip, 1, 1);
    gl.bindVertexArray(this.dabVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  /** Draw provisional (predicted) dabs straight onto the screen, over the composite. */
  drawPredicted(data: Float32Array, count: number, style: StrokeStyle, view: Affine, zoomDevice: number, alpha: number) {
    if (count === 0) return;
    const gl = this.gl;
    this.uploadDabs(data, count);
    const W = this.canvas.width;
    const H = this.canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const deviceToClip: Affine = [2 / W, 0, 0, -2 / H, -1, 1];
    this.setDabUniforms(style, multiply(deviceToClip, view), zoomDevice, alpha);
    gl.bindVertexArray(this.dabVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  // ───────────────────────────── composite ─────────────────────────────

  private runComposite(viewInv: Affine, screenH: number, zoomDevice: number, st: PresentState, exportMode: boolean) {
    const gl = this.gl;
    for (const t of this.dirtyMips) {
      // While a direct brush edits the layer every frame, regenerating its mip
      // chain each frame is wasted work: the live view samples level 0 instead.
      if (st.activeLive && t === this.active) continue;
      this.generateMips(t);
      this.dirtyMips.delete(t);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    const p = this.compProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix3fv(p.u.uScreenToDoc, false, toMat3(viewInv, this.mat));
    gl.uniform2f(p.u.uDocSize, this.docW, this.docH);
    gl.uniform1f(p.u.uScreenH, screenH);
    gl.uniform1f(p.u.uStrokeOpacity, st.strokeOpacity);
    gl.uniform1i(p.u.uStrokeMode, st.mode === 'none' ? 0 : st.mode === 'paint' ? 1 : 2);
    gl.uniform1f(p.u.uActiveOpacity, st.activeOpacity);
    gl.uniform3fv(p.u.uPaper, this.paper);
    gl.uniform1f(p.u.uPaperAlpha, this.paperVisible ? 1 : 0);
    gl.uniform3fv(p.u.uBackdrop, this.backdrop);
    gl.uniform1i(p.u.uExport, exportMode ? 1 : 0);
    gl.uniform1i(p.u.uInfinite ?? null, this.infinite ? 1 : 0);
    gl.uniform1i(p.u.uPattern ?? null, exportMode ? 0 : PATTERN_ID[this.pattern.kind]);
    gl.uniform1f(p.u.uPatSpacing ?? null, Math.max(4, this.pattern.spacing));
    gl.uniform2f(p.u.uPatOrigin ?? null, this.patternOrigin[0], this.patternOrigin[1]);
    {
      // Ink tone that reads on this paper: dark on light paper, light on dark.
      const [r, g, b] = this.paper;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const light = lum > 0.5;
      gl.uniform4f(p.u.uPatColor ?? null, light ? 0.1 : 1, light ? 0.12 : 1, light ? 0.18 : 1, light ? 0.22 : 0.16);
    }
    gl.uniform1f(p.u.uZoom ?? null, zoomDevice);
    gl.uniform1f(p.u.uDpr ?? null, this.dpr);
    gl.uniform1i(p.u.uActiveMode, st.activeMode ?? 0);
    gl.uniform1i(p.u.uAlphaLock, st.alphaLock ? 1 : 0);
    gl.uniform1i(p.u.uAboveCount, this.aboveSegs.length);
    this.bindSelection(p, 12);
    gl.uniform1f(p.u.uAnts ?? null, this.antsPhase);
    gl.uniform1iv(p.u.uAboveMode, Array.from({ length: MAX_ABOVE }, (_, i) => this.aboveSegs[i]?.mode ?? 0));

    // Zoomed in: show pixels. Zoomed out: trilinear mipmaps (no shimmer).
    // Mip LOD bias: plain trilinear averages thin grainy lines into grey, so a
    // pencil line looked darker while drawing (stroke buffer, linear) than after
    // pen-up (mipmapped layer), and faded as you zoomed out. -0.75 keeps the
    // committed line close to the live one, with only a little more shimmer.
    gl.uniform1f(p.u.uLodBias ?? null, exportMode ? 0 : -0.75);
    // Zoomed in: smooth (bilinear) up to 8 device px per document px so curves and
    // halftone dots stay round; past that, hard pixels for pixel-level editing.
    const PIXEL_ZOOM = 8;
    const layerSampler = zoomDevice >= PIXEL_ZOOM ? this.sNearest : zoomDevice < 0.99 ? this.sMip : this.sLinear;
    const activeSampler = st.activeLive && layerSampler === this.sMip ? this.sLinear : layerSampler;
    const strokeSampler = zoomDevice >= PIXEL_ZOOM ? this.sNearest : this.sLinear;
    const bind = (unit: number, name: string, tex: WebGLTexture, sampler: WebGLSampler) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindSampler(unit, sampler);
      gl.uniform1i(p.u[name], unit);
    };
    bind(0, 'uBelow', this.below.tex, layerSampler);
    bind(1, 'uActive', this.active.tex, activeSampler);
    bind(4, 'uStroke', this.stroke.tex, strokeSampler);
    // Unused slots still need a valid texture bound (the shader declares all of them).
    for (let i = 0; i < MAX_ABOVE; i++) bind(6 + i, `uAbove${i}`, this.aboveSegs[i]?.target.tex ?? this.dummyTex, layerSampler);

    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Composite everything to the screen. `viewInv` maps device px → document px. */
  present(viewInv: Affine, zoomDevice: number, st: PresentState) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.runComposite(viewInv, this.canvas.height, zoomDevice, st, false);
  }

  // ───────────────────────────── stroke commit ─────────────────────────────

  /** Merge the stroke buffer into the active layer inside `r`, then clear that region of the buffer. */
  commitStroke(r: Rect, mode: 'paint' | 'erase', opacity: number, alphaLock = false) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.active.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    // Alpha lock: scale the stroke by the layer's alpha, so alpha_out = alpha_layer.
    if (mode === 'paint') gl.blendFunc(alphaLock ? gl.DST_ALPHA : gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    const p = this.commitProg;
    gl.useProgram(p.prog);
    gl.uniform1f(p.u.uOpacity, opacity);
    this.bindSelection(p, 1);
    gl.uniform1i(p.u.uStroke, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.stroke.tex);
    gl.bindSampler(0, this.sNearest);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    this.clearStroke(r);
    this.dirtyMips.add(this.active);
  }

  clearStroke(r: Rect) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stroke.fbo);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);
  }

  // ───────────────────────────── selection & images ─────────────────────────────

  /** Upload the selection mask (one byte per document pixel, top row first), or clear it. */
  setSelection(mask: Uint8Array | null) {
    const gl = this.gl;
    this.hasSelection = !!mask;
    if (!mask) return;
    if (!this.selTex) {
      this.selTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.selTex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, this.docW, this.docH);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.selTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.docW, this.docH, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  private bindSelection(p: Program, unit: number) {
    const gl = this.gl;
    gl.uniform1i(p.u.uHasSel ?? null, this.hasSelection ? 1 : 0);
    gl.uniform1i(p.u.uSel ?? null, unit);
    gl.activeTexture(gl.TEXTURE0 + unit);
    // Always bind something valid: the sampler is declared even when unused.
    gl.bindTexture(gl.TEXTURE_2D, this.hasSelection && this.selTex ? this.selTex : this.dummyTex);
    gl.bindSampler(unit, this.sLinear);
  }

  /**
   * Write an image into `target` at rect (replacing what's there). `data` is
   * premultiplied RGBA8 (rect.w × rect.h, top row first), or with `color` an
   * R8 coverage mask that gets that colour.
   */
  drawImage(target: RenderTarget, r: Rect, data: Uint8Array, color?: RGB, alpha = 1) {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, color ? gl.R8 : gl.RGBA8, r.w, r.h, 0, color ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindSampler(0, this.sNearest);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.disable(gl.BLEND);
    const p = this.imageProg;
    gl.useProgram(p.prog);
    gl.uniform1i(p.u.uImg, 0);
    gl.uniform2i(p.u.uOrigin, r.x, r.y);
    gl.uniform1i(p.u.uIsMask, color ? 1 : 0);
    if (color) gl.uniform4f(p.u.uColor, color[0] * alpha, color[1] * alpha, color[2] * alpha, alpha);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    gl.deleteTexture(tex);
    this.dirtyMips.add(target);
  }

  /** Put an image/mask into the stroke buffer (fills, shapes, gradients), to be committed like a stroke. */
  drawIntoStroke(r: Rect, data: Uint8Array, color?: RGB, alpha = 1) {
    this.drawImage(this.stroke, r, data, color, alpha);
  }

  /** Gradient (colour → transparent) from a to b into the stroke buffer inside `r` (document px). */
  drawGradient(r: Rect, a: [number, number], b: [number, number], radial: boolean, color: RGB) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stroke.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.disable(gl.BLEND);
    const p = this.gradientProg;
    gl.useProgram(p.prog);
    gl.uniform2f(p.u.uA, a[0], a[1]);
    gl.uniform2f(p.u.uB, b[0], b[1]);
    gl.uniform1i(p.u.uRadial, radial ? 1 : 0);
    gl.uniform3fv(p.u.uColor, color);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }

  /**
   * Transform: copy the selected pixels inside `r` into a floating texture
   * and erase them from the active layer (the layer's tiles stay untouched
   * until commit, so cancel = reload tiles).
   */
  liftFloat(r: Rect) {
    const gl = this.gl;
    const src = this.extractSelected(r);
    if (this.float) deleteTarget(gl, this.float);
    this.float = createTarget(gl, r.w, r.h, { mipmaps: true });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.float.fbo);
    gl.blitFramebuffer(r.x, r.y, r.x + r.w, r.y + r.h, 0, 0, r.w, r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    this.generateMips(this.float);
    this.clearSelected(r);
  }

  /**
   * Draw the float into the stroke buffer through `inv` (row-major 3×3,
   * document px → float px), inside `dest`; `prev` is the last frame's
   * rect, cleared first.
   */
  drawFloat(inv: number[], dest: Rect | null, prev: Rect | null) {
    const gl = this.gl;
    if (prev) this.clearStroke(prev);
    if (!this.float || !dest) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stroke.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(dest.x, dest.y, dest.w, dest.h);
    gl.disable(gl.BLEND);
    const p = this.floatProg;
    gl.useProgram(p.prog);
    // GLSL mat3 is column-major.
    gl.uniformMatrix3fv(p.u.uInv, false, [inv[0], inv[3], inv[6], inv[1], inv[4], inv[7], inv[2], inv[5], inv[8]]);
    gl.uniform2f(p.u.uSize, this.float.w, this.float.h);
    gl.uniform1i(p.u.uFloat, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.float.tex);
    gl.bindSampler(0, this.sMip);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }

  dropFloat() {
    if (this.float) deleteTarget(this.gl, this.float);
    this.float = null;
  }

  /** Erase the selected pixels of the active layer inside `r` (all of `r` with no selection). */
  clearSelected(r: Rect) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.active.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    const p = this.extractProg;
    gl.useProgram(p.prog);
    gl.uniform1i(p.u.uInvert, 1);
    gl.uniform1i(p.u.uSrc ?? null, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
    this.bindSelection(p, 1);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    this.dirtyMips.add(this.active);
  }

  /** dst(r) = active(r) × selection. Returns dst (a scratch target). */
  extractSelected(r: Rect): RenderTarget {
    const gl = this.gl;
    const dst = this.tmp('work');
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, r.w, r.h);
    gl.disable(gl.BLEND);
    const p = this.extractProg;
    gl.useProgram(p.prog);
    gl.uniform1i(p.u.uInvert, 0);
    gl.uniform1i(p.u.uSrc, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.active.tex);
    gl.bindSampler(0, this.sNearest);
    this.bindSelection(p, 1);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    return dst;
  }

  /** Async read of a document rect of a target: premultiplied RGBA, top row first. */
  async readRegion(t: RenderTarget, r: Rect): Promise<Uint8Array> {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fbo);
    const p = readPixelsAsync(gl, r.x, r.y, r.w, r.h);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return p;
  }

  /** Flattened, fully composited document (all layers + paper if visible), premultiplied, top row first. */
  async readComposite(st: Omit<PresentState, 'mode' | 'strokeOpacity'>): Promise<Uint8Array> {
    const gl = this.gl;
    const target = createTarget(gl, this.docW, this.docH);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    const hadSel = this.hasSelection;
    this.hasSelection = false;
    this.runComposite([1, 0, 0, -1, 0, this.docH], this.docH, 1, { ...st, mode: 'none', strokeOpacity: 1 }, true);
    this.hasSelection = hadSel;
    const px = await this.readRegion(target, { x: 0, y: 0, w: this.docW, h: this.docH });
    deleteTarget(gl, target);
    return px;
  }

  // ───────────────────────────── tiles ─────────────────────────────

  private tileRect(tx: number, ty: number): Rect {
    const x = tx * TILE;
    const y = ty * TILE;
    return { x, y, w: Math.min(TILE, this.docW - x), h: Math.min(TILE, this.docH - y) };
  }

  /** Copy one tile of the active texture into a fresh atlas slice (copy-on-write). */
  writeBackTile(tx: number, ty: number, src: RenderTarget = this.active): number {
    const gl = this.gl;
    const slice = this.atlas.alloc();
    const r = this.tileRect(tx, ty);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
    this.atlas.bindDraw(slice, gl.DRAW_FRAMEBUFFER);
    gl.blitFramebuffer(r.x, r.y, r.x + r.w, r.y + r.h, 0, 0, r.w, r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    return slice;
  }

  /** Put a tile (or nothing) back into the active texture. */
  loadTileIntoActive(tx: number, ty: number, slice: number | null) {
    const gl = this.gl;
    const r = this.tileRect(tx, ty);
    if (slice === null) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.active.fbo);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(r.x, r.y, r.w, r.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
    } else {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFbo);
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.atlas.page(slice), 0, this.atlas.layerOf(slice));
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.active.fbo);
      gl.blitFramebuffer(0, 0, r.w, r.h, r.x, r.y, r.x + r.w, r.y + r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }
    this.dirtyMips.add(this.active);
  }

  /**
   * Draw all tiles of `layers` into the currently bound framebuffer with
   * premultiplied "over" (or plain copy when `blend` is false).
   */
  private drawLayers(layers: Layer[], docToClip: Affine, grid: TileGrid, blend: boolean, sampler: WebGLSampler) {
    const gl = this.gl;
    const p = this.tileProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix3fv(p.u.uDocToClip, false, toMat3(docToClip, this.mat));
    gl.uniform1f(p.u.uTile, TILE);
    gl.uniform1i(p.u.uPage, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindSampler(0, sampler);
    if (blend) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(this.tileVao);
    for (const layer of layers) {
      if (!layer.tiles.size) continue;
      gl.uniform1f(p.u.uOpacity, layer.opacity);
      // Group instances by atlas page: one draw call per page.
      const byPage = new Map<number, number[]>();
      for (const [key, t] of layer.tiles) {
        const page = Math.floor(t.slice / PAGE_SLICES);
        let arr = byPage.get(page);
        if (!arr) byPage.set(page, (arr = []));
        const [tx, ty] = grid.tileXY(key);
        arr.push(tx, ty, t.slice % PAGE_SLICES);
      }
      for (const [page, arr] of byPage) {
        const n = arr.length / 3;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.tileBuf);
        if (n > this.tileBufCap) {
          while (this.tileBufCap < n) this.tileBufCap *= 2;
          gl.bufferData(gl.ARRAY_BUFFER, this.tileBufCap * 12, gl.DYNAMIC_DRAW);
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(arr));
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas.pages[page]);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      }
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  private docToFbo(): Affine {
    return [2 / this.docW, 0, 0, 2 / this.docH, -1, -1];
  }

  private fill(target: RenderTarget, layers: Layer[], grid: TileGrid, copy: boolean) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.drawLayers(layers, this.docToFbo(), grid, !copy, this.sNearest);
    this.dirtyMips.add(target);
  }

  private tmp(name: keyof Renderer['tmps']): RenderTarget {
    return (this.tmps[name] ??= createTarget(this.gl, this.docW, this.docH, { mipmaps: true }));
  }

  /**
   * Flatten `layers` (bottom → top) into `dst`, starting from `base` (opaque
   * paper) or transparent. Normal layers draw straight in with "over"; other
   * blend modes need the backdrop, so they ping-pong through a scratch
   * target. Returns the target holding the result: it may be the scratch
   * one, in which case `dst` became the new scratch. Callers must reassign.
   */
  private fold(dst: RenderTarget, layers: Layer[], grid: TileGrid, base: RGB | null, useModes = true): RenderTarget {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.disable(gl.SCISSOR_TEST);
    if (base) gl.clearColor(base[0], base[1], base[2], 1);
    else gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    let cur = dst;
    for (const l of layers) {
      const mode = useModes ? blendIndex(l.blend) : 0;
      if (mode === 0) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, cur.fbo);
        gl.viewport(0, 0, this.docW, this.docH);
        this.drawLayers([l], this.docToFbo(), grid, true, this.sNearest);
        continue;
      }
      const src = this.tmp('layer');
      this.fill(src, [l], grid, false);
      const out = this.tmp('fold');
      this.blendPass(cur, src, out, mode);
      this.tmps.fold = cur;
      this.dirtyMips.delete(cur);
      cur = out;
    }
    this.dirtyMips.add(cur);
    return cur;
  }

  /** out = blend(dst, src, mode), full document. */
  private blendPass(dst: RenderTarget, src: RenderTarget, out: RenderTarget, mode: number) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.viewport(0, 0, this.docW, this.docH);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    const p = this.blendProg;
    gl.useProgram(p.prog);
    gl.uniform1i(p.u.uMode, mode);
    gl.uniform1i(p.u.uDst, 0);
    gl.uniform1i(p.u.uSrc, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, dst.tex);
    gl.bindSampler(0, this.sNearest);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.bindSampler(1, this.sNearest);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Rebuild the working textures for a new active layer / layer change. */
  rebuildCaches(layers: Layer[], activeIndex: number, grid: TileGrid) {
    const vis = (l: Layer) => l.visible && l.opacity > 0;
    // The paper is the bottom of the blend chain, so Multiply etc. blend with it.
    this.below = this.fold(this.below, layers.slice(0, activeIndex).filter(vis), grid, this.paperVisible ? this.paper : null);

    // Above: runs of normal layers share one segment; other modes get their own.
    const groups: { layers: Layer[]; mode: number; isolated?: boolean }[] = [];
    for (const l of layers.slice(activeIndex + 1).filter(vis)) {
      const mode = blendIndex(l.blend);
      const last = groups[groups.length - 1];
      if (mode === 0 && last && last.mode === 0 && !last.isolated) last.layers.push(l);
      else groups.push({ layers: [l], mode });
    }
    if (groups.length > MAX_ABOVE) {
      // Too many segments: flatten the top ones on their own (like an isolated group).
      const tail = groups.splice(MAX_ABOVE - 1);
      groups.push({ layers: tail.flatMap((g) => g.layers), mode: 0, isolated: true });
    }
    while (this.segPool.length < groups.length) this.segPool.push(createTarget(this.gl, this.docW, this.docH, { mipmaps: true }));
    // Free segment textures nobody needs (keep one: the common case).
    while (this.segPool.length > Math.max(1, groups.length)) {
      const t = this.segPool.pop()!;
      this.dirtyMips.delete(t);
      deleteTarget(this.gl, t);
    }
    this.aboveSegs = groups.map((g, i) => {
      this.segPool[i] = this.fold(this.segPool[i], g.layers, grid, null, !!g.isolated);
      return { target: this.segPool[i], mode: g.mode };
    });

    const a = layers[activeIndex];
    // The active texture holds the layer at full opacity; opacity applies at composite time.
    this.fill(this.active, a ? [{ ...a, opacity: 1 }] : [], grid, true);
  }

  /** Put one layer (full opacity) into the active texture, replacing what's there. */
  loadLayerIntoActive(layer: Layer, grid: TileGrid) {
    this.fill(this.active, [{ ...layer, opacity: 1 }], grid, true);
  }

  /**
   * Multi-layer transform preview: the active texture holds `layers` flattened
   * (each with its own opacity and blend mode), so the group lifts and moves as one.
   */
  loadGroupIntoActive(layers: Layer[], grid: TileGrid) {
    const gl = this.gl;
    const src = this.composeLayers(layers, grid);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.active.fbo);
    gl.blitFramebuffer(0, 0, this.docW, this.docH, 0, 0, this.docW, this.docH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    this.dirtyMips.add(this.active);
  }

  /**
   * Flatten `layers` (blend modes included, transparent start) into a
   * scratch target and return it. Valid until the next call that uses scratch targets.
   */
  composeLayers(layers: Layer[], grid: TileGrid): RenderTarget {
    this.tmps.work = this.fold(this.tmp('work'), layers, grid, null);
    return this.tmps.work;
  }

  // ───────────────────────────── readback ─────────────────────────────

  /** Async read of one tile's premultiplied RGBA bytes (256×256×4). */
  readTile(slice: number): Promise<Uint8Array> {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFbo);
    gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.atlas.page(slice), 0, this.atlas.layerOf(slice));
    const p = readPixelsAsync(gl, 0, 0, TILE, TILE);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return p;
  }

  /** Upload tile bytes into a fresh slice (refcount 0; caller retains). */
  uploadTile(rgba: Uint8Array): number {
    const slice = this.atlas.alloc();
    this.atlas.upload(slice, rgba);
    return slice;
  }

  /**
   * Flatten everything (with the live state) into a w×h image. Used for PNG
   * export (full size) and thumbnails (small size, mip-filtered).
   * Returns straight-alpha RGBA rows, top row first.
   */
  async flatten(
    w: number, h: number, st: Omit<PresentState, 'mode' | 'strokeOpacity'>, withPaper = this.paperVisible,
    src: Rect = { x: 0, y: 0, w: this.docW, h: this.docH },
  ): Promise<ImageData> {
    const gl = this.gl;
    const target = createTarget(gl, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, w, h);
    const sx = src.w / w;
    const sy = src.h / h;
    // FBO row r ↔ document y: sp.y = H - fragY, so map doc.y = src.y + sy * (H - sp.y).
    const viewInv: Affine = [sx, 0, 0, -sy, src.x, src.y + src.h];
    const saved = this.paperVisible;
    this.paperVisible = withPaper;
    this.runComposite(viewInv, h, 1 / Math.max(sx, sy), { ...st, mode: 'none', strokeOpacity: 1 }, true);
    this.paperVisible = saved;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
    const px = await readPixelsAsync(gl, 0, 0, w, h);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    deleteTarget(gl, target);
    // viewInv maps FBO row r to document row r, so row 0 is already the top: just un-premultiply.
    const img = new ImageData(w, h);
    const d = img.data;
    const row = w * 4;
    for (let y = 0; y < h; y++) {
      const src = y * row;
      const dst = y * row;
      for (let i = 0; i < row; i += 4) {
        const a = px[src + i + 3];
        if (a === 255) {
          d[dst + i] = px[src + i]; d[dst + i + 1] = px[src + i + 1]; d[dst + i + 2] = px[src + i + 2];
        } else if (a > 0) {
          const k = 255 / a;
          d[dst + i] = px[src + i] * k; d[dst + i + 1] = px[src + i + 1] * k; d[dst + i + 2] = px[src + i + 2] * k;
        }
        d[dst + i + 3] = a;
      }
    }
    return img;
  }

  /** Small preview of a single layer (for the layer panel). Straight alpha, top row first. */
  async layerThumbnail(layer: Layer, grid: TileGrid, w: number, h: number, src: Rect = { x: 0, y: 0, w: this.docW, h: this.docH }): Promise<ImageData> {
    const gl = this.gl;
    // Render at 2× and let the caller's canvas downscale: cheap anti-aliasing.
    const W = w * 2, H = h * 2;
    const target = createTarget(gl, W, H);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, W, H);
    this.drawLayers([{ ...layer, opacity: 1 }], [2 / src.w, 0, 0, 2 / src.h, -1 - (2 * src.x) / src.w, -1 - (2 * src.y) / src.h], grid, true, this.sLinear);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
    const px = await readPixelsAsync(gl, 0, 0, W, H);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    deleteTarget(gl, target);
    // FBO row r = document row r·(docH/H), i.e. already top row first.
    const img = new ImageData(W, H);
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (!a) continue;
      const k = 255 / a;
      img.data[i] = px[i] * k; img.data[i + 1] = px[i + 1] * k; img.data[i + 2] = px[i + 2] * k; img.data[i + 3] = a;
    }
    return img;
  }

  /** Composite colour at a document pixel across all layers (renders one pixel; sync 1-px readback). */
  pickColor(x: number, y: number, st: Omit<PresentState, 'mode' | 'strokeOpacity'>): RGB {
    const gl = this.gl;
    const t = (this.pickTarget ??= createTarget(gl, 1, 1));
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, 1, 1);
    const saved = this.paperVisible;
    this.paperVisible = true;
    this.runComposite([1, 0, 0, 1, Math.floor(x), Math.floor(y)], 1, 1, { ...st, mode: 'none', strokeOpacity: 1 }, true);
    this.paperVisible = saved;
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return [px[0] / 255, px[1] / 255, px[2] / 255];
  }

  private generateMips(t: RenderTarget) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /**
   * Resize every document-sized texture (infinite canvas growth). Contents
   * are dropped: the caller rebuilds caches from the tiles and re-uploads the
   * selection.
   */
  resizeDoc(w: number, h: number) {
    const gl = this.gl;
    if (w > this.maxTex || h > this.maxTex) throw new Error(`Canvas ${w}×${h} exceeds this GPU's texture limit (${this.maxTex}).`);
    const segs = this.segPool.length;
    [this.active, this.below, this.stroke, ...this.segPool, ...Object.values(this.tmps)].forEach((t) => {
      if (!t) return;
      this.dirtyMips.delete(t);
      deleteTarget(gl, t);
    });
    this.tmps = {};
    this.aboveSegs = [];
    if (this.selTex) gl.deleteTexture(this.selTex);
    this.selTex = null;
    this.hasSelection = false;
    this.docW = w;
    this.docH = h;
    this.active = createTarget(gl, w, h, { mipmaps: true });
    this.below = createTarget(gl, w, h, { mipmaps: true });
    this.segPool = Array.from({ length: Math.max(1, segs) }, () => createTarget(gl, w, h, { mipmaps: true }));
    this.stroke = createTarget(gl, w, h, { format: this.strokeFormat });
  }

  dispose() {
    const gl = this.gl;
    [this.active, this.below, this.stroke, this.scratch, ...this.segPool, ...Object.values(this.tmps)].forEach((t) => t && deleteTarget(gl, t));
    if (this.pickTarget) deleteTarget(gl, this.pickTarget);
    if (this.selTex) gl.deleteTexture(this.selTex);
    this.atlas.dispose();
  }
}
