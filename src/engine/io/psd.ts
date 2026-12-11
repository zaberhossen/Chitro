import type { DocSnapshot, SnapLayer } from './snapshot';
import type { BlendMode } from '../document/Document';
import { BLEND_MODES } from '../document/Document';

/* ------------------------------------------------------------------ */
/* PackBits                                                            */
/* ------------------------------------------------------------------ */

/** Encode `src` into `dst` (must hold src.length + ceil(src.length/128) bytes). Returns bytes written. */
function packBitsInto(src: Uint8Array, dst: Uint8Array, dstStart = 0): number {
  const n = src.length;
  let i = 0;
  let o = dstStart;
  while (i < n) {
    const v = src[i];
    let r = 1;
    while (i + r < n && r < 128 && src[i + r] === v) r++;
    if (r >= 3) {
      dst[o++] = (1 - r) & 0xff;
      dst[o++] = v;
      i += r;
    } else {
      let j = i;
      while (j < n && j - i < 128) {
        if (j + 2 < n && src[j] === src[j + 1] && src[j] === src[j + 2]) break;
        j++;
      }
      dst[o++] = j - i - 1;
      for (let k = i; k < j; k++) dst[o++] = src[k];
      i = j;
    }
  }
  return o - dstStart;
}

export function packBits(src: Uint8Array): Uint8Array {
  const tmp = new Uint8Array(src.length + Math.ceil(src.length / 128) + 1);
  const n = packBitsInto(src, tmp);
  return tmp.slice(0, n);
}

export function unpackBits(src: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  let i = 0;
  let o = 0;
  while (i < src.length && o < outLen) {
    const h = (src[i++] << 24) >> 24;
    if (h >= 0) {
      const cnt = Math.min(h + 1, src.length - i, outLen - o);
      for (let k = 0; k < cnt; k++) out[o++] = src[i + k];
      i += h + 1;
    } else if (h !== -128) {
      if (i >= src.length) break;
      const cnt = Math.min(1 - h, outLen - o);
      out.fill(src[i], o, o + cnt);
      o += cnt;
      i++;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Blend keys                                                          */
/* ------------------------------------------------------------------ */

export const PSD_BLEND_KEYS: Record<BlendMode, string> = {
  normal: 'norm',
  multiply: 'mul ',
  screen: 'scrn',
  overlay: 'over',
  darken: 'dark',
  lighten: 'lite',
  'color-dodge': 'div ',
  'color-burn': 'idiv',
  'hard-light': 'hLit',
  'soft-light': 'sLit',
  difference: 'diff',
  exclusion: 'smud',
  add: 'lddg',
  hue: 'hue ',
  saturation: 'sat ',
  color: 'colr',
  luminosity: 'lum ',
};

const KEY_TO_BLEND = new Map<string, BlendMode>();
for (const m of BLEND_MODES) KEY_TO_BLEND.set(PSD_BLEND_KEYS[m], m);

/* ------------------------------------------------------------------ */
/* Writer                                                              */
/* ------------------------------------------------------------------ */

class ByteWriter {
  private buf = new Uint8Array(1 << 16);
  private view = new DataView(this.buf.buffer);
  len = 0;

  private ensure(n: number): void {
    const need = this.len + n;
    if (need <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < need) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
    this.view = new DataView(nb.buffer);
  }
  u8(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v;
  }
  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.len, v);
    this.len += 2;
  }
  i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.len, v);
    this.len += 2;
  }
  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.len, v);
    this.len += 4;
  }
  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.len, v);
    this.len += 4;
  }
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  ascii(s: string): void {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i) & 0xff);
  }
  zeros(n: number): void {
    this.ensure(n);
    this.len += n; // buffer is zero-initialised and never reused
  }
  patchU32(at: number, v: number): void {
    this.view.setUint32(at, v);
  }
  result(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

interface RleChannel {
  counts: Uint16Array;
  data: Uint8Array;
}

/** RLE-encode one channel (stride-4 plane starting at `offset`) of a w*h RGBA buffer. */
function rleChannel(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, offset: number): RleChannel {
  const counts = new Uint16Array(h);
  const row = new Uint8Array(w);
  const rowCap = w + Math.ceil(w / 128) + 1;
  const tmp = new Uint8Array(rowCap * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    let p = y * w * 4 + offset;
    for (let x = 0; x < w; x++, p += 4) row[x] = rgba[p];
    const n = packBitsInto(row, tmp, o);
    counts[y] = n;
    o += n;
  }
  return { counts, data: tmp.slice(0, o) };
}

function writeCounts(wr: ByteWriter, counts: Uint16Array): void {
  for (let i = 0; i < counts.length; i++) wr.u16(counts[i]);
}

function latin1Pascal(name: string): Uint8Array {
  let s = name.length > 255 ? name.slice(0, 255) : name;
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    bytes.push(c < 256 ? c : 63);
  }
  s = '';
  const total = 1 + bytes.length;
  const padded = Math.ceil(total / 4) * 4;
  const out = new Uint8Array(padded);
  out[0] = bytes.length;
  out.set(bytes, 1);
  return out;
}

