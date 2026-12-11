/**
 * Predictive Stroke: recognise a rough line, circle or ellipse and return the
 * clean shape. Works on document-space points; `pxScale` (screen px per doc px)
 * keeps the tolerances relative to what the user sees.
 */
export interface P2 {
  x: number;
  y: number;
}

export type Shape =
  | { kind: 'line'; a: P2; b: P2 }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rot: number; start: number; dir: 1 | -1 };

const dist = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.y - b.y);

export function pathLength(pts: P2[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

/** Resample to `n` points evenly spaced by arc length (removes speed bias). */
export function resample(pts: P2[], n: number): P2[] {
  const L = pathLength(pts);
  if (pts.length < 2 || L === 0) return pts.slice();
  const step = L / (n - 1);
  const out: P2[] = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length && out.length < n; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let d = dist(a, b);
    while (acc + d >= step && out.length < n) {
      const t = (step - acc) / d;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push(p);
      a = p;
      d = dist(a, b);
      acc = 0;
    }
    acc += d;
  }
  while (out.length < n) out.push(pts[pts.length - 1]);
  return out;
}

export function recognize(raw: P2[], pxScale = 1): Shape | null {
  if (raw.length < 4) return null;
  const L = pathLength(raw);
  if (L * pxScale < 25) return null; // too small to be meant as a shape
  const pts = resample(raw, 64);
  return recognizeLine(pts, L, pxScale) ?? recognizeEllipse(pts, L, pxScale);
}

function recognizeLine(pts: P2[], L: number, pxScale: number): Shape | null {
  const a = pts[0];
  const b = pts[pts.length - 1];
  const chord = dist(a, b);
  if (chord === 0 || L / chord > 1.08) return null;
  const nx = -(b.y - a.y) / chord;
  const ny = (b.x - a.x) / chord;
  let maxDev = 0;
  for (const p of pts) maxDev = Math.max(maxDev, Math.abs((p.x - a.x) * nx + (p.y - a.y) * ny));
  // Allow a wobble of 4% of the length, but at least a few screen px.
  if (maxDev > Math.max(4 / pxScale, chord * 0.04)) return null;
  return { kind: 'line', a: { ...a }, b: { ...b } };
}

function recognizeEllipse(pts: P2[], L: number, pxScale: number): Shape | null {
  const n = pts.length;
  // Must be (nearly) closed: gap smaller than 18% of the perimeter.
  const gap = dist(pts[0], pts[n - 1]);
  if (gap > L * 0.18 && gap * pxScale > 30) return null;

  // Centroid + principal axes (PCA of the evenly resampled outline).
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    const dx = p.x - cx, dy = p.y - cy;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  sxx /= n; syy /= n; sxy /= n;
  const rot = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(rot), s = Math.sin(rot);
  // Points on an ellipse sampled by arc length: variance along an axis ≈ r²/2.
  let vu = 0, vv = 0;
  for (const p of pts) {
    const u = (p.x - cx) * c + (p.y - cy) * s;
    const v = -(p.x - cx) * s + (p.y - cy) * c;
    vu += u * u; vv += v * v;
  }
  let rx = Math.sqrt((2 * vu) / n);
  let ry = Math.sqrt((2 * vv) / n);
  if (rx < 1 || ry < 1 || Math.min(rx, ry) / Math.max(rx, ry) < 0.12) return null;

  // Residual: normalised radius of every point should be ≈ 1, and the outline
  // must sweep (close to) a full turn around the centre.
  let err = 0;
  let sweep = 0;
  let prevAng = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const u = (p.x - cx) * c + (p.y - cy) * s;
    const v = -(p.x - cx) * s + (p.y - cy) * c;
    err += Math.abs(Math.hypot(u / rx, v / ry) - 1);
    const ang = Math.atan2(v / ry, u / rx);
    if (i > 0) {
      let d = ang - prevAng;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      sweep += d;
    }
    prevAng = ang;
  }
  err /= n;
  if (err > 0.11 || Math.abs(sweep) < Math.PI * 1.65) return null;

  // Snap near-circles to circles.
  if (Math.abs(rx - ry) / Math.max(rx, ry) < 0.1) rx = ry = (rx + ry) / 2;
  const p0 = pts[0];
  const u0 = (p0.x - cx) * c + (p0.y - cy) * s;
  const v0 = -(p0.x - cx) * s + (p0.y - cy) * c;
  return { kind: 'ellipse', cx, cy, rx, ry, rot, start: Math.atan2(v0 / ry, u0 / rx), dir: sweep > 0 ? 1 : -1 };
}

/** Points along a shape, with `f` = fraction of the way along (for mapping pressure). */
export function shapePoints(shape: Shape, spacing: number): (P2 & { f: number })[] {
  const out: (P2 & { f: number })[] = [];
  if (shape.kind === 'line') {
    const L = dist(shape.a, shape.b);
    const n = Math.max(2, Math.ceil(L / spacing) + 1);
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      out.push({ x: shape.a.x + (shape.b.x - shape.a.x) * f, y: shape.a.y + (shape.b.y - shape.a.y) * f, f });
    }
    return out;
  }
  const { cx, cy, rx, ry, rot, start, dir } = shape;
  const perim = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  // A little overlap so the joint closes without a notch.
  const total = Math.PI * 2 * 1.02;
  const n = Math.max(16, Math.ceil((perim * 1.02) / spacing) + 1);
  const c = Math.cos(rot), s = Math.sin(rot);
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    const t = start + dir * total * f;
    const u = Math.cos(t) * rx, v = Math.sin(t) * ry;
    out.push({ x: cx + u * c - v * s, y: cy + u * s + v * c, f });
  }
  return out;
}
