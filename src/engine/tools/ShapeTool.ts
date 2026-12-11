import type { Engine } from '../Engine';
import { pathD } from './Overlay';
import type { ToolHandler } from './types';

type P = [number, number];

/**
 * Line / rectangle / ellipse (drag) and polyline (click points). Outlines are
 * stroked with the current brush, so they get its texture and taper-free
 * pressure; "Filled" shapes are filled with the current colour.
 */
export class ShapeTool implements ToolHandler {
  private a: P | null = null;
  private b: P | null = null;
  private pts: P[] = [];
  private cur: P | null = null;
  private lastClick = 0;
  private shift = false;

  constructor(private e: Engine) {}

  private get kind() {
    return this.e.toolOpts.shapeKind;
  }

  down(ev: PointerEvent, p: P) {
    this.shift = ev.shiftKey;
    if (this.kind === 'polyline') {
      const now = performance.now();
      if (this.pts.length >= 2 && this.nearFirst(p)) return this.finishPoly(true);
      if (this.pts.length >= 2 && now - this.lastClick < 300) return this.finishPoly(false);
      this.pts.push(p);
      this.cur = p;
      this.lastClick = now;
      this.draw();
      return;
    }
    this.a = p;
    this.b = p;
  }

  move(ev: PointerEvent, p: P) {
    this.shift = ev.shiftKey;
    if (this.kind === 'polyline') {
      if (this.pts.length) { this.cur = p; this.draw(); }
      return;
    }
    if (!this.a) return;
    this.b = p;
    this.draw();
  }

  hover(p: P) {
    if (this.kind === 'polyline' && this.pts.length) { this.cur = p; this.draw(); }
  }

  up() {
    if (this.kind === 'polyline' || !this.a || !this.b) return;
    const pts = this.outline();
    const [ax, ay] = this.e.viewport.docToScreen(...this.a);
    const [bx, by] = this.e.viewport.docToScreen(...this.b);
    this.reset();
    if (Math.hypot(bx - ax, by - ay) < 3) return;
    this.commit(pts, this.kind !== 'line');
  }

  cancel() { this.reset(); }

  key(ev: KeyboardEvent) {
    if (this.kind !== 'polyline' || !this.pts.length) return false;
    if (ev.key === 'Enter') { this.finishPoly(false); return true; }
    if (ev.key === 'Escape') { this.reset(); return true; }
    if (ev.key === 'Backspace') { this.pts.pop(); if (!this.pts.length) this.reset(); else this.draw(); return true; }
    return false;
  }

  deactivate() { this.reset(); }
  redraw() { this.draw(); }

  private nearFirst(p: P) {
    const v = this.e.viewport;
    const [ax, ay] = v.docToScreen(...this.pts[0]);
    const [bx, by] = v.docToScreen(...p);
    return Math.hypot(ax - bx, ay - by) < 10;
  }

  private finishPoly(closed: boolean) {
    const pts = this.pts.slice();
    this.reset();
    if (pts.length >= 2) this.commit(pts, closed);
  }

  private commit(pts: P[], closed: boolean) {
    if (closed && this.e.toolOpts.shapeFill && pts.length >= 3) this.e.fillPolygon(pts);
    else this.e.drawPath(pts, closed);
  }

  private reset() {
    this.a = this.b = this.cur = null;
    this.pts = [];
    this.e.overlay.clear('shape');
  }

  /** The shape's outline in document space (Shift constrains). */
  private outline(): P[] {
    const a = this.a!;
    let b = this.b!;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (this.kind === 'line') {
      if (this.shift) {
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), L = Math.hypot(dx, dy);
        b = [a[0] + Math.cos(ang) * L, a[1] + Math.sin(ang) * L];
      }
      return [a, b];
    }
    if (this.shift) {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      b = [a[0] + Math.sign(dx || 1) * m, a[1] + Math.sign(dy || 1) * m];
    }
    const [x0, y0] = a, [x1, y1] = b;
    if (this.kind === 'rect') return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    const n = Math.max(32, Math.min(720, Math.round((rx + ry) * 0.6)));
    return Array.from({ length: n }, (_, i) => {
      const t = (i / n) * Math.PI * 2;
      return [cx + Math.cos(t) * rx, cy + Math.sin(t) * ry] as P;
    });
  }

  private draw() {
    const v = this.e.viewport;
    let pts: P[];
    let closed = false;
    if (this.kind === 'polyline') {
      if (!this.pts.length) return this.e.overlay.clear('shape');
      pts = this.cur ? [...this.pts, this.cur] : this.pts;
    } else {
      if (!this.a || !this.b) return this.e.overlay.clear('shape');
      pts = this.outline();
      closed = this.kind !== 'line';
    }
    const d = pathD(pts.map((p) => v.docToScreen(...p))) + (closed ? ' Z' : '');
    const fill = closed && this.e.toolOpts.shapeFill ? 'rgba(63,169,245,.15)' : 'none';
    this.e.overlay.set('shape', `<path d="${d}" fill="${fill}" stroke="#000" stroke-opacity=".35" stroke-width="3"/><path d="${d}" fill="none" stroke="#3fa9f5" stroke-width="1.5"/>`);
  }
}
