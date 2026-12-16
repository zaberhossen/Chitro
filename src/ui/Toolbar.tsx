import { useEffect, useRef, type ReactNode } from 'react';
import type { Engine } from '../engine/Engine';
import type { GuideKind, SymmetryMode } from '../engine/tools/options';
import type { PatternKind } from '../engine/render/Renderer';
import { cropToSelection } from './Dialogs';
import { downloadPNG, OPEN_ACCEPT, readDocFile } from './export';
import { Icon, type IconName } from './icons';
import { useIsPhone } from './layout';
import { useApp, type FingerMode, type Popup } from './store';

const SAVE_LABEL = { saved: 'Saved', pending: 'Edited', saving: 'Saving…', error: 'Save failed' } as const;

/**
 * Status bar (Concepts-style): one quiet strip across the top.
 * Left: gallery + document. Right: history, precision, layers, menu.
 */
export function StatusBar({ engine }: { engine: Engine }) {
  const phone = useIsPhone();
  const canUndo = useApp((s) => s.canUndo);
  const canRedo = useApp((s) => s.canRedo);
  const view = useApp((s) => s.view);
  const docName = useApp((s) => s.docName);
  const saveStatus = useApp((s) => s.saveStatus);
  const recording = useApp((s) => (s.recorderTick, s.recorder?.on ?? false));
  const popup = useApp((s) => s.popup);
  const layersOpen = useApp((s) => s.panels.layers);
  const aids = useApp((s) => s.toolOptions.guide !== 'none' || s.toolOptions.symmetry !== 'off' || s.stabilizer > 0 || s.predictive);
  const { set, togglePopup, togglePanel } = useApp.getState();
  const deg = Math.round((view.rotation * 180) / Math.PI);

  return (
    <header className="statusbar">
      <div className="sb-group">
        <IconBtn icon="gallery" label="Gallery: new or open a sketch (⌘O)" onClick={() => set({ docsOpen: true, popup: null })} />
        <div className="sb-doc">
          <input className="docname" value={docName} spellCheck={false} aria-label="Document name"
            onChange={(e) => set({ docName: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} />
          <span className={`savestatus ${saveStatus}`} title={`${SAVE_LABEL[saveStatus]}: autosaved to this browser (⌘S saves now)`}>
            {!phone && SAVE_LABEL[saveStatus]}
          </span>
          {recording && <button className="rec-btn" title="Recording time-lapse" onClick={() => set({ dialog: 'timelapse' })}><span className="rec-dot" /></button>}
        </div>
      </div>

      {!phone && (
        <div className="sb-view">
          <button className="sb-pill" title="Fit to screen (F) · double-click for 100%" onClick={() => engine.fit()} onDoubleClick={() => engine.actualPixels()}>
            {Math.round(view.zoom * 100)}%
          </button>
          {deg !== 0 && <button className="sb-pill" title="Reset rotation (R)" onClick={() => engine.resetRotation()}>{deg}°</button>}
          {view.flipped && <button className="sb-pill" title="Mirrored view: tap to unmirror (M)" onClick={() => engine.flip()}>Mirrored</button>}
        </div>
      )}

      <div className="sb-group right">
        <IconBtn icon="undo" label="Undo (⌘Z · two-finger tap)" disabled={!canUndo} onClick={() => engine.undo()} />
        <IconBtn icon="redo" label="Redo (⇧⌘Z · three-finger tap)" disabled={!canRedo} onClick={() => engine.redo()} />
        <span className="sb-sep" />
        <IconBtn icon="precision" label="Precision: guides, symmetry, steady stroke" on={popup === 'precision' || aids} popup
          onClick={() => togglePopup('precision')} />
        <IconBtn icon="layers" label="Layers" on={phone ? popup === 'layers' : layersOpen} popup={phone}
          onClick={() => (phone ? togglePopup('layers') : togglePanel('layers'))} />
        {!phone && <IconBtn icon="export" label="Export (⇧⌘E)" onClick={() => set({ dialog: 'export', popup: null })} />}
        <IconBtn icon="more" label="Menu" on={popup === 'menu'} popup onClick={() => togglePopup('menu')} />
      </div>
    </header>
  );
}

/**
 * Pop-up frame: a floating card on tablets / desktops, a bottom sheet on phones.
 * Taps outside close it (see usePopupDismiss).
 */
export function PopupFrame({ title, className = '', actions, children }: {
  title?: string; className?: string; actions?: ReactNode; children: ReactNode;
}) {
  const phone = useIsPhone();
  const close = () => useApp.getState().set({ popup: null });
  const head = title && (
    <div className="pp-head">
      <b>{title}</b>
      {actions}
      <button className="x" onClick={close} aria-label="Close"><Icon name="close" size={16} /></button>
    </div>
  );
  if (phone) {
    return (
      <>
        <div className="sheet-backdrop" onPointerDown={close} />
        <div className={`sheet popup-root ${className}`} role="dialog" aria-label={title}>
          <div className="sheet-grip" onPointerDown={close} />
          {head}
          <div className="sheet-body">{children}</div>
        </div>
      </>
    );
  }
  return <div className={`popcard popup-root ${className}`} role="dialog" aria-label={title}>{head}{children}</div>;
}

/** Close the open pop-up on a tap outside it (or on the canvas), and on Escape. */
export function usePopupDismiss() {
  const popup = useApp((s) => s.popup);
  useEffect(() => {
    if (!popup) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (t.closest?.('.popup-root, [data-popup]')) return;
      // A tap on the canvas that closes a pop-up shouldn't also leave a mark.
      if (t.tagName === 'CANVAS') { e.stopPropagation(); e.preventDefault(); }
      useApp.getState().set({ popup: null });
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') useApp.getState().set({ popup: null }); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [popup]);
}

// ── Precision: drawing aids in one place ───────────────────

const GUIDES: { id: GuideKind; icon: IconName; label: string }[] = [
  { id: 'ruler', icon: 'ruler', label: 'Ruler' },
  { id: 'ellipse', icon: 'guideEllipse', label: 'Ellipse' },
  { id: 'curve', icon: 'curve', label: 'French curve' },
  { id: 'perspective', icon: 'perspective', label: 'Perspective' },
];
const SYMS: { id: SymmetryMode; icon: IconName; label: string }[] = [
  { id: 'off', icon: 'close', label: 'Off' },
  { id: 'x', icon: 'symX', label: 'Mirror' },
  { id: 'y', icon: 'symY', label: 'Vertical' },
  { id: 'xy', icon: 'symXY', label: 'Four-way' },
  { id: 'radial', icon: 'symRadial', label: 'Radial' },
];

export function PrecisionPanel() {
  const opts = useApp((s) => s.toolOptions);
  const stabilizer = useApp((s) => s.stabilizer);
  const predictive = useApp((s) => s.predictive);
  const { set, setToolOptions } = useApp.getState();
  return (
    <PopupFrame title="Precision" className="pp-precision">
      <div className="pp-label">Guides</div>
      <div className="choice-grid">
        {GUIDES.map((g) => (
          <button key={g.id} className={`choice ${opts.guide === g.id ? 'on' : ''}`} aria-pressed={opts.guide === g.id}
            onClick={() => setToolOptions({ guide: opts.guide === g.id ? 'none' : g.id })}>
            <Icon name={g.icon} /><span>{g.label}</span>
          </button>
        ))}
      </div>
      <div className="pp-label">Symmetry</div>
      <div className="seg wide" role="radiogroup" aria-label="Symmetry">
        {SYMS.map((m) => (
          <button key={m.id} role="radio" aria-checked={opts.symmetry === m.id} title={m.label}
            className={opts.symmetry === m.id ? 'on' : ''} onClick={() => setToolOptions({ symmetry: m.id })}>
            {m.id === 'off' ? 'Off' : <Icon name={m.icon} size={18} />}
          </button>
        ))}
      </div>
      <div className="pp-label">Stroke</div>
      <Slider label="Steady stroke" value={stabilizer} min={0} max={100} text={stabilizer ? String(stabilizer) : 'Off'}
        onChange={(v) => set({ stabilizer: v })} />
      <Toggle label="Predictive stroke" hint="Rough lines and circles snap clean (P)" value={predictive} onChange={(v) => set({ predictive: v })} />
      <PaperOptions />
    </PopupFrame>
  );
}

// ── Background pattern + infinite canvas ───────────────────

const PATTERNS: { id: PatternKind; label: string }[] = [
  { id: 'none', label: 'Plain' },
  { id: 'dots', label: 'Dots' },
  { id: 'grid', label: 'Grid' },
  { id: 'lines', label: 'Lines' },
];

export function PaperOptions() {
  const pattern = useApp((s) => s.pattern);
  const infinite = useApp((s) => s.infinite);
  const set = useApp((s) => s.set);
  return (
    <div className="paperopts">
      <div className="pp-label">Background</div>
      <div className="seg wide" role="radiogroup" aria-label="Background pattern">
        {PATTERNS.map((p) => (
          <button key={p.id} role="radio" aria-checked={pattern.kind === p.id} className={pattern.kind === p.id ? 'on' : ''}
            onClick={() => set({ pattern: { ...pattern, kind: p.id } })}>{p.label}</button>
        ))}
      </div>
      {pattern.kind !== 'none' && (
        <Slider label="Spacing" value={pattern.spacing} min={8} max={128} step={4} text={`${pattern.spacing} px`}
          onChange={(v) => set({ pattern: { ...pattern, spacing: v } })} />
      )}
      <Toggle label="Infinite canvas" hint="Grows as you pan or draw past the edge" value={infinite} onChange={(v) => set({ infinite: v })} />
    </div>
  );
}

// ── Menu ───────────────────────────────────────────────────

const FINGER: { id: FingerMode; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'draw', label: 'Draw' },
  { id: 'navigate', label: 'Pan & zoom' },
];

export function MenuPanel({ engine, onImport }: { engine: Engine; onImport: () => void }) {
  const sel = useApp((s) => s.selection.active);
  const theme = useApp((s) => s.theme);
  const finger = useApp((s) => s.fingerMode);
  const hud = useApp((s) => s.hudOpen);
  const set = useApp((s) => s.set);
  const fileRef = useRef<HTMLInputElement>(null);
  const close = () => set({ popup: null });
  const item = (label: string, keys: string, fn: () => void, disabled = false) => (
    <button className="menuitem" disabled={disabled} onClick={() => { close(); fn(); }}>
      <span>{label}</span>{keys && <kbd>{keys}</kbd>}
    </button>
  );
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
    <PopupFrame title="Menu" className="pp-menu">
      <input ref={fileRef} type="file" accept={OPEN_ACCEPT} hidden
        onChange={(e) => { void openFile(e.target.files?.[0]); e.target.value = ''; close(); }} />
      <div className="menu-cols">
        <div className="menu-col">
          <div className="pp-label">File</div>
          {item('Gallery…', '⌘O', () => set({ docsOpen: true }))}
          <button className="menuitem" onClick={() => fileRef.current?.click()}><span>Open file (PSD, image)…</span></button>
          {item('Import image as layer…', '⇧⌘O', onImport)}
          {item('Export…', '⇧⌘E', () => set({ dialog: 'export' }))}
          {item('Quick export PNG', '⌘E', () => void downloadPNG(engine))}
          {item('Time-lapse…', '', () => set({ dialog: 'timelapse' }))}
          <div className="pp-label">Canvas</div>
          {item('Crop to selection', '', () => void cropToSelection(engine), !sel)}
          {item('Canvas size…', '', () => set({ dialog: 'canvasSize' }))}
          {item('Image size…', '', () => set({ dialog: 'imageSize' }))}
          {item('Merge visible', '', () => engine.mergeVisible())}
          {item('Flatten image', '', () => engine.flattenImage())}
        </div>
        <div className="menu-col">
          <div className="pp-label">Edit</div>
          {item('Copy', '⌘C', () => void engine.copy())}
          {item('Cut', '⌘X', () => void engine.cut())}
          {item('Paste as layer', '⌘V', () => engine.paste(), !engine.hasClipboard)}
          {item('Select all', '⌘A', () => engine.selectAll())}
          {item('Deselect', '⌘D', () => engine.deselect(), !sel)}
          {item('Invert selection', '⇧⌘I', () => engine.invertSelection())}
          <div className="pp-label">View</div>
          {item('Fit to screen', 'F', () => engine.fit())}
          {item('Mirror view', 'M', () => engine.flip())}
          {item('Hide interface', 'Tab', () => set({ uiHidden: true }))}
          {item(document.fullscreenElement ? 'Exit full screen' : 'Full screen', '⌃⌘F', () => toggleFullscreen())}
        </div>
      </div>
      <div className="pp-label">Finger on canvas</div>
      <div className="seg wide" role="radiogroup" aria-label="Finger on canvas">
        {FINGER.map((f) => (
          <button key={f.id} role="radio" aria-checked={finger === f.id} className={finger === f.id ? 'on' : ''}
            onClick={() => set({ fingerMode: f.id })}>{f.label}</button>
        ))}
      </div>
      <p className="hint">Auto: fingers draw until you use a stylus, then they pan and zoom. Two fingers always pinch; two-finger tap undoes, three-finger tap redoes.</p>
      <div className="pp-label">Theme</div>
      <div className="seg wide" role="radiogroup" aria-label="Theme">
        {(['system', 'light', 'dark'] as const).map((t) => (
          <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? 'on' : ''}
            onClick={() => set({ theme: t })}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      <div className="menu-foot">
        {item('Keyboard shortcuts…', '', () => set({ dialog: 'shortcuts' }))}
        {item(`${hud ? '✓ ' : ''}Performance HUD`, '', () => set({ hudOpen: !hud }))}
        {item('Pen diagnostics', '', () => window.open('./pen-test.html', '_blank'))}
      </div>
    </PopupFrame>
  );
}

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => {});
}

// ── small shared controls ──────────────────────────────────

export function IconBtn({ icon, label, on, disabled, onClick, size, popup }: {
  icon: IconName; label: string; on?: boolean; disabled?: boolean; onClick: () => void; size?: number;
  /** Toggles a pop-up: taps on it must not count as "outside". */
  popup?: boolean;
}) {
  return (
    <button className={`ib ${on ? 'on' : ''}`} title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick}
      data-popup={popup ? '' : undefined}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Slider({ label, value, min, max, step = 1, text, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; text: string; onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span className="row"><span>{label}</span><span className="val">{text}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <span className="toggle-text"><span>{label}</span>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <i className="switch" aria-hidden="true" />
    </label>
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

export type { Popup };
