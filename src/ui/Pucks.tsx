import { useRef, useState } from 'react';
import { hsvToRgb, rgbToHsv } from '../engine/brush/color';
import { isDirect } from '../engine/brush/types';
import { ColorPicker } from './ColorPicker';
import { fmtSize } from './BrushPanel';
import { activePresetId, rgbToHex, useApp } from './store';

/**
 * Drag-to-adjust helper: relative drag deltas while held; a press with
 * (almost) no movement counts as a tap.
 */
function puckDrag(h: { onDrag: (dx: number, dy: number) => void; onEnd: () => void; onTap: () => void }) {
  return (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      h.onDrag(dx, dy);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (moved) h.onEnd();
      else h.onTap();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
}

export function Pucks() {
  // left, bottom (css px): bottom centre, clear of the side panels and the brush editor.
  const [pos, setPos] = useState(() => ({ x: Math.round(window.innerWidth / 2 - 60), y: 20 }));
  const [readout, setReadout] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const color = useApp((s) => s.color);
  const brush = useApp((s) => s.brushes[activePresetId(s)]);
  // Values at the start of the drag; the gesture is relative to them.
  const startRef = useRef<{ size: number; opacity: number; h: number; s: number; v: number } | null>(null);

  const snapshot = () => {
    const st = useApp.getState();
    const b = st.brushes[activePresetId(st)];
    const [h, s, v] = rgbToHsv(st.color);
    startRef.current = { size: b.size, opacity: b.opacity, h, s, v };
  };

  // Brush puck: → bigger, ← smaller (log scale); ↑ more opaque, ↓ less.
  const endDrag = () => { startRef.current = null; setReadout(null); };
  const brushDown = puckDrag({
    onDrag: (dx, dy) => {
      if (!startRef.current) snapshot();
      const s0 = startRef.current!;
      const size = Math.min(1000, Math.max(1, Math.round(s0.size * Math.exp(dx * 0.012) * 10) / 10));
      const opacity = Math.min(1, Math.max(0.01, s0.opacity - dy / 220));
      useApp.getState().updateBrush({ size, opacity });
      setReadout(`${fmtSize(size)} · ${Math.round(opacity * 100)}%`);
    },
    onEnd: endDrag,
    onTap: () => useApp.getState().set({ editorOpen: !useApp.getState().editorOpen }),
  });

  // Colour puck: → more saturated, ↑ brighter.
  const colorDown = puckDrag({
    onDrag: (dx, dy) => {
      if (!startRef.current) snapshot();
      const s0 = startRef.current!;
      const s = Math.min(1, Math.max(0, s0.s + dx / 220));
      const v = Math.min(1, Math.max(0, s0.v - dy / 220));
      const rgb = hsvToRgb([s0.h, s, v]);
      useApp.getState().setColor(rgb);
      setReadout(`${rgbToHex(rgb)} · S ${Math.round(s * 100)} · B ${Math.round(v * 100)}`);
    },
    onEnd: () => { useApp.getState().setColor(useApp.getState().color, true); endDrag(); },
    onTap: () => setPickerOpen((o) => !o),
  });

  // Grip: move both pucks.
  const gripDown = (e: React.PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, p0 = pos;
    const move = (ev: PointerEvent) => setPos({
      x: Math.max(0, Math.min(window.innerWidth - 140, p0.x + ev.clientX - x0)),
      y: Math.max(0, Math.min(window.innerHeight - 90, p0.y - (ev.clientY - y0))),
    });
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const dot = Math.max(3, Math.min(40, 4 + Math.log2(brush.size) * 5));
  return (
    <div className="pucks" style={{ left: pos.x, bottom: pos.y }}>
      {readout && <div className="puckreadout">{readout}</div>}
      {pickerOpen && (
        <div className="puckpicker panel">
          <ColorPicker color={color} onChange={(c) => useApp.getState().setColor(c)} onCommit={(c) => useApp.getState().setColor(c, true)} />
        </div>
      )}
      <div className="grip" onPointerDown={gripDown} title="Move pucks" />
      <div className="puck brushpuck" onPointerDown={brushDown}
        title={`Brush puck: drag ←→ size, ↑↓ ${isDirect(brush.engine) ? 'strength' : 'opacity'}. Tap: brush editor`}>
        <i style={{ width: dot, height: dot, opacity: Math.max(0.15, brush.opacity) }} />
      </div>
      <div className="puck colorpuck" onPointerDown={colorDown} style={{ background: rgbToHex(color) }}
        title="Colour puck: drag ←→ saturation, ↑↓ brightness. Tap: colour picker" />
    </div>
  );
}
