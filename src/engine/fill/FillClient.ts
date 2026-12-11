// Main-thread client for the flood-fill worker.
import type { FillRequest, FillResponse } from './fill.worker';

export type FillParams = Omit<FillRequest, 'id'>;

export interface FillResult {
  mask: Uint8Array;
  ms: number;
}

interface Pending {
  resolve: (r: FillResult) => void;
  reject: (e: Error) => void;
}

export class FillClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  /** Runs a fill in the worker. `p.rgba`'s buffer is transferred (detached on return). */
  fill(p: FillParams): Promise<FillResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<FillResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: FillRequest = { ...p, id };
      worker.postMessage(req, [p.rgba.buffer]);
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    const err = new Error('FillClient disposed');
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./fill.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<FillResponse>) => {
      const r = e.data;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      if ('error' in r) p.reject(new Error(r.error));
      else p.resolve({ mask: r.mask, ms: r.ms });
    };
    w.onerror = (e: ErrorEvent) => {
      const err = new Error(`fill worker error: ${e.message}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      w.terminate();
      if (this.worker === w) this.worker = null;
    };
    this.worker = w;
    return w;
  }
}

/** Bounding box of non-zero mask pixels, or null if the mask is empty. */
export function maskBounds(
  mask: Uint8Array,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } | null {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let l = -1;
    for (let x = 0; x < w; x++) if (mask[row + x] !== 0) { l = x; break; }
    if (l < 0) continue;
    let r = l;
    for (let x = w - 1; x > l; x--) if (mask[row + x] !== 0) { r = x; break; }
    if (y < minY) minY = y;
    maxY = y;
    if (l < minX) minX = l;
    if (r > maxX) maxX = r;
  }
  return maxY < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
