/**
 * Undo/redo stack with a memory budget. Each entry owns resources (tile
 * references) and says roughly how many bytes it keeps alive. When the budget
 * is exceeded, the oldest entries are disposed first.
 */
export interface HistoryEntry {
  bytes: number;
  undo(): void;
  redo(): void;
  /**
   * Release resources. `applied` tells whether the entry's effect is currently
   * in the document: true when evicted from the bottom of the stack, false when
   * dropped from the redo branch.
   */
  dispose(applied: boolean): void;
  /** Consecutive pushes with the same key within `mergeMs` are merged (slider drags). */
  mergeKey?: string;
  /** Called on the existing entry with the new one; should adopt its "after" state. */
  merge?(next: HistoryEntry): void;
}

export class History {
  private entries: HistoryEntry[] = [];
  /** Number of entries currently applied (entries[0..index-1]). */
  private index = 0;
  private bytes = 0;
  private lastPush = 0;

  constructor(
    private budgetBytes = 1024 * 1024 * 1024,
    private maxSteps = 200,
    private onChange: () => void = () => {},
    private mergeMs = 1200,
  ) {}

  get canUndo() {
    return this.index > 0;
  }

  get canRedo() {
    return this.index < this.entries.length;
  }

  get usedBytes() {
    return this.bytes;
  }

  get length() {
    return this.entries.length;
  }

  push(e: HistoryEntry) {
    const now = performance.now();
    const top = this.entries[this.index - 1];
    const canMerge = e.mergeKey && top?.mergeKey === e.mergeKey && top.merge && now - this.lastPush < this.mergeMs
      && this.index === this.entries.length;
    this.lastPush = now;
    if (canMerge) {
      top.merge!(e);
      e.dispose(false);
      this.onChange();
      return;
    }
    // Drop the redo branch.
    for (const r of this.entries.splice(this.index)) this.drop(r, false);
    this.entries.push(e);
    this.bytes += e.bytes;
    this.index = this.entries.length;
    while (this.entries.length > 1 && (this.bytes > this.budgetBytes || this.entries.length > this.maxSteps)) {
      this.drop(this.entries.shift()!, true);
      this.index--;
    }
    this.onChange();
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    this.entries[--this.index].undo();
    this.lastPush = 0;
    this.onChange();
    return true;
  }

  redo(): boolean {
    if (!this.canRedo) return false;
    this.entries[this.index++].redo();
    this.lastPush = 0;
    this.onChange();
    return true;
  }

  clear() {
    this.entries.forEach((e, i) => this.drop(e, i < this.index));
    this.entries = [];
    this.index = 0;
    this.onChange();
  }

  private drop(e: HistoryEntry, applied: boolean) {
    this.bytes -= e.bytes;
    e.dispose(applied);
  }
}
