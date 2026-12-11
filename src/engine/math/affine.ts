/**
 * 2D affine matrix [a, b, c, d, e, f]:
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 * Same layout as DOMMatrix / Canvas2D setTransform.
 */
export type Affine = [number, number, number, number, number, number];

export const identity = (): Affine => [1, 0, 0, 1, 0, 0];

/** Returns m1 * m2 (apply m2 first, then m1). */
export function multiply(m1: Affine, m2: Affine): Affine {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (det === 0) return identity();
  const id = 1 / det;
  return [d * id, -b * id, -c * id, a * id, (c * f - d * e) * id, (b * e - a * f) * id];
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
export const scale = (sx: number, sy = sx): Affine => [sx, 0, 0, sy, 0, 0];
export function rotate(rad: number): Affine {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

/** Apply `op` around screen point (px, py): T(p) * op * T(-p) * m */
export function aroundPoint(m: Affine, op: Affine, px: number, py: number): Affine {
  return multiply(translate(px, py), multiply(op, multiply(translate(-px, -py), m)));
}

/** Column-major mat3 for gl.uniformMatrix3fv */
export function toMat3(m: Affine, out = new Float32Array(9)): Float32Array {
  out[0] = m[0]; out[1] = m[1]; out[2] = 0;
  out[3] = m[2]; out[4] = m[3]; out[5] = 0;
  out[6] = m[4]; out[7] = m[5]; out[8] = 1;
  return out;
}
