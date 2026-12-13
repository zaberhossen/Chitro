import { useId, useMemo, useRef, useState } from 'react';
import { BRUSH_PRESETS, CATEGORY_ORDER, ERASER_PRESETS } from '../engine/brush/presets';
import { isDirect, type BrushCategory, type BrushPreset, type BrushSettings } from '../engine/brush/types';
import { activePresetId, useApp } from './store';
import { IconBtn } from './Toolbar';

/** Log-scale slider helpers for brush size (1 … 1000 px). */
export const sizeToSlider = (size: number) => (Math.log(Math.max(1, size)) / Math.log(1000)) * 1000;
export const sliderToSize = (v: number) => Math.min(1000, Math.max(1, Math.round(Math.exp((v / 1000) * Math.log(1000)) * 100) / 100));
export const fmtSize = (s: number) => `${s.toFixed(s < 10 ? 1 : 0)} px`;

function useGroups() {
  const custom = useApp((s) => s.customPresets);
  return useMemo(() => {
    const all: BrushPreset[] = [...BRUSH_PRESETS, ...custom, ...ERASER_PRESETS];
    return CATEGORY_ORDER.map((c) => ({ c, items: all.filter((p) => p.category === c) })).filter((g) => g.items.length);
  }, [custom]);
}

/**
 * Left brush palette (Sketchbook-style): tool switches, size/opacity, and a
 * two-column grid of brush tiles for the chosen set.
 */
export function BrushPalette() {
  const tool = useApp((s) => s.tool);
  const brushId = useApp((s) => s.brushId);
  const eraserId = useApp((s) => s.eraserId);
  const brushes = useApp((s) => s.brushes);
  const editorOpen = useApp((s) => s.editorOpen);
  const paletteSet = useApp((s) => s.paletteSet);
  const { selectPreset, updateBrush, set, setTool } = useApp.getState();
  const groups = useGroups();

  const activeId = activePresetId({ tool, brushId, eraserId });
  const b = brushes[activeId];
  const group = groups.find((g) => g.c === paletteSet) ?? groups[0];

  return (
    <div className="palette panel">
      <div className="pal-tools">
        <IconBtn icon="brush" label="Brush (B)" on={tool === 'brush'} onClick={() => setTool('brush')} />
        <IconBtn icon="eraser" label="Eraser (E)" on={tool === 'eraser'} onClick={() => setTool('eraser')} />
        <IconBtn icon="eyedropper" label="Eyedropper (I, or hold Alt)" on={tool === 'eyedropper'} onClick={() => setTool('eyedropper')} />
      </div>

      <label className="pal-slider" title="Size ([ / ])">
        <span className="row"><span>Size</span><span className="val">{fmtSize(b.size)}</span></span>
        <SizeSlider size={b.size} onChange={(size) => updateBrush({ size })} />
      </label>
      <label className="pal-slider">
        <span className="row"><span>{isDirect(b.engine) ? 'Strength' : 'Opacity'}</span><span className="val">{Math.round(b.opacity * 100)}%</span></span>
        <input type="range" min={0} max={100} value={Math.round(b.opacity * 100)} onChange={(e) => updateBrush({ opacity: Number(e.target.value) / 100 })} />
      </label>

      <select className="pal-set" value={group.c} onChange={(e) => set({ paletteSet: e.target.value as BrushCategory })} title="Brush set">
        {groups.map((g) => <option key={g.c} value={g.c}>{g.c}</option>)}
      </select>

      <div className="pal-grid">
        {group.items.map((p) => (
          <button key={p.id} className={`tile ${p.id === activeId ? 'on' : ''}`} title={`${p.name} (double-click to edit)`}
            onClick={() => selectPreset(p.id)}
            onDoubleClick={() => { selectPreset(p.id); set({ editorOpen: true }); }}>
            <DabPreview s={brushes[p.id] ?? p.settings} />
            <span>{p.name}</span>
          </button>
        ))}
      </div>

      <button className={`txt pal-edit ${editorOpen ? 'on' : ''}`} onClick={() => set({ editorOpen: !editorOpen })}>Properties</button>
    </div>
  );
}

