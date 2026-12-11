export interface TiffOptions { alpha: boolean }

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  void writer.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
  void writer.close().catch(() => {});
  const chunks: Uint8Array[] = [];
  const reader = cs.readable.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

interface Entry { tag: number; type: number; count: number; data: Uint8Array }

function u16(v: number): Uint8Array { return new Uint8Array([v & 255, (v >> 8) & 255]); }
function u32(v: number): Uint8Array { return new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]); }
function cat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Encode straight RGBA as baseline little-endian TIFF with Deflate + horizontal predictor. */
export async function encodeTiff(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: TiffOptions,
): Promise<Uint8Array> {
  const spp = opts.alpha ? 4 : 3;
  const rowBytes = width * spp;
  const rowsPerStrip = Math.max(1, Math.floor(65536 / rowBytes));
  const stripCount = Math.ceil(height / rowsPerStrip);

  const strips: Uint8Array[] = [];
  for (let s = 0; s < stripCount; s++) {
    const y0 = s * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, height - y0);
    const raw = new Uint8Array(rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const src = (y0 + r) * width * 4;
      const dst = r * rowBytes;
      for (let x = 0; x < width; x++) {
        for (let c = 0; c < spp; c++) raw[dst + x * spp + c] = rgba[src + x * 4 + c]!;
      }
      for (let x = width - 1; x >= 1; x--) {
        for (let c = 0; c < spp; c++) {
          raw[dst + x * spp + c] = (raw[dst + x * spp + c]! - raw[dst + (x - 1) * spp + c]!) & 255;
        }
      }
    }
    strips.push(await deflate(raw));
  }

  // Layout: header, strips, out-of-line values, IFD.
  const body: Uint8Array[] = [];
  let pos = 8;
  const align = () => { if (pos & 1) { body.push(new Uint8Array(1)); pos++; } };
  const stripOffsets: number[] = [];
  for (const s of strips) {
    align();
    stripOffsets.push(pos);
    body.push(s);
    pos += s.length;
  }

  const shorts = (vals: number[]) => cat(vals.map(u16));
  const longs = (vals: number[]) => cat(vals.map(u32));
  const entries: Entry[] = [
    { tag: 256, type: 4, count: 1, data: u32(width) },
    { tag: 257, type: 4, count: 1, data: u32(height) },
    { tag: 258, type: 3, count: spp, data: shorts(new Array<number>(spp).fill(8)) },
    { tag: 259, type: 3, count: 1, data: u16(8) },
    { tag: 262, type: 3, count: 1, data: u16(2) },
    { tag: 273, type: 4, count: stripCount, data: longs(stripOffsets) },
    { tag: 277, type: 3, count: 1, data: u16(spp) },
    { tag: 278, type: 4, count: 1, data: u32(rowsPerStrip) },
    { tag: 279, type: 4, count: stripCount, data: longs(strips.map((s) => s.length)) },
    { tag: 282, type: 5, count: 1, data: cat([u32(72), u32(1)]) },
    { tag: 283, type: 5, count: 1, data: cat([u32(72), u32(1)]) },
    { tag: 284, type: 3, count: 1, data: u16(1) },
    { tag: 296, type: 3, count: 1, data: u16(2) },
    { tag: 305, type: 2, count: 9, data: new Uint8Array([...'Chitro'].map((ch) => ch.charCodeAt(0)).concat(0)) },
    { tag: 317, type: 3, count: 1, data: u16(2) },
  ];
  if (opts.alpha) entries.push({ tag: 338, type: 3, count: 1, data: u16(2) });

  const valueFields: Uint8Array[] = [];
  for (const e of entries) {
    if (e.data.length <= 4) {
      const f = new Uint8Array(4);
      f.set(e.data);
      valueFields.push(f);
    } else {
      align();
      valueFields.push(u32(pos));
      body.push(e.data);
      pos += e.data.length;
    }
  }
  align();
  const ifdOffset = pos;
  const ifd: Uint8Array[] = [u16(entries.length)];
  entries.forEach((e, i) => {
    ifd.push(u16(e.tag), u16(e.type), u32(e.count), valueFields[i]!);
  });
  ifd.push(u32(0));

  const header = new Uint8Array([0x49, 0x49, 42, 0, ...u32(ifdOffset)]);
  return cat([header, ...body, ...ifd]);
}
