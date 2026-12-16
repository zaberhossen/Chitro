import type { BrushPreset, ToolId } from '../engine/brush/types';
import { BRUSH_PRESETS, ERASER_PRESETS } from '../engine/brush/presets';
import { isDirect } from '../engine/brush/types';
import { DabPreview, fmtSize, SizeSlider } from './BrushPanel';
import { Icon, type IconName } from './icons';
import { useIsPhone } from './layout';
import { activePresetId, rgbToHex, useApp } from './store';
import { PopupFrame, Slider } from './Toolbar';

export const TOOLS: { id: ToolId; icon: IconName; label: string; key: string }[] = [
  { id: 'brush', icon: 'brush', label: 'Brush', key: 'B' },
  { id: 'eraser', icon: 'eraser', label: 'Eraser', key: 'E' },
  { id: 'eyedropper', icon: 'eyedropper', label: 'Eyedropper', key: 'I' },
  { id: 'fill', icon: 'fill', label: 'Fill', key: 'G' },
  { id: 'shape', icon: 'shape', label: 'Shapes', key: 'U' },
  { id: 'text', icon: 'text', label: 'Text', key: 'T' },
  { id: 'select', icon: 'select', label: 'Select', key: 'S' },
  { id: 'transform', icon: 'transform', label: 'Transform', key: 'V' },
];

/** Tap a drawing tool that's already active to open its brushes (like Concepts' tool wheel). */
function pickTool(id: ToolId) {
  const s = useApp.getState();
  if ((id === 'brush' || id === 'eraser') && s.tool === id) return s.togglePopup('brushes');
  s.set({ popup: null });
  s.setTool(id);
}

/** Tablet / desktop: a slim tool rail on the left edge. Phone: the bottom bar. */
export function ToolDock() {
  return useIsPhone() ? <PhoneBar /> : <ToolRail />;
}

function ToolRail() {
  const tool = useApp((s) => s.tool);
  return (
    <nav className="toolrail" aria-label="Tools">
      {TOOLS.map((t, i) => (
        <span key={t.id} className="rail-item">
          {(i === 3 || i === 6) && <span className="rail-sep" />}
          <button className={`ib rail-btn ${tool === t.id ? 'on' : ''}`} aria-pressed={tool === t.id}
            title={`${t.label} (${t.key})${t.id === 'brush' || t.id === 'eraser' ? ' · tap again for presets' : ''}`}
            data-popup={t.id === 'brush' || t.id === 'eraser' ? '' : undefined}
            onClick={() => pickTool(t.id)}>
            <Icon name={t.icon} size={21} />
          </button>
        </span>
      ))}
    </nav>
  );
}

function PhoneBar() {
  const tool = useApp((s) => s.tool);
  const popup = useApp((s) => s.popup);
  const color = useApp((s) => s.color);
  const brush = useApp((s) => s.brushes[activePresetId(s)]);
  const presetName = useApp((s) => presetLabel(activePresetId(s), s.customPresets));
  const { togglePopup } = useApp.getState();
  const cur = TOOLS.find((t) => t.id === tool) ?? TOOLS[0];
  const painting = tool === 'brush' || tool === 'eraser';
  return (
    <nav className="phonebar" aria-label="Tools">
      <button className={`pb-btn ${popup === 'tools' ? 'on' : ''}`} data-popup onClick={() => togglePopup('tools')} aria-label={`Tools: ${cur.label}`}>
        <Icon name={cur.icon} size={22} /><span>{cur.label}</span>
      </button>
      <button className={`pb-btn ${popup === 'brushes' ? 'on' : ''}`} data-popup onClick={() => togglePopup('brushes')} aria-label="Brushes">
        <DabPreview s={brush} /><span>{presetName}</span>
      </button>
      <button className={`pb-btn ${tool === 'eraser' ? 'on' : ''}`} aria-pressed={tool === 'eraser'} aria-label="Eraser"
        onClick={() => useApp.getState().setTool(tool === 'eraser' ? 'brush' : 'eraser')}>
        <Icon name="eraser" size={22} /><span>Eraser</span>
      </button>
      <button className={`pb-btn ${popup === 'adjust' ? 'on' : ''}`} data-popup onClick={() => togglePopup('adjust')} aria-label="Size and opacity"
        disabled={!painting && tool !== 'shape'}>
        <span className="pb-size"><i style={{ width: Math.max(3, Math.min(22, brush.size / 3)), height: Math.max(3, Math.min(22, brush.size / 3)), opacity: brush.opacity }} /></span>
        <span>{fmtSize(brush.size)}</span>
      </button>
      <button className={`pb-btn ${popup === 'color' ? 'on' : ''}`} data-popup onClick={() => togglePopup('color')} aria-label="Colour">
        <span className="pb-color" style={{ background: rgbToHex(color) }} /><span>Colour</span>
      </button>
    </nav>
  );
}

/** Phone: every tool, big and labelled. */
export function ToolsSheet() {
  const tool = useApp((s) => s.tool);
  return (
    <PopupFrame title="Tools" className="pp-tools">
      <div className="choice-grid four">
        {TOOLS.map((t) => (
          <button key={t.id} className={`choice ${tool === t.id ? 'on' : ''}`} aria-pressed={tool === t.id}
            onClick={() => { useApp.getState().setTool(t.id); useApp.getState().set({ popup: null }); }}>
            <Icon name={t.icon} /><span>{t.label}</span>
          </button>
        ))}
      </div>
    </PopupFrame>
  );
}

/** Phone: size / opacity / steady for the current brush. */
export function AdjustSheet() {
  const brush = useApp((s) => s.brushes[activePresetId(s)]);
  const stabilizer = useApp((s) => s.stabilizer);
  const { set } = useApp.getState();
  return (
    <PopupFrame title="Brush" className="pp-adjust">
      <BrushSliders />
      <Slider label="Steady stroke" value={stabilizer} min={0} max={100} text={stabilizer ? String(stabilizer) : 'Off'}
        onChange={(v) => set({ stabilizer: v })} />
      <div className="pp-preview"><DabPreview s={brush} /></div>
    </PopupFrame>
  );
}

/** Size (log scale) + opacity for the active preset. */
export function BrushSliders() {
  const brush = useApp((s) => s.brushes[activePresetId(s)]);
  const { updateBrush } = useApp.getState();
  return (
    <>
      <label className="slider" title="Size ([ / ])">
        <span className="row"><span>Size</span><span className="val">{fmtSize(brush.size)}</span></span>
        <SizeSlider size={brush.size} onChange={(size) => updateBrush({ size })} />
      </label>
      <Slider label={isDirect(brush.engine) ? 'Strength' : 'Opacity'} value={Math.round(brush.opacity * 100)} min={1} max={100}
        text={`${Math.round(brush.opacity * 100)}%`} onChange={(v) => updateBrush({ opacity: v / 100 })} />
    </>
  );
}

const NAMES = new Map([...BRUSH_PRESETS, ...ERASER_PRESETS].map((p) => [p.id, p.name]));
function presetLabel(id: string, custom: BrushPreset[]) {
  return NAMES.get(id) ?? custom.find((c) => c.id === id)?.name ?? 'Brush';
}