/** Full named brush list, grouped (toolbar → Brush library). */
export function BrushLibrary() {
  const tool = useApp((s) => s.tool);
  const brushId = useApp((s) => s.brushId);
  const eraserId = useApp((s) => s.eraserId);
  const brushes = useApp((s) => s.brushes);
  const { selectPreset, set, togglePanel } = useApp.getState();
  const groups = useGroups();
  const activeId = activePresetId({ tool, brushId, eraserId });
  return (
    <div className="library-panel panel">
      <div className="panelhead"><b>Brush library</b><IconBtn icon="close" label="Close" onClick={() => togglePanel('library')} /></div>
      <div className="presets">
        {groups.map(({ c, items }) => (
          <div key={c} className="group">
            <div className="grouphead">{c}</div>
            {items.map((p) => (
              <button key={p.id} className={p.id === activeId ? 'on' : ''}
                onClick={() => { selectPreset(p.id); set({ paletteSet: p.category }); }}
                onDoubleClick={() => { selectPreset(p.id); set({ editorOpen: true }); }}>
                <DabPreview s={brushes[p.id] ?? p.settings} />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Tiny stroke icon: a tapered S drawn with the preset's pressure behaviour. */
export function DabPreview({ s }: { s: BrushSettings }) {
  const id = useId().replace(/:/g, '');
  const dots = useMemo(() => {
    const out: { x: number; y: number; r: number; o: number }[] = [];
    const scattered = s.stamp === 'splat' || s.stamp === 'specks' || s.scatter >= 1;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const p = Math.sin(t * Math.PI);
      const size = s.pressureSize ? s.minSize + (1 - s.minSize) * p : 1;
      const r = Math.max(0.4, size * Math.min(4, 1 + Math.log2(s.size) * 0.5));
      out.push({
        x: 4 + t * 32 + (scattered ? (rnd() - 0.5) * 8 : 0),
        y: 10 + Math.sin(t * Math.PI * 2) * 4 + (scattered ? (rnd() - 0.5) * 10 : 0),
        r: scattered ? 0.3 + rnd() * rnd() * 2.4 : r,
        o: Math.min(1, s.opacity * (s.pressureOpacity ? 0.25 + 0.75 * p : 1) * (s.hardness < 0.3 && s.stamp === 'round' ? 0.35 : 1)),
      });
    }
    return out;
  }, [s]);
  const screen = s.screen && s.screen !== 'none';
  return (
    <svg className="dabpreview" viewBox="0 0 40 20">
      {screen && (
        <defs>
          <pattern id={`scr${id}`} width="2.2" height="2.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            {s.screen === 'dots' ? <circle cx="1.1" cy="1.1" r="0.6" fill="currentColor" /> : <rect width="2.2" height="0.8" fill="currentColor" />}
          </pattern>
          <mask id={`m${id}`}>{dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} fill="#fff" />)}</mask>
        </defs>
      )}
      {screen
        ? <rect width="40" height="20" fill={`url(#scr${id})`} mask={`url(#m${id})`} />
        : dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.o} />)}
    </svg>
  );
}

/**
 * Log-scale brush size slider with smooth, pen-friendly dragging.
 * - Grabbing the thumb never jumps it; clicking the track moves it there.
 * - The drag is relative and keeps a float position (no round-trip snapping).
 * - Hold Shift for fine control (1/5 speed); arrow keys nudge.
 */
export function SizeSlider({ size, onChange }: { size: number; onChange: (size: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; pos: number; fine: boolean } | null>(null);
  const [live, setLive] = useState<number | null>(null); // float position while dragging
  const pos = live ?? sizeToSlider(size) / 1000;

  const commit = (p: number) => {
    const c = Math.min(1, Math.max(0, p));
    setLive(drag.current ? c : null);
    onChange(sliderToSize(c * 1000));
    return c;
  };
  const width = () => Math.max(1, (ref.current?.clientWidth ?? 100) - THUMB);

  return (
    <div ref={ref} className="size-slider" role="slider" tabIndex={0}
      aria-valuemin={1} aria-valuemax={1000} aria-valuenow={Math.round(size)} aria-label="Brush size"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus();
        const r = e.currentTarget.getBoundingClientRect();
        const thumbX = r.left + THUMB / 2 + pos * width();
        let p = pos;
        if (Math.abs(e.clientX - thumbX) > THUMB) p = (e.clientX - r.left - THUMB / 2) / width();
        drag.current = { x: e.clientX, pos: Math.min(1, Math.max(0, p)), fine: e.shiftKey };
        commit(drag.current.pos);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (d.fine !== e.shiftKey) { // re-base so toggling Shift mid-drag doesn't jump
          d.pos = d.pos + ((e.clientX - d.x) / width()) * (d.fine ? 0.2 : 1);
          d.x = e.clientX;
          d.fine = e.shiftKey;
        }
        commit(d.pos + ((e.clientX - d.x) / width()) * (d.fine ? 0.2 : 1));
      }}
      onPointerUp={() => { drag.current = null; setLive(null); }}
      onPointerCancel={() => { drag.current = null; setLive(null); }}
      onKeyDown={(e) => {
        const k = e.shiftKey ? 0.002 : 0.01;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); commit(pos + k); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); commit(pos - k); }
      }}>
      <div className="size-track"><div className="size-fill" style={{ width: `${pos * 100}%` }} /></div>
      <div className="size-thumb" style={{ left: `calc(${pos} * (100% - ${THUMB}px))` }} />
    </div>
  );
}
const THUMB = 14;
