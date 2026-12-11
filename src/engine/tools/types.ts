/** A non-brush tool. Points are in document px. */
export interface ToolHandler {
  down(e: PointerEvent, p: [number, number]): void;
  move(e: PointerEvent, p: [number, number]): void;
  up(e: PointerEvent, p: [number, number]): void;
  /** The pointer was cancelled / tool interrupted. */
  cancel(): void;
  /** Keyboard while the tool is active; true = handled. */
  key?(e: KeyboardEvent): boolean;
  /** Hover (no button pressed), for cursors / handle highlights. */
  hover?(p: [number, number]): void;
  /** The view changed: redraw screen-space overlay. */
  redraw?(): void;
  /** Another tool was picked. */
  deactivate?(): void;
  /** CSS cursor for the canvas. */
  cursor?(): string;
}
