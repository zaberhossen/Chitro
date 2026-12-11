// Flood-fill worker: runs the Rust/WASM fill off the main thread.
import init, { flood_fill } from '../../wasm-pkg/graphite_fill.js';
import wasmUrl from '../../wasm-pkg/graphite_fill_bg.wasm?url';

export interface FillRequest {
  id: number;
  rgba: Uint8Array;
  width: number;
  height: number;
  x: number;
  y: number;
  tolerance: number;
  gap: number;
  expand: number;
  contiguous: boolean;
}

export type FillResponse =
  | { id: number; mask: Uint8Array; ms: number }
  | { id: number; error: string };

// Typed narrowly instead of pulling in lib.webworker (which clashes with lib.dom).
interface WorkerScope {
  onmessage: ((e: MessageEvent<FillRequest>) => void) | null;
  postMessage(msg: FillResponse, transfer?: Transferable[]): void;
}
const ctx = self as unknown as WorkerScope;

let ready: Promise<unknown> | null = null;
const ensureInit = () => (ready ??= init({ module_or_path: wasmUrl }));

ctx.onmessage = async (e: MessageEvent<FillRequest>) => {
  const r = e.data;
  try {
    await ensureInit();
    const t0 = performance.now();
    const mask = flood_fill(
      r.rgba, r.width, r.height, r.x, r.y,
      r.tolerance, r.gap, r.expand, r.contiguous,
    );
    const ms = performance.now() - t0;
    const msg: FillResponse = { id: r.id, mask, ms };
    ctx.postMessage(msg, [mask.buffer]);
  } catch (err) {
    ready = null; // allow a retry if init failed
    const msg: FillResponse = {
      id: r.id,
      error: err instanceof Error ? err.message : String(err),
    };
    ctx.postMessage(msg);
  }
};
