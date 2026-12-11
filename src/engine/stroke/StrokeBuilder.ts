import type { Affine } from '../math/affine';
import { isDirect, type BrushSettings, type DocSample } from '../brush/types';

/**
 * Turns raw pen samples (document space) into evenly spaced dabs.
 *
 * Pipeline per sample:
 *   1. Steady Stroke: a "pulled string" (lazy nose). The nib only moves once the
 *      pen is more than `stringLength` away, which removes hand wobble without
 *      depending on the input sample rate.
 *   2. Light time-based smoothing (EMA with time constant `tau`), also
 *      rate-independent.
 *   3. Quadratic curves through the midpoints of the stabilised points, so
 *      corners are rounded instead of polygonal. Pressure, tilt, azimuth and
 *      speed ride along the same curve.
 *   4. Arc-length walk that drops a dab every `spacing * diameter` px, applying
 *      the brush dynamics (pressure, tilt, speed, jitter, scatter).
 *
 * Output dabs are written into a flat Float32 array (x, y, radius, alpha, angle),
 * which is exactly the GPU instance layout. That avoids per-dab allocations in
 * the hot path.
 */
export const DAB_FLOATS = 5;

/** Direct (smudge/blur/wet) dabs read a scratch copy of the layer; this bounds their size. */
export const MAX_DIRECT_RADIUS = 360;

export interface StrokeOptions {
  /** Pulled-string length in document px (0 = off). */
  stringLength: number;
  /** EMA time constant in ms (0 = off). */
  tau: number;
  /** Screen px per document px, to judge drawing speed like the user sees it. */
  zoom?: number;
}

/** A point on the stroke with every interpolated channel. */
interface Pt {
  x: number;
  y: number;
  p: number;
  /** tilt 0..1 */
  tl: number;
  /** azimuth as a unit vector (interpolates without wrap-around problems) */
  ax: number;
  ay: number;
  /** smoothed speed, screen px / ms */
  v: number;
}

const copyPt = (a: Pt): Pt => ({ ...a });

export class DabSink {
  data: Float32Array;
  count = 0;
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;

  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity * DAB_FLOATS);
  }

  /**
   * Symmetry: every dab is also written through each of these document-space
   * transforms (mirrors / rotations about the symmetry centre).
   */
  mirrors: Affine[] = [];

  push(x: number, y: number, radius: number, alpha: number, angle = 0) {
    this.pushOne(x, y, radius, alpha, angle);
    for (const m of this.mirrors) {
      const [a, b, c, d, e, f] = m;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      this.pushOne(a * x + c * y + e, b * x + d * y + f, radius, alpha, Math.atan2(b * ca + d * sa, a * ca + c * sa));
    }
  }

  private pushOne(x: number, y: number, radius: number, alpha: number, angle: number) {
    if ((this.count + 1) * DAB_FLOATS > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const o = this.count * DAB_FLOATS;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = radius;
    this.data[o + 3] = alpha;
    this.data[o + 4] = angle;
    this.count++;
    const r = radius + 2;
    if (x - r < this.minX) this.minX = x - r;
    if (y - r < this.minY) this.minY = y - r;
    if (x + r > this.maxX) this.maxX = x + r;
    if (y + r > this.maxY) this.maxY = y + r;
  }

  /** Forget the dabs but keep the bounding box (it covers the whole stroke). */
  drain() {
    this.count = 0;
  }

  resetBounds() {
    this.minX = this.minY = Infinity;
    this.maxX = this.maxY = -Infinity;
  }
}

export class StrokeBuilder {
  private brush!: BrushSettings;
  private opts: StrokeOptions = { stringLength: 0, tau: 0 };

  // stabiliser state
  private nib!: Pt;
  private lastT = 0;
  private lastRaw = { x: 0, y: 0 };

  // curve state: previous stabilised point + previous midpoint
  private prev: Pt | null = null;
  private lastMid: Pt | null = null;

  // dab walk state
  private carry = 0;
  /** Direction of travel in radians (for follow-direction stamps). */
  private dir = 0;
  private dirKnown = false;
  private seed = 1;
  private walkPt!: Pt;

