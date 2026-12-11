import { describe, expect, it } from 'vitest';
import { BASE_BRUSH } from '../brush/presets';
import type { BrushSettings } from '../brush/types';
import { History } from '../history/History';
import { PressureCurve } from '../input/pressure';
import { DAB_FLOATS, DabSink, StrokeBuilder } from '../stroke/StrokeBuilder';
import { Viewport } from '../render/Viewport';

const brush: BrushSettings = {
  ...BASE_BRUSH,
  size: 10, minSize: 0.5, hardness: 1, spacing: 0.1,
};

function dabs(sink: DabSink) {
  const out: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < sink.count; i++) {
    const o = i * DAB_FLOATS;
    out.push({ x: sink.data[o], y: sink.data[o + 1], r: sink.data[o + 2] });
  }
  return out;
}

describe('StrokeBuilder', () => {
  it('spaces dabs evenly along a straight line, independent of sample density', () => {
    for (const step of [0.5, 3, 25]) {
      const b = new StrokeBuilder();
      const sink = new DabSink(16);
      b.begin({ x: 0, y: 0, pressure: 1, t: 0 }, brush, { stringLength: 0, tau: 0 }, sink);
      for (let x = step; x <= 200; x += step) b.add({ x, y: 0, pressure: 1, t: x }, sink);
      b.end(sink);
      const d = dabs(sink);
      // spacing = 10% of 10px diameter = 1px
      const gaps = d.slice(1).map((p, i) => p.x - d[i].x);
      expect(Math.max(...gaps)).toBeLessThan(1.05);
      expect(Math.min(...gaps)).toBeGreaterThan(0.95);
      expect(d[d.length - 1].x).toBeGreaterThan(195);
    }
  });

  it('maps pressure to radius', () => {
    const b = new StrokeBuilder();
    const sink = new DabSink();
    b.begin({ x: 0, y: 0, pressure: 0, t: 0 }, brush, { stringLength: 0, tau: 0 }, sink);
    expect(dabs(sink)[0].r).toBeCloseTo(2.5); // minSize 0.5 * 10 / 2
    expect(b.radiusAt(1)).toBeCloseTo(5);
  });

  it('pulled string keeps the nib still for small wobbles', () => {
    const b = new StrokeBuilder();
    const sink = new DabSink();
    b.begin({ x: 0, y: 0, pressure: 1, t: 0 }, brush, { stringLength: 20, tau: 0 }, sink);
    for (let i = 0; i < 50; i++) b.add({ x: Math.sin(i) * 10, y: Math.cos(i) * 10, pressure: 1, t: i }, sink);
    expect(sink.count).toBe(1); // only the initial dab
    b.add({ x: 100, y: 0, pressure: 1, t: 60 }, sink);
    b.end(sink);
    const last = dabs(sink).at(-1)!;
    expect(last.x).toBeGreaterThan(75);
    expect(last.x).toBeLessThan(81); // nib trails the pen by the string length
  });

  it('tracks the stroke bounding box including the radius', () => {
    const b = new StrokeBuilder();
    const sink = new DabSink();
    b.begin({ x: 50, y: 50, pressure: 1, t: 0 }, brush, { stringLength: 0, tau: 0 }, sink);
    b.add({ x: 80, y: 60, pressure: 1, t: 1 }, sink);
    b.end(sink);
    expect(sink.minX).toBeLessThanOrEqual(45);
    expect(sink.maxX).toBeGreaterThanOrEqual(85);
  });
});

describe('PressureCurve', () => {
  it('is identity-ish when linear, monotonic and bounded otherwise', () => {
    const lin = new PressureCurve(1);
    expect(lin.map(0.5)).toBeCloseTo(0.5, 1);
    for (const f of [0.25, 0.5, 2, 4]) {
      const c = new PressureCurve(f);
      let prev = -1;
      for (let i = 0; i <= 100; i++) {
        const v = c.map(i / 100);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-6);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        prev = v;
      }
    }
    expect(new PressureCurve(0.5).map(0.3)).toBeGreaterThan(0.3); // soft
    expect(new PressureCurve(2).map(0.3)).toBeLessThan(0.3); // firm
  });
});

describe('History', () => {
  const entry = (log: string[], name: string, bytes = 10) => ({
    bytes, undo: () => log.push(`u${name}`), redo: () => log.push(`r${name}`), dispose: () => log.push(`d${name}`),
  });

  it('undoes, redoes and drops the redo branch on push', () => {
    const log: string[] = [];
    const h = new History(1000, 100);
    h.push(entry(log, 'a'));
    h.push(entry(log, 'b'));
    h.undo();
    h.push(entry(log, 'c'));
    expect(log).toEqual(['ub', 'db']);
    expect(h.canRedo).toBe(false);
  });

  it('evicts the oldest entries over budget', () => {
    const log: string[] = [];
    const h = new History(25, 100);
    h.push(entry(log, 'a'));
    h.push(entry(log, 'b'));
    h.push(entry(log, 'c'));
    expect(log).toEqual(['da']);
    expect(h.usedBytes).toBe(20);
  });
});

describe('Viewport', () => {
  it('round-trips screen↔doc under zoom, rotation and flip', () => {
    const v = new Viewport(1000, 800);
    v.resize(1200, 900);
    v.zoomAt(2.3, 300, 200);
    v.rotateAt(0.7, 600, 450);
    v.flip();
    const [x, y] = v.screenToDoc(123, 456);
    const [sx, sy] = v.docToScreen(x, y);
    expect(sx).toBeCloseTo(123);
    expect(sy).toBeCloseTo(456);
  });

  it('keeps the point under the cursor fixed when zooming', () => {
    const v = new Viewport(1000, 800);
    v.resize(1200, 900);
    const before = v.screenToDoc(400, 300);
    v.zoomAt(3, 400, 300);
    const after = v.screenToDoc(400, 300);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it('reports rotation correctly when mirrored', () => {
    const v = new Viewport(100, 100);
    v.resize(500, 500);
    v.rotateAt(0.5, 250, 250);
    expect(v.rotation).toBeCloseTo(0.5);
    v.flip();
    v.setRotation(0);
    expect(v.rotation).toBeCloseTo(0);
    expect(v.flipped).toBe(true);
  });
});
