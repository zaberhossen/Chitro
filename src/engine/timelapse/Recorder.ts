import type { Engine } from '../Engine';
import { WebMMuxer } from './webm';

/**
 * Time-lapse: after each change (once the pen is up and things are idle) the
 * canvas is flattened at video size and fed to a WebCodecs VideoEncoder.
 * Encoded chunks go to their own IndexedDB database, so recording survives
 * reloads and export is just muxing (no re-encode).
 */
const DB = 'graphite-timelapse';
const FPS = 30;
const GOP = 60;
const MAX_SIDE = 1280;
const MIN_GAP_MS = 400;

interface Meta { docId: string; width: number; height: number; codec: string; frames: number; on: boolean }
interface Chunk { docId: string; seq: number; key: boolean; data: ArrayBuffer }

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('meta', { keyPath: 'docId' });
      r.result.createObjectStore('chunks', { keyPath: ['docId', 'seq'] }).createIndex('docId', 'docId');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}
const wrap = <T,>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Video size for a document: longest side ≤ MAX_SIDE, even dimensions (codec requirement). */
export function videoSize(w: number, h: number): [number, number] {
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  return [Math.max(2, Math.round((w * k) / 2) * 2), Math.max(2, Math.round((h * k) / 2) * 2)];
}

const CODECS: [string, 'V_VP9' | 'V_VP8'][] = [['vp09.00.10.08', 'V_VP9'], ['vp8', 'V_VP8']];

export class TimelapseRecorder {
  meta: Meta;
  private encoder: VideoEncoder | null = null;
  private sinceKey = GOP; // force a keyframe first after (re)start
  private timer = 0;
  private last = 0;
  private busy = false;
  private writes: Promise<unknown> = Promise.resolve();
  private disposed = false;
  onChange: () => void = () => {};

  static supported = typeof VideoEncoder !== 'undefined';

  private constructor(private engine: Engine, meta: Meta) {
    this.meta = meta;
  }

  static async open(engine: Engine, docId: string): Promise<TimelapseRecorder> {
    const [w, h] = videoSize(engine.doc.width, engine.doc.height);
    let meta: Meta | undefined;
    try {
      meta = await wrap((await db()).transaction('meta').objectStore('meta').get(docId)) as Meta | undefined;
    } catch { /* private mode etc.: record in memory only */ }
    const rec = new TimelapseRecorder(engine, meta ?? { docId, width: w, height: h, codec: '', frames: 0, on: false });
    // The canvas was resized: old frames can't go in the same video.
    if (meta && (meta.width !== w || meta.height !== h)) await rec.clear();
    return rec;
  }

  get on() { return this.meta.on; }
  get frames() { return this.meta.frames; }
  get seconds() { return this.meta.frames / FPS; }

  async setOn(on: boolean) {
    this.meta.on = on;
    this.onChange();
    if (on) this.changed();
    await this.saveMeta();
  }

  /** Call after every document change. */
  changed() {
    if (!this.meta.on || this.disposed || !TimelapseRecorder.supported) return;
    clearTimeout(this.timer);
    const wait = Math.max(120, MIN_GAP_MS - (performance.now() - this.last));
    this.timer = window.setTimeout(() => void this.capture(), wait);
  }

