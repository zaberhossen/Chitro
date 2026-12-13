import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { ACTION_BY_ID, runAction } from './shortcuts';
import { useApp } from './store';

/** Clockwise from the top. Direction (not distance) picks the item, so a quick flick works. */
const ITEMS = ['brush', 'eraser', 'eyedropper', 'fill', 'select', 'transform', 'undo', 'redo'];
const RO = 116; // ring outer radius
const RI = 46;  // ring inner radius (hub)
const RM = (RO + RI + 4) / 2; // icon radius
const DEAD = 22;

/**
 * Radial marking menu. Hold Q (rebindable), flick toward an item and release.
 * A quick tap leaves it open for a click instead.
 */
export function MarkingMenu() {
  const m = useApp((s) => s.marking);
  const tool = useApp((s) => s.tool);
  const [hot, setHot] = useState(-1);
  const hotRef = useRef(-1);
  const opened = useRef(0);

  useEffect(() => {
    if (!m) return;
    opened.current = performance.now();
    hotRef.current = -1;
    setHot(-1);
    const pick = (x: number, y: number) => {
      const dx = x - m.x, dy = y - m.y;
      let i = -1;
      if (Math.hypot(dx, dy) > DEAD) {
        const a = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI); // 0 = up, clockwise
        i = Math.round(a / ((2 * Math.PI) / ITEMS.length)) % ITEMS.length;
      }
      hotRef.current = i;
      setHot(i);
    };
    const move = (e: PointerEvent) => pick(e.clientX, e.clientY);
    const close = () => useApp.getState().set({ marking: null });
    const choose = () => {
      const i = hotRef.current;
      close();
      if (i >= 0) runAction(ITEMS[i]);
    };
    const release = () => {
      // Quick tap with no flick: stay open and wait for a click.
      if (hotRef.current < 0 && performance.now() - opened.current < 350) {
        useApp.getState().set({ marking: { ...m, held: false } });
        return;
      }
      choose();
    };
    const down = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      pick(e.clientX, e.clientY);
      choose();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('marking-release', release);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('marking-release', release);
    };
  }, [m]);

  if (!m) return null;
  const x = Math.min(innerWidth - RO - 16, Math.max(RO + 16, m.x));
  const y = Math.min(innerHeight - RO - 16, Math.max(RO + 16, m.y));
  const n = ITEMS.length;
  const step = (2 * Math.PI) / n;
  const hotAct = hot >= 0 ? ACTION_BY_ID.get(ITEMS[hot]) : undefined;
  const S = RO * 2 + 8;
  return (
    <div className="marking" style={{ left: x, top: y }}>
      <div className="marking-shadow" style={{ width: RO * 2, height: RO * 2 }} />
      <div className="marking-disc" style={{ width: RO * 2, height: RO * 2 }} />
      <svg className="marking-ring" width={S} height={S} viewBox={`${-S / 2} ${-S / 2} ${S} ${S}`}>
        {ITEMS.map((id, i) => (
          <path key={id} d={wedge(i * step, step)} className={`seg ${hot === i ? 'hot' : ''}`} />
        ))}
        <circle r={RO - 0.5} className="rim" />
        <circle r={RI} className="hub" />
      </svg>
      {ITEMS.map((id, i) => {
        const a = i * step;
        const act = ACTION_BY_ID.get(id)!;
        return (
          <div key={id} className={`marking-icon ${hot === i ? 'hot' : ''} ${id === tool ? 'cur' : ''}`}
            style={{ transform: `translate(${Math.sin(a) * RM}px, ${-Math.cos(a) * RM}px) translate(-50%, -50%)` }}>
            {act.icon && <Icon name={act.icon} size={22} />}
          </div>
        );
      })}
      <div className="marking-label">{hotAct ? hotAct.label : ''}</div>
    </div>
  );
}

/** Annular sector centred on angle `a` (0 = up, clockwise), with a small gap between sectors. */
function wedge(a: number, step: number): string {
  const gap = 0.035;
  const a0 = a - step / 2 + gap, a1 = a + step / 2 - gap;
  const g = 0.035 * (RO / RI); // keep the gap roughly constant in px on the inner edge
  const b0 = a - step / 2 + g, b1 = a + step / 2 - g;
  const p = (r: number, t: number) => `${(Math.sin(t) * r).toFixed(2)} ${(-Math.cos(t) * r).toFixed(2)}`;
  return `M${p(RO, a0)} A${RO} ${RO} 0 0 1 ${p(RO, a1)} L${p(RI + 4, b1)} A${RI + 4} ${RI + 4} 0 0 0 ${p(RI + 4, b0)} Z`;
}
