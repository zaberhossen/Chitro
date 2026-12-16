import { useCallback, useEffect, useRef, useState } from 'react';
import { Engine } from '../engine/Engine';
import { AutoSaver, DocStore } from '../engine/io/DocStore';
import type { DocSnapshot } from '../engine/io/snapshot';
import { applySnapshot } from '../engine/io/snapshotIO';
import { TimelapseRecorder } from '../engine/timelapse/Recorder';
import { BrushEditor } from './BrushEditor';
import { BrushesPanel } from './BrushPanel';
import { ColorPanel } from './ColorEditor';
import { ToolOptionsBar } from './ToolOptionsBar';
import { DocsDialog, type NewDocSpec } from './DocsDialog';
import { ExportDialog, ShortcutsDialog, SizeDialog, TimelapseDialog } from './Dialogs';
import { MarkingMenu } from './MarkingMenu';
import { readDocFile } from './export';
import { Hud } from './Hud';
import { LayerPanel } from './LayerPanel';
import { ToolWheel } from './ToolWheel';
import { installShortcuts } from './shortcuts';
import { useApp } from './store';
import { MenuPanel, PrecisionPanel, StatusBar, usePopupDismiss } from './Toolbar';
import { AdjustSheet, ToolDock, ToolsSheet } from './ToolDock';
import { Icon } from './icons';
import { isPhone, useIsPhone } from './layout';
import { deskColor, useResolvedTheme } from './theme';

const LAST_DOC = 'graphite:lastDoc';
const TILE = 256;

interface Session {
  id: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  /** true = load from the database, false = brand-new canvas */
  load: boolean;
  /** Content for a new canvas (opened file, crop, resize). Dropped once applied. */
  snapshot?: DocSnapshot;
  /** Infinite canvas: grows as you pan or draw past the edge. */
  infinite?: boolean;
}

function newSession(spec?: Partial<NewDocSpec>): Session {
  const q = new URLSearchParams(location.search);
  if (!spec && q.has('infinite')) spec = { infinite: true };
  const clamp = (v: number) => Math.max(16, Math.min(8192, Math.round(v)));
  if (spec?.infinite) {
    // Starts a little larger than the screen (whole tiles); grows from there.
    const dpr = Math.min(2, devicePixelRatio || 1);
    const tiles = (px: number, min: number) => Math.max(min, Math.ceil((px * dpr) / TILE) + 2) * TILE;
    return {
      id: crypto.randomUUID(), name: spec.name ?? `Sketch ${new Date().toLocaleDateString()}`, createdAt: Date.now(),
      width: tiles(innerWidth, 8), height: tiles(innerHeight, 6), load: false, infinite: true,
    };
  }
  return {
    id: crypto.randomUUID(),
    name: spec?.name ?? `Sketch ${new Date().toLocaleDateString()}`,
    createdAt: Date.now(),
    width: clamp(spec?.width ?? (Number(q.get('w')) || 4000)),
    height: clamp(spec?.height ?? (Number(q.get('h')) || 3000)),
    load: false,
  };
}