interface WriteLayer {
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  locked: boolean;
  alphaLock: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  rgba: Uint8ClampedArray;
}

function fallbackComposite(doc: DocSnapshot): Uint8ClampedArray {
  const { width: W, height: H } = doc;
  const out = new Uint8ClampedArray(W * H * 4);
  if (doc.paperVisible) {
    const r = Math.round(doc.paper[0] * 255);
    const g = Math.round(doc.paper[1] * 255);
    const b = Math.round(doc.paper[2] * 255);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  }
  for (const l of doc.layers) {
    if (!l.visible || l.rect.w <= 0 || l.rect.h <= 0) continue;
    const { x, y, w, h } = l.rect;
    const x0 = Math.max(0, x);
    const x1 = Math.min(W, x + w);
    for (let ly = Math.max(0, y); ly < Math.min(H, y + h); ly++) {
      let s = ((ly - y) * w + (x0 - x)) * 4;
      let d = (ly * W + x0) * 4;
      for (let lx = x0; lx < x1; lx++, s += 4, d += 4) {
        const sa = (l.rgba[s + 3] / 255) * l.opacity;
        if (sa <= 0) continue;
        const da = out[d + 3] / 255;
        const oa = sa + da * (1 - sa);
        const wd = (da * (1 - sa)) / oa;
        const ws = sa / oa;
        out[d] = l.rgba[s] * ws + out[d] * wd;
        out[d + 1] = l.rgba[s + 1] * ws + out[d + 1] * wd;
        out[d + 2] = l.rgba[s + 2] * ws + out[d + 2] * wd;
        out[d + 3] = oa * 255;
      }
    }
  }
  return out;
}

const CHANNEL_IDS = [-1, 0, 1, 2];
const CHANNEL_OFFSETS = [3, 0, 1, 2];

