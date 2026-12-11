import type { Engine } from '../Engine';
import type { Affine } from '../math/affine';
import { svgPts } from './Overlay';

type P = [number, number];

/** Projects a document point onto the guide (or returns it unchanged). */
export type Snapper = (x: number, y: number) => P;

/** French-curve templates in local units (1 ≈ 300 document px at scale 1). */
const CURVES: P[][] = [
  // Classic French curve: a widening spiral arc.
  Array.from({ length: 160 }, (_, i) => {
    const t = i / 159, r = 0.25 + 0.75 * t, a = -0.4 + t * 1.55 * Math.PI;
    return [r * Math.cos(a), 0.62 * r * Math.sin(a)] as P;
  }),
  // S-curve.
  Array.from({ length: 160 }, (_, i) => {
    const x = (i / 159) * 2 - 1;
    return [x, 0.32 * Math.sin(Math.PI * x)] as P;
  }),
  // Ship curve: slowly tightening bend.
  Array.from({ length: 160 }, (_, i) => {
    const t = i / 159;
    return [t * 2 - 1, -0.55 * t ** 3 + 0.15 * t] as P;
  }),
];

const SNAP_PX = 48;   // a stroke must start this close (screen px) to a ruler/ellipse/curve to follow it
const HANDLE_PX = 11;

/**
 * Drawing aids: symmetry, ruler, ellipse guide, French curves and
 * perspective guides. Owns their state, draws them on the overlay, lets the
 * pen drag their handles, and snaps strokes to them.
 */
export class Guides {
  sym: P;
  ruler: { a: P; b: P };
  ellipse: { c: P; rx: number; ry: number; rot: number };
  curve: { c: P; scale: number; rot: number; idx: number };
  persp: { vps: P[] };

  constructor(private e: Engine) {
    const { width: W, height: H } = e.doc;
    const m = Math.min(W, H);
    this.sym = [W / 2, H / 2];
    this.ruler = { a: [W * 0.25, H * 0.5], b: [W * 0.75, H * 0.5] };
    this.ellipse = { c: [W / 2, H / 2], rx: m * 0.3, ry: m * 0.18, rot: 0 };
    this.curve = { c: [W / 2, H / 2], scale: m * 0.3, rot: 0, idx: 0 };
    this.persp = { vps: [[W * 0.1, H * 0.4], [W * 0.9, H * 0.4], [W * 0.5, H * 3]] };
  }

  private get o() {
    return this.e.toolOpts;
  }

  /** The canvas grew: content moved by (dx, dy). */
  shift(dx: number, dy: number) {
    const mv = (p: P): P => [p[0] + dx, p[1] + dy];
    this.sym = mv(this.sym);
    this.ruler = { a: mv(this.ruler.a), b: mv(this.ruler.b) };
    this.ellipse = { ...this.ellipse, c: mv(this.ellipse.c) };
    this.curve = { ...this.curve, c: mv(this.curve.c) };
    this.persp = { vps: this.persp.vps.map(mv) };
  }

  /** Symmetry copies for the dab sink (document space). */
  mirrors(): Affine[] {
    const [cx, cy] = this.sym;
    const s = this.o.symmetry;
    const flipX: Affine = [-1, 0, 0, 1, 2 * cx, 0];
    const flipY: Affine = [1, 0, 0, -1, 0, 2 * cy];
    const rot = (a: number): Affine => {
      const c = Math.cos(a), si = Math.sin(a);
      return [c, si, -si, c, cx - c * cx + si * cy, cy - si * cx - c * cy];
    };
    if (s === 'x') return [flipX];
    if (s === 'y') return [flipY];
    if (s === 'xy') return [flipX, flipY, rot(Math.PI)];
    if (s === 'radial') {
      const n = Math.max(2, Math.round(this.o.symmetrySectors));
      return Array.from({ length: n - 1 }, (_, k) => rot(((k + 1) * 2 * Math.PI) / n));
    }
    return [];
  }

  // ───────────────────────────── snapping ─────────────────────────────

  /** Called at pen-down: returns how to bend this stroke, or null for a free stroke. */
  beginStroke(x: number, y: number): Snapper | null {
    const g = this.o.guide;
    const zoom = this.e.viewport.zoom;
    if (g === 'ruler') {
      const { a, b } = this.ruler;
      const p = projectLine(x, y, a, b);
      if (Math.hypot(p[0] - x, p[1] - y) * zoom > SNAP_PX) return null;
      return (px, py) => projectLine(px, py, a, b);
    }
    if (g === 'ellipse') {
      const p = this.projectEllipse(x, y);
      if (Math.hypot(p[0] - x, p[1] - y) * zoom > SNAP_PX) return null;
      return (px, py) => this.projectEllipse(px, py);
    }
    if (g === 'curve') {
      const pts = this.curvePoints();
      const p = projectPolyline(x, y, pts);
      if (Math.hypot(p[0] - x, p[1] - y) * zoom > SNAP_PX) return null;
      return (px, py) => projectPolyline(px, py, pts);
    }
    if (g === 'perspective') {
      // Wait until the pen has moved a little to see which way the stroke goes,
      // then lock onto the closest family of lines through the start point.
      const start: P = [x, y];
      let dir: P | null = null;
      return (px, py) => {
        if (!dir) {
          const dx = px - start[0], dy = py - start[1];
          if (Math.hypot(dx, dy) * zoom < 8) return [px, py];
          dir = this.perspectiveDir(start, dx, dy);
        }
        return projectLine(px, py, start, [start[0] + dir[0], start[1] + dir[1]]);
      };
    }
    return null;
  }

