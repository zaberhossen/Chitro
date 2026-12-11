import { BLEND_MODES } from '../document/Document';
import type { DocSnapshot, SnapLayer } from './snapshot';

/**
 * Native project file (.chitro; older .graphite files read the same): lossless, keeps every layer property.
 *
 *   "GRPH" u32 version=1 | u32 header length | header JSON (UTF-8) | blobs…
 *
 * Each layer's straight RGBA is deflate-compressed (zlib) after a per-row
 * horizontal delta filter, which roughly halves the size of painted layers.
 */
interface Header {
  width: number;
  height: number;
  infinite?: boolean;
  paper: [number, number, number];
  paperVisible: boolean;
  layers: (Omit<SnapLayer, 'rgba'> & { offset: number; length: number })[];
  app: string;
}

const MAGIC = 0x47525048; // "GRPH"
export const NATIVE_EXT = '.chitro';
/** Extensions of earlier versions that use the same format. */
export const NATIVE_EXTS = ['.chitro', '.graphite'];

export async function writeNative(snap: DocSnapshot): Promise<Blob> {
  const blobs: Uint8Array[] = [];
  let offset = 0;
  const layers: Header['layers'] = [];
  for (const l of snap.layers) {
    const data = l.rgba.length ? await compress(deltaEncode(l.rgba, l.rect.w)) : new Uint8Array(0);
    const { rgba: _rgba, ...props } = l;
    layers.push({ ...props, offset, length: data.length });
    blobs.push(data);
    offset += data.length;
  }
  const header: Header = { width: snap.width, height: snap.height, paper: snap.paper, paperVisible: snap.paperVisible, layers, app: 'Chitro', infinite: snap.infinite || undefined };
  const json = new TextEncoder().encode(JSON.stringify(header));
  const pre = new DataView(new ArrayBuffer(12));
  pre.setUint32(0, MAGIC);
  pre.setUint32(4, 1);
  pre.setUint32(8, json.length);
  return new Blob([pre.buffer, json, ...blobs.map((b) => b as BlobPart)], { type: 'application/x-chitro' });
}

export async function readNative(buf: ArrayBuffer): Promise<DocSnapshot> {
  const dv = new DataView(buf);
  if (buf.byteLength < 12 || dv.getUint32(0) !== MAGIC) throw new Error('Not a Chitro project file.');
  if (dv.getUint32(4) !== 1) throw new Error('This project was saved by a newer version of the app.');
  const len = dv.getUint32(8);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, len))) as Header;
  const base = 12 + len;
  const layers: SnapLayer[] = [];
  for (const h of header.layers) {
    const { offset, length, ...props } = h;
    const n = props.rect.w * props.rect.h * 4;
    let rgba: Uint8ClampedArray = new Uint8ClampedArray(0);
    if (n) {
      const raw = await decompress(new Uint8Array(buf, base + offset, length));
      if (raw.length !== n) throw new Error(`Layer "${props.name}" is damaged.`);
      rgba = deltaDecode(raw, props.rect.w);
    }
    layers.push({
      ...props,
      blend: BLEND_MODES.includes(props.blend) ? props.blend : 'normal',
      rgba,
    });
  }
  return { width: header.width, height: header.height, paper: header.paper, paperVisible: header.paperVisible, layers, infinite: !!header.infinite };
}

function deltaEncode(px: Uint8ClampedArray, w: number): Uint8Array {
  const out = new Uint8Array(px.length);
  const row = w * 4;
  for (let i = 0; i < px.length; i++) out[i] = i % row < 4 ? px[i] : (px[i] - px[i - 4]) & 255;
  return out;
}

function deltaDecode(d: Uint8Array, w: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(d.length);
  const row = w * 4;
  for (let i = 0; i < d.length; i++) out[i] = i % row < 4 ? d[i] : (d[i] + out[i - 4]) & 255;
  return out;
}

async function compress(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function decompress(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
