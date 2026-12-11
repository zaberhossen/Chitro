/* tslint:disable */
/* eslint-disable */

/**
 * rgba: premultiplied RGBA8, rows top→bottom, width*height*4 bytes.
 * Returns a mask of width*height bytes: 255 = filled, 0 = not.
 *
 * - `tolerance` 0..1: a pixel matches if max per-channel |p - seed| <= tolerance*255.
 * - `gap` (contiguous only): close gaps in line art up to ~2*gap px wide.
 * - `expand`: grow the final mask by N px into any pixel (walls included).
 * - `contiguous` false: select every matching pixel in the image.
 */
export function flood_fill(rgba: Uint8Array | number[], width: number, height: number, x: number, y: number, tolerance: number, gap: number, expand: number, contiguous: boolean): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly flood_fill: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
