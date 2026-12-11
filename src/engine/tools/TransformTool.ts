import type { Engine } from '../Engine';
import { type M3, type Pt, apply3, inv3, isConvex, rectToQuad } from '../math/homography';
import type { Rect } from '../render/Renderer';
import { svgPts } from './Overlay';
import type { ToolHandler } from './types';

type Drag =
  | { kind: 'move'; last: Pt }
  | { kind: 'rotate'; last: number; c: Pt }
  | { kind: 'corner'; i: number; start: Pt[]; distort: boolean; free: boolean }
  | { kind: 'edge'; i: number; start: Pt[] };

const HANDLE = 10; // screen px hit radius

/**
 * Move / scale / rotate / flip / free distort of the selection (or the whole
 * layer). The lifted pixels live in a floating texture; the box is a quad
 * (TL, TR, BR, BL) in document space, drawn through a homography.
 */
export class TransformTool implements ToolHandler {
  private src: Rect | null = null;
  private quad: Pt[] = [];
  private drag: Drag | null = null;
  private starting = false;
  private hoverCursor = 'move';

  constructor(private e: Engine) {}

  get active() {
    return this.src !== null;
  }

  async activate() {
    if (this.src || this.starting) return;
    this.starting = true;
    const r = await this.e.transformBegin();
    this.starting = false;
    if (!r) return;
    this.src = r;
    this.quad = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
    this.update();
  }

  // ── pointer ──
  down(ev: PointerEvent, p: Pt) {
    if (!this.src) return;
    const hit = this.hit(p);
    if (hit.kind === 'corner') this.drag = { kind: 'corner', i: hit.i, start: this.quad.map((q) => [...q] as Pt), distort: ev.metaKey || ev.ctrlKey || !this.isParallelogram(), free: ev.shiftKey };
    else if (hit.kind === 'edge') this.drag = { kind: 'edge', i: hit.i, start: this.quad.map((q) => [...q] as Pt) };
    else if (hit.kind === 'inside') this.drag = { kind: 'move', last: p };
    else {
      const c = this.center();
      this.drag = { kind: 'rotate', last: Math.atan2(p[1] - c[1], p[0] - c[0]), c };
    }
  }

