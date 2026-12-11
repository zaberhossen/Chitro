import { useApp } from './store';

export function Hud() {
  const s = useApp((st) => st.stats);
  if (!s) return null;
  const slow = s.frameMaxMs > 8;
  return (
    <div className="hud panel">
      <div><b>{s.pointerType}</b> p={s.pressure.toFixed(3)} tilt={s.tiltX}/{s.tiltY}</div>
      <div className="meter"><i style={{ width: `${s.pressure * 100}%` }} /></div>
      <div>input {s.sampleHz} Hz · events {s.eventHz} Hz</div>
      <div className={slow ? 'warn' : ''}>frame {s.frameMs.toFixed(2)} ms (max {s.frameMaxMs.toFixed(1)}) · {s.dabsPerFrame} dabs/f</div>
      <div>undo {s.historyMB.toFixed(0)} MB · stroke {s.strokeFormat}</div>
      {s.pressureStuck && <div className="warn">Pressure stuck at 0.5: check the tablet driver / Windows Ink setting</div>}
    </div>
  );
}
