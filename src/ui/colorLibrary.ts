import type { RGB } from '../engine/brush/types';

/**
 * Our own marker-style colour library (no third-party names or codes).
 * Built in OKLCH so every family steps evenly in perceived lightness, the way
 * marker ranges are organised: light tints → mid tones → deep shades.
 */
export interface LibColor {
  name: string;
  rgb: RGB;
}
export interface LibFamily {
  name: string;
  colors: LibColor[];
}

/** OKLCH → linear sRGB (may be out of 0..1 when outside the gamut). */
function oklchToLinear(L: number, C: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function oklchToRgb(L: number, C: number, h: number): RGB {
  return oklchToLinear(L, C, h).map((v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  }) as RGB;
}

/** Largest chroma ≤ `want` that stays inside sRGB (so tints don't clip into wrong hues). */
function inGamut(L: number, want: number, h: number): RGB {
  let lo = 0, hi = want;
  for (let i = 0; i < 18; i++) {
    const c = (lo + hi) / 2;
    if (oklchToLinear(L, c, h).every((v) => v >= -0.001 && v <= 1.001)) lo = c;
    else hi = c;
  }
  return oklchToRgb(L, lo, h);
}

const LIGHTNESS = [0.95, 0.88, 0.8, 0.71, 0.62, 0.53, 0.44, 0.35];

const HUES: [string, number, number][] = [
  // name, OKLCH hue, max chroma
  ['Rose', 5, 0.2], ['Red', 27, 0.22], ['Vermilion', 40, 0.2], ['Orange', 55, 0.18], ['Ochre', 75, 0.15],
  ['Yellow', 100, 0.19], ['Lime', 125, 0.19], ['Leaf', 145, 0.18], ['Emerald', 160, 0.15], ['Teal', 185, 0.12],
  ['Cyan', 215, 0.13], ['Azure', 240, 0.15], ['Blue', 262, 0.2], ['Indigo', 280, 0.2], ['Violet', 300, 0.2],
  ['Magenta', 330, 0.22],
];

function family(name: string, make: (L: number, i: number) => RGB, steps = LIGHTNESS): LibFamily {
  return { name, colors: steps.map((L, i) => ({ name: `${name} ${i + 1}`, rgb: make(L, i) })) };
}

export const COLOR_LIBRARY: LibFamily[] = [
  family('Neutral Gray', (L) => oklchToRgb(L, 0, 0), [0.97, 0.9, 0.82, 0.72, 0.62, 0.52, 0.42, 0.32, 0.24, 0.16]),
  family('Warm Gray', (L) => oklchToRgb(L, 0.012, 70), [0.95, 0.88, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3]),
  family('Cool Gray', (L) => oklchToRgb(L, 0.014, 250), [0.95, 0.88, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3]),
  family('Skin', (L) => inGamut(L, 0.06 + (0.95 - L) * 0.08, 55), [0.93, 0.86, 0.78, 0.7, 0.6, 0.5, 0.4, 0.32]),
  family('Earth', (L) => inGamut(L, 0.09, 60), [0.8, 0.7, 0.6, 0.5, 0.42, 0.34, 0.27]),
  ...HUES.map(([name, h, c]) => family(name, (L) => inGamut(L, c, h))),
];
