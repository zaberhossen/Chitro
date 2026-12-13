/**
 * Procedural brush stamps (our own, generated at start-up, no bundled art).
 * Each stamp is a 128² alpha mask; the dab shader rotates and samples it.
 * Index in this list = layer in the stamp texture array.
 */
export const STAMP_IDS = ['chalk', 'bristle', 'spray', 'flat', 'charcoal', 'watercolor', 'chisel', 'splat', 'comb', 'specks'] as const;
export type TexturedStampId = (typeof STAMP_IDS)[number];
export type StampId = 'round' | TexturedStampId;
export const STAMP_SIZE = 128;

export const STAMP_LABELS: Record<StampId, string> = {
  round: 'Round', chalk: 'Chalk', bristle: 'Bristle', spray: 'Spray', flat: 'Flat nib', charcoal: 'Charcoal', watercolor: 'Watercolor',
  chisel: 'Chisel', splat: 'Ink splat', comb: 'Fine bristles', specks: 'Ink specks',
};

export function stampIndex(id: StampId): number {
  return id === 'round' ? -1 : STAMP_IDS.indexOf(id);
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Value noise on a small lattice, for organic edges. */
function makeNoise(rand: () => number, n = 32) {
  const g = new Float32Array(n * n).map(() => rand());
  return (x: number, y: number) => {
    const fx = ((x % n) + n) % n;
    const fy = ((y % n) + n) % n;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
    const sx = fx - x0, sy = fy - y0;
    const u = sx * sx * (3 - 2 * sx), v = sy * sy * (3 - 2 * sy);
    const a = g[y0 * n + x0], b = g[y0 * n + x1], c = g[y1 * n + x0], d = g[y1 * n + x1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

/** Returns STAMP_IDS.length masks of STAMP_SIZE² bytes. */
export function generateStamps(): Uint8Array[] {
  const S = STAMP_SIZE;
  const out: Uint8Array[] = [];
  const field = (fn: (x: number, y: number) => number) => {
    const m = new Uint8Array(S * S);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const x = ((i + 0.5) / S) * 2 - 1;
        const y = ((j + 0.5) / S) * 2 - 1;
        m[j * S + i] = Math.round(Math.max(0, Math.min(1, fn(x, y))) * 255);
      }
    }
    return m;
  };

  for (const id of STAMP_IDS) {
    const rand = rng(id.length * 7919 + id.charCodeAt(0));
    const noise = makeNoise(rand);
    switch (id) {
      case 'chalk':
        out.push(field((x, y) => {
          const r = Math.hypot(x, y);
          const edge = 0.78 + 0.18 * noise(x * 6 + 3, y * 6 + 7);
          const body = 1 - smooth(edge - 0.08, edge, r);
          const speck = smooth(0.25, 0.6, noise(x * 22, y * 22) * 0.6 + noise(x * 45 + 9, y * 45) * 0.4);
          return body * speck;
        }));
        break;
      case 'charcoal':
        out.push(field((x, y) => {
          const r = Math.hypot(x, y * 1.15);
          const edge = 0.7 + 0.28 * noise(x * 4, y * 4);
          const body = 1 - smooth(edge - 0.25, edge, r);
          const grain = 0.55 + 0.45 * noise(x * 30 + 5, y * 9 + 2);
          return body * grain;
        }));
        break;
      case 'bristle': {
        // Bristle tips across the dab (perpendicular to the stroke): with
        // "follow direction" they drag into parallel streaks.
        const m = new Float32Array(S * S);
        for (let k = 0; k < 46; k++) {
          const by = (rand() * 2 - 1) * 0.92;
          const bx = (rand() * 2 - 1) * 0.12;
          const br = 0.03 + rand() * 0.05;
          const ba = 0.45 + rand() * 0.55;
          stampDisc(m, S, bx, by, br, ba);
        }
        out.push(Uint8Array.from(m, (v) => Math.round(Math.min(1, v) * 255)));
        break;
      }
      case 'spray': {
        const m = new Float32Array(S * S);
        for (let k = 0; k < 260; k++) {
          const a = rand() * Math.PI * 2;
          const r = Math.sqrt(rand()) * 0.9 * (0.4 + 0.6 * rand());
          stampDisc(m, S, Math.cos(a) * r, Math.sin(a) * r, 0.012 + rand() * 0.025, 0.5 + rand() * 0.5);
        }
        out.push(Uint8Array.from(m, (v) => Math.round(Math.min(1, v) * 255)));
        break;
      }
      case 'watercolor':
        // Pigment pools at the wet edge: lighter body, darker ragged rim.
        out.push(field((x, y) => {
          const r = Math.hypot(x, y);
          const edge = 0.8 + 0.15 * noise(x * 3 + 11, y * 3 + 5) + 0.05 * noise(x * 9, y * 9);
          const inside = 1 - smooth(edge - 0.04, edge, r);
          const rim = smooth(edge - 0.3, edge - 0.04, r);
          const body = 0.42 + 0.12 * noise(x * 7 + 2, y * 7 + 8);
          return inside * (body + (1 - body) * rim * 0.75);
        }));
        break;
      case 'chisel':
        // Felt chisel tip: a rounded rectangle with a slightly worn rim.
        out.push(field((x, y) => {
          const w = 0.92, h = 0.34, rr = 0.06;
          const qx = Math.abs(x) - (w - rr), qy = Math.abs(y) - (h - rr);
          const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
          const wobble = 0.025 * (noise(x * 9 + 3, y * 9 + 1) - 0.5);
          return 1 - smooth(-0.03, 0.01, dist + wobble);
        }));
        break;
      case 'splat': {
        // A few ink drops of very different sizes, each a lumpy disc, plus fine satellites.
        const m = new Float32Array(S * S);
        // Drop sizes follow a power law: one or two big drops, many small ones, scattered unevenly.
        const drops: number[][] = [];
        for (let k = 0; k < 14; k++) {
          const a = rand() * Math.PI * 2, d = Math.pow(rand(), 0.7) * 0.75;
          drops.push([Math.cos(a) * d, Math.sin(a) * d, 0.025 + 0.2 * Math.pow(rand(), 3.5)]);
        }
        for (const [cx0, cy0, r0] of drops) {
          for (let k = 0; k < 9; k++) {
            const a = rand() * Math.PI * 2, d = rand() * r0 * 0.45;
            stampDisc(m, S, cx0 + Math.cos(a) * d, cy0 + Math.sin(a) * d, r0 * (0.55 + rand() * 0.35), 1);
          }
        }
        for (let k = 0; k < 30; k++) {
          const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * 0.92;
          stampDisc(m, S, Math.cos(a) * d, Math.sin(a) * d, 0.008 + rand() * 0.022, 1);
        }
        out.push(Uint8Array.from(m, (v) => Math.round(Math.min(1, v) * 255)));
        break;
      }
      case 'comb': {
        // Many fine, evenly spread bristles across a flat brush; with "follow
        // direction" they drag into parallel hairlines with gaps between them.
        const m = new Float32Array(S * S);
        const n = 34;
        for (let k = 0; k < n; k++) {
          const by = -0.9 + (1.8 * (k + 0.2 + rand() * 0.6)) / n;
          if (rand() < 0.12) continue; // the odd missing hair
          stampDisc(m, S, (rand() * 2 - 1) * 0.06, by, 0.018 + rand() * 0.02, 0.35 + rand() * 0.65);
        }
        out.push(Uint8Array.from(m, (v) => Math.round(Math.min(1, v) * 255)));
        break;
      }
      case 'specks': {
        // Spray of solid ink specks: dense in the middle, thinning outwards, irregular shapes.
        const m = new Float32Array(S * S);
        for (let k = 0; k < 170; k++) {
          const a = rand() * Math.PI * 2, d = Math.pow(rand(), 0.8) * 0.92;
          const cx0 = Math.cos(a) * d, cy0 = Math.sin(a) * d, r0 = 0.007 + 0.03 * Math.pow(rand(), 2.5);
          stampDisc(m, S, cx0, cy0, r0, 1);
          if (r0 > 0.015) stampDisc(m, S, cx0 + (rand() - 0.5) * r0, cy0 + (rand() - 0.5) * r0, r0 * 0.7, 1);
        }
        out.push(Uint8Array.from(m, (v) => Math.round(Math.min(1, v) * 255)));
        break;
      }
      case 'flat':
        // Calligraphy nib: thin ellipse. Line width depends on stroke direction.
        out.push(field((x, y) => {
          const d = Math.hypot(x / 0.95, y / 0.2);
          return 1 - smooth(0.85, 1, d);
        }));
        break;
    }
  }
  return out;
}

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function stampDisc(m: Float32Array, S: number, cx: number, cy: number, r: number, a: number) {
  const px = ((cx + 1) / 2) * S, py = ((cy + 1) / 2) * S, pr = (r / 2) * S;
  for (let j = Math.max(0, Math.floor(py - pr - 1)); j < Math.min(S, Math.ceil(py + pr + 1)); j++) {
    for (let i = Math.max(0, Math.floor(px - pr - 1)); i < Math.min(S, Math.ceil(px + pr + 1)); i++) {
      const d = Math.hypot(i + 0.5 - px, j + 0.5 - py);
      const v = Math.max(0, Math.min(1, pr - d + 0.5)) * a;
      m[j * S + i] = 1 - (1 - m[j * S + i]) * (1 - v);
    }
  }
}
