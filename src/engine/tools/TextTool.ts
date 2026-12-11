import type { Engine } from '../Engine';
import type { ToolHandler } from './types';

type P = [number, number];

/**
 * Click to place a text box, type (Enter = new line), then ⌘Enter, click
 * elsewhere or switch tools to place it. The text becomes a new layer, which
 * the Transform tool can then move / scale / rotate.
 */
export class TextTool implements ToolHandler {
  private ta: HTMLTextAreaElement | null = null;
  private at: P | null = null;

  constructor(private e: Engine) {}

  down(ev: PointerEvent, p: P) {
    ev.preventDefault();
    if (this.ta) { this.commit(); return; }
    this.open(p);
  }
  move() {}
  up() {}
  cancel() {}
  deactivate() { this.commit(); }
  cursor() { return 'text'; }

  redraw() {
    this.place();
  }

  private font(zoom = 1) {
    const o = this.e.toolOpts;
    return `${o.textSize * zoom}px ${o.textFont}`;
  }

  private open(p: P) {
    const ta = document.createElement('textarea');
    ta.className = 'texteditor';
    ta.spellcheck = false;
    ta.rows = 1;
    const [r, g, b] = this.e.color;
    ta.style.color = `rgb(${r * 255}, ${g * 255}, ${b * 255})`;
    ta.addEventListener('keydown', (ev) => {
      ev.stopPropagation(); // typing must not trigger shortcuts
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); this.commit(); }
    });
    ta.addEventListener('input', () => this.place());
    ta.addEventListener('blur', () => setTimeout(() => this.commit(), 0));
    this.e.canvas.parentElement!.appendChild(ta);
    this.ta = ta;
    this.at = p;
    this.place();
    requestAnimationFrame(() => ta.focus());
  }

  /** Keep the editor on the document point, at document scale. */
  private place() {
    const ta = this.ta;
    if (!ta || !this.at) return;
    const v = this.e.viewport;
    const [x, y] = v.docToScreen(...this.at);
    ta.style.left = `${x}px`;
    ta.style.top = `${y}px`;
    ta.style.font = this.font(v.zoom);
    ta.style.lineHeight = '1.2';
    ta.style.height = 'auto';
    ta.style.width = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
    ta.style.width = `${Math.max(20, ta.scrollWidth + 4)}px`;
  }

  private close() {
    const ta = this.ta;
    this.ta = null;
    this.at = null;
    ta?.remove();
  }

  private commit() {
    const ta = this.ta, at = this.at;
    if (!ta || !at) return;
    const text = ta.value.replace(/\s+$/, '');
    this.close();
    if (text.trim()) this.e.addTextLayer(text, at, this.font(), this.e.toolOpts.textSize);
  }
}
