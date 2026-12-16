import { useMemo, useRef } from 'react';
import { BRUSH_PRESETS, ERASER_PRESETS } from '../engine/brush/presets';
import { STAMP_LABELS, type StampId } from '../engine/brush/stamps';
import { isDirect, screenCell, type BrushEngine, type BrushSettings } from '../engine/brush/types';
import { PressureCurve } from '../engine/input/pressure';
import { DabPreview, fmtSize, SizeSlider } from './BrushPanel';
import { Icon } from './icons';
import { activePresetId, useApp } from './store';

const ENGINE_LABELS: Record<BrushEngine, string> = {
  normal: 'Paint', smudge: 'Smudge', blur: 'Blur', sharpen: 'Sharpen', wet: 'Wet paint (mixes)', dodge: 'Dodge (lighten)', burn: 'Burn (darken)',
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Every brush setting, grouped like Sketchbook's brush properties. */
export function BrushEditor() {
  // Select only what the editor shows (the HUD updates the store 4× a second).
  const tool = useApp((st) => st.tool);
  const brushId = useApp((st) => st.brushId);
  const eraserId = useApp((st) => st.eraserId);
  const brushes = useApp((st) => st.brushes);
  const customPresets = useApp((st) => st.customPresets);
  const s = { ...useApp.getState(), tool, brushId, eraserId, brushes, customPresets };
  const id = activePresetId(s);
  const b = s.brushes[id];
  const preset = [...BRUSH_PRESETS, ...ERASER_PRESETS, ...s.customPresets].find((p) => p.id === id);
  const upd = (patch: Partial<BrushSettings>) => s.updateBrush(patch);
  const fileRef = useRef<HTMLInputElement>(null);
  const direct = isDirect(b.engine);
  const isEraser = s.tool === 'eraser';

  const exportSet = () => {
    const data = {
      format: 'graphite-brushes', version: 1,
      brushes: s.customPresets.map((p) => ({ name: p.name, settings: s.brushes[p.id] })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my-brushes.chitro-brushes.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const importSet = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      if (data?.format !== 'graphite-brushes' || !Array.isArray(data.brushes)) throw new Error('Not a brush set file');
      const n = s.importBrushes(data.brushes);
      s.set({ notice: `Imported ${n} brush${n === 1 ? '' : 'es'}` });
    } catch (err) {
      s.set({ notice: `Import failed: ${(err as Error).message}` });
    }
    setTimeout(() => useApp.getState().set({ notice: null }), 2500);
  };

  return (
    <div className="brusheditor panel">
      <div className="edhead">
        <DabPreview s={b} />
        <b>{preset?.name ?? 'Brush'}</b>
        <button className="x" onClick={() => s.set({ editorOpen: false })} aria-label="Close" title="Close"><Icon name="close" size={16} /></button>
      </div>

      <Section title="Type">
        {!isEraser && (
          <Select label="Engine" value={b.engine} options={ENGINE_LABELS} onChange={(v) => upd({ engine: v as BrushEngine })} />
        )}
        <Select label="Shape" value={b.stamp} options={STAMP_LABELS} onChange={(v) => upd({ stamp: v as StampId })} />
      </Section>

      <Section title="Shape">
        <label className="slider">
          <span className="row"><span>Size</span><span className="val">{fmtSize(b.size)}</span></span>
          <SizeSlider size={b.size} onChange={(size) => upd({ size })} />
        </label>
        {b.stamp === 'round' && <Slider label="Hardness" value={b.hardness * 100} onChange={(v) => upd({ hardness: v / 100 })} display={pct(b.hardness)} />}
        <Slider label="Roundness" value={b.roundness * 100} min={5} onChange={(v) => upd({ roundness: v / 100 })} display={pct(b.roundness)} />
        <Slider label="Angle" value={b.angle} min={-90} max={90} onChange={(v) => upd({ angle: v })} display={`${b.angle}°`} />
        <Check label="Follow stroke direction" value={b.followDirection} onChange={(v) => upd({ followDirection: v })} />
        <Slider label="Spacing" value={b.spacing * 100} min={1} max={150} onChange={(v) => upd({ spacing: v / 100 })} display={pct(b.spacing)} />
      </Section>

      <Section title={direct ? 'Strength' : 'Opacity'}>
        <Slider label={direct ? 'Strength' : 'Opacity'} value={b.opacity * 100} onChange={(v) => upd({ opacity: v / 100 })} display={pct(b.opacity)} />
        <Slider label="Flow" value={b.flow * 100} min={1} onChange={(v) => upd({ flow: v / 100 })} display={pct(b.flow)} />
        {!direct && <Check label="Build up inside a stroke" value={b.buildup === 'over'} onChange={(v) => upd({ buildup: v ? 'over' : 'max' })} />}
        {b.engine === 'wet' && <Slider label="Wetness (mixing)" value={b.wetness * 100} onChange={(v) => upd({ wetness: v / 100 })} display={pct(b.wetness)} />}
      </Section>

      <Section title="Pressure">
        <Check label="Pressure → size" value={b.pressureSize} onChange={(v) => upd({ pressureSize: v })} />
        {b.pressureSize && <Slider label="Min size" value={b.minSize * 100} onChange={(v) => upd({ minSize: v / 100 })} display={pct(b.minSize)} />}
        <Check label="Pressure → opacity" value={b.pressureOpacity} onChange={(v) => upd({ pressureOpacity: v })} />
        {b.pressureOpacity && <Slider label="Min opacity" value={b.minOpacity * 100} onChange={(v) => upd({ minOpacity: v / 100 })} display={pct(b.minOpacity)} />}
      </Section>

      <Section title="Tilt & speed">
        <Slider label="Tilt → size" value={b.tiltSize * 100} max={300} onChange={(v) => upd({ tiltSize: v / 100 })} display={`+${Math.round(b.tiltSize * 100)}%`} />
        <Slider label="Tilt → lighter" value={b.tiltOpacity * 100} onChange={(v) => upd({ tiltOpacity: v / 100 })} display={pct(b.tiltOpacity)} />
        <Check label="Tilt direction → angle" value={b.tiltAngle} onChange={(v) => upd({ tiltAngle: v })} />
        <Slider label="Speed → size" value={b.speedSize * 100} min={-100} max={100} onChange={(v) => upd({ speedSize: v / 100 })}
          display={b.speedSize === 0 ? 'off' : b.speedSize < 0 ? `thinner ${pct(-b.speedSize)}` : `thicker ${pct(b.speedSize)}`} />
      </Section>

      <Section title="Jitter">
        <Slider label="Size" value={b.sizeJitter * 100} onChange={(v) => upd({ sizeJitter: v / 100 })} display={pct(b.sizeJitter)} />
        <Slider label="Opacity" value={b.opacityJitter * 100} onChange={(v) => upd({ opacityJitter: v / 100 })} display={pct(b.opacityJitter)} />
        <Slider label="Angle" value={b.angleJitter * 100} onChange={(v) => upd({ angleJitter: v / 100 })} display={pct(b.angleJitter)} />
        <Slider label="Scatter" value={b.scatter * 100} max={300} onChange={(v) => upd({ scatter: v / 100 })} display={pct(b.scatter)} />
        {!isEraser && !direct && (
          <>
            <Slider label="Hue / stroke" value={b.hueJitter * 100} max={50} onChange={(v) => upd({ hueJitter: v / 100 })} display={pct(b.hueJitter)} />
            <Slider label="Saturation / stroke" value={b.satJitter * 100} max={50} onChange={(v) => upd({ satJitter: v / 100 })} display={pct(b.satJitter)} />
            <Slider label="Brightness / stroke" value={b.valJitter * 100} max={50} onChange={(v) => upd({ valJitter: v / 100 })} display={pct(b.valJitter)} />
          </>
        )}
      </Section>

      {!direct && (
        <Section title="Ink texture">
          <Slider label="Ragged edge" value={(b.edgeNoise ?? 0) * 100} onChange={(v) => upd({ edgeNoise: v / 100 })} display={pct(b.edgeNoise ?? 0)} />
          <Slider label="Worn speckle" value={(b.speckle ?? 0) * 100} onChange={(v) => upd({ speckle: v / 100 })} display={pct(b.speckle ?? 0)} />
          <Select label="Print screen" value={b.screen ?? 'none'} options={{ none: 'None', dots: 'Halftone dots', lines: 'Line screen' }}
            onChange={(v) => upd({ screen: v as BrushSettings['screen'] })} />
          {b.screen && b.screen !== 'none' && (
            <>
              <Slider label="Screen size" value={b.screenSize ?? 6} min={2} max={24}
                onChange={(v) => upd({ screenSize: v })} display={`${screenCell(b).toFixed(1)} px`} />
              <Check label="Scale screen with brush size" value={b.screenScale !== false} onChange={(v) => upd({ screenScale: v })} />
            </>
          )}
          <p className="hint">Screens turn pressure into dot size; use build-up “max” for an even print.</p>
        </Section>
      )}

      <Section title="Paper grain">
        <Slider label="Strength" value={b.grain * 100} onChange={(v) => upd({ grain: v / 100 })} display={pct(b.grain)} />
        <Slider label="Scale" value={Math.round(Math.log2(b.grainScale) * 50)} min={-100} max={100}
          onChange={(v) => upd({ grainScale: 2 ** (v / 50) })} display={`${b.grainScale.toFixed(2)}×`} />
      </Section>

      <Section title="Pen (all brushes)">
        <PenCurve />
      </Section>

      <div className="edfoot">
        <button className="wide" onClick={() => s.resetBrush()} title="Back to this preset's defaults">Reset</button>
        {!isEraser && (
          <button className="wide" onClick={() => {
            const name = prompt('Name for the new brush', `${preset?.name ?? 'Brush'} copy`);
            if (name?.trim()) s.saveAsNewBrush(name.trim());
          }}>Save as new</button>
        )}
        {preset?.custom && (
          <button className="wide" onClick={() => { if (confirm(`Delete "${preset.name}"?`)) s.deleteCustomBrush(preset.id); }}>Delete</button>
        )}
      </div>
      <div className="edfoot">
        <button className="wide" disabled={!s.customPresets.length} onClick={exportSet} title="Save your custom brushes to a file">Export set</button>
        <button className="wide" onClick={() => fileRef.current?.click()} title="Load brushes from a file">Import…</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void importSet(f); e.target.value = ''; }} />
      </div>
    </div>
  );
}

