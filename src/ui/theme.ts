import { useEffect, useState } from 'react';
import type { RGB } from '../engine/brush/types';
import { useApp } from './store';

/** 'system' resolved through prefers-color-scheme. */
export function useResolvedTheme(): 'dark' | 'light' {
  const theme = useApp((s) => s.theme);
  const [sysLight, setSysLight] = useState(() => matchMedia('(prefers-color-scheme: light)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const on = () => setSysLight(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const resolved = theme === 'system' ? (sysLight ? 'light' : 'dark') : theme;
  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'light' ? '#e7e7eb' : '#141416');
  }, [resolved]);
  return resolved;
}

/** The --desk colour of the current theme, as linear-ish 0..1 RGB for the engine. */
export function deskColor(): RGB {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--desk').trim();
  const n = parseInt(v.replace('#', ''), 16);
  if (!Number.isFinite(n)) return [0.08, 0.08, 0.09];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