export function App() {
  const [store, setStore] = useState<DocStore | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const saverRef = useRef<AutoSaver | null>(null);

  useEffect(() => {
    void (async () => {
      const fresh = new URLSearchParams(location.search).has('new');
      try {
        const st = await DocStore.open();
        // Ask the browser not to evict sketches under storage pressure.
        void navigator.storage?.persist?.().catch(() => false);
        setStore(st);
        const last = fresh ? null : localStorage.getItem(LAST_DOC);
        const doc = last ? await st.get(last) : undefined;
        setSession(doc
          ? { id: doc.id, name: doc.name, createdAt: doc.createdAt, width: doc.width, height: doc.height, load: true, infinite: !!doc.infinite }
          : newSession());
      } catch (err) {
        useApp.getState().set({ notice: `Local storage unavailable, so work won't be saved: ${(err as Error).message}` });
        setSession(newSession());
      }
    })();
  }, []);

  const switchTo = useCallback(async (next: Session) => {
    await saverRef.current?.dispose();
    useApp.getState().set({ docsOpen: false });
    setSession(next);
  }, []);

  // Open a snapshot as a canvas: a new sketch, or (same id) a resized/cropped version of the current one.
  useEffect(() => {
    useApp.getState().set({
      openSnapshot: (snap, name, replaceId) => void switchTo({
        id: replaceId ?? crypto.randomUUID(), name, createdAt: Date.now(),
        width: snap.width, height: snap.height, load: false, snapshot: snap, infinite: !!snap.infinite,
      }),
    });
  }, [switchTo]);

  // Installed app: "Open with Chitro" on a .psd / .chitro file.
  useEffect(() => {
    const lq = (window as unknown as { launchQueue?: { setConsumer: (fn: (p: { files: FileSystemFileHandle[] }) => void) => void } }).launchQueue;
    lq?.setConsumer(async ({ files }) => {
      const f = await files[0]?.getFile();
      if (!f) return;
      try {
        const { snap, name } = await readDocFile(f);
        useApp.getState().openSnapshot?.(snap, name);
      } catch (err) {
        useApp.getState().set({ notice: `Couldn't open ${f.name}: ${(err as Error).message}` });
      }
    });
  }, []);

  if (!session) return <div className="app"><div className="loading">Loading…</div></div>;
  return (
    <Workspace
      key={session.id}
      session={session}
      store={store}
      saverRef={saverRef}
      onOpen={(id) => void store?.get(id).then((d) => d && switchTo({
        id: d.id, name: d.name, createdAt: d.createdAt, width: d.width, height: d.height, load: true, infinite: !!d.infinite,
      }))}
      onNew={(spec) => void switchTo(newSession(spec))}
    />
  );
}