function PenCurve() {
  const firmness = useApp((s) => s.firmness);
  const set = useApp((s) => s.set);
  const d = useMemo(() => {
    const c = new PressureCurve(firmness);
    const pts: string[] = [];
    for (let i = 0; i <= 32; i++) {
      const x = i / 32;
      pts.push(`${(x * 100).toFixed(1)},${(100 - c.map(x) * 100).toFixed(1)}`);
    }
    return `M${pts.join(' L')}`;
  }, [firmness]);
  return (
    <div className="pressure">
      <div className="row"><span>Pressure response</span><span className="val">{firmness < 0.95 ? 'soft' : firmness > 1.05 ? 'firm' : 'linear'}</span></div>
      <svg className="curve" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d="M0,100 L100,0" className="diag" />
        <path d={d} />
      </svg>
      <input type="range" min={-100} max={100} value={Math.round(Math.log2(firmness) * 50)}
        onChange={(e) => set({ firmness: 2 ** (Number(e.target.value) / 50) })} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="edsection" open>
      <summary>{title}</summary>
      <div className="edbody">{children}</div>
    </details>
  );
}

function Slider(props: { label: string; value: number; min?: number; max?: number; display: string; onChange: (v: number) => void }) {
  const { label, value, min = 0, max = 100, display, onChange } = props;
  return (
    <label className="slider">
      <span className="row"><span>{label}</span><span className="val">{display}</span></span>
      <input type="range" min={min} max={max} value={Math.round(value)} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <label className="slider">
      <span className="row"><span>{label}</span></span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  );
}
