/**
 * The selection: one byte per document pixel (0 = outside, 255 = inside,
 * values between = anti-aliased / feathered edge). Lives on the CPU so
 * add/subtract/invert and the bounding box are cheap and exact; the GPU gets
 * a copy (R8 texture) for clipping paint and drawing marching ants.
 */
export type SelectOp = 'replace' | 'add' | 'subtract' | 'intersect';

export interface IRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A partial mask covering `rect` of the document. */
export interface MaskPatch {
  rect: IRect;
  data: Uint8Array;
}

export class SelectionMask {
  /** null = nothing selected (everything is editable). */
  data: Uint8Array | null = null;
  bounds: IRect | null = null;

  constructor(public width: number, public height: number) {}

  /** Re-place a mask made for a w0×h0 canvas into this one, offset by (dx, dy). */
  static remap(data: Uint8Array, w0: number, h0: number, w: number, h: number, dx: number, dy: number): Uint8Array {
    const out = new Uint8Array(w * h);
    const cw = Math.min(w0, w - dx);
    for (let y = 0; y < h0 && y + dy < h; y++) out.set(data.subarray(y * w0, y * w0 + cw), (y + dy) * w + dx);
    return out;
  }

  /** The canvas grew: keep the selection on the same content. */
  resize(w: number, h: number, dx: number, dy: number) {
    if (this.data) this.data = SelectionMask.remap(this.data, this.width, this.height, w, h, dx, dy);
    this.width = w;
    this.height = h;
    this.updateBounds();
  }

  get active() {
    return this.data !== null;
  }

  clone(): Uint8Array | null {
    return this.data ? this.data.slice() : null;
  }

  restore(data: Uint8Array | null) {
    this.data = data ? data.slice() : null;
    this.updateBounds();
  }

  clear() {
    this.data = null;
    this.bounds = null;
  }

  selectAll() {
    this.data = new Uint8Array(this.width * this.height).fill(255);
    this.bounds = { x: 0, y: 0, w: this.width, h: this.height };
  }

  invert() {
    if (!this.data) return this.selectAll();
    const d = this.data;
    for (let i = 0; i < d.length; i++) d[i] = 255 - d[i];
    this.updateBounds();
  }

  /** Combine a patch (or a full-size mask) into the selection. */
  apply(patch: MaskPatch, op: SelectOp) {
    const W = this.width;
    if (op === 'replace' || (!this.data && op === 'add')) {
      this.data = new Uint8Array(W * this.height);
      op = 'add';
    }
    if (!this.data) {
      // subtract / intersect with nothing selected = nothing.
      if (op === 'subtract' || op === 'intersect') return this.updateBounds();
    }
    const d = this.data!;
    const { x: px, y: py, w: pw, h: ph } = patch.rect;
    if (op === 'intersect') {
      // Everything outside the patch goes away.
      for (let y = 0; y < this.height; y++) {
        const inY = y >= py && y < py + ph;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const v = inY && x >= px && x < px + pw ? patch.data[(y - py) * pw + (x - px)] : 0;
          d[i] = (d[i] * v + 127) / 255 | 0;
        }
      }
      return this.updateBounds();
    }
    for (let y = 0; y < ph; y++) {
      const dy = y + py;
      if (dy < 0 || dy >= this.height) continue;
      for (let x = 0; x < pw; x++) {
        const dx = x + px;
        if (dx < 0 || dx >= W) continue;
        const v = patch.data[y * pw + x];
        const i = dy * W + dx;
        d[i] = op === 'add' ? Math.max(d[i], v) : Math.min(d[i], 255 - v);
      }
    }
    this.updateBounds();
  }

  updateBounds() {
    this.bounds = this.data ? maskBoundsOf(this.data, this.width, this.height) : null;
    // An empty selection is the same as no selection.
    if (this.data && !this.bounds) this.data = null;
  }

  /** Selection value at a pixel (255 when nothing is selected). */
  at(x: number, y: number): number {
    if (!this.data) return 255;
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.data[(y | 0) * this.width + (x | 0)];
  }
}

export function maskBoundsOf(mask: Uint8Array, w: number, h: number): IRect | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let first = -1;
    for (let x = 0; x < w; x++) if (mask[row + x]) { first = x; break; }
    if (first < 0) continue;
    let last = first;
    for (let x = w - 1; x > first; x--) if (mask[row + x]) { last = x; break; }
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Rasterise a closed shape (document coords) into an anti-aliased patch,
 * only as big as the shape's bounding box. Uses Canvas 2D (browser only).
 */
export function rasterize(
  docW: number, docH: number,
  bbox: IRect,
  draw: (ctx: OffscreenCanvasRenderingContext2D) => void,
): MaskPatch | null {
  const x0 = Math.max(0, Math.floor(bbox.x) - 1);
  const y0 = Math.max(0, Math.floor(bbox.y) - 1);
  const x1 = Math.min(docW, Math.ceil(bbox.x + bbox.w) + 1);
  const y1 = Math.min(docH, Math.ceil(bbox.y + bbox.h) + 1);
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x1 - x0, h = y1 - y0;
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.translate(-x0, -y0);
  ctx.fillStyle = '#000';
  ctx.beginPath();
  draw(ctx);
  ctx.fill('nonzero');
  const px = ctx.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = px[i * 4 + 3];
  return { rect: { x: x0, y: y0, w, h }, data };
}

/** Bounding box of a point list. */
export function pointsBBox(pts: readonly (readonly [number, number])[]): IRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
