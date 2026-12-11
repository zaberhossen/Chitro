import {
  type Affine, aroundPoint, apply, identity, invert, multiply, rotate, scale, translate,
} from '../math/affine';

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;

/**
 * Document → screen (CSS px) transform. Every navigation op is applied in
 * screen space around a pivot, so pan/zoom/rotate/flip compose freely.
 */
export class Viewport {
  m: Affine = identity();
  private inv: Affine = identity();
  flipped = false;
  screenW = 1;
  screenH = 1;

  constructor(public docW: number, public docH: number) {}

  get zoom(): number {
    return Math.sqrt(Math.abs(this.m[0] * this.m[3] - this.m[1] * this.m[2]));
  }

  /**
   * Screen rotation in radians, measured on the document's y-axis so it stays
   * correct when the view is mirrored (mirroring only flips the x-axis).
   */
  get rotation(): number {
    return Math.atan2(-this.m[2], this.m[3]);
  }

  private set(m: Affine) {
    this.m = m;
    this.inv = invert(m);
  }

  screenToDoc(x: number, y: number): [number, number] {
    return apply(this.inv, x, y);
  }

  docToScreen(x: number, y: number): [number, number] {
    return apply(this.m, x, y);
  }

  get inverse(): Affine {
    return this.inv;
  }

  resize(w: number, h: number) {
    // Keep the document point at the screen centre fixed across resizes.
    const [cx, cy] = this.screenToDoc(this.screenW / 2, this.screenH / 2);
    const first = this.screenW <= 1;
    this.screenW = w;
    this.screenH = h;
    if (first) return this.fit();
    const [sx, sy] = this.docToScreen(cx, cy);
    this.set(multiply(translate(w / 2 - sx, h / 2 - sy), this.m));
  }

  /** Frame `r` (default: the whole canvas) in the view, zoom capped at `maxZoom`. */
  fit(r = { x: 0, y: 0, w: this.docW, h: this.docH }, maxZoom = MAX_ZOOM) {
    const z = Math.min(maxZoom, Math.min(this.screenW / r.w, this.screenH / r.h) * 0.9);
    this.flipped = false;
    this.set(
      multiply(
        translate(this.screenW / 2, this.screenH / 2),
        multiply(scale(z), translate(-(r.x + r.w / 2), -(r.y + r.h / 2))),
      ),
    );
  }

  /** 100% zoom, keeping rotation/flip, centred on the screen centre. */
  actualPixels() {
    this.zoomAt(1 / this.zoom, this.screenW / 2, this.screenH / 2);
  }

  /**
   * The canvas grew: content moved by (dx, dy) document px. Keep it where it
   * is on screen.
   */
  shiftDoc(dx: number, dy: number, docW: number, docH: number) {
    this.docW = docW;
    this.docH = docH;
    this.set(multiply(this.m, translate(-dx, -dy)));
  }

  pan(dx: number, dy: number) {
    this.set(multiply(translate(dx, dy), this.m));
  }

  zoomAt(factor: number, px: number, py: number) {
    const z = this.zoom;
    const target = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor));
    const f = target / z;
    if (f === 1) return;
    this.set(aroundPoint(this.m, scale(f), px, py));
  }

  rotateAt(rad: number, px: number, py: number) {
    this.set(aroundPoint(this.m, rotate(rad), px, py));
  }

  /** Rotate so the perceived rotation becomes `rad`. */
  setRotation(rad: number, px = this.screenW / 2, py = this.screenH / 2) {
    this.rotateAt(rad - this.rotation, px, py);
  }

  /** Mirror the view horizontally around a screen point (default: centre). */
  flip(px = this.screenW / 2, py = this.screenH / 2) {
    this.flipped = !this.flipped;
    this.set(aroundPoint(this.m, scale(-1, 1), px, py));
  }

  /** Combined pinch transform: translate pivot, rotate and scale around it. */
  gesture(fromX: number, fromY: number, toX: number, toY: number, factor: number, rad: number) {
    const z = this.zoom;
    const f = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor)) / z;
    const op = multiply(translate(toX, toY), multiply(rotate(rad), multiply(scale(f), translate(-fromX, -fromY))));
    this.set(multiply(op, this.m));
  }
}
