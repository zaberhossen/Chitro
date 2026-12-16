import { useEffect, useMemo, useRef, useState } from 'react';
import { hsvToRgb, rgbToHsv } from '../engine/brush/color';
import { BRUSH_PRESETS, ERASER_PRESETS } from '../engine/brush/presets';
import { isDirect } from '../engine/brush/types';
import { DabPreview, fmtSize, sizeToSlider, sliderToSize } from './BrushPanel';
import { ColorPanel } from './ColorEditor';
import { Icon } from './icons';
import { runAction } from './shortcuts';
import { activePresetId, rgbToHex, useApp } from './store';

// Geometry (px). Two rings around a colour disc:
//   centre disc   0 … C        colour (tap: picker, drag: saturation / brightness)
//   inner ring    I0 … I1      size · opacity · steady dials (drag around the ring)
//   outer ring    O0 … O1      brush slots: pinned first, then recently used
const C = 30;
const I0 = 38, I1 = 66;
const O0 = 72, O1 = 110;
const OM = (O0 + O1) / 2;
const SLOTS = 8;
const SLOT_R = 17;
const DIAL_SPAN = (100 * Math.PI) / 180;
/** Drag this far around the ring to sweep a dial's whole range (finer than the arc itself). */
const DIAL_TRAVEL = 1.5 * Math.PI;
const TRACK_R = I1 - 6; // dial track radius
const LABEL_R = I0 + 2;

type DialId = 'size' | 'opacity' | 'steady';
/** Dial centres (0 = up, clockwise). */
const DIALS: { id: DialId; at: number; label: string }[] = [
  { id: 'size', at: (-60 * Math.PI) / 180, label: 'Size' },
  { id: 'opacity', at: (60 * Math.PI) / 180, label: 'Opacity' },
  { id: 'steady', at: Math.PI, label: 'Steady' },
];

const PRESET_NAME = new Map([...BRUSH_PRESETS, ...ERASER_PRESETS].map((p) => [p.id, p.name]));

const polar = (r: number, a: number): [number, number] => [Math.sin(a) * r, -Math.cos(a) * r];
const fmt = (n: number) => n.toFixed(2);

/** Annular arc path from angle a0 to a1 (clockwise). */
function arc(r0: number, r1: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(r1, a0), [x1, y1] = polar(r1, a1), [x2, y2] = polar(r0, a1), [x3, y3] = polar(r0, a0);
  return `M${fmt(x0)} ${fmt(y0)} A${r1} ${r1} 0 ${large} 1 ${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)} A${r0} ${r0} 0 ${large} 0 ${fmt(x3)} ${fmt(y3)} Z`;
}

/** Centre-line arc (for strokes). */
function line(r: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
  return `M${fmt(x0)} ${fmt(y0)} A${r} ${r} 0 ${large} 1 ${fmt(x1)} ${fmt(y1)}`;
}

/** Centre-line arc drawn anticlockwise (a0 > a1), so text along it reads upright at the bottom. */
function lineCCW(r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
  return `M${fmt(x0)} ${fmt(y0)} A${r} ${r} 0 0 0 ${fmt(x1)} ${fmt(y1)}`;
}

/** Dial value as 0…1 and back. */
function dialGet(id: DialId): number {
  const s = useApp.getState();
  const b = s.brushes[activePresetId(s)];
  if (id === 'size') return sizeToSlider(b.size) / 1000;
  if (id === 'opacity') return b.opacity;
  return s.stabilizer / 100;
}
function dialSet(id: DialId, v: number) {
  const s = useApp.getState();
  v = Math.min(1, Math.max(0, v));
  if (id === 'size') s.updateBrush({ size: sliderToSize(v * 1000) });
  else if (id === 'opacity') s.updateBrush({ opacity: Math.max(0.01, Math.round(v * 100) / 100) });
  else s.set({ stabilizer: Math.round(v * 100) });
}
function dialText(id: DialId): string {
  const s = useApp.getState();
  const b = s.brushes[activePresetId(s)];
  if (id === 'size') return fmtSize(b.size);
  if (id === 'opacity') return `${Math.round(b.opacity * 100)}%`;
  return s.stabilizer ? String(s.stabilizer) : 'Off';
}