  begin(s: DocSample, brush: BrushSettings, opts: StrokeOptions, out: DabSink) {
    this.brush = brush;
    this.opts = opts;
    const az = s.azimuth ?? 0;
    this.nib = { x: s.x, y: s.y, p: s.pressure, tl: s.tilt ?? 0, ax: Math.cos(az), ay: Math.sin(az), v: 0 };
    this.lastT = s.t;
    this.lastRaw = { x: s.x, y: s.y };
    this.prev = copyPt(this.nib);
    this.lastMid = copyPt(this.nib);
    this.walkPt = copyPt(this.nib);
    this.dir = 0;
    this.dirKnown = false;
    this.seed = (Math.floor(s.x * 131 + s.y * 17) | 0) || 1;
    this.emit(this.nib, out);
    this.carry = this.spacingAt(this.nib);
  }

  add(s: DocSample, out: DabSink) {
    const pt = this.stabilize(s);
    if (!pt) return;
    const prev = this.prev!;
    const mid = lerpPt(prev, pt, 0.5);
    this.curve(this.lastMid!, prev, mid, out);
    this.lastMid = mid;
    this.prev = pt;
  }

  /** Finish the stroke: draw the tail from the last midpoint to the nib. */
  end(out: DabSink) {
    if (this.prev && this.lastMid) this.walk(this.lastMid, this.prev, out);
    this.prev = this.lastMid = null;
  }

  /** Current nib position (useful for drawing predicted segments). */
  get nibPoint(): Readonly<{ x: number; y: number; p: number }> {
    return this.prev ?? this.nib;
  }

  /** Radius before jitter (used for spacing and tests). */
  radiusAt(p: number, tilt = 0, speed = 0): number {
    const b = this.brush;
    let f = b.pressureSize ? b.minSize + (1 - b.minSize) * p : 1;
    f *= 1 + b.tiltSize * tiltShade(tilt);
    if (b.speedSize !== 0) {
      const k = Math.min(1, speed / 4);
      f *= b.speedSize < 0 ? 1 + b.speedSize * 0.7 * k : 1 + b.speedSize * k;
    }
    let r = Math.max(0.25, (b.size * f) / 2);
    if (isDirect(b.engine)) r = Math.min(r, MAX_DIRECT_RADIUS);
    return r;
  }

  alphaAt(p: number, tilt = 0): number {
    const b = this.brush;
    // p^0.6: a pencil gets dark at normal drawing pressure (0.3–0.5), and
    // only the lightest touch gives a faint line.
    const po = b.pressureOpacity ? b.minOpacity + (1 - b.minOpacity) * p ** 0.6 : 1;
    return b.flow * po * (1 - b.tiltOpacity * tiltShade(tilt));
  }

  private spacingAt(pt: Pt): number {
    return Math.max(0.35, this.brush.spacing * this.radiusAt(pt.p, pt.tl, pt.v) * 2);
  }

  private stabilize(s: DocSample): Pt | null {
    const n = this.nib;
    const dt = Math.max(0, s.t - this.lastT);
    this.lastT = s.t;

    // Speed from the raw pen motion (before smoothing), in screen px / ms.
    const rawD = Math.hypot(s.x - this.lastRaw.x, s.y - this.lastRaw.y) * (this.opts.zoom ?? 1);
    this.lastRaw = { x: s.x, y: s.y };
    if (dt > 0) {
      const k = 1 - Math.exp(-dt / 40);
      n.v += (Math.min(20, rawD / dt) - n.v) * k;
    }

    let tx = s.x;
    let ty = s.y;
    const L = this.opts.stringLength;
    const fresh = () => {
      n.p = s.pressure;
      n.tl = s.tilt ?? n.tl;
      if (s.azimuth !== undefined && (s.tilt ?? 0) > 0.02) {
        n.ax = Math.cos(s.azimuth);
        n.ay = Math.sin(s.azimuth);
      }
    };
    if (L > 0) {
      const dx = tx - n.x;
      const dy = ty - n.y;
      const d = Math.hypot(dx, dy);
      if (d <= L) {
        // Pen is inside the string radius: the nib stays put, but keep dynamics fresh.
        fresh();
        return null;
      }
      const k = (d - L) / d;
      tx = n.x + dx * k;
      ty = n.y + dy * k;
    }

    if (this.opts.tau > 0) {
      const a = 1 - Math.exp(-dt / this.opts.tau);
      n.x += (tx - n.x) * a;
      n.y += (ty - n.y) * a;
    } else {
      n.x = tx;
      n.y = ty;
    }
    fresh();

    const prev = this.prev!;
    // Ignore sub-pixel jitter; it only creates noise in the curve.
    if (Math.abs(n.x - prev.x) < 0.05 && Math.abs(n.y - prev.y) < 0.05) {
      prev.p = n.p;
      prev.tl = n.tl;
      return null;
    }
    return copyPt(n);
  }

