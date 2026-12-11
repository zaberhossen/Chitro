import { useEffect, useRef, useState } from 'react';
import type { ToolId } from '../engine/brush/types';
import type { Engine } from '../engine/Engine';
import type { GuideKind } from '../engine/tools/options';
import type { PatternKind } from '../engine/render/Renderer';
import { cropToSelection } from './Dialogs';
import { downloadPNG, OPEN_ACCEPT, readDocFile } from './export';
import { Icon, type IconName } from './icons';
import { useApp } from './store';
import { useResolvedTheme } from './theme';

const SAVE_LABEL = { saved: 'Saved', pending: 'Edited', saving: 'Saving…', error: 'Save failed' } as const;

const TOOLS: { id: ToolId; icon: IconName; label: string }[] = [
  { id: 'select', icon: 'select', label: 'Selection (S)' },
  { id: 'transform', icon: 'transform', label: 'Transform (V)' },
  { id: 'fill', icon: 'fill', label: 'Fill & gradient (G)' },
  { id: 'shape', icon: 'shape', label: 'Shapes (U)' },
  { id: 'text', icon: 'text', label: 'Text (T)' },
];

const GUIDES: { id: GuideKind; icon: IconName; label: string }[] = [
  { id: 'ruler', icon: 'ruler', label: 'Ruler' },
  { id: 'ellipse', icon: 'guideEllipse', label: 'Ellipse guide' },
  { id: 'curve', icon: 'curve', label: 'French curve' },
  { id: 'perspective', icon: 'perspective', label: 'Perspective guide' },
];