/**
 * Tool wheel (replaces the two pucks). Drag the wheel's rim to move it;
 * double-click the rim to collapse it to the colour and settings rings.
 * Brush slots: tap to use, right-click or long-press to pin / unpin.
 */
export function ToolWheel() {
  const color = useApp((s) => s.color);
  const tool = useApp((s) => s.tool);
  const activeId = useApp(activePresetId);
  const brushes = useApp((s) => s.brushes);
  const custom = useApp((s) => s.customPresets);
  const recent = useApp((s) => s.recentBrushes);
  const pinned = useApp((s) => s.pinnedBrushes);
  const stabilizer = useApp((s) => s.stabilizer);
  const compact = useApp((s) => s.wheelCompact);
  const brush = brushes[activeId];

  const R = compact ? I1 + 10 : O1;
  // Centre of the wheel, in css px from the bottom-left of the canvas area.
  // Starts in the bottom-right corner (out of the way of the tool rail); drag the rim to move it.
  const [pos, setPos] = useState(() => ({ x: window.innerWidth - O1 - 28, y: O1 + 28 }));
  const popup = useApp((s) => s.popup);
  const [win, setWin] = useState(() => [window.innerWidth, window.innerHeight]);
  useEffect(() => {
    const on = () => setWin([window.innerWidth, window.innerHeight]);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  // Keep the wheel on screen when the window shrinks / rotates.
  useEffect(() => {
    setPos((p) => ({ x: Math.max(R, Math.min(win[0] - R, p.x)), y: Math.max(R, Math.min(win[1] - R, p.y)) }));
  }, [win, R]);
  const [readout, setReadout] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const name = (id: string) => PRESET_NAME.get(id) ?? custom.find((c) => c.id === id)?.name ?? id;
  const slots = useMemo(() => {
    const ok = (id: string) => !!brushes[id];
    // Pinned first, then recent; the active brush is appended only if it isn't there yet.
    const list = [...pinned.filter(ok), ...[...recent, activeId].filter((id) => ok(id) && !pinned.includes(id))];
    return [...new Set(list)].slice(0, SLOTS);
  }, [pinned, recent, activeId, brushes]);

  const centre = () => {
    const r = rootRef.current!.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2] as const;
  };

  // ── rim: move / collapse ──
  const rimDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, p0 = pos;
    const move = (ev: PointerEvent) => setPos({
      x: Math.max(R, Math.min(window.innerWidth - R, p0.x + ev.clientX - x0)),
      y: Math.max(R, Math.min(window.innerHeight - R, p0.y - (ev.clientY - y0))),
    });
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // ── dials: drag around the ring like a knob; one full dial span = whole range ──
  const dialDown = (id: DialId) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as unknown as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const [cx, cy] = centre();
    const ang = (x: number, y: number) => Math.atan2(x - cx, -(y - cy));
    let last = ang(e.clientX, e.clientY);
    let v = dialGet(id);
    setReadout(`${DIALS.find((d) => d.id === id)!.label} ${dialText(id)}`);
    const move = (ev: PointerEvent) => {
      const a = ang(ev.clientX, ev.clientY);
      let da = a - last;
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      last = a;
      // The bottom dial reads left → right on screen, which is anticlockwise there.
      const dir = id === 'steady' ? -1 : 1;
      v += ((dir * da) / DIAL_TRAVEL) * (ev.shiftKey ? 0.2 : 1);
      v = Math.min(1, Math.max(0, v));
      dialSet(id, v);
      setReadout(`${DIALS.find((d) => d.id === id)!.label} ${dialText(id)}`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setReadout(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // ── colour disc: tap = picker, drag = saturation (→) / brightness (↑) ──
  const colorDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as unknown as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY;
    const [h, s0, v0] = rgbToHsv(useApp.getState().color);
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const s = Math.min(1, Math.max(0, s0 + dx / 220));
      const v = Math.min(1, Math.max(0, v0 - dy / 220));
      const rgb = hsvToRgb([h, s, v]);
      useApp.getState().setColor(rgb);
      setReadout(`${rgbToHex(rgb)} · S ${Math.round(s * 100)} · B ${Math.round(v * 100)}`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (moved) useApp.getState().setColor(useApp.getState().color, true);
      else useApp.getState().togglePopup('color');
      setReadout(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  // ── brush slots: tap = use, long-press / right-click = pin ──
  const slotDown = (id: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const el = e.currentTarget as unknown as HTMLElement;
    let long = false;
    const t = window.setTimeout(() => { long = true; useApp.getState().togglePinBrush(id); }, 480);
    const up = () => {
      clearTimeout(t);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      if (long) return;
      const st = useApp.getState();
      // Tap the brush you're already using to open the brushes (Concepts-style).
      if (id === activePresetId(st) && (st.tool === 'brush' || st.tool === 'eraser')) st.togglePopup('brushes');
      else st.selectPreset(id, true);
    };
    const cancel = () => { clearTimeout(t); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
  };

  const S = R * 2 + 4;
  const step = (2 * Math.PI) / SLOTS;
  const label = readout ?? hover;

  return (
    <div ref={rootRef} data-popup className={`toolwheel ${compact ? 'compact' : ''}`} style={{ left: pos.x - S / 2, bottom: pos.y - S / 2, width: S, height: S }}>
      {label && <div className="tw-readout" style={{ bottom: S + 6 }}>{label}</div>}
      {popup === 'color' && <div className="tw-pop" style={colorCardStyle(pos, S, win)}><ColorPanel /></div>}
      <div className="tw-disc" style={{ width: R * 2, height: R * 2 }} />
      <svg width={S} height={S} viewBox={`${-S / 2} ${-S / 2} ${S} ${S}`} className="tw-svg">
        {/* rim: grab to move, double-click to collapse */}
        <circle r={R - 0.5} className="tw-rim" onPointerDown={rimDown}
          onDoubleClick={() => useApp.getState().set({ wheelCompact: !compact })}>
          <title>Drag to move · double-click to {compact ? 'expand' : 'collapse'}</title>
        </circle>
        {!compact && <circle r={O0 - 3} className="tw-divider" />}

        {/* inner ring: dials */}
        {DIALS.map((d) => {
          const a0 = d.at - DIAL_SPAN / 2, a1 = d.at + DIAL_SPAN / 2;
          const v = d.id === 'size' ? sizeToSlider(brush.size) / 1000 : d.id === 'opacity' ? brush.opacity : stabilizer / 100;
          // The bottom dial reads left → right on screen: fill from its left end.
          const flip = d.id === 'steady';
          const fill = flip ? line(TRACK_R, a1 - (a1 - a0) * v, a1) : line(TRACK_R, a0, a0 + (a1 - a0) * v);
          // Label path: always runs left → right on screen so the text is upright.
          const lp = flip ? lineCCW(LABEL_R + 3, a1, a0) : line(LABEL_R, a0, a1);
          const [kx, ky] = polar(TRACK_R, flip ? a1 - (a1 - a0) * v : a0 + (a1 - a0) * v);
          const tip = `${d.label === 'Opacity' && isDirect(brush.engine) ? 'Strength' : d.label}: drag around the ring (Shift = fine)`;
          return (
            <g key={d.id} className="tw-dial" onPointerDown={dialDown(d.id)}
              onPointerEnter={() => setHover(`${d.label} ${dialText(d.id)}`)} onPointerLeave={() => setHover(null)}>
              <title>{tip}</title>
              <path d={arc(I0, I1, a0, a1)} className="tw-dial-hit" />
              <path d={line(TRACK_R, a0, a1)} className="tw-dial-track" />
              {v > 0.002 && <path d={fill} className="tw-dial-fill" />}
              <circle cx={kx} cy={ky} r={6} className="tw-dial-knob" />
              <path id={`twl-${d.id}`} d={lp} fill="none" stroke="none" />
              <text className="tw-dial-label" dominantBaseline="central">
                <textPath href={`#twl-${d.id}`} startOffset="50%" textAnchor="middle">
                  {d.id === 'size' ? 'SIZE' : d.id === 'opacity' ? (isDirect(brush.engine) ? 'STRENGTH' : 'OPACITY') : 'STEADY'}
                </textPath>
              </text>
            </g>
          );
        })}

        {/* centre: colour */}
        <circle r={C + 3} className="tw-color-ring" />
        <circle r={C} fill={rgbToHex(color)} className="tw-color" onPointerDown={colorDown}>
          <title>Colour: tap for the picker · drag → saturation, ↑ brightness</title>
        </circle>
      </svg>

      {/* outer ring: brush slots */}
      {!compact && Array.from({ length: SLOTS }, (_, i) => {
        const id = slots[i];
        const [x, y] = polar(OM, i * step);
        const style = { left: S / 2 + x - SLOT_R, top: S / 2 + y - SLOT_R, width: SLOT_R * 2, height: SLOT_R * 2 };
        if (!id) return <button key={`e${i}`} className="tw-slot empty" style={style} title="Open the brushes: used brushes fill these slots"
          onClick={() => useApp.getState().togglePopup('brushes')} />;
        const pin = pinned.includes(id);
        const on = id === activeId && (tool === 'brush' || tool === 'eraser');
        return (
          <button key={id} className={`tw-slot ${on ? 'on' : ''} ${pin ? 'pinned' : ''}`} style={style}
            onPointerDown={slotDown(id)}
            onContextMenu={(e) => { e.preventDefault(); useApp.getState().togglePinBrush(id); }}
            onPointerEnter={() => setHover(`${name(id)}${pin ? ' · pinned' : ''}`)} onPointerLeave={() => setHover(null)}
            title={`${name(id)} · right-click or long-press to ${pin ? 'unpin' : 'pin'}`}>
            <DabPreview s={brushes[id]} />
            {pin && <span className="tw-pin" />}
          </button>
        );
      })}

      {/* undo / redo on the rim */}
      {!compact && (
        <>
          <button className="tw-mini" style={miniStyle(S, 228)} title="Undo (⌘Z)" onPointerDown={(e) => e.stopPropagation()} onClick={() => runAction('undo')}><Icon name="undo" size={15} /></button>
          <button className="tw-mini" style={miniStyle(S, 132)} title="Redo (⇧⌘Z)" onPointerDown={(e) => e.stopPropagation()} onClick={() => runAction('redo')}><Icon name="redo" size={15} /></button>
        </>
      )}
    </div>
  );
}

/** Colour card next to the wheel: above it when there's room, otherwise beside it. */
const CARD_W = 268, CARD_H = 420;
function colorCardStyle(pos: { x: number; y: number }, S: number, [w, h]: number[]): React.CSSProperties {
  const half = S / 2;
  const left = Math.max(8, Math.min(w - CARD_W - 8, pos.x - CARD_W / 2)) - (pos.x - half);
  if (h - (pos.y + half) > CARD_H + 60) return { left, bottom: S + 8 };
  const side = pos.x > w / 2 ? { right: S + 4 } : { left: S + 4 };
  const screenBottom = Math.max(8, Math.min(h - CARD_H - 56, pos.y - CARD_H / 2));
  return { ...side, bottom: screenBottom - (pos.y - half) };
}

/** Small round button just outside the rim at `deg` (0 = up, clockwise). */
function miniStyle(S: number, deg: number): React.CSSProperties {
  const [x, y] = polar(O1 + 16, (deg * Math.PI) / 180);
  return { left: S / 2 + x - 15, top: S / 2 + y - 15 };
}
