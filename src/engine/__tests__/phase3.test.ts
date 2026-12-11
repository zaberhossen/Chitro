import { describe, expect, it } from 'vitest';
import { SelectionMask, maskBoundsOf } from '../tools/SelectionMask';
import { Guides } from '../tools/Guides';
import { DEFAULT_TOOL_OPTIONS } from '../tools/options';
import { apply } from '../math/affine';
import { BLEND_MODES, blendIndex } from '../document/Document';
import { BLEND } from '../render/shaders';
import type { Engine } from '../Engine';

const patch = (x: number, y: number, w: number, h: number) => ({ rect: { x, y, w, h }, data: new Uint8Array(w * h).fill(255) });

describe('SelectionMask', () => {
  it('replace / add / subtract / intersect', () => {
    const m = new SelectionMask(20, 10);
    m.apply(patch(2, 2, 4, 4), 'replace');
    expect(m.bounds).toEqual({ x: 2, y: 2, w: 4, h: 4 });
    m.apply(patch(10, 5, 3, 3), 'add');
    expect(m.bounds).toEqual({ x: 2, y: 2, w: 11, h: 6 });
    m.apply(patch(10, 5, 3, 3), 'subtract');
    expect(m.bounds).toEqual({ x: 2, y: 2, w: 4, h: 4 });
    m.apply(patch(4, 4, 10, 10), 'intersect');
    expect(m.bounds).toEqual({ x: 4, y: 4, w: 2, h: 2 });
    expect(m.at(5, 5)).toBe(255);
    expect(m.at(3, 3)).toBe(0);
  });
  it('emptying the selection clears it; invert of nothing selects all', () => {
    const m = new SelectionMask(8, 8);
    m.apply(patch(0, 0, 2, 2), 'replace');
    m.apply(patch(0, 0, 2, 2), 'subtract');
    expect(m.active).toBe(false);
    expect(m.at(3, 3)).toBe(255);
    m.invert();
    expect(m.bounds).toEqual({ x: 0, y: 0, w: 8, h: 8 });
    m.apply(patch(0, 0, 8, 4), 'replace');
    m.invert();
    expect(m.bounds).toEqual({ x: 0, y: 4, w: 8, h: 4 });
  });
  it('clips patches at the document edge', () => {
    const m = new SelectionMask(10, 10);
    m.apply(patch(-3, 8, 6, 6), 'replace');
    expect(m.bounds).toEqual({ x: 0, y: 8, w: 3, h: 2 });
    expect(maskBoundsOf(new Uint8Array(16), 4, 4)).toBeNull();
  });
});

describe('Guides symmetry', () => {
  const make = (symmetry: string, sectors = 6) => {
    const fake = {
      doc: { width: 200, height: 100 },
      toolOpts: { ...DEFAULT_TOOL_OPTIONS, symmetry, symmetrySectors: sectors },
      viewport: { zoom: 1 },
    } as unknown as Engine;
    return new Guides(fake);
  };
  it('mirrors across the centre', () => {
    const [m] = make('x').mirrors();
    expect(apply(m, 30, 40)).toEqual([170, 40]);
    const ms = make('xy').mirrors();
    expect(ms).toHaveLength(3);
    const r = apply(ms[2], 30, 40);
    expect(r[0]).toBeCloseTo(170); expect(r[1]).toBeCloseTo(60);
  });
  it('radial keeps every copy at the same distance from the centre', () => {
    const ms = make('radial', 6).mirrors();
    expect(ms).toHaveLength(5);
    for (const m of ms) {
      const [x, y] = apply(m, 150, 50);
      expect(Math.hypot(x - 100, y - 50)).toBeCloseTo(50);
    }
    expect(make('off').mirrors()).toHaveLength(0);
  });
});

describe('blend modes', () => {
  it('shader dispatch covers every mode in order', () => {
    expect(BLEND_MODES).toHaveLength(17);
    expect(blendIndex('normal')).toBe(0);
    expect(blendIndex('luminosity')).toBe(16);
    expect(BLEND).toContain('blendRGB');
  });
});
