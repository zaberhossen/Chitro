import { useEffect, useState, type ReactNode } from 'react';
import type { Engine } from '../engine/Engine';
import { captureSnapshot } from '../engine/io/snapshotIO';
import { anchorOffset, cropTo, resizeCanvas, resizeImage } from '../engine/io/snapshotOps';
import { EXPORT_KINDS, exportDoc, saveBlob, type ExportKind } from './export';
import { ACTIONS, comboOf, keysFor, prettyCombo } from './shortcuts';
import { useApp } from './store';

const MAX = 8192;
const clampSize = (v: number) => Math.max(16, Math.min(MAX, Math.round(v) || 16));
const close = () => useApp.getState().set({ dialog: null });

export function Modal({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`modal panel dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="x" onClick={close} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ExportDialog({ engine }: { engine: Engine }) {
  const [kind, setKind] = useState<ExportKind>('png');
  const [quality, setQuality] = useState(92);
  const lossy = kind === 'jpg' || kind === 'webp';
  return (
    <Modal title="Export">
      <div className="formats">
        {EXPORT_KINDS.map((k) => (
          <button key={k.kind} className={kind === k.kind ? 'on' : ''} onClick={() => setKind(k.kind)}>
            <b>{k.label}</b><small>{k.hint}</small>
          </button>
        ))}
      </div>
      {lossy && (
        <label className="slider">
          <span className="row"><span>Quality</span><span className="val">{quality}%</span></span>
          <input type="range" min={40} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} />
        </label>
      )}
      <div className="dialog-foot">
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={() => { close(); void exportDoc(engine, kind, { quality: quality / 100 }); }}>Export</button>
      </div>
    </Modal>
  );
}

/** Replace the open sketch with a resized copy (same id, so it stays one gallery entry). */
async function reopen(engine: Engine, make: (s: Awaited<ReturnType<typeof captureSnapshot>>) => ReturnType<typeof resizeCanvas> | Promise<ReturnType<typeof resizeCanvas>>, label: string) {
  const app = useApp.getState();
  app.set({ notice: `${label}…` });
  try {
    const next = await make(await captureSnapshot(engine, { composite: false }));
    app.openSnapshot?.(next, app.docName, app.currentDocId ?? undefined);
  } catch (err) {
    app.set({ notice: `${label} failed: ${(err as Error).message}` });
  }
}

export async function cropToSelection(engine: Engine) {
  const b = engine.selection.bounds;
  if (!b) return useApp.getState().set({ notice: 'Make a selection first, then crop to it.' });
  await reopen(engine, (s) => cropTo(s, b), 'Cropping');
}

export function SizeDialog({ engine, mode }: { engine: Engine; mode: 'canvas' | 'image' }) {
  const W = engine.doc.width, H = engine.doc.height;
  const [w, setW] = useState(W);
  const [h, setH] = useState(H);
  const [lock, setLock] = useState(true);
  const [anchor, setAnchor] = useState<[number, number]>([1, 1]);
  const setWidth = (v: number) => { setW(v); if (lock) setH(Math.round((v * H) / W)); };
  const setHeight = (v: number) => { setH(v); if (lock) setW(Math.round((v * W) / H)); };
  const nw = clampSize(w), nh = clampSize(h);
  const apply = () => {
    close();
    if (nw === W && nh === H) return;
    if (mode === 'image') void reopen(engine, (s) => resizeImage(s, nw, nh), 'Resizing image');
    else {
      const [dx, dy] = anchorOffset(W, H, nw, nh, anchor[0], anchor[1]);
      void reopen(engine, (s) => resizeCanvas(s, nw, nh, dx, dy), 'Resizing canvas');
    }
  };
  return (
    <Modal title={mode === 'image' ? 'Image size' : 'Canvas size'}>
      <p className="dim">
        {mode === 'image' ? 'Scales every layer.' : 'Adds or trims canvas around the drawing. Pick where the drawing stays.'}
        {' '}Now {W} × {H} px. This clears undo history.
      </p>
      <div className="size-row">
        <label>Width <input type="number" min={16} max={MAX} value={w} onChange={(e) => setWidth(Number(e.target.value))} /></label>
        <button className={`chain ${lock ? 'on' : ''}`} title="Keep proportions" onClick={() => setLock(!lock)}>{lock ? '🔗' : '⛓︎'}</button>
        <label>Height <input type="number" min={16} max={MAX} value={h} onChange={(e) => setHeight(Number(e.target.value))} /></label>
      </div>
      {mode === 'image' && (
        <div className="chips">
          {[25, 50, 75, 150, 200].map((p) => (
            <button key={p} onClick={() => { setW(Math.round((W * p) / 100)); setH(Math.round((H * p) / 100)); }}>{p}%</button>
          ))}
        </div>
      )}
      {mode === 'canvas' && (
        <div className="anchor-grid" aria-label="Anchor">
          {[0, 1, 2].map((ay) => [0, 1, 2].map((ax) => (
            <button key={`${ax}${ay}`} className={anchor[0] === ax && anchor[1] === ay ? 'on' : ''} onClick={() => setAnchor([ax, ay])} aria-label={`Anchor ${ax},${ay}`} />
          )))}
        </div>
      )}
      <div className="dialog-foot">
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={apply}>Apply ({nw} × {nh})</button>
      </div>
    </Modal>
  );
}

/** Rebind any action: click a binding chip, press the new keys. */
export function ShortcutsDialog() {
  const keymap = useApp((s) => s.keymap);
  const [rec, setRec] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!rec) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setRec(null); return; }
      const c = comboOf(e);
      if (!c) return;
      const next: Record<string, string[]> = { ...useApp.getState().keymap };
      // A combo can only do one thing: take it away from whoever had it.
      for (const a of ACTIONS) {
        const ks = keysFor(a.id, next);
        if (a.id !== rec && ks.includes(c)) {
          next[a.id] = ks.filter((k) => k !== c);
          setMsg(`${prettyCombo(c)} was "${a.label}"; it's now unassigned there.`);
        }
      }
      next[rec] = [c];
      useApp.getState().set({ keymap: next });
      setRec(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [rec]);
  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  return (
    <Modal title="Keyboard shortcuts" wide>
      <p className="dim">Click a shortcut, then press the new keys (Esc cancels). Map Wacom ExpressKeys to these keys in the tablet driver. Space (pan) and Alt (eyedropper) are fixed.</p>
      {msg && <p className="warnline">{msg}</p>}
      <div className="keys-grid">
        {groups.map((g) => (
          <section key={g}>
            <h3>{g}</h3>
            {ACTIONS.filter((a) => a.group === g).map((a) => {
              const ks = keysFor(a.id, keymap);
              const custom = !!keymap[a.id];
              return (
                <div key={a.id} className="keyrow">
                  <span>{a.label}</span>
                  <button className={`keychip ${rec === a.id ? 'rec' : ''} ${custom ? 'custom' : ''}`} onClick={() => setRec(a.id)}>
                    {rec === a.id ? 'Press keys…' : ks.length ? ks.map(prettyCombo).join(' · ') : '—'}
                  </button>
                  {custom && (
                    <button className="x" title="Back to default" onClick={() => {
                      const next = { ...keymap };
                      delete next[a.id];
                      useApp.getState().set({ keymap: next });
                    }}>↺</button>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      <div className="dialog-foot">
        <button onClick={() => { useApp.getState().set({ keymap: {} }); setMsg('All shortcuts reset.'); }}>Reset all</button>
        <button className="primary" onClick={close}>Done</button>
      </div>
    </Modal>
  );
}

export function TimelapseDialog() {
  const rec = useApp((s) => s.recorder);
  useApp((s) => s.recorderTick);
  const [busy, setBusy] = useState(false);
  if (!rec) {
    return (
      <Modal title="Time-lapse">
        <p className="dim">{typeof VideoEncoder === 'undefined' ? 'This browser has no video encoder (WebCodecs). Try Chrome, Edge or Safari 17+.' : 'Starting…'}</p>
      </Modal>
    );
  }
  const exportVideo = async () => {
    setBusy(true);
    try {
      const blob = await rec.exportWebM();
      saveBlob(blob, `${useApp.getState().docName.replace(/[\\/:*?"<>|]+/g, '-') || 'sketch'} time-lapse.webm`);
    } catch (err) {
      useApp.getState().set({ notice: `Time-lapse export failed: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Time-lapse">
      <label className="toggle-row">
        <input type="checkbox" checked={rec.on} onChange={(e) => void rec.setOn(e.target.checked)} />
        <span>Record this sketch</span>
      </label>
      <p className="dim">
        A frame is saved after each stroke, in this browser, and the recording continues across reloads.
        {' '}{rec.meta.width} × {rec.meta.height} px, 30 fps.
      </p>
      <p className="stat">{rec.frames} frames · {rec.seconds.toFixed(1)} s of video</p>
      <div className="dialog-foot">
        <button disabled={!rec.frames || busy} onClick={() => { if (confirm('Delete this sketch’s time-lapse recording?')) void rec.clear(); }}>Clear</button>
        <button className="primary" disabled={!rec.frames || busy} onClick={() => void exportVideo()}>{busy ? 'Exporting…' : 'Export video (WebM)'}</button>
      </div>
    </Modal>
  );
}