export function writePsd(doc: DocSnapshot): Uint8Array {
  const W = doc.width;
  const H = doc.height;
  const hasAlpha = !doc.paperVisible;
  const nChan = hasAlpha ? 4 : 3;
  const wr = new ByteWriter();

  // Header
  wr.ascii('8BPS');
  wr.u16(1);
  wr.zeros(6);
  wr.u16(nChan);
  wr.u32(H);
  wr.u32(W);
  wr.u16(8);
  wr.u16(3);
  wr.u32(0); // colour mode data
  wr.u32(0); // image resources

  // Layers (bottom -> top)
  const layers: WriteLayer[] = [];
  if (doc.paperVisible) {
    const px = new Uint8ClampedArray(W * H * 4);
    const r = Math.round(doc.paper[0] * 255);
    const g = Math.round(doc.paper[1] * 255);
    const b = Math.round(doc.paper[2] * 255);
    for (let i = 0; i < px.length; i += 4) {
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
    layers.push({
      name: 'Background', visible: true, opacity: 1, blend: 'normal', locked: false, alphaLock: false,
      x: 0, y: 0, w: W, h: H, rgba: px,
    });
  }
  for (const l of doc.layers) {
    layers.push({
      name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked,
      alphaLock: l.alphaLock, x: l.rect.x, y: l.rect.y, w: l.rect.w, h: l.rect.h, rgba: l.rgba,
    });
  }

  // Pre-encode channels (lengths are needed in the records)
  const encoded: (RleChannel | null)[][] = layers.map((l) => {
    if (l.w <= 0 || l.h <= 0) return CHANNEL_IDS.map(() => null);
    return CHANNEL_OFFSETS.map((off) => rleChannel(l.rgba, l.w, l.h, off));
  });

  const sectionLenAt = wr.len;
  wr.u32(0);
  const infoLenAt = wr.len;
  wr.u32(0);
  const infoStart = wr.len;
  wr.i16(hasAlpha ? -layers.length : layers.length);

  layers.forEach((l, li) => {
    const empty = l.w <= 0 || l.h <= 0;
    if (empty) {
      wr.i32(0); wr.i32(0); wr.i32(0); wr.i32(0);
    } else {
      wr.i32(l.y); wr.i32(l.x); wr.i32(l.y + l.h); wr.i32(l.x + l.w);
    }
    wr.u16(4);
    for (let c = 0; c < 4; c++) {
      const ch = encoded[li][c];
      wr.i16(CHANNEL_IDS[c]);
      wr.u32(ch ? 2 + ch.counts.length * 2 + ch.data.length : 2);
    }
    wr.ascii('8BIM');
    wr.ascii(PSD_BLEND_KEYS[l.blend] ?? 'norm');
    wr.u8(Math.round(Math.min(1, Math.max(0, l.opacity)) * 255));
    wr.u8(0);
    wr.u8((l.alphaLock ? 1 : 0) | (l.visible ? 0 : 2));
    wr.u8(0);
    const extraLenAt = wr.len;
    wr.u32(0);
    const extraStart = wr.len;
    wr.u32(0); // layer mask
    wr.u32(0); // blending ranges
    wr.bytes(latin1Pascal(l.name));
    // luni
    const nameChars = l.name.length;
    const luniData = Math.ceil((4 + nameChars * 2) / 4) * 4;
    wr.ascii('8BIM');
    wr.ascii('luni');
    wr.u32(luniData);
    wr.u32(nameChars);
    for (let i = 0; i < nameChars; i++) wr.u16(l.name.charCodeAt(i));
    wr.zeros(luniData - 4 - nameChars * 2);
    // lspf
    wr.ascii('8BIM');
    wr.ascii('lspf');
    wr.u32(4);
    wr.u32((l.alphaLock ? 1 : 0) | (l.locked ? 6 : 0));
    wr.patchU32(extraLenAt, wr.len - extraStart);
  });

  // Channel image data
  layers.forEach((_l, li) => {
    for (let c = 0; c < 4; c++) {
      const ch = encoded[li][c];
      if (!ch) {
        wr.u16(0);
      } else {
        wr.u16(1);
        writeCounts(wr, ch.counts);
        wr.bytes(ch.data);
      }
    }
  });
  if ((wr.len - infoStart) % 2 !== 0) wr.u8(0);
  wr.patchU32(infoLenAt, wr.len - infoStart);
  wr.u32(0); // global layer mask info
  wr.patchU32(sectionLenAt, wr.len - sectionLenAt - 4);

  // Merged image data
  const comp = doc.composite ?? fallbackComposite(doc);
  wr.u16(1);
  const planes: RleChannel[] = [];
  for (let c = 0; c < nChan; c++) planes.push(rleChannel(comp, W, H, c === 3 ? 3 : c));
  for (const p of planes) writeCounts(wr, p.counts);
  for (const p of planes) wr.bytes(p.data);

  return wr.result();
}

/* ------------------------------------------------------------------ */
/* Reader                                                              */
/* ------------------------------------------------------------------ */

interface ChannelInfo {
  id: number;
  len: number;
}

interface LayerRec {
  top: number;
  left: number;
  bottom: number;
  right: number;
  channels: ChannelInfo[];
  blend: BlendMode;
  opacity: number;
  flags: number;
  name: string;
  alphaLock: boolean;
  locked: boolean;
  divider: 0 | 1 | 2 | 3;
  mask: { top: number; left: number; bottom: number; right: number; def: number } | null;
}

class Reader {
  readonly view: DataView;
  constructor(readonly u8: Uint8Array, public pos = 0) {
    this.view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  }
  get8(): number {
    return this.view.getUint8(this.pos++);
  }
  get16(): number {
    const v = this.view.getUint16(this.pos);
    this.pos += 2;
    return v;
  }
  geti16(): number {
    const v = this.view.getInt16(this.pos);
    this.pos += 2;
    return v;
  }
  get32(): number {
    const v = this.view.getUint32(this.pos);
    this.pos += 4;
    return v;
  }
  geti32(): number {
    const v = this.view.getInt32(this.pos);
    this.pos += 4;
    return v;
  }
  str(n: number): string {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(this.get8());
    return s;
  }
}

/**
 * Decode one channel plane to 8-bit samples (high byte for 16-bit).
 * `at`/`len` bound the channel data (starting at the compression code).
 */
function decodeChannel(u8: Uint8Array, at: number, len: number, w: number, h: number, depth: number): Uint8Array {
  const bpp = depth === 16 ? 2 : 1;
  const out = new Uint8Array(w * h);
  if (len < 2 || w <= 0 || h <= 0) return out;
  const r = new Reader(u8, at);
  const comp = r.get16();
  if (comp === 2 || comp === 3) throw new Error('ZIP-compressed PSD layers are not supported.');
  decodePlane(r, comp, w, h, bpp, out);
  return out;
}

/** Decode a plane after the compression code. */
function decodePlane(r: Reader, comp: number, w: number, h: number, bpp: number, out: Uint8Array): void {
  const rowBytes = w * bpp;
  if (comp === 0) {
    const base = r.pos;
    for (let i = 0; i < w * h; i++) out[i] = r.u8[base + i * bpp];
  } else if (comp === 1) {
    const counts: number[] = [];
    for (let y = 0; y < h; y++) counts.push(r.get16());
    let p = r.pos;
    for (let y = 0; y < h; y++) {
      const row = unpackBits(r.u8.subarray(p, p + counts[y]), rowBytes);
      p += counts[y];
      const o = y * w;
      if (bpp === 1) out.set(row, o);
      else for (let x = 0; x < w; x++) out[o + x] = row[x * 2];
    }
  } else {
    throw new Error(`Unsupported PSD compression ${comp}.`);
  }
}

function readUnicodeName(r: Reader): string {
  const n = r.get32();
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(r.get16());
  return s;
}

function readRecord(r: Reader): LayerRec {
  const top = r.geti32();
  const left = r.geti32();
  const bottom = r.geti32();
  const right = r.geti32();
  const nCh = r.get16();
  const channels: ChannelInfo[] = [];
  for (let i = 0; i < nCh; i++) {
    const id = r.geti16();
    channels.push({ id, len: r.get32() });
  }
  r.str(4); // '8BIM'
  const key = r.str(4);
  const opacity = r.get8();
  r.get8(); // clipping
  const flags = r.get8();
  r.get8();
  const extraLen = r.get32();
  const extraEnd = r.pos + extraLen;
  const rec: LayerRec = {
    top, left, bottom, right, channels,
    blend: KEY_TO_BLEND.get(key) ?? 'normal',
    opacity, flags, name: '', alphaLock: false, locked: false, divider: 0, mask: null,
  };
  // Layer mask
  const maskLen = r.get32();
  const maskEnd = r.pos + maskLen;
  if (maskLen >= 20) {
    const mt = r.geti32();
    const ml = r.geti32();
    const mb = r.geti32();
    const mr = r.geti32();
    const def = r.get8();
    rec.mask = { top: mt, left: ml, bottom: mb, right: mr, def };
  }
  r.pos = maskEnd;
  // Blending ranges
  const brLen = r.get32();
  r.pos += brLen;
  // Name
  const nameStart = r.pos;
  const nl = r.get8();
  rec.name = r.str(nl);
  r.pos = nameStart + Math.ceil((1 + nl) / 4) * 4;
  // Additional info
  let uniName: string | null = null;
  while (r.pos + 12 <= extraEnd) {
    r.str(4); // signature
    const k = r.str(4);
    const len = r.get32();
    const dataStart = r.pos;
    const next = dataStart + len + (len % 2);
    try {
      if (k === 'luni') uniName = readUnicodeName(r);
      else if (k === 'lspf') {
        const f = r.get32();
        rec.alphaLock = (f & 1) !== 0;
        rec.locked = (f & 6) !== 0 || (f & 0x80000000) !== 0;
      } else if (k === 'lsct' || k === 'lsdk') {
        const t = r.get32();
        if (t === 1 || t === 2 || t === 3) rec.divider = t;
      }
    } catch {
      /* malformed block: ignore */
    }
    r.pos = next;
  }
  if (uniName !== null) rec.name = uniName;
  r.pos = extraEnd;
  return rec;
}

/** Build straight RGBA (w*h*4) from decoded planes. */
function planesToRgba(
  w: number, h: number, gray: boolean, r: Uint8Array, g: Uint8Array, b: Uint8Array, a: Uint8Array | null,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const n = w * h;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[p] = r[i];
    out[p + 1] = gray ? r[i] : g[i];
    out[p + 2] = gray ? r[i] : b[i];
    out[p + 3] = a ? a[i] : 255;
  }
  return out;
}