  move(ev: PointerEvent, p: Pt) {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'move') {
      const dx = p[0] - d.last[0], dy = p[1] - d.last[1];
      this.quad = this.quad.map(([x, y]) => [x + dx, y + dy]);
      d.last = p;
    } else if (d.kind === 'rotate') {
      let a = Math.atan2(p[1] - d.c[1], p[0] - d.c[0]);
      let da = a - d.last;
      if (ev.shiftKey) {
        // Snap the total rotation to 15° steps.
        const total = this.angle() + da;
        const snapped = Math.round(total / (Math.PI / 12)) * (Math.PI / 12);
        da = snapped - this.angle();
        a = d.last + da;
      }
      this.quad = this.quad.map((q) => rotate(q, d.c, da));
      d.last = a;
    } else if (d.kind === 'corner') {
      if (d.distort) {
        const next = d.start.map((q) => [...q] as Pt);
        next[d.i] = p;
        if (isConvex(next)) this.quad = next;
      } else {
        this.quad = scaleCorner(d.start, d.i, p, !d.free && !ev.shiftKey);
      }
    } else if (d.kind === 'edge') {
      this.quad = scaleEdge(d.start, d.i, p);
    }
    this.update();
  }

  up() {
    this.drag = null;
  }

  hover(p: Pt) {
    if (!this.src) return;
    const h = this.hit(p);
    this.hoverCursor = h.kind === 'corner' ? 'nwse-resize' : h.kind === 'edge' ? 'ew-resize' : h.kind === 'inside' ? 'move' : 'alias';
  }

  cursor() {
    return this.src ? this.hoverCursor : 'default';
  }

  cancel() {
    this.drag = null;
  }

  key(ev: KeyboardEvent): boolean {
    if (!this.src) return false;
    if (ev.key === 'Enter') { this.finish(true); return true; }
    if (ev.key === 'Escape') { this.finish(false); return true; }
    const step = ev.shiftKey ? 10 : 1;
    const arrows: Record<string, Pt> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const a = arrows[ev.key];
    if (a) {
      this.quad = this.quad.map(([x, y]) => [x + a[0], y + a[1]]);
      this.update();
      return true;
    }
    return false;
  }

  deactivate() {
    if (this.src) this.finish(true);
  }

  redraw() {
    this.drawOverlay();
  }

  action(a: 'flipH' | 'flipV' | 'rot90' | 'commit' | 'cancel') {
    if (!this.src) return;
    const q = this.quad;
    if (a === 'flipH') this.quad = [q[1], q[0], q[3], q[2]];
    else if (a === 'flipV') this.quad = [q[3], q[2], q[1], q[0]];
    else if (a === 'rot90') { const c = this.center(); this.quad = q.map((p) => rotate(p, c, Math.PI / 2)); }
    else return this.finish(a === 'commit');
    this.update();
  }

  /** Commit or cancel; leaves the tool idle. */
  finish(commit: boolean) {
    if (!this.src) return;
    this.src = null;
    this.drag = null;
    this.e.overlay.clear('transform');
    this.e.transformEnd(commit);
  }

  // ── geometry ──
  private center(): Pt {
    return [this.quad.reduce((s, q) => s + q[0], 0) / 4, this.quad.reduce((s, q) => s + q[1], 0) / 4];
  }

  private angle() {
    const [a, b] = this.quad;
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }

  private isParallelogram() {
    const [a, b, c, d] = this.quad;
    return Math.abs(a[0] + c[0] - b[0] - d[0]) < 0.5 && Math.abs(a[1] + c[1] - b[1] - d[1]) < 0.5;
  }

  private hit(p: Pt): { kind: 'corner' | 'edge'; i: number } | { kind: 'inside' | 'outside' } {
    const v = this.e.viewport;
    const sp = v.docToScreen(...p);
    const scr = this.quad.map((q) => v.docToScreen(...q));
    for (let i = 0; i < 4; i++) if (Math.hypot(scr[i][0] - sp[0], scr[i][1] - sp[1]) < HANDLE) return { kind: 'corner', i };
    for (let i = 0; i < 4; i++) {
      const a = scr[i], b = scr[(i + 1) % 4];
      if (Math.hypot((a[0] + b[0]) / 2 - sp[0], (a[1] + b[1]) / 2 - sp[1]) < HANDLE) return { kind: 'edge', i };
    }
    return pointInQuad(sp, scr) ? { kind: 'inside' } : { kind: 'outside' };
  }

  private update() {
    const src = this.src;
    if (!src) return;
    const H = rectToQuad(src.w, src.h, this.quad);
    // Float px → document px, then invert for the shader.
    const toDoc: M3 = [H[0], H[1], H[2] + 0, H[3], H[4], H[5], H[6], H[7], H[8]];
    this.e.transformUpdate(inv3(toDoc), this.bbox());
    this.drawOverlay();
  }

  private bbox(): Rect | null {
    const { width: W, height: Hh } = this.e.doc;
    const xs = this.quad.map((q) => q[0]), ys = this.quad.map((q) => q[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
    const x1 = Math.min(W, Math.ceil(Math.max(...xs)) + 1), y1 = Math.min(Hh, Math.ceil(Math.max(...ys)) + 1);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }

  private drawOverlay() {
    if (!this.src) return this.e.overlay.clear('transform');
    const v = this.e.viewport;
    const scr = this.quad.map((q) => v.docToScreen(...q));
    const mids = scr.map((a, i) => { const b = scr[(i + 1) % 4]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Pt; });
    const sq = (x: number, y: number, r: number) => `<rect x="${x - r}" y="${y - r}" width="${r * 2}" height="${r * 2}" fill="#fff" stroke="#1a73c9" stroke-width="1.5"/>`;
    const H = rectToQuad(this.src.w, this.src.h, this.quad);
    // Faint grid so distortion is readable.
    let grid = '';
    for (let k = 1; k < 3; k++) {
      const t = k / 3;
      const a = v.docToScreen(...apply3(H, this.src.w * t, 0)), b = v.docToScreen(...apply3(H, this.src.w * t, this.src.h));
      const c = v.docToScreen(...apply3(H, 0, this.src.h * t)), d = v.docToScreen(...apply3(H, this.src.w, this.src.h * t));
      grid += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/><line x1="${c[0]}" y1="${c[1]}" x2="${d[0]}" y2="${d[1]}"/>`;
    }
    this.e.overlay.set('transform',
      `<g stroke="rgba(63,169,245,.45)" stroke-width="1">${grid}</g>`
      + `<polygon points="${svgPts(scr)}" fill="none" stroke="#000" stroke-opacity=".4" stroke-width="3"/>`
      + `<polygon points="${svgPts(scr)}" fill="none" stroke="#3fa9f5" stroke-width="1.5"/>`
      + scr.map(([x, y]) => sq(x, y, 5)).join('') + mids.map(([x, y]) => sq(x, y, 3.5)).join(''));
  }
}

function rotate([x, y]: Pt, [cx, cy]: Pt, a: number): Pt {
  const c = Math.cos(a), s = Math.sin(a);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

function pointInQuad(p: Pt, q: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const [xi, yi] = q[i], [xj, yj] = q[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Scale a parallelogram by dragging corner i, keeping the opposite corner fixed. */
function scaleCorner(q: Pt[], i: number, p: Pt, uniform: boolean): Pt[] {
  const o = q[(i + 2) % 4];
  // Box axes from the fixed corner toward its two neighbours.
  const n1 = q[(i + 1) % 4], n3 = q[(i + 3) % 4];
  const u: Pt = [n3[0] - o[0], n3[1] - o[1]];
  const w: Pt = [n1[0] - o[0], n1[1] - o[1]];
  // Express p - o in the (u, w) basis.
  const det = u[0] * w[1] - u[1] * w[0] || 1e-9;
  const dx = p[0] - o[0], dy = p[1] - o[1];
  let a = (dx * w[1] - dy * w[0]) / det;
  let b = (u[0] * dy - u[1] * dx) / det;
  if (uniform) { const s = (a + b) / 2; a = b = s; }
  if (Math.abs(a) < 1e-3) a = 1e-3 * Math.sign(a || 1);
  if (Math.abs(b) < 1e-3) b = 1e-3 * Math.sign(b || 1);
  const out = q.map((x) => [...x] as Pt);
  out[(i + 3) % 4] = [o[0] + u[0] * a, o[1] + u[1] * a];
  out[(i + 1) % 4] = [o[0] + w[0] * b, o[1] + w[1] * b];
  out[i] = [o[0] + u[0] * a + w[0] * b, o[1] + u[1] * a + w[1] * b];
  return out;
}

/** Drag the midpoint of edge i (q[i]→q[i+1]) along the box axis, keeping the opposite edge fixed. */
function scaleEdge(q: Pt[], i: number, p: Pt): Pt[] {
  const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], d = q[(i + 3) % 4];
  // Axis from the opposite edge's midpoint to this edge's midpoint.
  const m0: Pt = [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2];
  const m1: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const ax: Pt = [m1[0] - m0[0], m1[1] - m0[1]];
  const len2 = ax[0] * ax[0] + ax[1] * ax[1] || 1e-9;
  let k = ((p[0] - m0[0]) * ax[0] + (p[1] - m0[1]) * ax[1]) / len2;
  if (Math.abs(k) < 1e-3) k = 1e-3;
  const out = q.map((x) => [...x] as Pt);
  out[i] = [d[0] + (a[0] - d[0]) * k, d[1] + (a[1] - d[1]) * k];
  out[(i + 1) % 4] = [c[0] + (b[0] - c[0]) * k, c[1] + (b[1] - c[1]) * k];
  return out;
}
