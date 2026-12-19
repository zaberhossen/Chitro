import type { Engine } from '../engine/Engine';
import type { IconName } from './icons';
import { downloadPNG } from './export';
import { toggleFullscreen } from './Toolbar';
import { useApp } from './store';

/**
 * Every keyboard-reachable command, with Sketchbook-style default keys. Users
 * can rebind any of them (stored as overrides in settings). Space / Alt are
 * handled inside the engine because they change how the next pointer press is
 * routed, so they aren't listed here.
 */
export interface Action {
  id: string;
  label: string;
  group: 'File' | 'Edit' | 'Tools' | 'Brush' | 'View' | 'Layers';
  keys: string[];
  icon?: IconName;
  run: (c: Ctx) => void;
  /** Keep firing while the key is held (size up/down, zoom). */
  repeat?: boolean;
}

interface Ctx {
  engine: Engine;
  save: () => void;
  importImage: () => void;
}

const app = () => useApp.getState();
const size = () => {
  const s = app();
  return s.brushes[s.tool === 'eraser' ? s.eraserId : s.brushId].size;
};

export const ACTIONS: Action[] = [
  { id: 'undo', label: 'Undo', group: 'Edit', keys: ['mod+z'], icon: 'undo', run: (c) => c.engine.undo(), repeat: true },
  { id: 'redo', label: 'Redo', group: 'Edit', keys: ['mod+shift+z', 'mod+y'], icon: 'redo', run: (c) => c.engine.redo(), repeat: true },
  { id: 'copy', label: 'Copy', group: 'Edit', keys: ['mod+c'], run: (c) => void c.engine.copy() },
  { id: 'cut', label: 'Cut', group: 'Edit', keys: ['mod+x'], run: (c) => void c.engine.cut() },
  { id: 'selectAll', label: 'Select all', group: 'Edit', keys: ['mod+a'], run: (c) => c.engine.selectAll() },
  { id: 'deselect', label: 'Deselect', group: 'Edit', keys: ['mod+d'], run: (c) => c.engine.deselect() },
  { id: 'invertSel', label: 'Invert selection', group: 'Edit', keys: ['mod+shift+i'], run: (c) => c.engine.invertSelection() },
  { id: 'clear', label: 'Clear layer', group: 'Edit', keys: ['delete', 'backspace'], run: (c) => c.engine.clear() },

  { id: 'save', label: 'Save now', group: 'File', keys: ['mod+s'], run: (c) => c.save() },
  { id: 'gallery', label: 'New / open sketch', group: 'File', keys: ['mod+o'], run: () => app().set({ docsOpen: true }) },
  { id: 'import', label: 'Import image as layer', group: 'File', keys: ['mod+shift+o'], run: (c) => c.importImage() },
  { id: 'exportPng', label: 'Quick export PNG', group: 'File', keys: ['mod+e'], run: (c) => void downloadPNG(c.engine) },
  { id: 'export', label: 'Export…', group: 'File', keys: ['mod+shift+e'], run: () => app().set({ dialog: 'export' }) },

  { id: 'brush', label: 'Brush', group: 'Tools', keys: ['b'], icon: 'brush', run: () => app().setTool('brush') },
  { id: 'eraser', label: 'Eraser', group: 'Tools', keys: ['e'], icon: 'eraser', run: () => app().setTool('eraser') },
  { id: 'eyedropper', label: 'Eyedropper', group: 'Tools', keys: ['i'], icon: 'eyedropper', run: () => app().setTool('eyedropper') },
  { id: 'select', label: 'Selection', group: 'Tools', keys: ['s'], icon: 'select', run: () => app().setTool('select') },
  { id: 'transform', label: 'Transform', group: 'Tools', keys: ['v'], icon: 'transform', run: () => app().setTool('transform') },
  { id: 'fill', label: 'Fill & gradient', group: 'Tools', keys: ['g'], icon: 'fill', run: () => app().setTool('fill') },
  { id: 'shape', label: 'Shapes', group: 'Tools', keys: ['u'], icon: 'shape', run: () => app().setTool('shape') },
  { id: 'text', label: 'Text', group: 'Tools', keys: ['t'], icon: 'text', run: () => app().setTool('text') },
  { id: 'predictive', label: 'Predictive Stroke on/off', group: 'Tools', keys: ['p'], icon: 'predictive', run: () => app().set({ predictive: !app().predictive }) },
  { id: 'marking', label: 'Marking menu (hold)', group: 'Tools', keys: ['q'], run: () => {} },

  { id: 'sizeDown', label: 'Brush smaller', group: 'Brush', keys: ['['], run: () => app().updateBrush({ size: Math.max(1, size() / 1.15) }), repeat: true },
  { id: 'sizeUp', label: 'Brush bigger', group: 'Brush', keys: [']'], run: () => app().updateBrush({ size: Math.min(1000, size() * 1.15) }), repeat: true },

  { id: 'fit', label: 'Fit to screen', group: 'View', keys: ['f'], icon: 'fit', run: (c) => c.engine.fit() },
  { id: 'actual', label: '100%', group: 'View', keys: ['1'], run: (c) => c.engine.actualPixels() },
  { id: 'zoomIn', label: 'Zoom in', group: 'View', keys: ['=', '+'], icon: 'zoomIn', run: (c) => c.engine.zoomBy(1.25), repeat: true },
  { id: 'zoomOut', label: 'Zoom out', group: 'View', keys: ['-'], icon: 'zoomOut', run: (c) => c.engine.zoomBy(0.8), repeat: true },
  { id: 'mirror', label: 'Mirror view', group: 'View', keys: ['m'], icon: 'mirror', run: (c) => c.engine.flip() },
  { id: 'rotLeft', label: 'Rotate left', group: 'View', keys: [',', '4'], run: (c) => c.engine.rotateBy(-5), repeat: true },
  { id: 'rotRight', label: 'Rotate right', group: 'View', keys: ['.', '6'], run: (c) => c.engine.rotateBy(5), repeat: true },
  { id: 'resetRot', label: 'Reset rotation', group: 'View', keys: ['r'], run: (c) => c.engine.resetRotation() },
  { id: 'hideUI', label: 'Hide UI', group: 'View', keys: ['tab'], run: () => app().set({ uiHidden: !app().uiHidden }) },
  { id: 'fullscreen', label: 'Full screen', group: 'View', keys: ['mod+ctrl+f', 'f11'], run: () => toggleFullscreen() },

  { id: 'newLayer', label: 'New layer', group: 'Layers', keys: ['shift+n'], icon: 'plus', run: (c) => c.engine.addLayer() },
  { id: 'mergeDown', label: 'Merge down', group: 'Layers', keys: ['mod+shift+m'], run: (c) => c.engine.mergeDown() },
];