function decodeMerged(
  u8: Uint8Array, at: number, W: number, H: number, nChan: number, depth: number, gray: boolean,
): Uint8ClampedArray | undefined {
  try {
    const r = new Reader(u8, at);
    const comp = r.get16();
    const bpp = depth === 16 ? 2 : 1;
    const planes: Uint8Array[] = [];
    for (let c = 0; c < nChan; c++) planes.push(new Uint8Array(W * H));
    if (comp === 0) {
      for (let c = 0; c < nChan; c++) {
        decodePlane(r, 0, W, H, bpp, planes[c]);
        r.pos += W * H * bpp;
      }
    } else if (comp === 1) {
      const counts: number[] = [];
      for (let i = 0; i < nChan * H; i++) counts.push(r.get16());
      let p = r.pos;
      for (let c = 0; c < nChan; c++) {
        for (let y = 0; y < H; y++) {
          const cnt = counts[c * H + y];
          const row = unpackBits(u8.subarray(p, p + cnt), W * bpp);
          p += cnt;
          const o = y * W;
          if (bpp === 1) planes[c].set(row, o);
          else for (let x = 0; x < W; x++) planes[c][o + x] = row[x * 2];
        }
      }
    } else return undefined;
    if (gray) return planesToRgba(W, H, true, planes[0], planes[0], planes[0], nChan >= 2 ? planes[1] : null);
    if (nChan < 3) return undefined;
    return planesToRgba(W, H, false, planes[0], planes[1], planes[2], nChan >= 4 ? planes[3] : null);
  } catch {
    return undefined;
  }
}

