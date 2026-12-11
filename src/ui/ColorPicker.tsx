import { useEffect, useRef, useState } from 'react';
import { type HSV, hsvToRgb, rgbToHsv } from '../engine/brush/color';
import type { RGB } from '../engine/brush/types';
import { hexToRgb, rgbToHex } from './store';

/**
 * Saturation/value square + hue strip + hex field. Keeps its own HSV so the
 * hue doesn't jump when saturation or value hits 0.
 */
export function ColorPicker({ color, onChange, onCommit }: {
  color: RGB;
  onChange: (c: RGB) => void;
  /** Called at the end of a drag (for "recent colours"). */
  onCommit: (c: RGB) => void;
}) {
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(color));
  const lastHex = useRef(rgbToHex(color));
  const [hexText, setHexText] = useState(lastHex.current);

  // External change (eyedropper, swatch): adopt it, but keep hue if grey.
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

  const drag = (el: HTMLElement, e: React.PointerEvent, fn: (x: number, y: number) => void) => {
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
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
  return (
    <div className="colorpicker">
      <div
        className="sv"
        style={{ background: hueColor }}
        onPointerDown={(e) => drag(e.currentTarget, e, (x, y) => update([hsv[0], x, 1 - y]))}
      >
        <div className="sv-white" />
        <div className="sv-black" />
        <i className="knob" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: rgbToHex(color) }} />
      </div>
      <div className="hue" onPointerDown={(e) => drag(e.currentTarget, e, (x) => update([x * 360, hsv[1], hsv[2]]))}>
        <i className="knob" style={{ left: `${(h / 360) * 100}%`, background: hueColor }} />
      </div>
      <div className="hexrow">
        <span className="chip" style={{ background: rgbToHex(color) }} />
        <input
          type="text"
          value={hexText}
          spellCheck={false}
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
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </div>
    </div>
  );
}
