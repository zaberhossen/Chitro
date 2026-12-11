import type { RGB } from './types';

export type HSV = [number, number, number]; // h 0..360, s 0..1, v 0..1

export function rgbToHsv([r, g, b]: RGB): HSV {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

export function hsvToRgb([h, s, v]: HSV): RGB {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

/** Per-stroke colour variation (hue in ±180°·j, sat/val in ±j). */
export function jitterColor(c: RGB, hue: number, sat: number, val: number, rand = Math.random): RGB {
  if (!hue && !sat && !val) return [...c];
  const [h, s, v] = rgbToHsv(c);
  const cl = (x: number) => Math.min(1, Math.max(0, x));
  return hsvToRgb([
    (h + (rand() * 2 - 1) * 180 * hue + 360) % 360,
    cl(s + (rand() * 2 - 1) * sat),
    cl(v + (rand() * 2 - 1) * val),
  ]);
}