function Workspace({ session, store, saverRef, onOpen, onNew }: {
  session: Session;
  store: DocStore | null;
  saverRef: React.RefObject<AutoSaver | null>;
  onOpen: (id: string) => void;
  onNew: (spec: NewDocSpec) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [loading, setLoading] = useState(session.load);
  const uiHidden = useApp((s) => s.uiHidden);
  const error = useApp((s) => s.error);
  const notice = useApp((s) => s.notice);
  const docsOpen = useApp((s) => s.docsOpen);
  const dialog = useApp((s) => s.dialog);
  const editorOpen = useApp((s) => s.editorOpen);
  const layersOpen = useApp((s) => s.panels.layers);
  const popup = useApp((s) => s.popup);
  const hudOpen = useApp((s) => s.hudOpen);
  const phone = useIsPhone();
  usePopupDismiss();
  // Small screens start with the canvas clear; the layers panel is one tap away.
  useEffect(() => {
    if (innerWidth < 1000 || isPhone()) useApp.getState().set({ panels: { ...useApp.getState().panels, layers: false } });
  }, []);
  const theme = useResolvedTheme();
  const fileRef = useRef<HTMLInputElement>(null);
  const importFile = useCallback(async (file: File | Blob, name = 'Image') => {
    if (!engine || !file.type.startsWith('image/')) return;
    try {
      const bmp = await createImageBitmap(file);
      engine.importImage(bmp, name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Image');
      bmp.close();
      useApp.getState().setTool('transform');
    } catch (err) {
      useApp.getState().set({ notice: `Couldn't read that image: ${(err as Error).message}` });
    }
  }, [engine]);
  const openImport = useCallback(() => fileRef.current?.click(), []);

  // Drop an image file anywhere, or paste one, to add it as a layer.
  useEffect(() => {
    if (!engine) return;
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (!f) return;
      e.preventDefault();
      void importFile(f, f.name);
    };
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const f = item?.getAsFile();
      e.preventDefault();
      if (f) void importFile(f, 'Pasted image');
      else engine.paste();
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, [engine, importFile]);

  useEffect(() => {
    let e: Engine;
    const app = useApp.getState();
    app.set({ currentDocId: session.id, docName: session.name, saveStatus: 'saved', error: null, layers: [], canUndo: false, canRedo: false });
    try {
      e = new Engine(canvasRef.current!, { width: session.width, height: session.height, empty: session.load });
    } catch (err) {
      app.set({ error: (err as Error).message });
      return;
    }
    let alive = true;
    let recorder: TimelapseRecorder | null = null;

    // store → engine (the engine never reads React state; it's pushed in)
    const s0 = useApp.getState();
    e.setTool(s0.tool);
    e.setBrush(s0.brushes[s0.brushId]);
    e.setEraser(s0.brushes[s0.eraserId]);
    e.setColor(s0.color);
    e.setStabilizer(s0.stabilizer);
    e.setPressureCurve(s0.firmness);
    e.setPredictive(s0.predictive);
    e.setFingerMode(s0.fingerMode);
    e.setToolOptions(s0.toolOptions);
    e.setInfinite(!!session.infinite);
    e.setPattern(s0.pattern.kind, s0.pattern.spacing);
    e.setBackdrop(deskColor());
    app.set({ infinite: !!session.infinite });
    const unsub = useApp.subscribe((s, prev) => {
      if (s.tool !== prev.tool) e.setTool(s.tool);
      if (s.brushes !== prev.brushes || s.brushId !== prev.brushId) e.setBrush(s.brushes[s.brushId]);
      if (s.brushes !== prev.brushes || s.eraserId !== prev.eraserId) e.setEraser(s.brushes[s.eraserId]);
      if (s.color !== prev.color && s.color !== e.color) e.setColor(s.color);
      if (s.stabilizer !== prev.stabilizer) e.setStabilizer(s.stabilizer);
      if (s.firmness !== prev.firmness) e.setPressureCurve(s.firmness);
      if (s.predictive !== prev.predictive) e.setPredictive(s.predictive);
      if (s.fingerMode !== prev.fingerMode) e.setFingerMode(s.fingerMode);
      if (s.toolOptions !== prev.toolOptions) e.setToolOptions(s.toolOptions);
      if (s.pattern !== prev.pattern) e.setPattern(s.pattern.kind, s.pattern.spacing);
      if (s.infinite !== prev.infinite && s.infinite !== e.infinite) {
        e.setInfinite(s.infinite);
        saverRef.current?.schedule();
      }
      if (s.docName !== prev.docName && saverRef.current) {
        saverRef.current.meta.name = s.docName;
        saverRef.current.schedule();
      }
    });

    // engine → store
    let noticeTimer = 0;
    const offs = [
      e.on('view', (view) => app.set({ view })),
      e.on('history', (h) => app.set(h)),
      e.on('color', (c) => useApp.getState().setColor(c, true)),
      e.on('stats', (stats) => app.set({ stats })),
      e.on('error', (msg) => app.set({ error: msg })),
      e.on('layers', ({ layers, activeId, selectedIds, paper }) => app.set({ layers, activeLayerId: activeId, selectedLayerIds: selectedIds, paper })),
      e.on('tool', (t) => {
        const st = useApp.getState();
        // 'brush' after an eyedropper pick means "back to what you had".
        if (t === 'brush' && st.tool === 'eyedropper') st.setTool(st.prevTool === 'eyedropper' ? 'brush' : st.prevTool);
        else st.setTool(t);
      }),
      e.on('selection', (sel) => app.set({ selection: sel })),
      e.on('notice', (msg) => {
        app.set({ notice: msg });
        clearTimeout(noticeTimer);
        noticeTimer = window.setTimeout(() => useApp.getState().set({ notice: null }), 2500);
      }),
      e.on('dirty', () => saverRef.current?.schedule()),
    ];
    const offKeys = installShortcuts(e, {
      save: () => void saverRef.current?.flush(),
      importImage: () => fileRef.current?.click(),
    });

    void (async () => {
      let saved = new Set<number>();
      if (store && session.load) {
        try {
          saved = (await store.load(e, session.id)).saved;
        } catch (err) {
          app.set({ error: `Couldn't open this document: ${(err as Error).message}` });
          e.ensureLayer();
        }
      } else if (session.snapshot) {
        try {
          applySnapshot(e, session.snapshot);
        } catch (err) {
          app.set({ error: `Couldn't open this file: ${(err as Error).message}` });
          e.ensureLayer();
        }
        session.snapshot = undefined; // free the CPU copy
        app.set({ notice: null }); // "Opening… / Cropping…"
      } else {
        e.documentReplaced();
      }
      if (!alive) return;
      setLoading(false);
      if (e.infinite) e.fit(); // frame the drawing now that it's loaded
      if (store) {
        const saver = new AutoSaver(store, e, { id: session.id, name: session.name, createdAt: session.createdAt }, saved);
        saver.onStatus = (status) => useApp.getState().set({ saveStatus: status });
        saverRef.current = saver;
        localStorage.setItem(LAST_DOC, session.id);
        if (!session.load) saver.schedule(); // opened files / resized canvases are saved right away
      }
      if (TimelapseRecorder.supported) {
        const rec = await TimelapseRecorder.open(e, session.id);
        if (!alive) return rec.dispose();
        recorder = rec;
        rec.onChange = () => useApp.getState().set({ recorderTick: useApp.getState().recorderTick + 1 });
        offs.push(e.on('dirty', () => rec.changed()));
        app.set({ recorder: rec });
      }
    })();
    setEngine(e);
    // Benchmark hook (tools/bench.mjs): ?bench exposes the engine and file I/O.
    if (new URLSearchParams(location.search).has('bench')) {
      void Promise.all([import('../engine/io/snapshotIO'), import('../engine/io/CodecClient')]).then(([io, cc]) => {
        Object.assign(window, { __bench: { engine: e, ...io, codecs: cc.codecs } });
      });
    }

    return () => {
      alive = false;
      recorder?.dispose();
      if (useApp.getState().recorder === recorder) useApp.getState().set({ recorder: null });
      unsub();
      offs.forEach((off) => off());
      offKeys();
      clearTimeout(noticeTimer);
      const saver = saverRef.current;
      saverRef.current = null;
      // Finish any pending save before the GPU context goes away.
      void (saver ? saver.dispose() : Promise.resolve()).finally(() => e.destroy());
    };
  }, [session, store, saverRef]);

  // The desk behind the canvas follows the UI theme.
  useEffect(() => { engine?.setBackdrop(deskColor()); }, [engine, theme]);

  return (
    <div className={`app ${phone ? 'is-phone' : 'is-tablet'}`}>
      <canvas ref={canvasRef} className="stage" />
      {engine && !uiHidden && (
        <>
          <StatusBar engine={engine} />
          <ToolOptionsBar engine={engine} />
          <ToolDock />
          {!phone && <ToolWheel />}
          {!phone && layersOpen && <LayerPanel engine={engine} onImport={openImport} />}
          {editorOpen && <BrushEditor />}
          {popup === 'brushes' && <BrushesPanel />}
          {popup === 'color' && phone && <ColorPanel />}
          {popup === 'precision' && <PrecisionPanel />}
          {popup === 'menu' && <MenuPanel engine={engine} onImport={openImport} />}
          {popup === 'layers' && phone && <LayerPanel engine={engine} onImport={openImport} sheet />}
          {popup === 'tools' && <ToolsSheet />}
          {popup === 'adjust' && <AdjustSheet />}
          {hudOpen && <Hud />}
        </>
      )}
      {engine && uiHidden && (
        <button className="show-ui" title="Show the interface (Tab)" aria-label="Show the interface"
          onClick={() => useApp.getState().set({ uiHidden: false })}><Icon name="showUI" size={20} /></button>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden
        onChange={(ev) => { const f = ev.target.files?.[0]; if (f) void importFile(f, f.name); ev.target.value = ''; }} />
      {loading && <div className="loading">Opening…</div>}
      {notice && <div className="notice">{notice}</div>}
      {error && <div className="error" onClick={() => useApp.getState().set({ error: null })}>{error}</div>}
      {engine && dialog === 'export' && <ExportDialog engine={engine} />}
      {dialog === 'shortcuts' && <ShortcutsDialog />}
      {dialog === 'timelapse' && <TimelapseDialog />}
      {engine && <MarkingMenu />}
      {engine && (dialog === 'canvasSize' || dialog === 'imageSize') && <SizeDialog engine={engine} mode={dialog === 'imageSize' ? 'image' : 'canvas'} />}
      {docsOpen && store && <DocsDialog store={store} currentId={session.id} onOpen={onOpen} onNew={onNew} />}
    </div>
  );
}