export function readPsd(data: ArrayBuffer | Uint8Array): DocSnapshot {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u8.length < 26) throw new Error('Not a PSD file (too short).');
  const r = new Reader(u8);
  if (r.str(4) !== '8BPS') throw new Error('Not a PSD file (bad signature).');
  const version = r.get16();
  if (version === 2) throw new Error('PSB (large document) files are not supported yet.');
  if (version !== 1) throw new Error(`Unsupported PSD version ${version}.`);
  r.pos += 6;
  const nChan = r.get16();
  const H = r.get32();
  const W = r.get32();
  const depth = r.get16();
  const mode = r.get16();
  if (mode !== 3 && mode !== 1) throw new Error(`Unsupported PSD colour mode ${mode} (only RGB and Grayscale).`);
  if (depth !== 8 && depth !== 16) throw new Error(`Unsupported PSD bit depth ${depth} (only 8 and 16).`);
  const gray = mode === 1;
  const cmLen = r.get32(); // colour mode data
  r.pos += cmLen;
  const irLen = r.get32(); // image resources
  r.pos += irLen;
  const lmLen = r.get32();
  const lmStart = r.pos;
  const imageAt = lmStart + lmLen;

  const produced: SnapLayer[] = [];
  if (lmLen > 0) {
    const infoLen = r.get32();
    if (infoLen > 0) {
      const count = Math.abs(r.geti16());
      const recs: LayerRec[] = [];
      for (let i = 0; i < count; i++) recs.push(readRecord(r));

      // Channel data
      const built: (SnapLayer | null)[] = [];
      for (const rec of recs) {
        const w = rec.right - rec.left;
        const h = rec.bottom - rec.top;
        const has = w > 0 && h > 0;
        let rP: Uint8Array | null = null;
        let gP: Uint8Array | null = null;
        let bP: Uint8Array | null = null;
        let aP: Uint8Array | null = null;
        let mP: Uint8Array | null = null;
        for (const ch of rec.channels) {
          const at = r.pos;
          r.pos += ch.len;
          if (rec.divider) continue;
          if (ch.id === -3) continue;
          if (ch.id === -2) {
            if (rec.mask) {
              const mw = rec.mask.right - rec.mask.left;
              const mh = rec.mask.bottom - rec.mask.top;
              if (mw > 0 && mh > 0) mP = decodeChannel(u8, at, ch.len, mw, mh, depth);
            }
            continue;
          }
          if (!has) continue;
          if (ch.id < -1 || ch.id > 2) continue;
          const pl = decodeChannel(u8, at, ch.len, w, h, depth);
          if (ch.id === -1) aP = pl;
          else if (ch.id === 0) rP = pl;
          else if (ch.id === 1) gP = pl;
          else bP = pl;
        }
        if (rec.divider) {
          built.push(null);
          continue;
        }
        const layer: SnapLayer = {
          name: rec.name,
          visible: (rec.flags & 2) === 0,
          opacity: rec.opacity / 255,
          blend: rec.blend,
          locked: rec.locked,
          alphaLock: rec.alphaLock,
          rect: { x: rec.left, y: rec.top, w: has ? w : 0, h: has ? h : 0 },
          rgba: new Uint8ClampedArray(0),
        };
        if (has) {
          const zero = new Uint8Array(w * h);
          const rr = rP ?? zero;
          const px = planesToRgba(w, h, gray, rr, gray ? rr : gP ?? zero, gray ? rr : bP ?? zero, aP);
          if (mP && rec.mask) {
            const m = rec.mask;
            const mw = m.right - m.left;
            const mh = m.bottom - m.top;
            for (let y = 0; y < h; y++) {
              const my = rec.top + y - m.top;
              for (let x = 0; x < w; x++) {
                const mx = rec.left + x - m.left;
                const mv = mx >= 0 && mx < mw && my >= 0 && my < mh ? mP[my * mw + mx] : m.def;
                const p = (y * w + x) * 4 + 3;
                px[p] = Math.round((px[p] * mv) / 255);
              }
            }
          }
          layer.rgba = px;
        }
        built.push(layer);
      }

      // Groups: bounding divider (3) pushes, folder (1/2) pops.
      const stack: SnapLayer[][] = [];
      recs.forEach((rec, i) => {
        if (rec.divider === 3) {
          stack.push([]);
        } else if (rec.divider === 1 || rec.divider === 2) {
          const members = stack.pop();
          if (!members) return;
          const hidden = (rec.flags & 2) !== 0;
          const op = rec.opacity / 255;
          for (const m of members) {
            if (hidden) m.visible = false;
            m.opacity *= op;
          }
          if (stack.length) stack[stack.length - 1].push(...members);
        } else {
          const l = built[i];
          if (l) {
            produced.push(l);
            if (stack.length) stack[stack.length - 1].push(l);
          }
        }
      });
    }
  }

  const composite = decodeMerged(u8, imageAt, W, H, nChan, depth, gray);

  if (produced.length === 0 && composite) {
    produced.push({
      name: 'Background', visible: true, opacity: 1, blend: 'normal', locked: false, alphaLock: false,
      rect: { x: 0, y: 0, w: W, h: H }, rgba: composite.slice(),
    });
  }

  let paper: [number, number, number] = [1, 1, 1];
  let paperVisible = false;
  const bottom = produced[0];
  if (
    bottom && bottom.name.toLowerCase() === 'background' &&
    bottom.visible && bottom.opacity >= 0.999 && bottom.blend === 'normal' &&
    bottom.rect.x === 0 && bottom.rect.y === 0 && bottom.rect.w === W && bottom.rect.h === H && W > 0 && H > 0
  ) {
    const p = bottom.rgba;
    const r0 = p[0], g0 = p[1], b0 = p[2];
    let uniform = true;
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 3] !== 255 || p[i] !== r0 || p[i + 1] !== g0 || p[i + 2] !== b0) {
        uniform = false;
        break;
      }
    }
    if (uniform) {
      produced.shift();
      paper = [r0 / 255, g0 / 255, b0 / 255];
      paperVisible = true;
    }
  }

  const doc: DocSnapshot = { width: W, height: H, paper, paperVisible, layers: produced };
  if (composite) doc.composite = composite;
  return doc;
}
