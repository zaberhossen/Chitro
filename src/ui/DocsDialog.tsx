import { useEffect, useState } from 'react';
import type { DocMeta, DocStore } from '../engine/io/DocStore';
import { deleteTimelapse } from '../engine/timelapse/Recorder';
import { useApp } from './store';

export interface NewDocSpec {
  width: number;
  height: number;
  name: string;
  infinite?: boolean;
}

const SIZES: { label: string; w: number; h: number }[] = [
  { label: 'Screen', w: Math.round(screen.width * devicePixelRatio), h: Math.round(screen.height * devicePixelRatio) },
  { label: '4000 × 3000', w: 4000, h: 3000 },
  { label: 'A4 300 dpi', w: 3508, h: 2480 },
  { label: 'A4 portrait', w: 2480, h: 3508 },
  { label: 'Square 4K', w: 4096, h: 4096 },
  { label: '1080p', w: 1920, h: 1080 },
];

export function DocsDialog({ store, currentId, onOpen, onNew }: {
  store: DocStore;
  currentId: string;
  onOpen: (id: string) => void;
  onNew: (spec: NewDocSpec) => void;
}) {
  const [docs, setDocs] = useState<DocMeta[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [w, setW] = useState(4000);
  const [h, setH] = useState(3000);
  const close = () => useApp.getState().set({ docsOpen: false });

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    void store.list().then(async (list) => {
      if (!alive) return;
      setDocs(list);
      for (const d of list) {
        const b = await store.thumbnail(d.id);
        if (!alive || !b) continue;
        const u = URL.createObjectURL(b);
        urls.push(u);
        setThumbs((t) => ({ ...t, [d.id]: u }));
      }
    });
    return () => {
      alive = false;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [store]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const remove = async (d: DocMeta) => {
    if (d.id === currentId) return;
    if (!confirm(`Delete "${d.name}"? This can't be undone.`)) return;
    await store.delete(d.id);
    void deleteTimelapse(d.id);
    setDocs((list) => list?.filter((x) => x.id !== d.id) ?? null);
  };

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal panel">
        <h2>New canvas</h2>
        <div className="sizes">
          <button className="infinite" title="No edges: the canvas grows as you pan and draw"
            onClick={() => onNew({ width: 0, height: 0, infinite: true, name: `Sketch ${new Date().toLocaleDateString()}` })}>
            <span>∞ Infinite</span><small>grows as you draw</small>
          </button>
          {SIZES.map((s) => (
            <button key={s.label} className={s.w === w && s.h === h ? 'on' : ''} onClick={() => { setW(s.w); setH(s.h); }}>
              <span>{s.label}</span><small>{s.w} × {s.h}</small>
            </button>
          ))}
        </div>
        <div className="custom">
          <input type="number" min={16} max={8192} value={w} onChange={(e) => setW(Number(e.target.value))} /> ×
          <input type="number" min={16} max={8192} value={h} onChange={(e) => setH(Number(e.target.value))} /> px
          <button className="primary" onClick={() => onNew({
            width: Math.max(16, Math.min(8192, Math.round(w))),
            height: Math.max(16, Math.min(8192, Math.round(h))),
            name: `Sketch ${new Date().toLocaleDateString()}`,
          })}>Create</button>
        </div>

        <h2>Your sketches</h2>
        {!docs ? <p className="dim">Loading…</p> : docs.length === 0 ? <p className="dim">Nothing saved yet.</p> : (
          <div className="gallery">
            {docs.map((d) => (
              <div key={d.id} className={`card ${d.id === currentId ? 'current' : ''}`}>
                <button className="cardthumb" onClick={() => (d.id === currentId ? close() : onOpen(d.id))}>
                  {thumbs[d.id] ? <img src={thumbs[d.id]} alt="" /> : <span className="dim">…</span>}
                </button>
                <div className="cardmeta">
                  <b title={d.name}>{d.name}{d.infinite && <span className="tag">∞</span>}</b>
                  <small>{d.infinite ? 'Infinite' : `${d.width}×${d.height}`} · {d.layerCount} layer{d.layerCount === 1 ? '' : 's'} · {new Date(d.updatedAt).toLocaleString()}</small>
                </div>
                {d.id !== currentId && <button className="del" title="Delete" onClick={() => void remove(d)}>✕</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