  private perspectiveDir(s: P, dx: number, dy: number): P {
    const n = this.o.perspective;
    const cands: P[] = this.persp.vps.slice(0, n).map((v) => [v[0] - s[0], v[1] - s[1]]);
    if (n === 1) cands.push([1, 0], [0, 1]);
    if (n === 2) cands.push([0, 1]);
    const len = Math.hypot(dx, dy);
    let best = cands[0], bestCos = -1;
    for (const c of cands) {
      const cl = Math.hypot(c[0], c[1]) || 1;
      const cos = Math.abs((c[0] * dx + c[1] * dy) / (cl * len));
      if (cos > bestCos) { bestCos = cos; best = c; }
    }
    return best;
  }

  private projectEllipse(x: number, y: number): P {
    const { c, rx, ry, rot } = this.ellipse;
    const cs = Math.cos(-rot), sn = Math.sin(-rot);
    const lx = (x - c[0]) * cs - (y - c[1]) * sn, ly = (x - c[0]) * sn + (y - c[1]) * cs;
    const t = Math.atan2(ly / ry, lx / rx);
    const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    return [c[0] + ex * cr - ey * sr, c[1] + ex * sr + ey * cr];
  }

  curvePoints(): P[] {
    const { c, scale, rot, idx } = this.curve;
    const cs = Math.cos(rot), sn = Math.sin(rot);
    return CURVES[idx % CURVES.length].map(([u, v]) => [c[0] + (u * cs - v * sn) * scale, c[1] + (u * sn + v * cs) * scale]);
  }

  nextCurve() {
    this.curve.idx = (this.curve.idx + 1) % CURVES.length;
    this.draw();
  }

  // ───────────────────────────── handles ─────────────────────────────

  private handles(): { at: P; drag: (p: P, start: P) => void }[] {
    const out: { at: P; drag: (p: P, start: P) => void }[] = [];
    const o = this.o;
    if (o.symmetry !== 'off') out.push({ at: this.sym, drag: (p) => { this.sym = p; } });
    if (o.guide === 'ruler') {
      const r = this.ruler;
      out.push({ at: r.a, drag: (p) => { r.a = p; } }, { at: r.b, drag: (p) => { r.b = p; } });
      const mid: P = [(r.a[0] + r.b[0]) / 2, (r.a[1] + r.b[1]) / 2];
      out.push({ at: mid, drag: (p) => { const dx = p[0] - mid[0], dy = p[1] - mid[1]; r.a = [r.a[0] + dx, r.a[1] + dy]; r.b = [r.b[0] + dx, r.b[1] + dy]; } });
    } else if (o.guide === 'ellipse') {
      const el = this.ellipse;
      const cr = Math.cos(el.rot), sr = Math.sin(el.rot);
      out.push({ at: el.c, drag: (p) => { el.c = p; } });
      out.push({ at: [el.c[0] + el.rx * cr, el.c[1] + el.rx * sr], drag: (p) => {
        el.rx = Math.max(4, Math.hypot(p[0] - el.c[0], p[1] - el.c[1]));
        el.rot = Math.atan2(p[1] - el.c[1], p[0] - el.c[0]);
      } });
      out.push({ at: [el.c[0] - el.ry * sr, el.c[1] + el.ry * cr], drag: (p) => {
        el.ry = Math.max(4, Math.abs((p[0] - el.c[0]) * -sr + (p[1] - el.c[1]) * cr));
      } });
    } else if (o.guide === 'curve') {
      const cv = this.curve;
      out.push({ at: cv.c, drag: (p) => { cv.c = p; } });
      out.push({ at: [cv.c[0] + Math.cos(cv.rot) * cv.scale * 1.15, cv.c[1] + Math.sin(cv.rot) * cv.scale * 1.15], drag: (p) => {
        cv.scale = Math.max(20, Math.hypot(p[0] - cv.c[0], p[1] - cv.c[1]) / 1.15);
        cv.rot = Math.atan2(p[1] - cv.c[1], p[0] - cv.c[0]);
      } });
    } else if (o.guide === 'perspective') {
      this.persp.vps.slice(0, o.perspective).forEach((v, i) => {
        out.push({ at: v, drag: (p) => {
          this.persp.vps[i] = p;
          // VP1 and VP2 share the horizon.
          if (i < 2 && o.perspective >= 2) this.persp.vps[1 - i] = [this.persp.vps[1 - i][0], p[1]];
        } });
      });
    }
    return out;
  }

