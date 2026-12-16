import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { BASE_BRUSH, BRUSH_PRESETS, ERASER_PRESETS } from '../engine/brush/presets';
import type { BrushCategory, BrushPreset, BrushSettings, RGB, ToolId } from '../engine/brush/types';
import type { EngineStats, LayerInfo } from '../engine/Engine';
import { DEFAULT_TOOL_OPTIONS, type ToolOptions } from '../engine/tools/options';
import type { DocSnapshot } from '../engine/io/snapshot';
import type { TimelapseRecorder } from '../engine/timelapse/Recorder';
import type { PatternKind } from '../engine/render/Renderer';

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error';
export type Theme = 'system' | 'dark' | 'light';
/** What a finger does on the canvas. auto = draw until a stylus is used, then navigate. */
export type FingerMode = 'auto' | 'draw' | 'navigate';
/** Transient pop-ups (only one at a time; sheets on phones). */
export type Popup = null | 'color' | 'brushes' | 'precision' | 'adjust' | 'tools' | 'menu' | 'layers';

const BUILTIN = [...BRUSH_PRESETS, ...ERASER_PRESETS];
const defaultsById = () =>
  Object.fromEntries(BUILTIN.map((p) => [p.id, { ...p.settings }])) as Record<string, BrushSettings>;

export function isEraserPreset(id: string) {
  return ERASER_PRESETS.some((p) => p.id === id);
}

export interface AppState {
  tool: ToolId;
  brushId: string;
  eraserId: string;
  /** Current settings per preset id (built-in tweaks + custom brushes). */
  brushes: Record<string, BrushSettings>;
  /** User-made presets (settings live in `brushes`). */
  customPresets: BrushPreset[];
  color: RGB;
  recentColors: string[];
  /** Tool wheel: last-used brush presets (newest first) and pinned ones (wheel order). */
  recentBrushes: string[];
  pinnedBrushes: string[];
  /** Tool wheel collapsed to the colour + settings rings. */
  wheelCompact: boolean;
  stabilizer: number;
  firmness: number;
  predictive: boolean;
  uiHidden: boolean;
  /** Shortcut overrides: action id → combos (missing = defaults). */
  keymap: Record<string, string[]>;
  /** Open marking menu at client (x, y); held = opened by holding its key. */
  marking: { x: number; y: number; held: boolean; key: string } | null;
  editorOpen: boolean;
  colorTab: 'swatches' | 'library';
  view: { zoom: number; rotation: number; flipped: boolean };
  canUndo: boolean;
  canRedo: boolean;
  stats: EngineStats | null;
  error: string | null;
  layers: LayerInfo[];
  activeLayerId: string;
  /** Layers picked in the panel (⌘/Shift-click), including the active one. */
  selectedLayerIds: string[];
  paper: { color: RGB; visible: boolean };
  docName: string;
  saveStatus: SaveStatus;
  notice: string | null;
  docsOpen: boolean;
  /** Tool to return to after a one-shot eyedropper pick. */
  prevTool: ToolId;
  toolOptions: ToolOptions;
  /** Floating panels shown (toolbar toggles). Only `layers` is used by the current UI. */
  panels: { brushes: boolean; color: boolean; layers: boolean; library: boolean };
  /** The open pop-up (colour, brushes, precision …). */
  popup: Popup;
  fingerMode: FingerMode;
  selection: { active: boolean; bounds: { x: number; y: number; w: number; h: number } | null };
  menuOpen: boolean;
  /** Set by App: open a snapshot as a canvas (replaceId = same sketch, e.g. after crop). */
  currentDocId: string | null;
  /** Time-lapse recorder of the open sketch (null until ready / unsupported). */
  recorder: TimelapseRecorder | null;
  /** Bumped when recorder state changes (frames, on/off). */
  recorderTick: number;
  openSnapshot: ((snap: DocSnapshot, name: string, replaceId?: string) => void) | null;
  /** Open modal: canvas/image size, export, shortcuts. */
  dialog: null | 'canvasSize' | 'imageSize' | 'export' | 'shortcuts' | 'timelapse';
  /** Brush set shown in the left palette. */
  paletteSet: BrushCategory;
  theme: Theme;
  /** Guide pattern on the paper (screen only). */
  pattern: { kind: PatternKind; spacing: number };
  /** Performance HUD (pressure, frame time). */
  hudOpen: boolean;
  /** The open canvas grows as you draw past its edge. */
  infinite: boolean;

