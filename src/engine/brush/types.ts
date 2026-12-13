import type { StampId } from './stamps';

/**
 * How a brush writes pixels.
 * - normal: dabs go into the stroke buffer, merged into the layer on pen-up
 *   (opacity cap, marker behaviour, eraser).
 * - smudge / blur / sharpen / wet / dodge / burn: "direct" brushes that read
 *   the layer under each dab and write the result straight back.
 */
export type BrushEngine = 'normal' | 'smudge' | 'blur' | 'sharpen' | 'wet' | 'dodge' | 'burn';

export const DIRECT_ENGINES: readonly BrushEngine[] = ['smudge', 'blur', 'sharpen', 'wet', 'dodge', 'burn'];
export const isDirect = (e: BrushEngine) => e !== 'normal';

export interface BrushSettings {
  engine: BrushEngine;

  // ── shape ──
  /** Dab shape: procedural round (uses hardness) or a textured stamp. */
  stamp: StampId;
  /** Max dab diameter in document px. */
  size: number;
  /** 0 = very soft (airbrush), 1 = hard edge. Round stamp only. */
  hardness: number;
  /** Squash the dab: 1 = round, 0.1 = thin ellipse (chisel tips). */
  roundness: number;
  /** Base dab angle in degrees. */
  angle: number;
  /** Rotate dabs to follow the stroke direction. */
  followDirection: boolean;
  /** Dab spacing as a fraction of the current diameter. */
  spacing: number;

  // ── opacity ──
  /** Stroke-level opacity cap (normal engine), or strength for direct engines. */
  opacity: number;
  /** Per-dab alpha. */
  flow: number;
  /**
   * How dabs combine inside one stroke (normal engine).
   * - 'over': dabs build up (ink, airbrush)
   * - 'max':  a stroke never gets darker than its strongest dab (pencil, marker)
   */
  buildup: 'over' | 'max';

  // ── pressure ──
  pressureSize: boolean;
  /** Diameter at zero pressure, as a fraction of `size` (only if pressureSize). */
  minSize: number;
  pressureOpacity: boolean;
  /** Opacity at zero pressure, as a fraction (only if pressureOpacity). */
  minOpacity: number;

  // ── tilt (pen altitude/azimuth) ──
  /** How much laying the pen flat grows the dab (0..2: +0..200%). */
  tiltSize: number;
  /** How much laying the pen flat lightens the dab (0..1). */
  tiltOpacity: number;
  /** Rotate the dab with the pen's azimuth (chisel markers, flat brushes). */
  tiltAngle: boolean;

  // ── speed ──
  /** -1..1: negative = thinner when drawing fast (ink), positive = thicker. */
  speedSize: number;

  // ── jitter ──
  sizeJitter: number;
  opacityJitter: number;
  /** Random rotation per dab, 0..1 (1 = full circle). */
  angleJitter: number;
  /** Random offset per dab, as a fraction of the diameter. */
  scatter: number;
  /** Per-stroke colour variation, 0..1 each. */
  hueJitter: number;
  satJitter: number;
  valJitter: number;

  // ── texture ──
  /** Paper grain strength 0..1 (canvas-space noise, so overlapping dabs agree). */
  grain: number;
  /** Grain feature size multiplier (0.25..4). Also scales edge noise and speckle. */
  grainScale: number;
  /**
   * Print screen, fixed to the canvas: the dab's strength becomes dot (or
   * line) size, so light pressure gives small dots and full pressure solid ink.
   */
  screen: 'none' | 'dots' | 'lines';
  /** Screen cell size in document px (at a 64 px brush when `screenScale` is on). */
  screenSize: number;
  /** Scale the screen cell with brush size, so bigger brushes print bigger dots. */
  screenScale: boolean;
  /** Ragged, canvas-space edge (0..1): ink catching paper fibres. */
  edgeNoise: number;
  /** Worn print: small paper-white holes in the ink (0..1). */
  speckle: number;

  // ── wet media (engine = 'wet') ──
  /** How much of the paint under the brush gets picked up and mixed in (0..1). */
  wetness: number;
}

export interface BrushPreset {
  id: string;
  name: string;
  category: BrushCategory;
  settings: BrushSettings;
  /** User-made preset (saved locally). */
  custom?: boolean;
}

export type BrushCategory = 'Pencils' | 'Inks' | 'Ink Studio' | 'Markers' | 'Paint' | 'Airbrush' | 'Texture' | 'Blend' | 'Erasers' | 'Custom';

export type ToolId = 'brush' | 'eraser' | 'eyedropper' | 'select' | 'transform' | 'fill' | 'shape' | 'text';

export type RGB = [number, number, number];

/** A pen sample in document space. */
export interface DocSample {
  x: number;
  y: number;
  /** Already curve-mapped pressure 0..1 */
  pressure: number;
  /** ms */
  t: number;
  /** 0 = pen upright, 1 = lying flat (normalised to a ~60° usable range). */
  tilt?: number;
  /** Direction the pen leans, in document-space radians. */
  azimuth?: number;
}

/** Brush size at which `screenSize` is the literal cell size (when `screenScale` is on). */
export const SCREEN_REF_SIZE = 64;

/** Effective screen cell size in document px. */
export function screenCell(b: Pick<BrushSettings, 'screenSize' | 'screenScale' | 'size'>): number {
  const s = b.screenSize ?? 6;
  // Scaled screens keep a 3 px floor so small brushes still print visible dots.
  return b.screenScale === false ? Math.max(2, s) : Math.max(3, (s * b.size) / SCREEN_REF_SIZE);
}
