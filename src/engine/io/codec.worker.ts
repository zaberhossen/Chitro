// File codecs off the main thread: PSD, TIFF and the native project format.
import { readNative, writeNative } from './native';
import { readPsd, writePsd } from './psd';
import type { DocSnapshot } from './snapshot';
import { encodeTiff } from './tiff';

export type CodecRequest =
  | { id: number; op: 'psd-write'; snap: DocSnapshot }
  | { id: number; op: 'psd-read'; data: ArrayBuffer }
  | { id: number; op: 'native-write'; snap: DocSnapshot }
  | { id: number; op: 'native-read'; data: ArrayBuffer }
  | { id: number; op: 'tiff'; rgba: Uint8ClampedArray; width: number; height: number; alpha: boolean };

export type CodecResponse =
  | { id: number; ok: true; blob?: Blob; snap?: DocSnapshot; ms: number }
  | { id: number; ok: false; error: string };

export function snapBuffers(s: DocSnapshot): ArrayBuffer[] {
  const out = s.layers.map((l) => l.rgba.buffer as ArrayBuffer);
  if (s.composite) out.push(s.composite.buffer as ArrayBuffer);
  return [...new Set(out)].filter((b) => b.byteLength > 0);
}

self.onmessage = async (e: MessageEvent<CodecRequest>) => {
  const r = e.data;
  const t0 = performance.now();
  try {
    let res: CodecResponse;
    switch (r.op) {
      case 'psd-write':
        res = { id: r.id, ok: true, blob: new Blob([writePsd(r.snap) as BlobPart], { type: 'image/vnd.adobe.photoshop' }), ms: 0 };
        break;
      case 'native-write':
        res = { id: r.id, ok: true, blob: await writeNative(r.snap), ms: 0 };
        break;
      case 'tiff':
        res = { id: r.id, ok: true, blob: new Blob([(await encodeTiff(r.rgba, r.width, r.height, { alpha: r.alpha })) as BlobPart], { type: 'image/tiff' }), ms: 0 };
        break;
      case 'psd-read':
        res = { id: r.id, ok: true, snap: readPsd(r.data), ms: 0 };
        break;
      case 'native-read':
        res = { id: r.id, ok: true, snap: await readNative(r.data), ms: 0 };
        break;
    }
    res.ms = Math.round(performance.now() - t0);
    (self as unknown as Worker).postMessage(res, res.snap ? snapBuffers(res.snap) : []);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: r.id, ok: false, error: (err as Error).message } satisfies CodecResponse);
  }
};