  setTool(t: ToolId): void;
  /** `keepRecent`: picked from the tool wheel, so leave the slot order alone. */
  selectPreset(id: string, keepRecent?: boolean): void;
  togglePinBrush(id: string): void;
  updateBrush(patch: Partial<BrushSettings>): void;
  resetBrush(id?: string): void;
  saveAsNewBrush(name: string): void;
  deleteCustomBrush(id: string): void;
  importBrushes(list: { name: string; settings: Partial<BrushSettings> }[]): number;
  setColor(c: RGB, remember?: boolean): void;
  setToolOptions(patch: Partial<ToolOptions>): void;
  togglePanel(k: keyof AppState['panels']): void;
  /** Open a pop-up, or close it if it's already open. */
  togglePopup(p: Exclude<Popup, null>): void;
  set(patch: Partial<AppState>): void;
}

/** The preset currently being painted with (brush or eraser). */
export function activePresetId(s: Pick<AppState, 'tool' | 'eraserId' | 'brushId'>) {
  return s.tool === 'eraser' ? s.eraserId : s.brushId;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      tool: 'brush',
      brushId: 'pencil',
      eraserId: 'eraser-hard',
      brushes: defaultsById(),
      customPresets: [],
      color: [0.12, 0.12, 0.14],
      recentColors: [],
      // A starter set so the wheel isn't empty on first run (Concepts ships its wheel filled).
      recentBrushes: ['pencil', 'ink', 'brushpen', 'marker', 'watercolor', 'airbrush', 'eraser-hard', 'smudge'],
      pinnedBrushes: [],
      wheelCompact: false,
      stabilizer: 0,
      firmness: 1,
      predictive: false,
      uiHidden: false,
      keymap: {},
      marking: null,
      editorOpen: false,
      colorTab: 'swatches',
      view: { zoom: 1, rotation: 0, flipped: false },
      canUndo: false,
      canRedo: false,
      stats: null,
      error: null,
      layers: [],
      activeLayerId: '',
      selectedLayerIds: [],
      paper: { color: [1, 1, 1], visible: true },
      docName: 'Untitled',
      saveStatus: 'saved',
      notice: null,
      docsOpen: false,
      prevTool: 'brush',
      toolOptions: { ...DEFAULT_TOOL_OPTIONS },
      panels: { brushes: false, color: false, layers: true, library: false },
      popup: null,
      fingerMode: 'auto',
      selection: { active: false, bounds: null },
      menuOpen: false,
      openSnapshot: null,
      currentDocId: null,
      recorder: null,
      recorderTick: 0,
      dialog: null,
      paletteSet: 'Pencils',
      theme: 'system',
      pattern: { kind: 'none', spacing: 32 },
      hudOpen: false,
      infinite: false,

      setTool: (tool) => {
        const cur = get().tool;
        set(tool === 'eyedropper' && cur !== 'eyedropper' ? { tool, prevTool: cur } : { tool });
      },
      selectPreset: (id, keepRecent = false) => {
        const rec = get().recentBrushes;
        const recentBrushes = keepRecent && rec.includes(id) ? rec : [id, ...rec.filter((r) => r !== id)].slice(0, 12);
        if (isEraserPreset(id)) set({ eraserId: id, tool: 'eraser', recentBrushes });
        else set({ brushId: id, tool: 'brush', recentBrushes });
      },
      togglePinBrush: (id) => {
        const pins = get().pinnedBrushes;
        set({ pinnedBrushes: pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id].slice(-8) });
      },
      updateBrush: (patch) => {
        const s = get();
        const id = activePresetId(s);
        set({ brushes: { ...s.brushes, [id]: { ...s.brushes[id], ...patch } } });
      },
      resetBrush: (id = activePresetId(get())) => {
        const def = BUILTIN.find((p) => p.id === id) ?? get().customPresets.find((p) => p.id === id);
        if (def) set({ brushes: { ...get().brushes, [id]: { ...def.settings } } });
      },
      saveAsNewBrush: (name) => {
        const s = get();
        const id = `custom-${Date.now().toString(36)}`;
        const settings = { ...s.brushes[activePresetId(s)] };
        const p: BrushPreset = { id, name, category: 'Custom', settings: { ...settings }, custom: true };
        set({ customPresets: [...s.customPresets, p], brushes: { ...s.brushes, [id]: settings }, brushId: id, tool: 'brush' });
      },
      deleteCustomBrush: (id) => {
        const s = get();
        const brushes = { ...s.brushes };
        delete brushes[id];
        set({
          customPresets: s.customPresets.filter((p) => p.id !== id),
          brushes,
          brushId: s.brushId === id ? 'pencil' : s.brushId,
        });
      },
      importBrushes: (list) => {
        const s = get();
        const brushes = { ...s.brushes };
        const added: BrushPreset[] = [];
        list.forEach((b, i) => {
          if (!b || typeof b.name !== 'string' || typeof b.settings !== 'object') return;
          const id = `custom-${Date.now().toString(36)}-${i}`;
          const settings = sanitize({ ...BASE_BRUSH, ...b.settings });
          brushes[id] = settings;
          added.push({ id, name: b.name.slice(0, 40), category: 'Custom', settings: { ...settings }, custom: true });
        });
        set({ customPresets: [...s.customPresets, ...added], brushes });
        return added.length;
      },
      setColor: (color, remember = false) => {
        if (!remember) return set({ color });
        const hex = rgbToHex(color);
        set({ color, recentColors: [hex, ...get().recentColors.filter((h) => h !== hex)].slice(0, 12) });
      },
      setToolOptions: (patch) => set({ toolOptions: { ...get().toolOptions, ...patch } }),
      togglePanel: (k) => set({ panels: { ...get().panels, [k]: !get().panels[k] } }),
      togglePopup: (p) => set({ popup: get().popup === p ? null : p }),
      set: (patch) => set(patch),
    }),
    {
      name: 'graphite:settings', // key kept from the old name so settings survive the rename
      version: 2,
      // Only user preferences; runtime/document state is never persisted.
      partialize: (s) => ({
        brushId: s.brushId, eraserId: s.eraserId, brushes: s.brushes, customPresets: s.customPresets,
        color: s.color, recentColors: s.recentColors, stabilizer: s.stabilizer, firmness: s.firmness,
        predictive: s.predictive, colorTab: s.colorTab, toolOptions: s.toolOptions, panels: s.panels, paletteSet: s.paletteSet,
        keymap: s.keymap, theme: s.theme, pattern: s.pattern, hudOpen: s.hudOpen,
        recentBrushes: s.recentBrushes, pinnedBrushes: s.pinnedBrushes, wheelCompact: s.wheelCompact,
        fingerMode: s.fingerMode,
      }),
      // New brush fields get their defaults; removed presets are dropped.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AppState>;
        const defaults = defaultsById();
        const custom = (p.customPresets ?? []).filter((c) => c && c.id && c.settings);
        const brushes: Record<string, BrushSettings> = { ...defaults };
        for (const c of custom) brushes[c.id] = sanitize({ ...BASE_BRUSH, ...c.settings });
        for (const [id, b] of Object.entries(p.brushes ?? {})) {
          if (brushes[id]) brushes[id] = sanitize({ ...brushes[id], ...b });
        }
        const valid = (id: string | undefined, fallback: string) => (id && brushes[id] ? id : fallback);
        return {
          ...current,
          ...p,
          customPresets: custom,
          brushes,
          toolOptions: { ...DEFAULT_TOOL_OPTIONS, ...(p.toolOptions ?? {}) },
          panels: { ...current.panels, ...(p.panels ?? {}) },
          brushId: valid(p.brushId, current.brushId),
          eraserId: valid(p.eraserId, current.eraserId),
          recentBrushes: (p.recentBrushes ?? current.recentBrushes).filter((id) => brushes[id]),
          pinnedBrushes: (p.pinnedBrushes ?? []).filter((id) => brushes[id]),
        };
      },
    },
  ),
);

/** Clamp imported/persisted values into safe ranges. */
function sanitize(b: BrushSettings): BrushSettings {
  const num = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  return {
    ...b,
    size: num(b.size, 0.5, 1000, BASE_BRUSH.size),
    spacing: num(b.spacing, 0.01, 2, BASE_BRUSH.spacing),
    roundness: num(b.roundness, 0.05, 1, 1),
    opacity: num(b.opacity, 0, 1, 1),
    flow: num(b.flow, 0, 1, 1),
    scatter: num(b.scatter, 0, 5, 0),
    tiltSize: num(b.tiltSize, 0, 3, 0),
    grainScale: num(b.grainScale, 0.1, 8, 1),
    screen: b.screen === 'dots' || b.screen === 'lines' ? b.screen : 'none',
    screenSize: num(b.screenSize, 2, 64, 6),
    screenScale: b.screenScale !== false,
    edgeNoise: num(b.edgeNoise, 0, 1, 0),
    speckle: num(b.speckle, 0, 1, 0),
  };
}

export function rgbToHex([r, g, b]: RGB): string {
  const h = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
