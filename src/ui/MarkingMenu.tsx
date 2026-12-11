import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { ACTION_BY_ID, runAction } from './shortcuts';
import { useApp } from './store';

/** Clockwise from the top. Direction (not distance) picks the item, so a quick flick works. */
const ITEMS = ['brush', 'eraser', 'eyedropper', 'fill', 'select', 'transform', 'undo', 'redo'];
const R = 88;
const DEAD = 22;

/**
 * Radial marking menu. Hold Q (rebindable), flick toward an item and release.
 * A quick tap leaves it open for a click instead.
 */
export function MarkingMenu() {
  const m = useApp((s) => s.marking);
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
  const x = Math.min(innerWidth - R - 40, Math.max(R + 40, m.x));
  const y = Math.min(innerHeight - R - 40, Math.max(R + 40, m.y));
  return (
    <div className="marking" style={{ left: x, top: y }}>
      <svg className="marking-ring" width={R * 2 + 80} height={R * 2 + 80} viewBox={`${-R - 40} ${-R - 40} ${R * 2 + 80} ${R * 2 + 80}`}>
        <circle r={R} className="ring" />
        <circle r={DEAD} className="hub" />
        {hot >= 0 && (() => {
          const a = (hot * 2 * Math.PI) / ITEMS.length;
          return <line x1={0} y1={0} x2={Math.sin(a) * (R - 22)} y2={-Math.cos(a) * (R - 22)} className="ray" />;
        })()}
      </svg>
      {ITEMS.map((id, i) => {
        const a = (i * 2 * Math.PI) / ITEMS.length;
        const act = ACTION_BY_ID.get(id)!;
        return (
          <div key={id} className={`marking-item ${hot === i ? 'hot' : ''}`}
            style={{ transform: `translate(${Math.sin(a) * R}px, ${-Math.cos(a) * R}px) translate(-50%, -50%)` }}>
            {act.icon && <Icon name={act.icon} size={20} />}
            <span>{act.label}</span>
          </div>
        );
      })}
    </div>
  );
}
