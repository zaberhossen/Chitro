import type { BrushCategory, BrushPreset, BrushSettings } from './types';

/** Defaults shared by every preset; each preset overrides what it needs. Sizes in document px. */
export const BASE_BRUSH: BrushSettings = {
  engine: 'normal',
  stamp: 'round', size: 10, hardness: 0.9, roundness: 1, angle: 0, followDirection: false, spacing: 0.06,
  opacity: 1, flow: 1, buildup: 'over',
  pressureSize: true, minSize: 0.3, pressureOpacity: false, minOpacity: 0,
  tiltSize: 0, tiltOpacity: 0, tiltAngle: false,
  speedSize: 0,
  sizeJitter: 0, opacityJitter: 0, angleJitter: 0, scatter: 0, hueJitter: 0, satJitter: 0, valJitter: 0,
  grain: 0, grainScale: 1,
  screen: 'none', screenSize: 6, screenScale: true, edgeNoise: 0, speckle: 0,
  wetness: 0,
};

const preset = (category: BrushCategory, id: string, name: string, s: Partial<BrushSettings>): BrushPreset =>
  ({ id, name, category, settings: { ...BASE_BRUSH, ...s } });

export const BRUSH_PRESETS: BrushPreset[] = [
  // ── Pencils: MAX build-up + paper grain; tilting the pen shades with the side of the lead.
  preset('Pencils', 'pencil', 'Pencil', {
    size: 5, minSize: 0.55, opacity: 1, hardness: 0.72, spacing: 0.1,
    pressureOpacity: true, minOpacity: 0.05, buildup: 'max', grain: 0.85, tiltSize: 1.5, tiltOpacity: 0.45,
  }),
  preset('Pencils', 'pencil-hard', 'Hard Pencil', {
    size: 3, minSize: 0.65, opacity: 0.85, hardness: 0.75, spacing: 0.1,
    pressureOpacity: true, buildup: 'max', grain: 0.95, grainScale: 0.7, tiltSize: 1, tiltOpacity: 0.5,
  }),
  preset('Pencils', 'pencil-soft', 'Soft Pencil', {
    size: 9, minSize: 0.45, opacity: 1, hardness: 0.55, spacing: 0.08,
    pressureOpacity: true, minOpacity: 0.1, buildup: 'max', grain: 0.75, grainScale: 1.3, tiltSize: 2, tiltOpacity: 0.35,
  }),
  preset('Pencils', 'colored-pencil', 'Colored Pencil', {
    size: 7, minSize: 0.6, opacity: 0.95, hardness: 0.7, spacing: 0.08,
    pressureOpacity: true, minOpacity: 0.1, buildup: 'max', grain: 0.9, grainScale: 0.9, tiltSize: 1.2, tiltOpacity: 0.3,
  }),

  // ── Inks: hard edges; fast strokes thin out a little like a real nib.
  preset('Inks', 'ballpoint', 'Ballpoint', {
    size: 3, minSize: 0.55, hardness: 0.9, spacing: 0.05, pressureOpacity: true, minOpacity: 0.45, speedSize: -0.2,
  }),
  preset('Inks', 'ink', 'Ink Pen', { size: 7, minSize: 0.12, hardness: 0.95, spacing: 0.05, speedSize: -0.35 }),
  preset('Inks', 'tech', 'Technical Pen', { size: 3, minSize: 1, hardness: 0.95, spacing: 0.05, pressureSize: false }),
  preset('Inks', 'brushpen', 'Brush Pen', {
    size: 16, minSize: 0.04, hardness: 0.92, spacing: 0.03, speedSize: -0.3, roundness: 0.8, followDirection: true,
  }),
  preset('Inks', 'calligraphy', 'Calligraphy', { stamp: 'flat', angle: -40, size: 22, minSize: 0.5, spacing: 0.03 }),

  // ── Ink Studio: print and brush-ink textures. Screens, ragged edges and
  //    speckle are fixed to the canvas, so overlapping dabs agree and a
  //    stroke reads as one printed or inked shape.
  preset('Ink Studio', 'halftone', 'Halftone Marker', {
    stamp: 'chisel', angle: 35, size: 64, minSize: 0.55, hardness: 1, spacing: 0.03, flow: 0.32,
    pressureOpacity: true, minOpacity: 0.05, buildup: 'max', screen: 'dots', screenSize: 5.5,
  }),
  preset('Ink Studio', 'halftone-fine', 'Fine Screen', {
    stamp: 'chisel', angle: 35, size: 70, minSize: 0.6, hardness: 1, spacing: 0.03, flow: 0.5,
    pressureOpacity: true, minOpacity: 0.1, buildup: 'max', screen: 'dots', screenSize: 3.4,
  }),
  preset('Ink Studio', 'line-screen', 'Line Screen', {
    stamp: 'chisel', angle: 35, size: 64, minSize: 0.6, hardness: 1, spacing: 0.03, flow: 0.45,
    pressureOpacity: true, minOpacity: 0.1, buildup: 'max', screen: 'lines', screenSize: 4.5,
  }),
  preset('Ink Studio', 'riso-ink', 'Riso Ink', {
    size: 30, minSize: 0.05, hardness: 0.96, roundness: 0.72, followDirection: true, spacing: 0.03, speedSize: -0.2,
    buildup: 'max', speckle: 0.25, edgeNoise: 0.35, grainScale: 0.55,
  }),
  preset('Ink Studio', 'bold-brush-pen', 'Bold Brush Pen', {
    size: 28, minSize: 0.02, hardness: 0.97, roundness: 0.72, followDirection: true, spacing: 0.025, speedSize: -0.25,
    buildup: 'max', edgeNoise: 0.12,
  }),
  preset('Ink Studio', 'sumi', 'Sumi Brush', {
    size: 36, minSize: 0.02, hardness: 0.98, roundness: 0.8, followDirection: true, spacing: 0.025, speedSize: -0.3,
    buildup: 'max', edgeNoise: 0.6, grainScale: 1.4, tiltSize: 0.8,
  }),
  preset('Ink Studio', 'dry-marker', 'Dry Marker', {
    size: 28, minSize: 0.4, hardness: 0.9, roundness: 0.8, followDirection: true, spacing: 0.03,
    pressureOpacity: true, minOpacity: 0.6, buildup: 'max', grain: 0.45, grainScale: 0.8, edgeNoise: 0.45,
  }),
  preset('Ink Studio', 'chisel-brush', 'Chisel Brush', {
    stamp: 'chisel', angle: 40, size: 44, minSize: 0.08, spacing: 0.025, buildup: 'max', edgeNoise: 0.2, tiltAngle: true,
  }),
  preset('Ink Studio', 'flat-marker', 'Flat Marker', {
    stamp: 'chisel', angle: 30, size: 28, minSize: 0.7, spacing: 0.025, buildup: 'max', edgeNoise: 0.05,
  }),
  preset('Ink Studio', 'dry-ink', 'Dry Ink', {
    stamp: 'bristle', followDirection: true, size: 26, minSize: 0.25, spacing: 0.03, pressureOpacity: true, minOpacity: 0.25,
    buildup: 'max', grain: 0.65, grainScale: 0.6,
  }),
  preset('Ink Studio', 'ink-wash', 'Ink Wash', {
    stamp: 'chisel', angle: 35, size: 72, minSize: 0.9, spacing: 0.03, flow: 1, buildup: 'max',
    pressureOpacity: true, minOpacity: 0.12, grain: 0.12, grainScale: 1.5, edgeNoise: 0.08,
  }),
  preset('Ink Studio', 'hairline-flat', 'Hairline Flat', {
    stamp: 'comb', followDirection: true, size: 72, minSize: 0.9, spacing: 0.02, flow: 0.3, buildup: 'over',
    pressureOpacity: true, minOpacity: 0.3,
  }),
  preset('Ink Studio', 'ink-splatter', 'Ink Splatter', {
    stamp: 'splat', size: 90, minSize: 0.4, spacing: 1.5, scatter: 1.6, sizeJitter: 0.6, angleJitter: 1,
  }),
  preset('Ink Studio', 'ink-spray', 'Ink Spray', {
    stamp: 'specks', size: 140, pressureSize: false, spacing: 0.4, scatter: 0.35, sizeJitter: 0.35, angleJitter: 1,
    buildup: 'max', flow: 1, pressureOpacity: true, minOpacity: 0.6,
  }),

  // ── Markers: opacity cap + MAX = even, streak-free fills that darken only on a second pass.
  preset('Markers', 'marker', 'Felt Marker', { size: 26, minSize: 0.75, opacity: 0.55, hardness: 0.85, buildup: 'max' }),
  preset('Markers', 'chisel', 'Chisel Marker', {
    size: 32, minSize: 0.8, opacity: 0.6, hardness: 0.9, roundness: 0.28, angle: 30, tiltAngle: true, buildup: 'max', spacing: 0.04,
  }),
  preset('Markers', 'highlighter', 'Highlighter', {
    size: 40, minSize: 1, pressureSize: false, opacity: 0.38, hardness: 0.95, roundness: 0.35, angle: 90, buildup: 'max', spacing: 0.04,
  }),

  // ── Paint
  preset('Paint', 'round', 'Round Brush', {
    size: 28, minSize: 0.2, hardness: 0.8, spacing: 0.05, pressureOpacity: true, minOpacity: 0.3,
  }),
  preset('Paint', 'paintbrush', 'Paintbrush', {
    engine: 'wet', stamp: 'bristle', followDirection: true, size: 36, minSize: 0.4, opacity: 0.9, flow: 0.9,
    spacing: 0.04, wetness: 0.35, pressureOpacity: true, minOpacity: 0.3,
  }),
  preset('Paint', 'oil', 'Oil', {
    engine: 'wet', stamp: 'bristle', followDirection: true, size: 48, minSize: 0.5, opacity: 1, flow: 1,
    spacing: 0.035, wetness: 0.6, tiltSize: 0.8,
  }),
  preset('Paint', 'acrylic', 'Acrylic', {
    engine: 'wet', size: 30, minSize: 0.35, hardness: 0.75, roundness: 0.85, followDirection: true, opacity: 1, flow: 1,
    spacing: 0.04, wetness: 0.2, pressureOpacity: true, minOpacity: 0.5,
  }),
  preset('Paint', 'watercolor', 'Watercolor', {
    stamp: 'watercolor', size: 60, minSize: 0.6, opacity: 0.55, flow: 0.8, spacing: 0.08, angleJitter: 1, sizeJitter: 0.12,
    buildup: 'max', grain: 0.35, grainScale: 1.6, pressureOpacity: true, minOpacity: 0.4,
  }),
  preset('Paint', 'watercolor-wet', 'Wet Wash', {
    engine: 'wet', size: 70, minSize: 0.7, hardness: 0.1, opacity: 0.35, flow: 0.6, spacing: 0.08, wetness: 0.75,
    pressureOpacity: true, grain: 0.3, grainScale: 1.6,
  }),

  // ── Airbrush
  preset('Airbrush', 'soft', 'Soft Brush', { size: 48, flow: 0.35, hardness: 0.3, spacing: 0.08, pressureOpacity: true }),
  preset('Airbrush', 'airbrush', 'Airbrush', {
    size: 140, minSize: 1, flow: 0.05, hardness: 0, pressureSize: false, pressureOpacity: true, tiltSize: 0.6,
  }),

  // ── Texture
  preset('Texture', 'chalk', 'Chalk', {
    stamp: 'chalk', angleJitter: 1, size: 22, minSize: 0.6, opacity: 0.95, flow: 0.9, spacing: 0.1,
    pressureOpacity: true, buildup: 'max', grain: 0.6, tiltSize: 1,
  }),
  preset('Texture', 'pastel', 'Pastel', {
    stamp: 'chalk', angleJitter: 1, size: 34, minSize: 0.7, opacity: 1, flow: 0.8, spacing: 0.08,
    pressureOpacity: true, minOpacity: 0.2, buildup: 'max', grain: 0.8, grainScale: 1.4, tiltSize: 1.6, valJitter: 0.04,
  }),
  preset('Texture', 'charcoal', 'Charcoal', {
    stamp: 'charcoal', angleJitter: 1, size: 30, minSize: 0.5, opacity: 0.9, flow: 0.55, spacing: 0.08,
    pressureOpacity: true, grain: 0.5, tiltSize: 1.2,
  }),
  preset('Texture', 'spray', 'Spray', {
    stamp: 'spray', angleJitter: 1, size: 80, minSize: 1, flow: 0.4, spacing: 0.15, pressureSize: false, pressureOpacity: true,
  }),
  preset('Texture', 'splatter', 'Splatter', {
    hardness: 0.85, size: 18, minSize: 0.5, spacing: 0.6, scatter: 2.2, sizeJitter: 0.8, opacityJitter: 0.3,
    pressureOpacity: true, minOpacity: 0.5,
  }),

  // ── Blend (direct): opacity = strength
  preset('Blend', 'smudge', 'Smudge', {
    engine: 'smudge', size: 40, minSize: 0.5, hardness: 0.35, opacity: 0.85, spacing: 0.06, pressureOpacity: true, minOpacity: 0.3,
  }),
  preset('Blend', 'blur', 'Blur', {
    engine: 'blur', size: 60, minSize: 1, pressureSize: false, hardness: 0.2, opacity: 0.6, spacing: 0.15, pressureOpacity: true,
  }),
  preset('Blend', 'sharpen', 'Sharpen', {
    engine: 'sharpen', size: 50, minSize: 1, pressureSize: false, hardness: 0.3, opacity: 0.4, spacing: 0.25, pressureOpacity: true,
  }),
  preset('Blend', 'dodge', 'Dodge', {
    engine: 'dodge', size: 60, minSize: 1, pressureSize: false, hardness: 0, opacity: 0.25, spacing: 0.1, pressureOpacity: true,
  }),
  preset('Blend', 'burn', 'Burn', {
    engine: 'burn', size: 60, minSize: 1, pressureSize: false, hardness: 0, opacity: 0.25, spacing: 0.1, pressureOpacity: true,
  }),
];

export const ERASER_PRESETS: BrushPreset[] = [
  preset('Erasers', 'eraser-hard', 'Hard Eraser', { size: 30, minSize: 0.35, hardness: 0.85 }),
  preset('Erasers', 'eraser-soft', 'Soft Eraser', {
    size: 90, minSize: 1, flow: 0.25, hardness: 0, pressureSize: false, pressureOpacity: true,
  }),
  preset('Erasers', 'eraser-pencil', 'Pencil Eraser', {
    size: 12, minSize: 0.6, hardness: 0.6, grain: 0.5, pressureOpacity: true, minOpacity: 0.3,
  }),
];

export const CATEGORY_ORDER: BrushCategory[] = ['Pencils', 'Inks', 'Ink Studio', 'Markers', 'Paint', 'Airbrush', 'Texture', 'Blend', 'Erasers', 'Custom'];
