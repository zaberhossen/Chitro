import { TILE, type Layer } from '../document/Document';
import type { Engine } from '../Engine';
import type { DocSnapshot, SnapLayer, SnapRect } from './snapshot';

/**
 * Engine ↔ DocSnapshot. Capture reads the GPU tiles asynchronously (no
 * stall) and returns straight-alpha pixels trimmed to each layer's content;
 * apply fills a freshly created engine of the same size.
 */
export async function captureSnapshot(engine: Engine, opts: { composite?: boolean } = {}): Promise<DocSnapshot> {
  const { doc, renderer } = engine;
  const atlas = renderer.atlas;
  const W = doc.width, H = doc.height;
  // Freeze the stack now: the user may keep drawing while we read back.
  const plan = engine.layers.map((l) => ({ l: { ...l }, tiles: [...l.tiles.entries()] }));
  for (const p of plan) for (const [, t] of p.tiles) atlas.retain(t.slice);
  try {
    const layers: SnapLayer[] = [];
    for (const { l, tiles } of plan) {
      const props = layerProps(l);
      if (!tiles.length) {
        layers.push({ ...props, rect: { x: 0, y: 0, w: 0, h: 0 }, rgba: new Uint8ClampedArray(0) });
        continue;
      }
      let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
      for (const [key] of tiles) {
        const [tx, ty] = doc.tileXY(key);
        x0 = Math.min(x0, tx * TILE); y0 = Math.min(y0, ty * TILE);
        x1 = Math.max(x1, Math.min(W, (tx + 1) * TILE)); y1 = Math.max(y1, Math.min(H, (ty + 1) * TILE));
      }
      const w = x1 - x0, h = y1 - y0;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < tiles.length; i += 16) {
        const batch = tiles.slice(i, i + 16);
        const bytes = await Promise.all(batch.map(([, t]) => renderer.readTile(t.slice)));
        batch.forEach(([key], j) => {
          const [tx, ty] = doc.tileXY(key);
          const src = bytes[j];
          const ox = tx * TILE - x0, oy = ty * TILE - y0;
          const cw = Math.min(TILE, w - ox), ch = Math.min(TILE, h - oy);
          for (let y = 0; y < ch; y++) {
            rgba.set(src.subarray(y * TILE * 4, (y * TILE + cw) * 4), ((oy + y) * w + ox) * 4);
          }
        });
      }
      unpremultiplyInPlace(rgba);
      const t = trimRect(rgba, w, h);
      if (!t) layers.push({ ...props, rect: { x: 0, y: 0, w: 0, h: 0 }, rgba: new Uint8ClampedArray(0) });
      else layers.push({ ...props, rect: { x: x0 + t.x, y: y0 + t.y, w: t.w, h: t.h }, rgba: cropRGBA(rgba, w, t) });
    }
    const paper = engine.paper;
    const snap: DocSnapshot = { width: W, height: H, paper: [...paper.color], paperVisible: paper.visible, layers, infinite: engine.infinite || undefined };
    if (opts.composite !== false) snap.composite = new Uint8ClampedArray((await engine.compositeImage()).data.buffer);
    return snap;
  } finally {
    for (const p of plan) for (const [, t] of p.tiles) atlas.release(t.slice);
  }
}

/** Fill a fresh engine (same size as the snapshot) with the snapshot's layers. Clears history. */
export function applySnapshot(engine: Engine, snap: DocSnapshot) {
  const { doc, renderer } = engine;
  if (snap.width !== doc.width || snap.height !== doc.height) throw new Error('Snapshot size does not match the canvas');
  const layers: Layer[] = [];
  for (const s of snap.layers) {
    const l = doc.createLayer(s.name || 'Layer');
    Object.assign(l, { visible: s.visible, opacity: s.opacity, blend: s.blend, locked: s.locked, alphaLock: s.alphaLock });
    const r = clipRect(s.rect, doc.width, doc.height);
    if (r) {
      const tx0 = Math.floor(r.x / TILE), ty0 = Math.floor(r.y / TILE);
      const tx1 = Math.ceil((r.x + r.w) / TILE), ty1 = Math.ceil((r.y + r.h) / TILE);
      for (let ty = ty0; ty < ty1; ty++) {
        for (let tx = tx0; tx < tx1; tx++) {
          const buf = new Uint8Array(TILE * TILE * 4);
          let any = false;
          const ax = Math.max(r.x, tx * TILE), bx = Math.min(r.x + r.w, (tx + 1) * TILE);
          const ay = Math.max(r.y, ty * TILE), by = Math.min(r.y + r.h, (ty + 1) * TILE);
          for (let y = ay; y < by; y++) {
            let si = ((y - s.rect.y) * s.rect.w + (ax - s.rect.x)) * 4;
            let di = ((y - ty * TILE) * TILE + (ax - tx * TILE)) * 4;
            for (let x = ax; x < bx; x++, si += 4, di += 4) {
              const a = s.rgba[si + 3];
              if (!a) continue;
              any = true;
              buf[di] = (s.rgba[si] * a + 127) / 255;
              buf[di + 1] = (s.rgba[si + 1] * a + 127) / 255;
              buf[di + 2] = (s.rgba[si + 2] * a + 127) / 255;
              buf[di + 3] = a;
            }
          }
          if (any) doc.setTile(l, doc.tileKey(tx, ty), { uid: doc.nextUid(), slice: renderer.uploadTile(buf) });
        }
      }
    }
    layers.push(l);
  }
  if (!layers.length) layers.push(doc.createLayer('Layer 1'));
  doc.layers = layers;
  doc.activeId = layers[layers.length - 1].id;
  engine.setPaper(snap.paper, snap.paperVisible);
  engine.documentReplaced();
}

function layerProps(l: Layer) {
  return { name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, alphaLock: l.alphaLock };
}

/** Rect ∩ canvas (null when empty). The returned rect still indexes into the layer's own pixels via s.rect. */
function clipRect(r: SnapRect, W: number, H: number): SnapRect | null {
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(W, r.x + r.w), y1 = Math.min(H, r.y + r.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

export function unpremultiplyInPlace(px: Uint8ClampedArray) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 0) { px[i] = px[i + 1] = px[i + 2] = 0; continue; }
    if (a === 255) continue;
    const k = 255 / a;
    px[i] = px[i] * k + 0.5;
    px[i + 1] = px[i + 1] * k + 0.5;
    px[i + 2] = px[i + 2] * k + 0.5;
  }
}

/** Bounding box of non-transparent pixels, or null. */
export function trimRect(rgba: Uint8ClampedArray, w: number, h: number): SnapRect | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    let row = y * w * 4 + 3;
    for (let x = 0; x < w; x++, row += 4) {
      if (rgba[row]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        y1 = y;
        if (y < y0) y0 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function cropRGBA(rgba: Uint8ClampedArray, w: number, r: SnapRect): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * w + r.x) * 4;
    out.set(rgba.subarray(s, s + r.w * 4), y * r.w * 4);
  }
  return out;
}
