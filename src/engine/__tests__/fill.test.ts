import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { flood_fill, initSync } from '../../wasm-pkg/graphite_fill.js';
import { maskBounds } from '../fill/FillClient';

const WHITE = [255, 255, 255, 255] as const;
const BLACK = [0, 0, 0, 255] as const;

function blank(w: number, h: number, c: readonly number[] = WHITE): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(c, i * 4);
  return px;
}
function set(px: Uint8Array, w: number, x: number, y: number, c: readonly number[]) {
  px.set(c, (y * w + x) * 4);
}
function outline(px: Uint8Array, w: number, x0: number, y0: number, x1: number, y1: number) {
  for (let x = x0; x <= x1; x++) { set(px, w, x, y0, BLACK); set(px, w, x, y1, BLACK); }
  for (let y = y0; y <= y1; y++) { set(px, w, x0, y, BLACK); set(px, w, x1, y, BLACK); }
}
const count = (m: Uint8Array) => m.reduce((n, v) => n + (v ? 1 : 0), 0);

beforeAll(() => {
  const wasm = fileURLToPath(new URL('../../wasm-pkg/graphite_fill_bg.wasm', import.meta.url));
  initSync({ module: readFileSync(wasm) });
});

describe('flood_fill (wasm)', () => {
  it('fills a closed outline without leaking', () => {
    const w = 40, h = 40, px = blank(w, h);
    outline(px, w, 10, 10, 29, 29);
    const m = flood_fill(px, w, h, 20, 20, 0, 0, 0, true);
    expect(m.length).toBe(w * h);
    expect(count(m)).toBe(18 * 18);
    expect(m[5 * w + 5]).toBe(0);
    expect(m[11 * w + 11]).toBe(255);
    expect(maskBounds(m, w, h)).toEqual({ x: 11, y: 11, w: 18, h: 18 });
  });

  it('closes a 2-px gap with gap=3 but leaks with gap=0', () => {
    const w = 60, h = 60, px = blank(w, h);
    outline(px, w, 15, 15, 44, 44);
    set(px, w, 30, 15, WHITE);
    set(px, w, 31, 15, WHITE);
    const leaky = flood_fill(px, w, h, 30, 30, 0, 0, 0, true);
    expect(leaky[2 * w + 2]).toBe(255);
    const closed = flood_fill(px, w, h, 30, 30, 0, 3, 0, true);
    expect(closed[2 * w + 2]).toBe(0);
    expect(maskBounds(closed, w, h)).toEqual({ x: 16, y: 16, w: 28, h: 28 });
  });

  it('selects every matching pixel in non-contiguous mode', () => {
    const w = 40, h = 40, px = blank(w, h);
    outline(px, w, 10, 10, 29, 29);
    const m = flood_fill(px, w, h, 20, 20, 0, 0, 0, false);
    expect(count(m)).toBe(w * h - 4 * 19);
    expect(m[0]).toBe(255);
  });

  it('respects tolerance and expand, and ignores out-of-bounds seeds', () => {
    const w = 10, h = 1, px = blank(w, h, [100, 100, 100, 255]);
    set(px, w, 3, 0, [120, 100, 100, 255]);
    expect(count(flood_fill(px, w, h, 0, 0, 0, 0, 0, true))).toBe(3);
    expect(count(flood_fill(px, w, h, 0, 0, 20 / 255, 0, 0, true))).toBe(10);
    expect(count(flood_fill(px, w, h, 0, 0, 0, 0, 2, true))).toBe(5);
    expect(count(flood_fill(px, w, h, 10, 0, 1, 0, 0, true))).toBe(0);
  });
});

describe('maskBounds', () => {
  it('returns null for an empty mask', () => {
    expect(maskBounds(new Uint8Array(16), 4, 4)).toBeNull();
  });
  it('bounds scattered pixels', () => {
    const w = 8, h = 6, m = new Uint8Array(w * h);
    m[1 * w + 5] = 255;
    m[4 * w + 2] = 1;
    m[3 * w + 6] = 255;
    expect(maskBounds(m, w, h)).toEqual({ x: 2, y: 1, w: 5, h: 4 });
  });
  it('handles a single pixel at the corner', () => {
    const m = new Uint8Array(9);
    m[8] = 255;
    expect(maskBounds(m, 3, 3)).toEqual({ x: 2, y: 2, w: 1, h: 1 });
  });
});
