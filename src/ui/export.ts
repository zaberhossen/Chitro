import type { Engine } from '../engine/Engine';
import { codecs } from '../engine/io/CodecClient';
import { NATIVE_EXT, NATIVE_EXTS } from '../engine/io/native';
import type { DocSnapshot } from '../engine/io/snapshot';
import { captureSnapshot } from '../engine/io/snapshotIO';
import { cropTo } from '../engine/io/snapshotOps';
import { useApp } from './store';

export type ExportKind = 'png' | 'jpg' | 'webp' | 'tiff' | 'psd' | 'graphite';

export const EXPORT_KINDS: { kind: ExportKind; label: string; hint: string }[] = [
  { kind: 'png', label: 'PNG', hint: 'Flattened, lossless, keeps transparency' },
  { kind: 'jpg', label: 'JPG', hint: 'Flattened, small, on paper' },
  { kind: 'webp', label: 'WebP', hint: 'Flattened, small, keeps transparency' },
  { kind: 'tiff', label: 'TIFF', hint: 'Flattened, lossless, for print' },
  { kind: 'psd', label: 'PSD', hint: 'Layered: Photoshop, Krita, Procreate, Sketchbook' },
  { kind: 'graphite', label: 'Project', hint: `Layered ${NATIVE_EXT} file: everything, lossless` },
];

const notice = (msg: string | null) => useApp.getState().set({ notice: msg });

function fileName(name: string, ext: string) {
  const base = name.trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) || 'sketch';
  return `${base}${ext}`;
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Export the open document. Long jobs run in the codec worker. */
export async function exportDoc(engine: Engine, kind: ExportKind, opts: { quality?: number } = {}) {
  const name = useApp.getState().docName;
  const t0 = performance.now();
  notice(`Exporting ${kind.toUpperCase()}…`);
  try {
    let blob: Blob;
    let ext = `.${kind}`;
    // Infinite canvas: export the drawing (plus a margin), not the whole canvas. Project files keep everything.
    const area = engine.infinite && kind !== 'graphite' ? await engine.contentRect() : null;
    if (engine.infinite && kind !== 'graphite' && !area) throw new Error('The canvas is empty.');
    if (kind === 'png' || kind === 'jpg' || kind === 'webp') {
      // JPG has no alpha: always flatten onto the paper.
      const img = await engine.compositeImage(kind === 'jpg' ? true : undefined, area ?? undefined);
      const c = new OffscreenCanvas(img.width, img.height);
      c.getContext('2d')!.putImageData(img, 0, 0);
      blob = await c.convertToBlob({ type: kind === 'jpg' ? 'image/jpeg' : `image/${kind}`, quality: opts.quality ?? 0.92 });
    } else if (kind === 'tiff') {
      const img = await engine.compositeImage(undefined, area ?? undefined);
      blob = await codecs.tiff(img.data, img.width, img.height, !engine.paper.visible);
      ext = '.tif';
    } else if (kind === 'psd') {
      const snap = await captureSnapshot(engine, { composite: !area });
      blob = await codecs.writePsd(area ? { ...cropTo(snap, area), composite: new Uint8ClampedArray((await engine.compositeImage(undefined, area)).data.buffer) } : snap);
    } else {
      blob = await codecs.writeNative(await captureSnapshot(engine, { composite: false }));
      ext = NATIVE_EXT;
    }
    saveBlob(blob, fileName(name, ext));
    const mb = blob.size / 1048576;
    notice(`Exported ${kind.toUpperCase()} · ${mb >= 1 ? mb.toFixed(1) + ' MB' : Math.ceil(blob.size / 1024) + ' KB'} · ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    notice(`Export failed: ${(err as Error).message}`);
  }
}

export async function downloadPNG(engine: Engine) {
  return exportDoc(engine, 'png');
}

export const OPEN_ACCEPT = `.psd,${NATIVE_EXTS.join(',')},image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif`;
const MAX = 8192;

/** Read a file into a document snapshot (PSD, project file, or an image as a one-layer canvas). */
export async function readDocFile(file: File): Promise<{ snap: DocSnapshot; name: string }> {
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Untitled';
  const lower = file.name.toLowerCase();
  let snap: DocSnapshot;
  if (lower.endsWith('.psd')) snap = await codecs.readPsd(await file.arrayBuffer());
  else if (NATIVE_EXTS.some((x) => lower.endsWith(x))) snap = await codecs.readNative(await file.arrayBuffer());
  else if (file.type.startsWith('image/')) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, MAX / bmp.width, MAX / bmp.height);
    const w = Math.max(16, Math.round(bmp.width * k)), h = Math.max(16, Math.round(bmp.height * k));
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    snap = {
      width: w, height: h, paper: [1, 1, 1], paperVisible: true,
      layers: [{ name, visible: true, opacity: 1, blend: 'normal', locked: false, alphaLock: false, rect: { x: 0, y: 0, w, h }, rgba: g.getImageData(0, 0, w, h).data }],
    };
  } else throw new Error('Unsupported file type. Open a PSD, a Chitro project or an image.');
  const max = snap.infinite ? 16384 : MAX;
  if (snap.width > max || snap.height > max) throw new Error(`This canvas is ${snap.width}×${snap.height}; the limit is ${max}×${max}.`);
  return { snap, name };
}
