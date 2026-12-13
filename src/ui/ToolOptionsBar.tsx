import type { Engine } from '../engine/Engine';
import type { FillKind, SelectKind, ShapeKind, SymmetryMode } from '../engine/tools/options';
import type { SelectOp } from '../engine/tools/SelectionMask';
import type { IconName } from './icons';
import { useApp } from './store';
import { IconBtn } from './Toolbar';

const SELECT_KINDS: [SelectKind, IconName, string][] = [
  ['rect', 'rect', 'Rectangle'], ['ellipse', 'ellipse', 'Ellipse'], ['lasso', 'lasso', 'Lasso'],
  ['poly', 'poly', 'Polygon lasso (click points, Enter or click the first point to close)'], ['wand', 'wand', 'Magic wand'],
];
const OPS: [SelectOp, IconName, string][] = [
  ['replace', 'replace', 'New selection'], ['add', 'add', 'Add (Shift)'], ['subtract', 'subtract', 'Subtract (Alt)'],
  ['intersect', 'intersect', 'Intersect (Shift+Alt)'],
];
const FILL_KINDS: [FillKind, IconName, string][] = [
  ['flood', 'flood', 'Flood fill'], ['linear', 'linear', 'Linear gradient (drag)'], ['radial', 'radial', 'Radial gradient (drag)'],
];
const SHAPES: [ShapeKind, IconName, string][] = [
  ['line', 'line', 'Line'], ['rect', 'rect', 'Rectangle'], ['ellipse', 'ellipse', 'Ellipse'], ['polyline', 'polyline', 'Polyline (Enter to finish)'],
];
const SYMS: [SymmetryMode, IconName, string][] = [
  ['x', 'symX', 'Mirror left / right'], ['y', 'symY', 'Mirror top / bottom'], ['xy', 'symXY', 'Four-way'], ['radial', 'symRadial', 'Radial'],
];

/**
 * Contextual options under the top bar (like Sketchbook's tool-specific
 * toolbars): the active tool's settings, then active drawing aids.
 */
