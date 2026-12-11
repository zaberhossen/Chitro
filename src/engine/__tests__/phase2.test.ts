import { describe, expect, it } from 'vitest';
import { jitterColor, hsvToRgb, rgbToHsv } from '../brush/color';
import { BASE_BRUSH, BRUSH_PRESETS } from '../brush/presets';
import { recognize, shapePoints } from '../stroke/predictive';
import { DAB_FLOATS, DabSink, MAX_DIRECT_RADIUS, StrokeBuilder } from '../stroke/StrokeBuilder';

// Deterministic noise for hand-drawn wobble.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;

describe('Predictive Stroke recognition', () => {
  it('recognises a wobbly line', () => {
    const pts = Array.from({ length: 80 }, (_, i) => ({ x: i * 5, y: 100 + rnd() * 4 }));
    const s = recognize(pts, 1);
    expect(s?.kind).toBe('line');
  });

  it('rejects a curve as a line', () => {
    const pts = Array.from({ length: 80 }, (_, i) => ({ x: i * 5, y: 100 + Math.sin(i / 12) * 60 }));
    expect(recognize(pts, 1)).toBeNull();
  });

  it('recognises a rough circle and snaps it round', () => {
    const pts = Array.from({ length: 120 }, (_, i) => {
      const a = (i / 119) * Math.PI * 2 * 0.97;
      const r = 100 + rnd() * 8;
      return { x: 300 + Math.cos(a) * r, y: 300 + Math.sin(a) * r };
    });
    const s = recognize(pts, 1);
    expect(s?.kind).toBe('ellipse');
    if (s?.kind !== 'ellipse') return;
    expect(s.rx).toBe(s.ry);
    expect(s.rx).toBeGreaterThan(90);
    expect(s.rx).toBeLessThan(110);
    expect(Math.hypot(s.cx - 300, s.cy - 300)).toBeLessThan(6);
  });

  it('recognises a rotated ellipse', () => {
    const rot = 0.6;
    const pts = Array.from({ length: 150 }, (_, i) => {
      const a = (i / 149) * Math.PI * 2;
      const u = Math.cos(a) * 200, v = Math.sin(a) * 80;
      return { x: 500 + u * Math.cos(rot) - v * Math.sin(rot) + rnd() * 4, y: 400 + u * Math.sin(rot) + v * Math.cos(rot) + rnd() * 4 };
    });
    const s = recognize(pts, 1);
    expect(s?.kind).toBe('ellipse');
    if (s?.kind !== 'ellipse') return;
    expect(Math.max(s.rx, s.ry)).toBeGreaterThan(180);
    expect(Math.min(s.rx, s.ry)).toBeLessThan(95);
  });

  it('ignores open scribbles and tiny marks', () => {
    const zig = Array.from({ length: 60 }, (_, i) => ({ x: i * 6, y: (i % 2) * 40 }));
    expect(recognize(zig, 1)).toBeNull();
    expect(recognize([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }, { x: 9, y: 0 }], 1)).toBeNull();
  });

  it('shape points close the ellipse and cover the line', () => {
    const e = shapePoints({ kind: 'ellipse', cx: 0, cy: 0, rx: 50, ry: 50, rot: 0, start: 0, dir: 1 }, 2);
    expect(Math.hypot(e[0].x - e.at(-1)!.x, e[0].y - e.at(-1)!.y)).toBeLessThan(8);
    const l = shapePoints({ kind: 'line', a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }, 2);
    expect(l[0].f).toBe(0);
    expect(l.at(-1)!.x).toBe(100);
  });
});

function draw(brush = BASE_BRUSH, samples: { x: number; y: number; pressure?: number; tilt?: number; t?: number }[]) {
  const b = new StrokeBuilder();
  const sink = new DabSink();
  const [s0, ...rest] = samples.map((s, i) => ({ pressure: 1, t: i, ...s }));
  b.begin(s0, brush, { stringLength: 0, tau: 0, zoom: 1 }, sink);
  for (const s of rest) b.add(s, sink);
  b.end(sink);
  const out = [];
  for (let i = 0; i < sink.count; i++) {
    const o = i * DAB_FLOATS;
    out.push({ x: sink.data[o], y: sink.data[o + 1], r: sink.data[o + 2], a: sink.data[o + 3], ang: sink.data[o + 4] });
  }
  return { b, dabs: out };
}

describe('Brush dynamics', () => {
  const line = (n = 50, extra = {}) => Array.from({ length: n }, (_, i) => ({ x: i * 4, y: 0, ...extra }));

  it('tilt grows the dab and lightens it', () => {
    const brush = { ...BASE_BRUSH, size: 10, pressureSize: false, tiltSize: 1, tiltOpacity: 0.5 };
    const up = draw(brush, line(20, { tilt: 0 })).dabs;
    const flat = draw(brush, line(20, { tilt: 1 })).dabs;
    expect(flat[5].r).toBeCloseTo(up[5].r * 2);
    expect(flat[5].a).toBeCloseTo(up[5].a * 0.5);
  });

  it('negative speedSize thins fast strokes', () => {
    const brush = { ...BASE_BRUSH, size: 10, pressureSize: false, speedSize: -1 };
    const slow = draw(brush, line(60).map((p, i) => ({ ...p, t: i * 20 }))).dabs;
    const fast = draw(brush, line(60).map((p, i) => ({ ...p, t: i * 0.5 }))).dabs;
    expect(fast.at(-5)!.r).toBeLessThan(slow.at(-5)!.r * 0.6);
  });

  it('jitter and scatter are deterministic per stroke', () => {
    const brush = { ...BASE_BRUSH, scatter: 1, sizeJitter: 0.5, angleJitter: 1 };
    const a = draw(brush, line()).dabs;
    const b = draw(brush, line()).dabs;
    expect(a).toEqual(b);
    expect(new Set(a.map((d) => d.y.toFixed(2))).size).toBeGreaterThan(5); // scattered off the line
  });

  it('direct brushes cap their radius', () => {
    const { b } = draw({ ...BASE_BRUSH, engine: 'smudge', size: 5000 }, line(3));
    expect(b.radiusAt(1)).toBe(MAX_DIRECT_RADIUS);
  });

  it('every preset is complete', () => {
    for (const p of BRUSH_PRESETS) {
      for (const k of Object.keys(BASE_BRUSH)) expect(p.settings, `${p.id}.${k}`).toHaveProperty(k);
    }
  });
});

describe('colour helpers', () => {
  it('round-trips HSV', () => {
    const c: [number, number, number] = [0.2, 0.6, 0.9];
    const back = hsvToRgb(rgbToHsv(c));
    back.forEach((v, i) => expect(v).toBeCloseTo(c[i]));
  });
  it('jitter stays in gamut', () => {
    for (let i = 0; i < 50; i++) {
      for (const v of jitterColor([0.9, 0.1, 0.5], 1, 1, 1)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});
