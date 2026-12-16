import { useSyncExternalStore } from 'react';

/** Phones (portrait or landscape) get the compact layout: bottom bar + sheets, no tool wheel. */
const PHONE = '(max-width: 640px), (max-height: 520px)';

function subscribe(cb: () => void) {
  const mq = matchMedia(PHONE);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}

export const isPhone = () => matchMedia(PHONE).matches;

export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone);
}
