import type { DocSnapshot, SnapLayer, SnapRect } from './snapshot';
import { cropRGBA, trimRect } from './snapshotIO';

/**
 * Document-level geometry edits, done on CPU snapshots: the result is opened
 * as a fresh canvas of the new size (GPU textures are sized per document).
 */

/** New canvas size; content moves by (dx, dy). Covers crop and canvas resize. */
export function resizeCanvas(snap: DocSnapshot, width: number, height: number, dx: number, dy: number): DocSnapshot {
  const layers = snap.layers.map((l) => clipLayer({ ...l, rect: { ...l.rect, x: l.rect.x + dx, y: l.rect.y + dy } }, width, height));
  // A fixed size was chosen: the result is a regular (finite) canvas.
  return { ...snap, width, height, layers, composite: undefined, infinite: undefined };
}

export function cropTo(snap: DocSnapshot, r: SnapRect): DocSnapshot {
  return resizeCanvas(snap, r.w, r.h, -r.x, -r.y);
}

/** Canvas offset for an anchor (0..2 per axis: left/centre/right, top/middle/bottom). */
export function anchorOffset(oldW: number, oldH: number, w: number, h: number, ax: number, ay: number): [number, number] {
  return [Math.round(((w - oldW) * ax) / 2), Math.round(((h - oldH) * ay) / 2)];
}

/** Drop the parts of a layer outside the canvas (keeps files small). */
function clipLayer(l: SnapLayer, W: number, H: number): SnapLayer {
  const r = l.rect;
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(W, r.x + r.w), y1 = Math.min(H, r.y + r.h);
  if (x1 <= x0 || y1 <= y0) return { ...l, rect: { x: 0, y: 0, w: 0, h: 0 }, rgba: new Uint8ClampedArray(0) };
  if (x0 === r.x && y0 === r.y && x1 === r.x + r.w && y1 === r.y + r.h) return l;
  const local = { x: x0 - r.x, y: y0 - r.y, w: x1 - x0, h: y1 - y0 };
  const rgba = cropRGBA(l.rgba, r.w, local);
  const t = trimRect(rgba, local.w, local.h);
  if (!t) return { ...l, rect: { x: 0, y: 0, w: 0, h: 0 }, rgba: new Uint8ClampedArray(0) };
  return { ...l, rect: { x: x0 + t.x, y: y0 + t.y, w: t.w, h: t.h }, rgba: cropRGBA(rgba, local.w, t) };
}

/** Resample the whole image to width × height (browser only: uses OffscreenCanvas). */
export async function resizeImage(snap: DocSnapshot, width: number, height: number): Promise<DocSnapshot> {
  const kx = width / snap.width, ky = height / snap.height;
  const layers: SnapLayer[] = [];
  for (const l of snap.layers) {
    if (!l.rect.w || !l.rect.h) { layers.push(l); continue; }
    // Snap the destination to whole pixels, with a 1px margin for filter spill.
    const x0 = Math.floor(l.rect.x * kx) - 1, y0 = Math.floor(l.rect.y * ky) - 1;
    const x1 = Math.ceil((l.rect.x + l.rect.w) * kx) + 1, y1 = Math.ceil((l.rect.y + l.rect.h) * ky) + 1;
    const w = x1 - x0, h = y1 - y0;
    const src = new OffscreenCanvas(l.rect.w, l.rect.h);
    src.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(l.rgba), l.rect.w, l.rect.h), 0, 0);
    const dst = new OffscreenCanvas(w, h);
    const g = dst.getContext('2d')!;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, l.rect.x * kx - x0, l.rect.y * ky - y0, l.rect.w * kx, l.rect.h * ky);
    const rgba = g.getImageData(0, 0, w, h).data;
    const t = trimRect(rgba, w, h);
    const layer = t
      ? { ...l, rect: { x: x0 + t.x, y: y0 + t.y, w: t.w, h: t.h }, rgba: cropRGBA(rgba, w, t) }
      : { ...l, rect: { x: 0, y: 0, w: 0, h: 0 }, rgba: new Uint8ClampedArray(0) };
    layers.push(clipLayer(layer, width, height));
  }
  // A fixed size was chosen: the result is a regular (finite) canvas.
  return { ...snap, width, height, layers, composite: undefined, infinite: undefined };
}
