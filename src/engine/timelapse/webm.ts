export interface WebMOptions {
  width: number;
  height: number;
  codec: 'V_VP9' | 'V_VP8' | 'V_AV1';
  /** Optional codec private data (e.g. AV1 'av1C' bytes); omit for VP8/VP9. */
  codecPrivate?: Uint8Array;
}

export function ebmlId(id: number): Uint8Array {
  const bytes: number[] = [];
  let v = id;
  while (v > 0) { bytes.unshift(v & 255); v = Math.floor(v / 256); }
  return new Uint8Array(bytes);
}

export function vint(n: number, len?: number): Uint8Array {
  let l = len ?? 1;
  if (len === undefined) while (l < 8 && n >= 2 ** (7 * l) - 1) l++;
  else if (n >= 2 ** (7 * l) - 1) l = Math.min(8, l + 1);
  const out = new Uint8Array(l);
  let v = n;
  for (let i = l - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
  out[0] = out[0]! | (0x80 >> (l - 1));
  return out;
}

function cat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function el(id: number, ...children: Uint8Array[]): Uint8Array {
  const payload = cat(children);
  return cat([ebmlId(id), vint(payload.length), payload]);
}

function uintBytes(n: number, fixed?: number): Uint8Array {
  const bytes: number[] = [];
  let v = n;
  while (v > 0) { bytes.unshift(v % 256); v = Math.floor(v / 256); }
  if (fixed !== undefined) { while (bytes.length < fixed) bytes.unshift(0); }
  else if (bytes.length === 0) bytes.push(0);
  return new Uint8Array(bytes);
}

const uintEl = (id: number, n: number, fixed?: number) => el(id, uintBytes(n, fixed));
const strEl = (id: number, s: string) => el(id, new Uint8Array([...s].map((c) => c.charCodeAt(0))));
function floatEl(id: number, f: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, f, false);
  return el(id, b);
}

interface Frame { data: Uint8Array; ts: number; key: boolean }
interface Cluster { start: number; frames: Frame[] }

const ID_CLUSTER = 0x1f43b675;
const ID_INFO = 0x1549a966;
const ID_TRACKS = 0x1654ae6b;
const ID_CUES = 0x1c53bb6b;

export class WebMMuxer {
  private readonly opts: WebMOptions;
  private readonly clusters: Cluster[] = [];
  private count = 0;
  private lastTs = 0;

  constructor(opts: WebMOptions) { this.opts = opts; }

  get frameCount(): number { return this.count; }

  /** timestampMs must be non-decreasing. The first frame must be a keyframe. */
  addFrame(data: Uint8Array, timestampMs: number, keyframe: boolean): void {
    if (this.count === 0 && !keyframe) throw new Error('WebMMuxer: first frame must be a keyframe');
    if (timestampMs < this.lastTs) throw new Error('WebMMuxer: timestamps must be non-decreasing');
    const ts = Math.round(timestampMs);
    const cur = this.clusters[this.clusters.length - 1];
    if (!cur || keyframe || ts - cur.start > 32767) {
      this.clusters.push({ start: ts, frames: [] });
    }
    this.clusters[this.clusters.length - 1]!.frames.push({ data, ts, key: keyframe });
    this.lastTs = timestampMs;
    this.count++;
  }

  finish(durationMs: number): Uint8Array {
    const { width, height, codec, codecPrivate } = this.opts;
    const ebml = el(0x1a45dfa3,
      uintEl(0x4286, 1), uintEl(0x42f7, 1), uintEl(0x42f2, 4), uintEl(0x42f3, 8),
      strEl(0x4282, 'webm'), uintEl(0x4287, 4), uintEl(0x4285, 2));

    const info = el(ID_INFO,
      uintEl(0x2ad7b1, 1000000), strEl(0x4d80, 'Chitro'), strEl(0x5741, 'Chitro'),
      floatEl(0x4489, durationMs));

    const entry: Uint8Array[] = [
      uintEl(0xd7, 1), uintEl(0x73c5, 1), uintEl(0x83, 1), uintEl(0x9c, 0), strEl(0x86, codec),
    ];
    if (codecPrivate) entry.push(el(0x63a2, codecPrivate));
    entry.push(el(0xe0, uintEl(0xb0, width), uintEl(0xba, height)));
    const tracks = el(ID_TRACKS, el(0xae, ...entry));

    const clusterBytes: Uint8Array[] = [];
    const clusterRel: number[] = []; // offset within clusters block
    let clustersLen = 0;
    for (const c of this.clusters) {
      const blocks = c.frames.map((f) => {
        const hdr = new Uint8Array(4);
        hdr[0] = 0x81;
        new DataView(hdr.buffer).setInt16(1, f.ts - c.start, false);
        hdr[3] = f.key ? 0x80 : 0;
        return el(0xa3, hdr, f.data);
      });
      const bytes = el(ID_CLUSTER, uintEl(0xe7, c.start), ...blocks);
      clusterRel.push(clustersLen);
      clusterBytes.push(bytes);
      clustersLen += bytes.length;
    }

    const seekEntry = (id: number, position: number) =>
      el(0x4dbb, el(0x53ab, ebmlId(id)), uintEl(0x53ac, position, 8));
    // SeekHead size is independent of positions (fixed 8-byte values).
    const seekSize = el(0x114d9b74, seekEntry(ID_INFO, 0), seekEntry(ID_TRACKS, 0), seekEntry(ID_CUES, 0)).length;
    const infoPos = seekSize;
    const tracksPos = infoPos + info.length;
    const clustersPos = tracksPos + tracks.length;
    const cuesPos = clustersPos + clustersLen;
    const seekHead = el(0x114d9b74,
      seekEntry(ID_INFO, infoPos), seekEntry(ID_TRACKS, tracksPos), seekEntry(ID_CUES, cuesPos));

    const cues = el(ID_CUES, ...this.clusters.map((c, i) =>
      el(0xbb, uintEl(0xb3, c.start),
        el(0xb7, uintEl(0xf7, 1), uintEl(0xf1, clustersPos + clusterRel[i]!)))));

    const segPayload = cat([seekHead, info, tracks, ...clusterBytes, cues]);
    return cat([ebml, ebmlId(0x18538067), vint(segPayload.length), segPayload]);
  }
}