  /** Quadratic Bézier a → b with control c, flattened then walked. */
  private curve(a: Pt, c: Pt, b: Pt, out: DabSink) {
    const len = Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y);
    const steps = Math.min(64, Math.max(1, Math.ceil(len / 2)));
    let p0 = a;
    for (let i = 1; i <= steps; i++) {
      const p1 = bezPt(a, c, b, i / steps);
      this.walk(p0, p1, out);
      p0 = p1;
    }
  }

  private walk(a: Pt, b: Pt, out: DabSink) {
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L === 0) return;
    if (this.brush.followDirection) {
      // Smooth the direction a little so bristle streaks don't flicker.
      const d = Math.atan2(b.y - a.y, b.x - a.x);
      if (!this.dirKnown) {
        this.dir = d;
        this.dirKnown = true;
      }
      let delta = d - this.dir;
      delta = Math.atan2(Math.sin(delta), Math.cos(delta));
      this.dir += delta * Math.min(1, L / 4);
    }
    let s = 0;
    while (s + this.carry <= L) {
      s += this.carry;
      lerpInto(a, b, s / L, this.walkPt);
      this.emit(this.walkPt, out);
      this.carry = this.spacingAt(this.walkPt);
    }
    this.carry -= L - s;
  }

  private emit(pt: Pt, out: DabSink) {
    const b = this.brush;
    let r = this.radiusAt(pt.p, pt.tl, pt.v);
    let a = this.alphaAt(pt.p, pt.tl);
    if (b.sizeJitter > 0) r *= 1 - b.sizeJitter * this.rand();
    if (b.opacityJitter > 0) a *= 1 - b.opacityJitter * this.rand();
    // Sub-pixel dabs: keep a minimal footprint, fade by area so thin lines stay faint.
    if (r < 0.5) {
      a *= (r / 0.5) ** 2;
      r = 0.5;
    }
    if (a <= 0) return;

    let ang = (b.angle * Math.PI) / 180;
    if (b.followDirection) ang += this.dir;
    if (b.tiltAngle) ang += Math.atan2(pt.ay, pt.ax);
    if (b.angleJitter > 0) ang += (this.rand() - 0.5) * 2 * Math.PI * b.angleJitter;

    let x = pt.x;
    let y = pt.y;
    if (b.scatter > 0) {
      const sa = this.rand() * Math.PI * 2;
      const sr = Math.sqrt(this.rand()) * b.scatter * r * 2;
      x += Math.cos(sa) * sr;
      y += Math.sin(sa) * sr;
    }
    out.push(x, y, r, a, ang);
  }

  /** Deterministic per-stroke PRNG (mulberry32), so replays look identical. */
  private rand(): number {
    let t = (this.seed = (this.seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

function lerpPt(a: Pt, b: Pt, t: number): Pt {
  return lerpInto(a, b, t, { x: 0, y: 0, p: 0, tl: 0, ax: 1, ay: 0, v: 0 });
}

function lerpInto(a: Pt, b: Pt, t: number, o: Pt): Pt {
  o.x = a.x + (b.x - a.x) * t;
  o.y = a.y + (b.y - a.y) * t;
  o.p = a.p + (b.p - a.p) * t;
  o.tl = a.tl + (b.tl - a.tl) * t;
  o.ax = a.ax + (b.ax - a.ax) * t;
  o.ay = a.ay + (b.ay - a.ay) * t;
  o.v = a.v + (b.v - a.v) * t;
  return o;
}

function bezPt(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  const wa = u * u, wc = 2 * u * t, wb = t * t;
  return {
    x: wa * a.x + wc * c.x + wb * b.x,
    y: wa * a.y + wc * c.y + wb * b.y,
    p: wa * a.p + wc * c.p + wb * b.p,
    tl: wa * a.tl + wc * c.tl + wb * b.tl,
    ax: wa * a.ax + wc * c.ax + wb * b.ax,
    ay: wa * a.ay + wc * c.ay + wb * b.ay,
    v: wa * a.v + wc * c.v + wb * b.v,
  };
}

/**
 * Tilt → side-of-the-lead shading amount. A normal grip already leans the pen
 * 30–50° (tilt ≈ 0.5–0.8), so shading only starts past that and is full when
 * the pen lies nearly flat. Without this dead zone every stroke drew wide and
 * pale, and pressure barely changed it.
 */
export function tiltShade(tilt: number): number {
  const t = Math.min(1, Math.max(0, (tilt - 0.75) / 0.25));
  return t * t * (3 - 2 * t);
}
