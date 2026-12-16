import { useEffect, useRef, useState } from 'react';
import { type HSV, hsvToRgb, rgbToHsv } from '../engine/brush/color';
import type { RGB } from '../engine/brush/types';
import { COLOR_LIBRARY } from './colorLibrary';
import { hexToRgb, rgbToHex, useApp } from './store';
import { Icon } from './icons';
import { PopupFrame } from './Toolbar';

const SWATCHES = ['#16161a', '#ffffff', '#8a8f98', '#d64545', '#e98b2a', '#f2d13d', '#3fa66b', '#2e7dd7', '#6b4fd8', '#c54fa4', '#6b4a33', '#f1c7a5'];
const RING = 196;     // px, outer diameter
const RING_W = 20;    // ring thickness (finger-sized)
const SQ = Math.floor((RING / 2 - RING_W - 6) * Math.SQRT2); // square inscribed in the ring's hole

/** Colour pop-up: hue ring + saturation/value square, hex, swatches and the marker library. */
export function ColorPanel() {
  const color = useApp((s) => s.color);
  const recent = useApp((s) => s.recentColors);
  const tab = useApp((s) => s.colorTab);
  const { setColor, set } = useApp.getState();
  const hex = rgbToHex(color);
  return (
    <PopupFrame title="Colour" className="pp-color" actions={
      <button className="ib" title="Pick a colour from the canvas (I)" aria-label="Eyedropper"
        onClick={() => { useApp.getState().setTool('eyedropper'); set({ popup: null }); }}><Icon name="eyedropper" size={18} /></button>
    }>
      <ColorWheel color={color} onChange={(c) => setColor(c)} onCommit={(c) => setColor(c, true)} />
      <div className="tabs">
        <button className={tab === 'swatches' ? 'on' : ''} onClick={() => set({ colorTab: 'swatches' })}>Swatches</button>
        <button className={tab === 'library' ? 'on' : ''} onClick={() => set({ colorTab: 'library' })}>Markers</button>
      </div>
      {tab === 'swatches' ? (
        <div className="swatches">
          {[...SWATCHES, ...recent.filter((h) => !SWATCHES.includes(h))].slice(0, 24).map((h) => (
            <button key={h} className={`swatch ${h === hex ? 'on' : ''}`} style={{ background: h }} title={h} aria-label={h} onClick={() => setColor(hexToRgb(h), true)} />
          ))}
        </div>
      ) : (
        <div className="library">
          {COLOR_LIBRARY.map((f) => (
            <div key={f.name} className="libfamily" title={f.name}>
              {f.colors.map((c) => {
                const h = rgbToHex(c.rgb);
                return <button key={c.name} title={`${c.name} ${h}`} className={`swatch ${h === hex ? 'on' : ''}`} style={{ background: h }}
                  onClick={() => setColor(c.rgb, true)} />;
              })}
            </div>
          ))}
        </div>
      )}
    </PopupFrame>
  );
}

/** Hue ring with an inscribed saturation/value square. Keeps its own HSV so grey doesn't lose the hue. */
export function ColorWheel({ color, onChange, onCommit }: { color: RGB; onChange: (c: RGB) => void; onCommit: (c: RGB) => void }) {
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(color));
  const lastHex = useRef(rgbToHex(color));
  const [hexText, setHexText] = useState(lastHex.current);
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;

  useEffect(() => {
    const hex = rgbToHex(color);
    if (hex === lastHex.current) return;
    lastHex.current = hex;
    setHexText(hex);
    setHsv((prev) => {
      const next = rgbToHsv(color);
      if (next[1] === 0 || next[2] === 0) next[0] = prev[0];
      return next;
    });
  }, [color]);

  const update = (next: HSV) => {
    setHsv(next);
    const rgb = hsvToRgb(next);
    lastHex.current = rgbToHex(rgb);
    setHexText(lastHex.current);
    onChange(rgb);
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = e.clientX - cx, dy = e.clientY - cy;
    const mode = Math.hypot(dx, dy) > RING / 2 - RING_W - 3 ? 'ring' : 'square';
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const x = ev.clientX - cx, y = ev.clientY - cy;
      const [h, s, v] = hsvRef.current;
      if (mode === 'ring') {
        update([((Math.atan2(y, x) * 180) / Math.PI + 90 + 360) % 360, s, v]);
      } else {
        const sx = Math.min(1, Math.max(0, x / SQ + 0.5));
        const sy = Math.min(1, Math.max(0, y / SQ + 0.5));
        update([h, sx, 1 - sy]);
      }
    };
    move(e.nativeEvent);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      onCommit(hexToRgb(lastHex.current));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const [h, s, v] = hsv;
  const hueColor = rgbToHex(hsvToRgb([h, 1, 1]));
  const ha = ((h - 90) * Math.PI) / 180;
  const hr = RING / 2 - RING_W / 2;
  return (
    <div className="colorwheel">
      <div className="wheel" style={{ width: RING, height: RING }} onPointerDown={onDown}>
        <div className="ring" style={{ maskImage: `radial-gradient(circle, transparent ${RING / 2 - RING_W}px, #000 ${RING / 2 - RING_W + 0.5}px)` }} />
        <div className="sq" style={{ width: SQ, height: SQ, background: hueColor }}>
          <div className="sv-white" />
          <div className="sv-black" />
          <i className="knob" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: rgbToHex(color) }} />
        </div>
        <i className="knob" style={{ left: RING / 2 + Math.cos(ha) * hr, top: RING / 2 + Math.sin(ha) * hr, background: hueColor }} />
      </div>
      <div className="hexrow">
        <span className="chip" style={{ background: rgbToHex(color) }} />
        <input type="text" value={hexText} spellCheck={false}
          onChange={(e) => {
            setHexText(e.target.value);
            const m = e.target.value.trim().match(/^#?([0-9a-f]{6})$/i);
            if (m) {
              const rgb = hexToRgb(m[1]);
              lastHex.current = rgbToHex(rgb);
              setHsv(rgbToHsv(rgb));
              onChange(rgb);
              onCommit(rgb);
            }
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        <span className="hsv">H {Math.round(h)} · S {Math.round(s * 100)} · V {Math.round(v * 100)}</span>
      </div>
    </div>
  );
}
