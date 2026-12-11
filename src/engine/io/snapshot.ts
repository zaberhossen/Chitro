import type { BlendMode } from '../document/Document';

/**
 * A whole document as plain CPU pixels: the interchange shape between the
 * engine and file formats (PSD, native project files), and the path for
 * crop / canvas resize / image resize (snapshot → transform → new document).
 */
export interface SnapRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapLayer {
  name: string;
  visible: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  locked: boolean;
  alphaLock: boolean;
  /** Pixel bounds in document px. w or h may be 0 for an empty layer. */
  rect: SnapRect;
  /** Straight (not premultiplied) RGBA, rect.w * rect.h * 4 bytes, row-major, top row first. */
  rgba: Uint8ClampedArray;
}

export interface DocSnapshot {
  width: number;
  height: number;
  /** Paper colour, 0..1 per channel. */
  paper: [number, number, number];
  /** false = transparent background. */
  paperVisible: boolean;
  /** Bottom → top. */
  layers: SnapLayer[];
  /** Infinite canvas (Chitro projects only). */
  infinite?: boolean;
  /** Optional flattened image (straight RGBA, width * height * 4), paper included when visible. */
  composite?: Uint8ClampedArray;
}
