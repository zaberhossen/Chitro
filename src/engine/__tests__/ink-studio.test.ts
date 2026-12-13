import { describe, expect, it } from 'vitest';
import { BASE_BRUSH, BRUSH_PRESETS, ERASER_PRESETS } from '../brush/presets';
import { generateStamps, STAMP_IDS, STAMP_SIZE } from '../brush/stamps';

describe('Ink Studio brushes', () => {
  const ink = BRUSH_PRESETS.filter((p) => p.category === 'Ink Studio');

  it('ships a full set with unique ids', () => {
    expect(ink.length).toBe(14);
    const ids = [...BRUSH_PRESETS, ...ERASER_PRESETS].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('screened brushes build up with max, so overlaps keep one even dot pattern', () => {
    for (const p of ink.filter((b) => b.settings.screen !== 'none')) {
      expect(p.settings.buildup, p.name).toBe('max');
      expect(p.settings.screenSize, p.name).toBeGreaterThanOrEqual(2);
    }
  });

  it('every preset has the new texture fields with sane values', () => {
    for (const p of BRUSH_PRESETS) {
      expect(['none', 'dots', 'lines']).toContain(p.settings.screen);
      expect(p.settings.edgeNoise).toBeGreaterThanOrEqual(0);
      expect(p.settings.edgeNoise).toBeLessThanOrEqual(1);
      expect(p.settings.speckle).toBeGreaterThanOrEqual(0);
      expect(p.settings.speckle).toBeLessThanOrEqual(1);
    }
    expect(BASE_BRUSH.screen).toBe('none');
  });

  it('generates one non-empty mask per stamp, including chisel, splat, comb and specks', () => {
    const masks = generateStamps();
    expect(masks.length).toBe(STAMP_IDS.length);
    for (const [i, m] of masks.entries()) {
      expect(m.length, STAMP_IDS[i]).toBe(STAMP_SIZE * STAMP_SIZE);
      const ink = m.reduce((n, v) => n + (v > 128 ? 1 : 0), 0) / m.length;
      expect(ink, STAMP_IDS[i]).toBeGreaterThan(0.01);
      expect(ink, STAMP_IDS[i]).toBeLessThan(0.9);
    }
  });
});
