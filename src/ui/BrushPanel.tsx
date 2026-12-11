import { useMemo } from 'react';
import { BRUSH_PRESETS, CATEGORY_ORDER, ERASER_PRESETS } from '../engine/brush/presets';
import { isDirect, type BrushCategory, type BrushPreset, type BrushSettings } from '../engine/brush/types';
import { activePresetId, useApp } from './store';
import { IconBtn } from './Toolbar';

/** Log-scale slider helpers for brush size (1 … 1000 px). */
export const sizeToSlider = (size: number) => Math.round((Math.log(size) / Math.log(1000)) * 1000);
export const sliderToSize = (v: number) => Math.max(1, Math.round(Math.exp((v / 1000) * Math.log(1000)) * 10) / 10);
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
        <input type="range" min={0} max={1000} value={sizeToSlider(b.size)} onChange={(e) => updateBrush({ size: sliderToSize(Number(e.target.value)) })} />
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
  const dots = useMemo(() => {
    const out: { x: number; y: number; r: number; o: number }[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const p = Math.sin(t * Math.PI);
      const size = s.pressureSize ? s.minSize + (1 - s.minSize) * p : 1;
      out.push({
        x: 4 + t * 32,
        y: 10 + Math.sin(t * Math.PI * 2) * 4,
        r: Math.max(0.4, size * Math.min(4, 1 + Math.log2(s.size) * 0.5)),
        o: Math.min(1, s.opacity * (s.pressureOpacity ? 0.25 + 0.75 * p : 1) * (s.hardness < 0.3 && s.stamp === 'round' ? 0.35 : 1)),
      });
    }
    return out;
  }, [s]);
  return (
    <svg className="dabpreview" viewBox="0 0 40 20">
      {dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.o} />)}
    </svg>
  );
}