/** Top bar, Sketchbook-style: document, history, tools, drawing aids, view, panels. */
export function Toolbar({ engine, onImport }: { engine: Engine; onImport: () => void }) {
  const tool = useApp((s) => s.tool);
  const canUndo = useApp((s) => s.canUndo);
  const canRedo = useApp((s) => s.canRedo);
  const predictive = useApp((s) => s.predictive);
  const view = useApp((s) => s.view);
  const docName = useApp((s) => s.docName);
  const saveStatus = useApp((s) => s.saveStatus);
  const recording = useApp((s) => (s.recorderTick, s.recorder?.on ?? false));
  const opts = useApp((s) => s.toolOptions);
  const panels = useApp((s) => s.panels);
  const { set, setTool, setToolOptions, togglePanel } = useApp.getState();

  const deg = Math.round((view.rotation * 180) / Math.PI);

  return (
    <div className="topbar">
      <div className="island left">
        <div className="tb-group">
          <MainMenu engine={engine} onImport={onImport} />
          <input className="docname" value={docName} spellCheck={false} title="Document name"
            onChange={(e) => set({ docName: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} />
          <span className={`savestatus ${saveStatus}`} title="Autosaved to this browser (⌘S saves now)">{SAVE_LABEL[saveStatus]}</span>
          {recording && <button className="rec-btn" title="Recording time-lapse" onClick={() => set({ dialog: 'timelapse' })}><span className="rec-dot" /></button>}
        </div>
        <div className="tb-group">
          <IconBtn icon="undo" label="Undo (⌘Z)" disabled={!canUndo} onClick={() => engine.undo()} />
          <IconBtn icon="redo" label="Redo (⇧⌘Z)" disabled={!canRedo} onClick={() => engine.redo()} />
        </div>
      </div>

      <div className="island center">
        <div className="tb-group">
          {TOOLS.map((t) => (
            <IconBtn key={t.id} icon={t.icon} label={t.label} on={tool === t.id}
              onClick={() => setTool(tool === t.id ? 'brush' : t.id)} />
          ))}
        </div>
        <div className="tb-group">
          {GUIDES.map((g) => (
            <IconBtn key={g.id} icon={g.icon} label={g.label} on={opts.guide === g.id}
              onClick={() => setToolOptions({ guide: opts.guide === g.id ? 'none' : g.id })} />
          ))}
          <IconBtn icon={opts.symmetry === 'y' ? 'symY' : opts.symmetry === 'xy' ? 'symXY' : opts.symmetry === 'radial' ? 'symRadial' : 'symX'}
            label="Symmetry" on={opts.symmetry !== 'off'}
            onClick={() => setToolOptions({ symmetry: opts.symmetry === 'off' ? 'x' : 'off' })} />
          <SteadyButton />
          <IconBtn icon="predictive" label="Predictive Stroke (P): rough lines, circles and ellipses snap clean" on={predictive}
            onClick={() => set({ predictive: !predictive })} />
        </div>
      </div>

      <div className="tb-spacer" />

      <div className="island right">
        <div className="tb-group">
          <IconBtn icon="zoomOut" label="Zoom out (-)" onClick={() => engine.zoomBy(0.8)} />
          <button className="tb-text" onClick={() => engine.actualPixels()} title="100% (1)">{Math.round(view.zoom * 100)}%</button>
          <IconBtn icon="zoomIn" label="Zoom in (+)" onClick={() => engine.zoomBy(1.25)} />
          <IconBtn icon="fit" label="Fit to screen (F)" onClick={() => engine.fit()} />
          {deg !== 0 && <button className="tb-text on" onClick={() => engine.resetRotation()}
            title="Reset rotation (R). Rotate: Shift+Space drag">{deg}°</button>}
          <IconBtn icon="mirror" label="Mirror view (M)" on={view.flipped} onClick={() => engine.flip()} />
        </div>
        <div className="tb-group">
          <PaperButton />
          <ThemeButton />
        </div>
        <div className="tb-group">
          <IconBtn icon="palette" label="Brush palette" on={panels.brushes} onClick={() => togglePanel('brushes')} />
          <IconBtn icon="brushLib" label="Brush library" on={panels.library} onClick={() => togglePanel('library')} />
          <IconBtn icon="color" label="Colour editor" on={panels.color} onClick={() => togglePanel('color')} />
          <IconBtn icon="layers" label="Layers" on={panels.layers} onClick={() => togglePanel('layers')} />
        </div>
      </div>
    </div>
  );
}

const PATTERNS: { id: PatternKind; label: string }[] = [
  { id: 'none', label: 'Plain' },
  { id: 'dots', label: 'Dots' },
  { id: 'grid', label: 'Grid' },
  { id: 'lines', label: 'Lines' },
];

/** Background pattern + infinite canvas. */
export function PaperOptions() {
  const pattern = useApp((s) => s.pattern);
  const infinite = useApp((s) => s.infinite);
  const set = useApp((s) => s.set);
  return (
    <div className="paperopts">
      <div className="menu-label">Background</div>
      <div className="seg" role="radiogroup" aria-label="Background pattern">
        {PATTERNS.map((p) => (
          <button key={p.id} role="radio" aria-checked={pattern.kind === p.id} className={pattern.kind === p.id ? 'on' : ''}
            onClick={() => set({ pattern: { ...pattern, kind: p.id } })}>{p.label}</button>
        ))}
      </div>
      {pattern.kind !== 'none' && (
        <label className="slider pad">
          <span className="row"><span>Spacing</span><span className="val">{pattern.spacing} px</span></span>
          <input type="range" min={8} max={128} step={4} value={pattern.spacing}
            onChange={(e) => set({ pattern: { ...pattern, spacing: Number(e.target.value) } })} />
        </label>
      )}
      <label className="toggle-row pad">
        <input type="checkbox" checked={infinite} onChange={(e) => set({ infinite: e.target.checked })} />
        <span>Infinite canvas</span>
      </label>
      <p className="hint pad">Patterns are drawing guides: they show on screen but aren't exported. An infinite canvas grows as you pan or draw past its edge.</p>
    </div>
  );
}

function PaperButton() {
  const kind = useApp((s) => s.pattern.kind);
  const infinite = useApp((s) => s.infinite);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <div className="pop-anchor" ref={ref}>
      <IconBtn icon={infinite ? 'infinite' : kind === 'grid' || kind === 'lines' ? 'grid' : 'dots'} label="Background & infinite canvas"
        on={open || kind !== 'none' || infinite} onClick={() => setOpen(!open)} />
      {open && <div className="popover right menu"><PaperOptions /></div>}
    </div>
  );
}

function ThemeButton() {
  const theme = useApp((s) => s.theme);
  const resolved = useResolvedTheme();
  return (
    <IconBtn icon={resolved === 'light' ? 'moon' : 'sun'} label={`Switch to ${resolved === 'light' ? 'dark' : 'light'} mode (current: ${theme})`}
      onClick={() => useApp.getState().set({ theme: resolved === 'light' ? 'dark' : 'light' })} />
  );
}

export function IconBtn({ icon, label, on, disabled, onClick, size }: {
  icon: IconName; label: string; on?: boolean; disabled?: boolean; onClick: () => void; size?: number;
}) {
  return (
    <button className={`ib ${on ? 'on' : ''}`} title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={size} />
    </button>
  );
}

/** Close a popover on outside click / Escape. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [open, close]);
  return ref;
}

function SteadyButton() {
  const stabilizer = useApp((s) => s.stabilizer);
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <div className="pop-anchor" ref={ref}>
      <IconBtn icon="steady" label="Steady Stroke" on={stabilizer > 0 || open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="popover">
          <label className="slider">
            <span className="row"><span>Steady Stroke</span><span className="val">{stabilizer}</span></span>
            <input type="range" min={0} max={100} value={stabilizer} autoFocus
              onChange={(e) => useApp.getState().set({ stabilizer: Number(e.target.value) })} />
          </label>
          <p className="hint">Pulls the line on a string to remove wobble. 0 = off.</p>
        </div>
      )}
    </div>
  );
}

function MainMenu({ engine, onImport }: { engine: Engine; onImport: () => void }) {
  const open = useApp((s) => s.menuOpen);
  const sel = useApp((s) => s.selection.active);
  const set = useApp((s) => s.set);
  const close = () => set({ menuOpen: false });
  const ref = useDismiss(open, close);
  const item = (label: string, keys: string, fn: () => void, disabled = false) => (
    <button className="menuitem" disabled={disabled} onClick={() => { close(); fn(); }}>
      <span>{label}</span><kbd>{keys}</kbd>
    </button>
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const openFile = async (f: File | undefined) => {
    if (!f) return;
    set({ notice: `Opening ${f.name}…` });
    try {
      const { snap, name } = await readDocFile(f);
      useApp.getState().openSnapshot?.(snap, name);
      set({ notice: null });
    } catch (err) {
      set({ notice: `Couldn't open ${f.name}: ${(err as Error).message}` });
    }
  };
  return (
    <div className="pop-anchor" ref={ref}>
      <input ref={fileRef} type="file" accept={OPEN_ACCEPT} hidden
        onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; }} />
      <IconBtn icon="menu" label="Menu" on={open} onClick={() => set({ menuOpen: !open })} />
      {open && (
        <div className="popover menu">
          {item('New / open sketch…', '⌘O', () => set({ docsOpen: true }))}
          {item('Open file (PSD, project, image)…', '', () => fileRef.current?.click())}
          {item('Import image as layer…', '⇧⌘O', onImport)}
          {item('Export…', '⇧⌘E', () => set({ dialog: 'export' }))}
          {item('Quick export PNG', '⌘E', () => void downloadPNG(engine))}
          {item('Time-lapse…', '', () => set({ dialog: 'timelapse' }))}
          <hr />
          {item('Crop to selection', '', () => void cropToSelection(engine), !sel)}
          {item('Canvas size…', '', () => set({ dialog: 'canvasSize' }))}
          {item('Image size…', '', () => set({ dialog: 'imageSize' }))}
          <hr />
          {item('Copy', '⌘C', () => void engine.copy())}
          {item('Cut', '⌘X', () => void engine.cut())}
          {item('Paste as layer', '⌘V', () => engine.paste(), !engine.hasClipboard)}
          <hr />
          {item('Select all', '⌘A', () => engine.selectAll())}
          {item('Deselect', '⌘D', () => engine.deselect(), !sel)}
          {item('Invert selection', '⇧⌘I', () => engine.invertSelection())}
          <hr />
          {item('Merge down', '', () => engine.mergeDown())}
          {item('Merge visible', '', () => engine.mergeVisible())}
          {item('Flatten image', '', () => engine.flattenImage())}
          <hr />
          <div className="menu-label">Theme</div>
          <ThemeSeg />
          <hr />
          {item('Keyboard shortcuts…', '', () => set({ dialog: 'shortcuts' }))}
          {item(document.fullscreenElement ? 'Exit full screen' : 'Full screen', '⌃⌘F', () => toggleFullscreen())}
          {item(`${useApp.getState().hudOpen ? '✓ ' : ''}Performance HUD`, '', () => set({ hudOpen: !useApp.getState().hudOpen }))}
          {item('Pen diagnostics', '', () => window.open('./pen-test.html', '_blank'))}
        </div>
      )}
    </div>
  );
}

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => {});
}

function ThemeSeg() {
  const theme = useApp((s) => s.theme);
  return (
    <div className="seg" role="radiogroup" aria-label="Theme">
      {(['system', 'light', 'dark'] as const).map((t) => (
        <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? 'on' : ''}
          onClick={() => useApp.getState().set({ theme: t })}>{t[0].toUpperCase() + t.slice(1)}</button>
      ))}
    </div>
  );
}
