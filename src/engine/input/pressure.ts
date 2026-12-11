/**
 * Pressure response curve, like the "feel" slider in tablet drivers.
 * firmness < 1 → light touch already gives a strong line (soft pen)
 * firmness > 1 → you have to press harder (firm pen)
 * Implemented as a 1-D cubic Bézier through (0,0) and (1,1), with control points
 * pulled toward the top-left or bottom-right corner. That shape is smoother
 * near 0 than a plain power curve.
 */
export class PressureCurve {
  private lut = new Float32Array(1025);

  constructor(firmness = 1, minPressure = 0) {
    this.set(firmness, minPressure);
  }

  set(firmness: number, minPressure = 0) {
    // Map firmness (0.25..4, log scale) to a control offset in -0.45..0.45.
    const k = Math.max(-1, Math.min(1, Math.log2(firmness) / 2)) * 0.45;
    // Clamped to the unit square so x(t) stays monotonic and y stays in 0..1.
    const cl = (v: number) => Math.min(1, Math.max(0, v));
    const c1x = cl(0.33 + k), c1y = cl(0.33 - k);
    const c2x = cl(0.66 + k), c2y = cl(0.66 - k);
    // Sample the parametric curve and invert x → y into a LUT.
    const N = 2048;
    const xs = new Float32Array(N + 1);
    const ys = new Float32Array(N + 1);
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const u = 1 - t;
      xs[i] = 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t;
      ys[i] = 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t;
    }
    let j = 0;
    for (let i = 0; i < this.lut.length; i++) {
      const x = i / (this.lut.length - 1);
      while (j < N && xs[j + 1] < x) j++;
      const span = xs[j + 1] - xs[j] || 1;
      const f = Math.min(1, Math.max(0, (x - xs[j]) / span));
      const y = ys[j] + (ys[Math.min(N, j + 1)] - ys[j]) * f;
      this.lut[i] = minPressure + (1 - minPressure) * y;
    }
  }

  map(p: number): number {
    const x = Math.min(1, Math.max(0, p)) * (this.lut.length - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = this.lut[i];
    const b = this.lut[Math.min(this.lut.length - 1, i + 1)];
    return a + (b - a) * f;
  }
}