export const ACTION_BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

/** Effective bindings: user overrides on top of the defaults. */
export function keysFor(id: string, keymap = app().keymap): string[] {
  return keymap[id] ?? ACTION_BY_ID.get(id)?.keys ?? [];
}

const isMac = () => /mac/i.test(navigator.platform);

/** Normalised combo for an event, e.g. "mod+shift+e", "[", "shift+n". null for bare modifiers. */
export function comboOf(e: KeyboardEvent): string | null {
  let k = e.key.toLowerCase();
  if (['meta', 'control', 'shift', 'alt', 'os'].includes(k)) return null;
  if (k === ' ') k = 'space';
  const parts: string[] = [];
  // On macOS ⌘ is "mod" and ⌃ stays separate; elsewhere Ctrl is "mod".
  const mac = isMac();
  if (mac ? e.metaKey : e.ctrlKey) parts.push('mod');
  if (mac && e.ctrlKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  // Shifted symbols already show up in e.key ("+" vs "="), so only letters,
  // digits and named keys record Shift.
  if (e.shiftKey && (k.length > 1 || /[a-z0-9]/.test(k))) parts.push('shift');
  parts.push(k);
  return parts.join('+');
}

/** Pretty label for a combo: "mod+shift+e" → "⇧⌘E" (mac) or "Ctrl+Shift+E". */
export function prettyCombo(c: string): string {
  const parts = c.split('+');
  let key = parts.pop()!;
  if (key === '' && c.endsWith('+')) { key = '+'; parts.pop(); }
  const names: Record<string, string> = { delete: 'Del', backspace: '⌫', tab: 'Tab', escape: 'Esc', space: 'Space', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→' };
  const k = names[key] ?? key.toUpperCase();
  if (isMac()) {
    const sym: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', mod: '⌘' };
    return ['ctrl', 'alt', 'shift', 'mod'].filter((m) => parts.includes(m)).map((m) => sym[m]).join('') + k;
  }
  const word: Record<string, string> = { mod: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };
  return [...parts.map((m) => word[m]), k].join('+');
}

let ctx: Ctx | null = null;

export function runAction(id: string) {
  const a = ACTION_BY_ID.get(id);
  if (a && ctx) a.run(ctx);
}

/** Last pointer position in client px (where the marking menu opens). */
const pointer = { x: 0, y: 0 };

export function installShortcuts(engine: Engine, actions: { save: () => void; importImage: () => void }): () => void {
  ctx = { engine, ...actions };
  pointer.x = innerWidth / 2;
  pointer.y = innerHeight / 2;
  const lookup = () => {
    const m = new Map<string, Action>();
    for (const a of ACTIONS) for (const k of keysFor(a.id)) m.set(k, a);
    return m;
  };
  let table = lookup();
  const unsub = useApp.subscribe((s, p) => { if (s.keymap !== p.keymap) table = lookup(); });

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if ((t.tagName === 'INPUT' && ['text', 'number'].includes((t as HTMLInputElement).type)) || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
    const s = app();
    if (s.docsOpen || s.dialog) return;
    // The active tool gets first go at Enter / Escape / Backspace (polygon lasso, transform, text…).
    if (engine.toolKey(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape') {
      if (s.marking) return s.set({ marking: null });
      if (s.tool !== 'brush' && s.tool !== 'eraser') s.setTool('brush');
      else engine.deselect();
      return;
    }
    const combo = comboOf(e);
    if (!combo) return;
    const a = table.get(combo);
    if (!a) return;
    e.preventDefault();
    if (e.repeat && !a.repeat) return;
    if (a.id === 'marking') {
      if (!s.marking) s.set({ marking: { x: pointer.x, y: pointer.y, held: true, key: e.key.toLowerCase() } });
      return;
    }
    a.run(ctx!);
  };
  const onUp = (e: KeyboardEvent) => {
    const m = app().marking;
    if (m?.held && e.key.toLowerCase() === m.key) window.dispatchEvent(new CustomEvent('marking-release'));
  };
  const onMove = (e: PointerEvent) => { pointer.x = e.clientX; pointer.y = e.clientY; };
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onUp);
  window.addEventListener('pointermove', onMove, true);
  return () => {
    unsub();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onUp);
    window.removeEventListener('pointermove', onMove, true);
    if (ctx?.engine === engine) ctx = null;
  };
}
