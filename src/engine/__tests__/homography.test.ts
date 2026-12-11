import { describe, expect, it } from 'vitest';
import { apply3, inv3, isConvex, rectToQuad, type Pt } from '../math/homography';

const close = (a: Pt, b: Pt) => { expect(a[0]).toBeCloseTo(b[0], 6); expect(a[1]).toBeCloseTo(b[1], 6); };

describe('homography', () => {
  it('maps rect corners onto an affine quad', () => {
    const q: Pt[] = [[10, 20], [110, 20], [110, 70], [10, 70]];
    const H = rectToQuad(50, 25, q);
    close(apply3(H, 0, 0), q[0]); close(apply3(H, 50, 0), q[1]); close(apply3(H, 50, 25), q[2]); close(apply3(H, 0, 25), q[3]);
    close(apply3(H, 25, 12.5), [60, 45]);
  });
  it('maps corners onto a perspective quad and inverts', () => {
    const q: Pt[] = [[0, 0], [200, 30], [180, 160], [20, 120]];
    const H = rectToQuad(64, 48, q);
    close(apply3(H, 64, 48), q[2]);
    close(apply3(H, 0, 48), q[3]);
    const Hi = inv3(H);
    close(apply3(Hi, ...apply3(H, 17, 33)), [17, 33]);
  });
  it('detects convex quads', () => {
    expect(isConvex([[0, 0], [10, 0], [10, 10], [0, 10]])).toBe(true);
    expect(isConvex([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(false);
  });
});
