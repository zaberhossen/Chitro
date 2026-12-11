import type { SelectOp } from './SelectionMask';

export type SelectKind = 'rect' | 'ellipse' | 'lasso' | 'poly' | 'wand';
export type FillKind = 'flood' | 'linear' | 'radial';
export type ShapeKind = 'line' | 'rect' | 'ellipse' | 'polyline';
export type SymmetryMode = 'off' | 'x' | 'y' | 'xy' | 'radial';
export type GuideKind = 'none' | 'ruler' | 'ellipse' | 'curve' | 'perspective';

/** Settings of the non-brush tools, pushed from the UI store into the engine. */
export interface ToolOptions {
  selectKind: SelectKind;
  /** Default combine mode (Shift = add, Alt = subtract override it). */
  selectOp: SelectOp;
  /** 0–100 */
  wandTolerance: number;
  wandSampleAll: boolean;
  fillKind: FillKind;
  /** 0–100 */
  fillTolerance: number;
  fillSampleAll: boolean;
  /** Gap closing in px (0 = off). */
  fillGap: number;
  /** Grow the fill under anti-aliased line edges (px). */
  fillExpand: number;
  shapeKind: ShapeKind;
  shapeFill: boolean;
  symmetry: SymmetryMode;
  symmetrySectors: number;
  guide: GuideKind;
  perspective: 1 | 2 | 3;
  textFont: string;
  textSize: number;
}

export const DEFAULT_TOOL_OPTIONS: ToolOptions = {
  selectKind: 'rect',
  selectOp: 'replace',
  wandTolerance: 15,
  wandSampleAll: false,
  fillKind: 'flood',
  fillTolerance: 15,
  fillSampleAll: true,
  fillGap: 0,
  fillExpand: 1,
  shapeKind: 'line',
  shapeFill: false,
  symmetry: 'off',
  symmetrySectors: 6,
  guide: 'none',
  perspective: 2,
  textFont: 'system-ui, sans-serif',
  textSize: 64,
};