  private async capture() {
    if (this.disposed || !this.meta.on) return;
    if (this.busy || this.engine.isDrawing) return this.changed();
    this.busy = true;
    try {
      const enc = await this.ensureEncoder();
      if (!enc) return;
      const { width, height } = this.meta;
      const img = await this.engine.previewImage(width, height);
      const ts = Math.round((this.meta.frames * 1e6) / FPS);
      const frame = new VideoFrame(img.data, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: ts, duration: Math.round(1e6 / FPS) });
      const key = this.sinceKey >= GOP;
      enc.encode(frame, { keyFrame: key });
      frame.close();
      this.sinceKey = key ? 1 : this.sinceKey + 1;
      this.last = performance.now();
    } catch (err) {
      console.warn('Time-lapse frame failed', err);
    } finally {
      this.busy = false;
    }
  }

  private async ensureEncoder(): Promise<VideoEncoder | null> {
    if (this.encoder && this.encoder.state === 'configured') return this.encoder;
    const { width, height } = this.meta;
    for (const [codec, id] of CODECS) {
      if (this.meta.codec && this.meta.codec !== id) continue; // keep one codec per recording
      const cfg: VideoEncoderConfig = { codec, width, height, bitrate: 6_000_000, framerate: FPS, latencyMode: 'quality' };
      if (!(await VideoEncoder.isConfigSupported(cfg)).supported) continue;
      this.meta.codec = id;
      this.sinceKey = GOP;
      this.encoder = new VideoEncoder({
        output: (chunk) => this.store(chunk),
        error: (e) => { console.warn('Time-lapse encoder error', e); this.encoder = null; },
      });
      this.encoder.configure(cfg);
      return this.encoder;
    }
    return null;
  }

  private store(chunk: EncodedVideoChunk) {
    const data = new ArrayBuffer(chunk.byteLength);
    chunk.copyTo(data);
    const c: Chunk = { docId: this.meta.docId, seq: this.meta.frames, key: chunk.type === 'key', data };
    this.meta.frames++;
    const meta = { ...this.meta };
    this.writes = this.writes.then(async () => {
      try {
        const tx = (await db()).transaction(['chunks', 'meta'], 'readwrite');
        tx.objectStore('chunks').put(c);
        tx.objectStore('meta').put(meta);
      } catch { /* ignore: recording is best-effort */ }
    });
    this.onChange();
  }

  private async saveMeta() {
    try { await wrap((await db()).transaction('meta', 'readwrite').objectStore('meta').put({ ...this.meta })); } catch { /* ignore */ }
  }

  /** Build the WebM file from every stored chunk. */
  async exportWebM(): Promise<Blob> {
    await this.encoder?.flush().catch(() => {});
    await this.writes;
    const all = (await wrap((await db()).transaction('chunks').objectStore('chunks').index('docId').getAll(this.meta.docId))) as Chunk[];
    all.sort((a, b) => a.seq - b.seq);
    // Recording may have stopped mid-GOP across reloads: start at the first keyframe.
    const first = all.findIndex((c) => c.key);
    if (first < 0) throw new Error('Nothing recorded yet.');
    const mux = new WebMMuxer({ width: this.meta.width, height: this.meta.height, codec: (this.meta.codec || 'V_VP9') as 'V_VP9' | 'V_VP8' });
    const frameMs = 1000 / FPS;
    all.slice(first).forEach((c, i) => mux.addFrame(new Uint8Array(c.data), i * frameMs, c.key));
    // Hold the last frame for a second so the finished picture is visible.
    return new Blob([mux.finish((all.length - first) * frameMs + 1000) as BlobPart], { type: 'video/webm' });
  }

  async clear() {
    this.encoder?.close();
    this.encoder = null;
    const [w, h] = videoSize(this.engine.doc.width, this.engine.doc.height);
    this.meta = { ...this.meta, width: w, height: h, codec: '', frames: 0 };
    try {
      const d = await db();
      const keys = await wrap(d.transaction('chunks').objectStore('chunks').index('docId').getAllKeys(this.meta.docId));
      const tx = d.transaction(['chunks', 'meta'], 'readwrite');
      for (const k of keys) tx.objectStore('chunks').delete(k);
      tx.objectStore('meta').put({ ...this.meta });
    } catch { /* ignore */ }
    this.onChange();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    const enc = this.encoder;
    this.encoder = null;
    if (enc && enc.state === 'configured') void enc.flush().catch(() => {}).finally(() => enc.close());
  }
}

/** Remove a deleted sketch's recording. */
export async function deleteTimelapse(docId: string) {
  try {
    const d = await db();
    const keys = await wrap(d.transaction('chunks').objectStore('chunks').index('docId').getAllKeys(docId));
    const tx = d.transaction(['chunks', 'meta'], 'readwrite');
    for (const k of keys) tx.objectStore('chunks').delete(k);
    tx.objectStore('meta').delete(docId);
  } catch { /* ignore */ }
}
