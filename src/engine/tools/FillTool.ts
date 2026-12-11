import type { Engine } from '../Engine';
import type { ToolHandler } from './types';

type P = [number, number];

/**
 * Flood fill (click) or linear / radial gradient (drag from the colour end
 * to the transparent end). Both respect the selection and alpha lock.
 */
export class FillTool implements ToolHandler {
  private a: P | null = null;
  private b: P | null = null;

  constructor(private e: Engine) {}

  down(_ev: PointerEvent, p: P) {
    if (this.e.toolOpts.fillKind === 'flood') {
      void this.e.floodFill(p);
      return;
    }
    this.a = p;
    this.b = p;
  }

  move(_ev: PointerEvent, p: P) {
    if (!this.a) return;
    this.b = p;
    this.e.previewGradient(this.a, this.b, this.e.toolOpts.fillKind === 'radial');
    this.draw();
  }

  up() {
    if (!this.a || !this.b) return;
    const [a, b] = [this.a, this.b];
    this.reset();
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.e.viewport.zoom < 3) return this.e.endPreview(false);
    this.e.endPreview(true);
  }

  cancel() {
    if (this.a) this.e.endPreview(false);
    this.reset();
  }

  key(ev: KeyboardEvent) {
    if (ev.key === 'Escape' && this.a) { this.cancel(); return true; }
    return false;
  }

  deactivate() { this.cancel(); }
  redraw() { this.draw(); }

  private reset() {
    this.a = this.b = null;
    this.e.overlay.clear('fill');
  }

  private draw() {
    if (!this.a || !this.b) return this.e.overlay.clear('fill');
    const v = this.e.viewport;
    const [ax, ay] = v.docToScreen(...this.a);
    const [bx, by] = v.docToScreen(...this.b);
    this.e.overlay.set('fill', `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#000" stroke-width="3" opacity=".5"/>`
      + `<line x1="${ax}" y1="${ay}" x2="${bx}" y2="${by}" stroke="#fff" stroke-width="1.5"/>`
      + `<circle cx="${ax}" cy="${ay}" r="5" fill="#fff" stroke="#000"/><circle cx="${bx}" cy="${by}" r="5" fill="none" stroke="#fff" stroke-width="1.5"/>`);
  }
}
