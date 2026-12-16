import { useRef, useState } from 'react';
import { BLEND_MODES, type BlendMode } from '../engine/document/Document';
import type { Engine } from '../engine/Engine';
import { Icon } from './icons';
import { hexToRgb, rgbToHex, useApp } from './store';
import { IconBtn, PopupFrame, useDismiss } from './Toolbar';

const BLEND_LABEL: Record<BlendMode, string> = {
  normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten',
  'color-dodge': 'Color dodge', 'color-burn': 'Color burn', 'hard-light': 'Hard light', 'soft-light': 'Soft light',
  difference: 'Difference', exclusion: 'Exclusion', add: 'Add', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};

/**
 * Layer editor, top → bottom like every paint app.
 * Engine indices are bottom → top; this component converts.
 */
export function LayerPanel({ engine, onImport, sheet }: { engine: Engine; onImport: () => void; sheet?: boolean }) {
  const layers = useApp((s) => s.layers);
  const activeId = useApp((s) => s.activeLayerId);
  const selectedIds = useApp((s) => s.selectedLayerIds);
  const paper = useApp((s) => s.paper);
  const [editing, setEditing] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const menuRef = useDismiss(menu, () => setMenu(false));
  const listRef = useRef<HTMLDivElement>(null);

  const top = [...layers].reverse();
  const active = layers.find((l) => l.id === activeId);
  const activeIdx = layers.findIndex((l) => l.id === activeId);

  // Pointer-based reordering (works with pen, mouse and touch, unlike HTML5 DnD).
  // Fingers long-press first, so a plain swipe still scrolls the list.
  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || editing) return;
    const startY = e.clientY;
    let moved = false;
    const el = e.currentTarget as HTMLElement;
    const touch = e.pointerType === 'touch';
    let armed = !touch;
    let timer = 0;
    const noScroll = (ev: TouchEvent) => { if (armed) ev.preventDefault(); };
    if (touch) {
      timer = window.setTimeout(() => { armed = true; setDragId(id); navigator.vibrate?.(10); }, 350);
      el.addEventListener('touchmove', noScroll, { passive: false });
    }
    el.setPointerCapture(e.pointerId);
    const rowsY = () => [...listRef.current!.querySelectorAll<HTMLElement>('.layer:not(.background)')].map((r) => {
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2;
    });
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - startY) < 5) return;
      if (!armed) { clearTimeout(timer); return; } // a swipe: let the list scroll
      moved = true;
      setDragId(id);
      const mids = rowsY();
      let i = mids.findIndex((m) => ev.clientY < m);
      if (i < 0) i = mids.length;
      setDropIndex(i);
    };
    const up = (ev: PointerEvent) => {
      clearTimeout(timer);
      el.removeEventListener('touchmove', noScroll);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (ev.type === 'pointercancel') {
        // The browser took the gesture (scroll).
      } else if (moved) {
        const mids = rowsY();
        let slot = mids.findIndex((m) => ev.clientY < m);
        if (slot < 0) slot = mids.length;
        const fromTop = top.findIndex((l) => l.id === id);
        const toTop = slot > fromTop ? slot - 1 : slot;
        engine.moveLayer(id, layers.length - 1 - toTop);
      } else if (ev.metaKey || ev.ctrlKey) {
        engine.toggleLayerSelected(id);
      } else if (ev.shiftKey) {
        engine.selectLayerRange(id);
      } else {
        engine.setActiveLayer(id);
      }
      setDragId(null);
      setDropIndex(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const act = (fn: () => void) => () => { setMenu(false); fn(); };

  const actions = (
    <>
      <IconBtn icon="plus" label="New layer (Shift+N)" onClick={() => engine.addLayer()} />
      <IconBtn icon="duplicate" label="Duplicate layer" onClick={() => engine.duplicateLayer()} />
      <IconBtn icon="trash" label="Delete layer" onClick={() => engine.deleteLayer()} />
      <div className="pop-anchor" ref={menuRef}>
        <IconBtn icon="more" label="More layer actions" on={menu} onClick={() => setMenu(!menu)} />
        {menu && (
          <div className="popover menu right">
            <button className="menuitem" disabled={activeIdx <= 0} onClick={act(() => engine.mergeDown())}><span>Merge down</span></button>
            <button className="menuitem" onClick={act(() => engine.mergeVisible())}><span>Merge visible</span></button>
            <button className="menuitem" onClick={act(() => engine.flattenImage())}><span>Flatten image</span></button>
            <hr />
            <button className="menuitem" disabled={active?.empty} onClick={act(() => engine.clear())}><span>Clear layer</span><kbd>Del</kbd></button>
            <button className="menuitem" onClick={act(onImport)}><span>Import image as layer…</span></button>
          </div>
        )}
      </div>
    </>
  );

  const body = (
    <>
      {active && (
        <div className="layerprops">
          <div className="propsrow">
            <select value={active.blend} title="Blend mode" onChange={(e) => engine.setLayerProps(active.id, { blend: e.target.value as BlendMode })}>
              {BLEND_MODES.map((m) => <option key={m} value={m}>{BLEND_LABEL[m]}</option>)}
            </select>
            <IconBtn icon="alphaLock" label="Lock transparency (paint only on existing pixels)" on={active.alphaLock}
              onClick={() => engine.setLayerProps(active.id, { alphaLock: !active.alphaLock })} />
            <IconBtn icon={active.locked ? 'lock' : 'unlock'} label={active.locked ? 'Unlock layer' : 'Lock layer'} on={active.locked}
              onClick={() => engine.setLayerProps(active.id, { locked: !active.locked })} />
          </div>
          <label className="slider">
            <span className="row"><span>Opacity</span><span className="val">{Math.round(active.opacity * 100)}%</span></span>
            <input type="range" min={0} max={100} value={Math.round(active.opacity * 100)}
              onChange={(e) => engine.setLayerProps(active.id, { opacity: Number(e.target.value) / 100 })} />
          </label>
        </div>
      )}

      {selectedIds.length > 1 && (
        <div className="multisel">
          <span>{selectedIds.length} layers selected</span>
          <button className="txt" title="Move, scale or rotate the selected layers together (V)" onClick={() => useApp.getState().setTool('transform')}>Transform</button>
        </div>
      )}

      <div className="layers" ref={listRef}>
        {top.map((l, i) => (
          <div key={l.id}
            className={`layer ${l.id === activeId ? 'on' : selectedIds.includes(l.id) ? 'sel' : ''} ${dragId === l.id ? 'dragging' : ''} ${dropIndex === i ? 'drop-before' : ''} ${dropIndex === top.length && i === top.length - 1 ? 'drop-after' : ''}`}
            onPointerDown={(e) => startDrag(e, l.id)}
            onDoubleClick={() => setEditing(l.id)}>
            <button className={`eye ${l.visible ? '' : 'off'}`} title={l.visible ? 'Hide' : 'Show'}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => engine.setLayerProps(l.id, { visible: !l.visible })}><Icon name={l.visible ? 'eye' : 'eyeOff'} size={16} /></button>
            <div className="thumb">{l.thumb && <img src={l.thumb} alt="" draggable={false} />}</div>
            <div className="layermeta">
              {editing === l.id ? (
                <input className="rename" autoFocus defaultValue={l.name}
                  onPointerDown={(e) => e.stopPropagation()}
                  onBlur={(e) => { engine.setLayerProps(l.id, { name: e.target.value.trim() || l.name }); setEditing(null); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setEditing(null);
                  }} />
              ) : (
                <span className="name">{l.name}</span>
              )}
              <span className="sub">
                {l.blend !== 'normal' && <em>{BLEND_LABEL[l.blend]}</em>}
                {l.opacity < 1 && <em>{Math.round(l.opacity * 100)}%</em>}
                {l.alphaLock && <span title="Transparency locked"><Icon name="alphaLock" size={12} /></span>}
                {l.locked && <span title="Locked"><Icon name="lock" size={12} /></span>}
              </span>
            </div>
          </div>
        ))}
        <div className="layer background">
          <button className={`eye ${paper.visible ? '' : 'off'}`} title={paper.visible ? 'Transparent background' : 'Show paper'}
            onClick={() => engine.setPaper(paper.color, !paper.visible)}><Icon name={paper.visible ? 'eye' : 'eyeOff'} size={16} /></button>
          <label className="thumb paperthumb" style={{ background: paper.visible ? rgbToHex(paper.color) : undefined }} title="Paper colour">
            <input type="color" value={rgbToHex(paper.color)} onChange={(e) => engine.setPaper(hexToRgb(e.target.value), true)} />
          </label>
          <div className="layermeta"><span className="name">Background</span></div>
        </div>
      </div>
    </>
  );

  if (sheet) return <PopupFrame title="Layers" className="pp-layers" actions={<span className="pp-actions">{actions}</span>}>{body}</PopupFrame>;
  return (
    <div className="layerpanel panel">
      <div className="panelhead">
        <b>Layers</b>
        {actions}
        <IconBtn icon="close" label="Close layers" onClick={() => useApp.getState().togglePanel('layers')} />
      </div>
      {body}
    </div>
  );
}