export function ToolOptionsBar({ engine }: { engine: Engine }) {
  const tool = useApp((s) => s.tool);
  const nSel = useApp((s) => s.selectedLayerIds.length);
  const o = useApp((s) => s.toolOptions);
  const sel = useApp((s) => s.selection.active);
  const setO = useApp.getState().setToolOptions;

  const rows: React.ReactNode[] = [];

  if (tool === 'select') {
    rows.push(
      <div className="optrow" key="select">
        <span className="optlabel">Select</span>
        {SELECT_KINDS.map(([k, icon, label]) => (
          <IconBtn key={k} icon={icon} label={label} on={o.selectKind === k} onClick={() => setO({ selectKind: k })} />
        ))}
        <span className="sep" />
        {OPS.map(([k, icon, label]) => (
          <IconBtn key={k} icon={icon} label={label} on={o.selectOp === k} onClick={() => setO({ selectOp: k })} />
        ))}
        {o.selectKind === 'wand' && (
          <>
            <span className="sep" />
            <Num label="Tolerance" value={o.wandTolerance} min={0} max={100} onChange={(v) => setO({ wandTolerance: v })} />
            <Check label="All layers" value={o.wandSampleAll} onChange={(v) => setO({ wandSampleAll: v })} />
          </>
        )}
        <span className="sep" />
        <IconBtn icon="selectAll" label="Select all (⌘A)" onClick={() => engine.selectAll()} />
        <IconBtn icon="deselect" label="Deselect (⌘D)" disabled={!sel} onClick={() => engine.deselect()} />
        <IconBtn icon="invert" label="Invert (⇧⌘I)" onClick={() => engine.invertSelection()} />
        <span className="sep" />
        <IconBtn icon="copy" label="Copy (⌘C)" onClick={() => void engine.copy()} />
        <IconBtn icon="cut" label="Cut (⌘X)" onClick={() => void engine.cut()} />
        <IconBtn icon="paste" label="Paste as layer (⌘V)" onClick={() => engine.paste()} />
        <IconBtn icon="clear" label="Clear selected (Delete)" onClick={() => engine.clear()} />
      </div>,
    );
  }

  if (tool === 'transform') {
    rows.push(
      <div className="optrow" key="transform">
        <span className="optlabel">Transform{nSel > 1 ? ` · ${nSel} layers` : ''}</span>
        <IconBtn icon="flipH" label="Flip horizontal" onClick={() => engine.transformAction('flipH')} />
        <IconBtn icon="flipV" label="Flip vertical" onClick={() => engine.transformAction('flipV')} />
        <IconBtn icon="rot90" label="Rotate 90°" onClick={() => engine.transformAction('rot90')} />
        <span className="sep" />
        <span className="hint">Drag inside to move · corners scale (Shift = free) · outside rotates · ⌘-drag a corner to distort</span>
        <span className="sep" />
        <button className="txt" onClick={() => engine.transformAction('cancel')}>Cancel</button>
        <button className="txt primary" onClick={() => engine.transformAction('commit')}>Done</button>
      </div>,
    );
  }

  if (tool === 'fill') {
    rows.push(
      <div className="optrow" key="fill">
        <span className="optlabel">Fill</span>
        {FILL_KINDS.map(([k, icon, label]) => (
          <IconBtn key={k} icon={icon} label={label} on={o.fillKind === k} onClick={() => setO({ fillKind: k })} />
        ))}
        {o.fillKind === 'flood' ? (
          <>
            <span className="sep" />
            <Num label="Tolerance" value={o.fillTolerance} min={0} max={100} onChange={(v) => setO({ fillTolerance: v })} />
            <Num label="Close gaps" value={o.fillGap} min={0} max={20} unit="px" onChange={(v) => setO({ fillGap: v })} />
            <Num label="Expand" value={o.fillExpand} min={0} max={8} unit="px" onChange={(v) => setO({ fillExpand: v })} />
            <Check label="All layers" value={o.fillSampleAll} onChange={(v) => setO({ fillSampleAll: v })} />
          </>
        ) : <span className="hint">Drag from the solid end to the transparent end</span>}
      </div>,
    );
  }

  if (tool === 'shape') {
    rows.push(
      <div className="optrow" key="shape">
        <span className="optlabel">Shape</span>
        {SHAPES.map(([k, icon, label]) => (
          <IconBtn key={k} icon={icon} label={label} on={o.shapeKind === k} onClick={() => setO({ shapeKind: k })} />
        ))}
        <span className="sep" />
        <Check label="Filled" value={o.shapeFill} onChange={(v) => setO({ shapeFill: v })} />
        <span className="hint">Outlines use the current brush. Shift = constrain</span>
      </div>,
    );
  }

  if (tool === 'text') {
    rows.push(
      <div className="optrow" key="text">
        <span className="optlabel">Text</span>
        <select value={o.textFont} onChange={(e) => setO({ textFont: e.target.value })} style={{ width: 150 }}>
          {['system-ui, sans-serif', 'Georgia, serif', 'ui-monospace, Menlo, monospace', '"Comic Sans MS", cursive', 'Impact, sans-serif']
            .map((f) => <option key={f} value={f}>{f.split(',')[0].replace(/"/g, '')}</option>)}
        </select>
        <Num label="Size" value={o.textSize} min={6} max={600} unit="px" onChange={(v) => setO({ textSize: v })} />
        <span className="hint">Click the canvas to type · Enter = new line · ⌘Enter / click outside = place</span>
      </div>,
    );
  }

  if (o.symmetry !== 'off') {
    rows.push(
      <div className="optrow" key="sym">
        <span className="optlabel">Symmetry</span>
        {SYMS.map(([k, icon, label]) => (
          <IconBtn key={k} icon={icon} label={label} on={o.symmetry === k} onClick={() => setO({ symmetry: k })} />
        ))}
        {o.symmetry === 'radial' && <Num label="Sectors" value={o.symmetrySectors} min={2} max={32} onChange={(v) => setO({ symmetrySectors: v })} />}
        <span className="hint">Drag the centre handle to move the axis</span>
        <IconBtn icon="close" label="Symmetry off" onClick={() => setO({ symmetry: 'off' })} />
      </div>,
    );
  }

  if (o.guide !== 'none') {
    const tips: Record<string, string> = {
      ruler: 'Strokes started near the ruler snap to it. Drag the ends to place it.',
      ellipse: 'Strokes near the ellipse follow it. Drag the handles to size and rotate.',
      curve: 'Strokes near the curve follow it. Drag inside to move, the handle to rotate / scale.',
      perspective: 'Strokes snap toward the vanishing points (or stay horizontal / vertical). Drag the points.',
    };
    rows.push(
      <div className="optrow" key="guide">
        <span className="optlabel">{o.guide === 'curve' ? 'French curve' : o.guide[0].toUpperCase() + o.guide.slice(1)}</span>
        {o.guide === 'perspective' && ([1, 2, 3] as const).map((n) => (
          <button key={n} className={`txt ${o.perspective === n ? 'on' : ''}`} onClick={() => setO({ perspective: n })}>{n}-point</button>
        ))}
        {o.guide === 'curve' && (
          <button className="txt" onClick={() => engine.nextFrenchCurve()}>Next curve</button>
        )}
        <span className="hint">{tips[o.guide]}</span>
        <IconBtn icon="close" label="Guide off" onClick={() => setO({ guide: 'none' })} />
      </div>,
    );
  }

  if (!rows.length) return null;
  return <div className="optionsbar">{rows}</div>;
}

function Num({ label, value, min, max, unit, onChange }: {
  label: string; value: number; min: number; max: number; unit?: string; onChange: (v: number) => void;
}) {
  return (
    <label className="optnum" title={label}>
      <span>{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="val">{value}{unit ?? ''}</span>
    </label>
  );
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="optcheck">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