  /** Pen-down at a screen point: if it's on a handle, return a drag function. */
  hit(sx: number, sy: number): ((p: P) => void) | null {
    const v = this.e.viewport;
    for (const h of this.handles()) {
      const [hx, hy] = v.docToScreen(...h.at);
      if (Math.hypot(hx - sx, hy - sy) < HANDLE_PX) {
        const start = h.at;
        return (p) => { h.drag(p, start); this.draw(); };
      }
    }
    return null;
  }

  // ───────────────────────────── drawing ─────────────────────────────

  draw() {
    const o = this.o;
    const v = this.e.viewport;
    const S = (p: P) => v.docToScreen(...p);
    const line = (a: P, b: P, w = 1.5, col = '#3fa9f5', dash = '') =>
      `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
    const knob = (p: P) => `<circle cx="${p[0]}" cy="${p[1]}" r="6" fill="#fff" stroke="#1a73c9" stroke-width="2"/>`;
    let m = '';
    const { width: W, height: H } = this.e.doc;
    const far = Math.hypot(W, H) * 2;

    if (o.symmetry !== 'off') {
      const [cx, cy] = this.sym;
      const axes: number[] = o.symmetry === 'x' ? [Math.PI / 2] : o.symmetry === 'y' ? [0] : o.symmetry === 'xy' ? [0, Math.PI / 2]
        : Array.from({ length: Math.max(2, o.symmetrySectors) }, (_, k) => Math.PI / 2 + (k * 2 * Math.PI) / Math.max(2, o.symmetrySectors));
      for (const a of axes) {
        const both = o.symmetry !== 'radial';
        const p0 = S([cx - (both ? Math.cos(a) * far : 0), cy - (both ? Math.sin(a) * far : 0)]);
        const p1 = S([cx + Math.cos(a) * far, cy + Math.sin(a) * far]);
        m += line(p0, p1, 1, 'rgba(63,169,245,.8)', '6 4');
      }
      m += knob(S(this.sym));
    }

    if (o.guide === 'ruler') {
      const { a, b } = this.ruler;
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      const ux = dx / L, uy = dy / L;
      // A ruler body: a band along the line, extended past the handles.
      const e0: P = [a[0] - ux * far, a[1] - uy * far], e1: P = [b[0] + ux * far, b[1] + uy * far];
      m += line(S(e0), S(e1), 14, 'rgba(63,169,245,.12)') + line(S(e0), S(e1), 1.5);
      m += knob(S(a)) + knob(S(b)) + knob(S([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]));
    } else if (o.guide === 'ellipse') {
      const el = this.ellipse;
      const pts = Array.from({ length: 120 }, (_, i) => {
        const t = (i / 120) * Math.PI * 2, x = el.rx * Math.cos(t), y = el.ry * Math.sin(t);
        return S([el.c[0] + x * Math.cos(el.rot) - y * Math.sin(el.rot), el.c[1] + x * Math.sin(el.rot) + y * Math.cos(el.rot)]);
      });
      m += `<polygon points="${svgPts(pts)}" fill="none" stroke="rgba(63,169,245,.15)" stroke-width="14"/>`;
      m += `<polygon points="${svgPts(pts)}" fill="none" stroke="#3fa9f5" stroke-width="1.5"/>`;
      for (const h of this.handles()) m += knob(S(h.at));
    } else if (o.guide === 'curve') {
      const pts = this.curvePoints().map(S);
      m += `<polyline points="${svgPts(pts)}" fill="none" stroke="rgba(63,169,245,.15)" stroke-width="16" stroke-linecap="round"/>`;
      m += `<polyline points="${svgPts(pts)}" fill="none" stroke="#3fa9f5" stroke-width="1.5"/>`;
      for (const h of this.handles()) m += knob(S(h.at));
    } else if (o.guide === 'perspective') {
      const n = o.perspective;
      const vps = this.persp.vps.slice(0, n);
      if (n >= 1) {
        const hy = vps[0][1];
        m += line(S([-far, hy]), S([W + far, hy]), 1.5, 'rgba(63,169,245,.9)');
      }
      for (const vp of vps) {
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2;
          m += line(S(vp), S([vp[0] + Math.cos(a) * far, vp[1] + Math.sin(a) * far]), 1, 'rgba(63,169,245,.28)');
        }
      }
      for (const vp of vps) m += knob(S(vp));
    }
    this.e.overlay.set('guides', m);
  }
}

function projectLine(x: number, y: number, a: P, b: P): P {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy || 1e-9;
  const t = ((x - a[0]) * dx + (y - a[1]) * dy) / L2;
  return [a[0] + dx * t, a[1] + dy * t];
}

function projectPolyline(x: number, y: number, pts: P[]): P {
  let best: P = pts[0], bd = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
    const px = a[0] + dx * t, py = a[1] + dy * t;
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bd) { bd = d; best = [px, py]; }
  }
  return best;
}
