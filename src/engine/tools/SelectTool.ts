import type { Engine } from '../Engine';
import { antsPath, pathD } from './Overlay';
import { type SelectOp, pointsBBox, rasterize } from './SelectionMask';
import type { ToolHandler } from './types';

type P = [number, number];

/**
 * Rectangle / ellipse / lasso / polygon lasso / magic wand.
 * Shift adds to the selection, Alt subtracts (otherwise the toolbar's mode).
 * A click without a drag (rect/ellipse/lasso, replace mode) deselects.
 */
export class SelectTool implements ToolHandler {
  private pts: P[] = [];
  private start: P | null = null;
  private cur: P | null = null;
  private op: SelectOp = 'replace';
  private dragging = false;
  private lastClick = 0;

  constructor(private e: Engine) {}

  get kind() {
    return this.e.toolOpts.selectKind;
  }

  private opFor(ev: PointerEvent): SelectOp {
    if (ev.shiftKey && ev.altKey) return 'intersect';
    if (ev.shiftKey) return 'add';
    if (ev.altKey) return 'subtract';
    return this.e.toolOpts.selectOp;
  }

  down(ev: PointerEvent, p: P) {
    const kind = this.kind;
    if (kind === 'wand') {
      void this.e.magicWand(p, this.opFor(ev));
      return;
    }
    if (kind === 'poly') {
      const now = performance.now();
      if (!this.pts.length) {
        this.op = this.opFor(ev);
        this.pts = [p];
      } else if (this.nearFirst(p) || now - this.lastClick < 300) {
        this.finish();
        return;
      } else {
        this.pts.push(p);
      }
      this.lastClick = now;
      this.cur = p;
      this.draw();
      return;
    }
    this.op = this.opFor(ev);
    this.start = p;
    this.cur = p;
    this.pts = [p];
    this.dragging = true;
  }

  move(_ev: PointerEvent, p: P) {
    if (this.kind === 'poly') {
      if (this.pts.length) { this.cur = p; this.draw(); }
      return;
    }
    if (!this.dragging) return;
    this.cur = p;
    if (this.kind === 'lasso') {
      const last = this.pts[this.pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) * this.e.viewport.zoom > 1.5) this.pts.push(p);
    }
    this.draw();
  }

  up() {
    if (!this.dragging || this.kind === 'poly') return;
    this.dragging = false;
    const [sx, sy] = this.e.viewport.docToScreen(...this.start!);
    const [cx, cy] = this.e.viewport.docToScreen(...this.cur!);
    const tiny = this.kind === 'lasso' ? this.pts.length < 3 : Math.hypot(cx - sx, cy - sy) < 3;
    if (tiny) {
      this.reset();
      if (this.op === 'replace') this.e.deselect();
      return;
    }
    this.finish();
  }

  cancel() {
    this.reset();
  }

  key(ev: KeyboardEvent): boolean {
    if (this.kind === 'poly' && this.pts.length) {
      if (ev.key === 'Enter') { this.finish(); return true; }
      if (ev.key === 'Escape') { this.reset(); return true; }
      if (ev.key === 'Backspace') {
        this.pts.pop();
        if (!this.pts.length) this.reset(); else this.draw();
        return true;
      }
    }
    return false;
  }

  deactivate() {
    this.reset();
  }

  redraw() {
    this.draw();
  }

  private nearFirst(p: P) {
    if (this.pts.length < 3) return false;
    const [ax, ay] = this.e.viewport.docToScreen(...this.pts[0]);
    const [bx, by] = this.e.viewport.docToScreen(...p);
    return Math.hypot(ax - bx, ay - by) < 10;
  }

  private reset() {
    this.pts = [];
    this.start = this.cur = null;
    this.dragging = false;
    this.e.overlay.clear('select');
  }

  /** Outline of the shape in progress, in document coordinates. */
  private shape(): P[] {
    const k = this.kind;
    if (k === 'lasso' || k === 'poly') return this.cur && k === 'poly' ? [...this.pts, this.cur] : this.pts;
    const [x0, y0] = this.start!;
    const [x1, y1] = this.cur!;
    if (k === 'rect') return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    return Array.from({ length: 96 }, (_, i) => {
      const a = (i / 96) * Math.PI * 2;
      return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry] as P;
    });
  }

  private draw() {
    if (!this.start && !this.pts.length) return;
    const v = this.e.viewport;
    const scr = this.shape().map(([x, y]) => v.docToScreen(x, y));
    let markup = antsPath(pathD(scr), this.kind !== 'poly');
    if (this.kind === 'poly' && this.pts.length) {
      const [fx, fy] = v.docToScreen(...this.pts[0]);
      markup += `<circle cx="${fx}" cy="${fy}" r="5" fill="none" stroke="#fff" stroke-width="1.5"/>`;
    }
    this.e.overlay.set('select', markup);
  }

  private finish() {
    const pts = this.shape();
    const kind = this.kind;
    const op = this.op;
    const start = this.start, cur = this.cur;
    this.reset();
    if (pts.length < 3) return;
    const { width, height } = this.e.doc;
    const patch = rasterize(width, height, pointsBBox(pts), (ctx) => {
      if (kind === 'ellipse' && start && cur) {
        ctx.ellipse((start[0] + cur[0]) / 2, (start[1] + cur[1]) / 2, Math.abs(cur[0] - start[0]) / 2, Math.abs(cur[1] - start[1]) / 2, 0, 0, Math.PI * 2);
      } else {
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
        ctx.closePath();
      }
    });
    if (patch) this.e.applySelection(patch, op);
  }
}
