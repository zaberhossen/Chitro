import { describe, expect, it } from 'vitest';
import { encodeTiff } from '../io/tiff';

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  void w.write(data as Uint8Array<ArrayBuffer>);
  void w.close();
  const chunks: Uint8Array[] = [];
  const r = ds.readable.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    chunks.push(value);
  }
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

interface Parsed {
  tags: number[];
  values: Map<number, number[]>;
  width: number;
  height: number;
  spp: number;
  stripCount: number;
  pixels: Uint8Array; // width*height*spp
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };

async function readTiff(buf: Uint8Array): Promise<Parsed> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  expect(dv.getUint16(0, true)).toBe(0x4949);
  expect(dv.getUint16(2, true)).toBe(42);
  const ifd = dv.getUint32(4, true);
  const n = dv.getUint16(ifd, true);
  const tags: number[] = [];
  const values = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    const tag = dv.getUint16(e, true);
    const type = dv.getUint16(e + 2, true);
    const count = dv.getUint32(e + 4, true);
    const size = TYPE_SIZE[type]! * count;
    let p = size <= 4 ? e + 8 : dv.getUint32(e + 8, true);
    if (size > 4) expect(p % 2).toBe(0);
    const vals: number[] = [];
    for (let k = 0; k < count; k++) {
      if (type === 3) { vals.push(dv.getUint16(p, true)); p += 2; }
      else if (type === 4) { vals.push(dv.getUint32(p, true)); p += 4; }
      else if (type === 5) { vals.push(dv.getUint32(p, true), dv.getUint32(p + 4, true)); p += 8; }
      else { vals.push(dv.getUint8(p)); p += 1; }
    }
    tags.push(tag);
    values.set(tag, vals);
  }
  expect(dv.getUint32(ifd + 2 + n * 12, true)).toBe(0);
  const width = values.get(256)![0]!;
  const height = values.get(257)![0]!;
  const spp = values.get(277)![0]!;
  expect(values.get(259)![0]).toBe(8);
  expect(values.get(317)![0]).toBe(2);
  const rps = values.get(278)![0]!;
  const offs = values.get(273)!;
  const lens = values.get(279)!;
  const pixels = new Uint8Array(width * height * spp);
  for (let s = 0; s < offs.length; s++) {
    const raw = await inflate(buf.subarray(offs[s]!, offs[s]! + lens[s]!));
    const rows = Math.min(rps, height - s * rps);
    expect(raw.length).toBe(rows * width * spp);
    for (let r = 0; r < rows; r++) {
      const base = r * width * spp;
      for (let x = 1; x < width; x++) {
        for (let c = 0; c < spp; c++) {
          raw[base + x * spp + c] = (raw[base + x * spp + c]! + raw[base + (x - 1) * spp + c]!) & 255;
        }
      }
    }
    pixels.set(raw, s * rps * width * spp);
  }
  return { tags, values, width, height, spp, stripCount: offs.length, pixels };
}

function makeImage(w: number, h: number): Uint8Array {
  const img = new Uint8Array(w * h * 4);
  let seed = 12345;
  for (let i = 0; i < img.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    img[i] = (seed >> 8) & 255;
  }
  for (let i = 0; i < w * h; i++) {
    if (i % 5 === 0) img[i * 4 + 3] = 0;
    else if (i % 5 === 1) img[i * 4 + 3] = 255;
  }
  return img;
}

describe('encodeTiff', () => {
  it('roundtrips 7x5 RGBA', async () => {
    const img = makeImage(7, 5);
    const t = await readTiff(await encodeTiff(img, 7, 5, { alpha: true }));
    expect(t.spp).toBe(4);
    expect(t.values.get(338)).toEqual([2]);
    expect(t.width).toBe(7);
    expect(t.height).toBe(5);
    expect(Array.from(t.pixels)).toEqual(Array.from(img));
  });

  it('drops alpha when alpha: false', async () => {
    const img = makeImage(7, 5);
    const t = await readTiff(await encodeTiff(img, 7, 5, { alpha: false }));
    expect(t.spp).toBe(3);
    expect(t.tags).not.toContain(338);
    expect(t.values.get(258)).toEqual([8, 8, 8]);
    for (let i = 0; i < 35; i++) {
      for (let c = 0; c < 3; c++) expect(t.pixels[i * 3 + c]).toBe(img[i * 4 + c]);
    }
  });

  it('uses multiple strips for 300x300', async () => {
    const img = makeImage(300, 300);
    const t = await readTiff(await encodeTiff(img, 300, 300, { alpha: true }));
    expect(t.stripCount).toBeGreaterThan(1);
    expect(Array.from(t.pixels)).toEqual(Array.from(img));
  });

  it('writes tags in ascending order', async () => {
    for (const alpha of [true, false]) {
      const t = await readTiff(await encodeTiff(makeImage(3, 3), 3, 3, { alpha }));
      expect(t.tags).toEqual([...t.tags].sort((a, b) => a - b));
    }
  });
});
