import { describe, it, expect } from 'vitest';
import { packBits, unpackBits, writePsd, readPsd } from '../io/psd';
import type { DocSnapshot, SnapLayer } from '../io/snapshot';
import { BLEND_MODES } from '../document/Document';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
}

describe('packBits', () => {
  const rnd = lcg(42);
  const mixed: number[] = [];
  for (let i = 0; i < 50; i++) mixed.push(7);
  for (let i = 0; i < 20; i++) mixed.push(i * 3);
  mixed.push(9, 9);
  for (let i = 0; i < 200; i++) mixed.push(1);
  for (let i = 0; i < 5; i++) mixed.push(rnd());
  const cases: [string, Uint8Array][] = [
    ['single byte', new Uint8Array([5])],
    ['constant run 300', new Uint8Array(300).fill(0xab)],
    ['random 300', Uint8Array.from({ length: 300 }, () => rnd())],
    ['mixed', Uint8Array.from(mixed)],
  ];
  for (const [name, src] of cases) {
    it(`roundtrips ${name}`, () => {
      const packed = packBits(src);
      expect(Array.from(unpackBits(packed, src.length))).toEqual(Array.from(src));
    });
  }
  it('compresses constant runs', () => {
    expect(packBits(new Uint8Array(300).fill(1)).length).toBeLessThan(10);
  });
});

function makeLayer(over: Partial<SnapLayer> & { name: string }): SnapLayer {
  const rect = over.rect ?? { x: 0, y: 0, w: 0, h: 0 };
  return {
    visible: true, opacity: 1, blend: 'normal', locked: false, alphaLock: false,
    rgba: new Uint8ClampedArray(rect.w * rect.h * 4), rect, ...over,
  };
}

function buildDoc(paperVisible: boolean): DocSnapshot {
  const ink = { x: 5, y: 6, w: 20, h: 10 };
  const inkPx = new Uint8ClampedArray(ink.w * ink.h * 4);
  for (let y = 0; y < ink.h; y++)
    for (let x = 0; x < ink.w; x++) {
      const p = (y * ink.w + x) * 4;
      inkPx[p] = x * 12;
      inkPx[p + 1] = y * 25;
      inkPx[p + 2] = (x * y) & 255;
      inkPx[p + 3] = (x * 13 + y * 7) % 256;
    }
  const full = { x: 0, y: 0, w: 64, h: 48 };
  const fullPx = new Uint8ClampedArray(64 * 48 * 4);
  for (let i = 0; i < fullPx.length; i += 4) {
    fullPx[i] = (i >> 2) & 255;
    fullPx[i + 1] = 200;
    fullPx[i + 2] = 17;
    fullPx[i + 3] = 255;
  }
  return {
    width: 64, height: 48, paper: [1, 0.5, 0], paperVisible,
    layers: [
      makeLayer({ name: 'Ink', rect: ink, rgba: inkPx, blend: 'multiply', opacity: 0.5, alphaLock: true }),
      makeLayer({ name: 'Hidden ünïcode ✓', visible: false, blend: 'screen', locked: true, rect: full, rgba: fullPx }),
      makeLayer({ name: 'Empty', rect: { x: 0, y: 0, w: 0, h: 0 } }),
    ],
  };
}

describe('psd roundtrip', () => {
  it('roundtrips layers and paper', () => {
    const doc = buildDoc(true);
    const back = readPsd(writePsd(doc));
    expect(back.width).toBe(64);
    expect(back.height).toBe(48);
    expect(back.paperVisible).toBe(true);
    for (let i = 0; i < 3; i++) expect(Math.abs(back.paper[i] - doc.paper[i])).toBeLessThanOrEqual(1 / 255);
    expect(back.layers.length).toBe(3);
    back.layers.forEach((l, i) => {
      const o = doc.layers[i];
      expect(l.name).toBe(o.name);
      expect(l.rect).toEqual(o.rect);
      expect(l.blend).toBe(o.blend);
      expect(l.visible).toBe(o.visible);
      expect(Math.abs(l.opacity - o.opacity)).toBeLessThanOrEqual(1 / 255);
      expect(l.locked).toBe(o.locked);
      expect(l.alphaLock).toBe(o.alphaLock);
      expect(Array.from(l.rgba)).toEqual(Array.from(o.rgba));
    });
    expect(back.composite?.length).toBe(64 * 48 * 4);
  });

  it('handles transparent paper', () => {
    const bytes = writePsd(buildDoc(false));
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint16(12)).toBe(4);
    const back = readPsd(bytes);
    expect(back.paperVisible).toBe(false);
    expect(back.layers.length).toBe(3);
  });

  it('keeps every blend mode', () => {
    const layers = BLEND_MODES.map((m) =>
      makeLayer({ name: m, blend: m, rect: { x: 1, y: 1, w: 2, h: 2 }, rgba: new Uint8ClampedArray(16).fill(100) }),
    );
    const doc: DocSnapshot = { width: 8, height: 8, paper: [1, 1, 1], paperVisible: false, layers };
    const back = readPsd(writePsd(doc));
    expect(back.layers.map((l) => l.blend)).toEqual([...BLEND_MODES]);
  });
});

describe('psd format', () => {
  it('rejects a bad signature', () => {
    const bytes = writePsd(buildDoc(true));
    bytes[0] = 0x58;
    expect(() => readPsd(bytes)).toThrow();
  });

  it('writes the expected header', () => {
    const bytes = writePsd(buildDoc(true));
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('8BPS');
    expect(dv.getUint16(4)).toBe(1);
    expect(dv.getUint16(12)).toBe(3);
    expect(dv.getUint32(14)).toBe(48);
    expect(dv.getUint32(18)).toBe(64);
    expect(dv.getUint16(22)).toBe(8);
    expect(dv.getUint16(24)).toBe(3);
  });
});
