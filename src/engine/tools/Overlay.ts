/**
 * Screen-space SVG layer over the canvas for tool feedback: marquee in
 * progress, transform handles, guides, gradient line. Tools write markup
 * per named group; the overlay never takes pointer events (the engine
 * hit-tests handles itself, so pen input stays on one element).
 */
export class Overlay {
  readonly el: SVGSVGElement;
  private groups = new Map<string, SVGGElement>();

  constructor(parent: HTMLElement) {
    this.el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    Object.assign(this.el.style, {
      position: 'absolute', left: '0', top: '0', width: '100%', height: '100%',
      pointerEvents: 'none', overflow: 'visible', zIndex: '1',
    } satisfies Partial<CSSStyleDeclaration>);
    parent.appendChild(this.el);
  }

  set(id: string, markup: string) {
    let g = this.groups.get(id);
    if (!g) {
      g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.dataset.id = id;
      this.el.appendChild(g);
      this.groups.set(id, g);
    }
    g.innerHTML = markup;
  }

  clear(id: string) {
    this.groups.get(id)?.replaceChildren();
  }

  dispose() {
    this.el.remove();
  }
}

/** "x,y x,y …" for SVG polyline/polygon points. */
export const svgPts = (pts: readonly (readonly [number, number])[]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

/** A path drawn as marching ants (white under black dashes). */
export function antsPath(d: string, closed = true): string {
  const z = closed ? ' Z' : '';
  return `<path d="${d}${z}" fill="none" stroke="#fff" stroke-width="1.5"/>`
    + `<path d="${d}${z}" fill="none" stroke="#111" stroke-width="1.5" stroke-dasharray="5 5" class="ants"/>`;
}

export function pathD(pts: readonly (readonly [number, number])[]): string {
  return pts.length ? 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L') : '';
}
