/** A raw pointer sample in CSS-px screen space. */
export interface RawSample {
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  t: number;
  /** 0 = upright … 1 = lying flat (normalised to the ~60° range tablets report). */
  tilt: number;
  /** Lean direction in screen space, radians (0 = towards +x, clockwise with y down). */
  azimuth: number;
}

/** Usable tilt range of most pens: altitude from 90° (upright) down to ~30°. */
const TILT_RANGE = (60 * Math.PI) / 180;

/** Altitude/azimuth from a PointerEvent (native angles when present, else tiltX/tiltY). */
export function penAngles(e: PointerEvent): { tilt: number; azimuth: number } {
  // A Wacom pen reported as 'mouse' (Chromium on macOS) still carries tilt.
  if (e.pointerType !== 'pen' && !e.tiltX && !e.tiltY) return { tilt: 0, azimuth: 0 };
  const ext = e as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number };
  let altitude: number;
  let azimuth: number;
  if (typeof ext.altitudeAngle === 'number' && typeof ext.azimuthAngle === 'number' && (e.tiltX !== 0 || e.tiltY !== 0 || ext.altitudeAngle !== Math.PI / 2)) {
    altitude = ext.altitudeAngle;
    azimuth = ext.azimuthAngle;
  } else {
    const tx = Math.tan((e.tiltX * Math.PI) / 180);
    const ty = Math.tan((e.tiltY * Math.PI) / 180);
    const len = Math.hypot(tx, ty);
    altitude = len === 0 ? Math.PI / 2 : Math.atan(1 / len);
    azimuth = len === 0 ? 0 : Math.atan2(ty, tx);
  }
  const tilt = Math.min(1, Math.max(0, (Math.PI / 2 - altitude) / TILT_RANGE));
  return { tilt, azimuth };
}

export function toRawSample(e: PointerEvent, rect: DOMRect): RawSample {
  const { tilt, azimuth } = penAngles(e);
  return {
    tilt,
    azimuth,
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
    pressure: e.pressure,
    tiltX: e.tiltX,
    tiltY: e.tiltY,
    twist: e.twist,
    t: e.timeStamp,
  };
}

/** Coalesced samples give the full 200+ Hz pen stream instead of one per frame. */
export function coalesced(e: PointerEvent): PointerEvent[] {
  const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  return list.length ? list : [e];
}

export function predicted(e: PointerEvent): PointerEvent[] {
  return typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents() : [];
}

/** Pen eraser end: `buttons & 32` in Chromium/Safari, `button === 5` on pointerdown in some browsers. */
export function isEraserTip(e: PointerEvent): boolean {
  return e.pointerType === 'pen' && ((e.buttons & 32) !== 0 || e.button === 5);
}
