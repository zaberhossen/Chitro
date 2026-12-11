import { describe, expect, it } from 'vitest';
import { DocumentModel, TILE, type TileRefs } from '../document/Document';
import { History } from '../history/History';

class FakeRefs implements TileRefs {
  refs = new Map<number, number>();
  retain(s: number) { this.refs.set(s, (this.refs.get(s) ?? 0) + 1); }
  release(s: number) {
    const n = (this.refs.get(s) ?? 0) - 1;
    if (n < 0) throw new Error(`double free of slice ${s}`);
    if (n === 0) this.refs.delete(s); else this.refs.set(s, n);
  }
  get live() { return this.refs.size; }
}

describe('DocumentModel', () => {
  it('computes tile grid and tiles in a rect', () => {
    const d = new DocumentModel(1000, 600, new FakeRefs());
    expect(d.tilesX).toBe(Math.ceil(1000 / TILE));
    expect(d.tilesY).toBe(Math.ceil(600 / TILE));
    expect(d.tilesInRect(0, 0, 1, 1)).toEqual([d.tileKey(0, 0)]);
    expect(d.tilesInRect(250, 250, 10, 10).length).toBe(4);
    expect(d.tilesInRect(-50, -50, 5000, 5000).length).toBe(d.tilesX * d.tilesY);
    expect(d.tileXY(d.tileKey(3, 2))).toEqual([3, 2]);
  });

  it('keeps tile keys on the same content when the canvas grows', () => {
    const d = new DocumentModel(1024, 1024, new FakeRefs());
    const l = d.createLayer();
    d.setTile(l, d.tileKey(1, 2), { uid: 1, slice: 7 });
    const key = [...l.tiles.keys()][0];
    d.grow(3, 1, 2, 0);
    expect(d.width).toBe(1024 + 5 * TILE);
    expect(d.height).toBe(1024 + TILE);
    // Same key, new position: moved right 3 tiles and down 1.
    expect(d.tileXY(key)).toEqual([4, 3]);
    expect(d.tileKey(4, 3)).toBe(key);
    // Saved keys are plain row-major and round-trip.
    expect(d.savedKey(key)).toBe(3 * d.tilesX + 4);
    expect(d.fromSavedKey(d.savedKey(key))).toBe(key);
  });

  it('setTile keeps refcounts balanced', () => {
    const refs = new FakeRefs();
    const d = new DocumentModel(512, 512, refs);
    const l = d.createLayer();
    d.setTile(l, 0, { uid: 1, slice: 10 });
    d.setTile(l, 0, { uid: 2, slice: 11 });
    expect([...refs.refs.keys()]).toEqual([11]);
    d.setTile(l, 0, null);
    expect(refs.live).toBe(0);
  });

  it('duplicated layers share tiles until both are released', () => {
    const refs = new FakeRefs();
    const d = new DocumentModel(512, 512, refs);
    const a = d.createLayer();
    d.setTile(a, 0, { uid: 1, slice: 5 });
    const b = d.duplicateLayer(a);
    expect(refs.refs.get(5)).toBe(2);
    d.releaseLayer(a);
    expect(refs.refs.get(5)).toBe(1);
    d.releaseLayer(b);
    expect(refs.live).toBe(0);
  });
});

/**
 * Mirrors the Engine's tile-edit + layer-delete entries, to check that every
 * path (undo, redo, eviction, redo-branch drop) frees each slice exactly once.
 */
describe('tile history refcounting', () => {
  function setup(budgetSteps = 100) {
    const refs = new FakeRefs();
    const d = new DocumentModel(512, 512, refs);
    const l = d.createLayer();
    d.insertLayer(l, 0);
    const h = new History(Infinity, budgetSteps);
    let slice = 100;
    const paint = (layer = l, key = 0) => {
      const before = layer.tiles.get(key) ?? null;
      const after = { uid: slice, slice: slice++ };
      for (const t of [before, after]) if (t) refs.retain(t.slice);
      d.setTile(layer, key, after);
      h.push({
        bytes: 1,
        undo: () => d.setTile(layer, key, before),
        redo: () => d.setTile(layer, key, after),
        dispose: () => { for (const t of [before, after]) if (t) refs.release(t.slice); },
      });
    };
    const del = (layer = l) => {
      const i = d.removeLayer(layer);
      h.push({
        bytes: 1,
        undo: () => d.insertLayer(layer, i),
        redo: () => d.removeLayer(layer),
        dispose: (applied) => { if (applied) d.releaseLayer(layer); },
      });
    };
    return { refs, d, l, h, paint, del };
  }

  it('undo/redo leaves exactly the current tiles alive after history is cleared', () => {
    const { refs, d, l, h, paint } = setup();
    paint(); paint(); paint();
    h.undo(); h.undo(); h.redo();
    h.clear();
    expect(refs.live).toBe(1);
    expect(refs.refs.get(l.tiles.get(0)!.slice)).toBe(1);
    d.releaseLayer(l);
    expect(refs.live).toBe(0);
  });

  it('dropping the redo branch frees the abandoned tiles', () => {
    const { refs, h, paint } = setup();
    paint(); paint();
    h.undo();
    paint(); // drops the undone stroke
    h.clear();
    expect(refs.live).toBe(1);
  });

  it('evicting old steps frees tiles nobody can reach', () => {
    const { refs, paint } = setup(3);
    for (let i = 0; i < 10; i++) paint();
    // 3 entries: tiles of the last 3 strokes plus the "before" of the oldest kept one.
    expect(refs.live).toBe(4);
  });

  it('deleted layer frees its tiles only once the delete can no longer be undone', () => {
    const { refs, d, l, h, paint, del } = setup(2);
    paint();
    del();
    expect(d.layers.length).toBe(0);
    expect(refs.live).toBe(1); // still undoable
    h.undo();
    expect(d.layers).toContain(l);
    h.redo();
    const other = d.createLayer();
    d.insertLayer(other, 0);
    paint(other); paint(other); // evicts the stroke and the delete
    expect(refs.refs.has(100)).toBe(false);
  });

  it('undone delete that gets dropped from the redo branch keeps the layer', () => {
    const { refs, d, l, h, paint, del } = setup();
    paint();
    del();
    h.undo(); // layer back
    paint(); // drops the "delete" redo branch: the layer must survive
    expect(d.layers).toContain(l);
    expect(refs.live).toBeGreaterThan(0);
    h.clear();
    expect(refs.live).toBe(1);
  });
});

describe('History merge', () => {
  it('merges rapid pushes with the same key', () => {
    const h = new History();
    let value = 0;
    const push = (from: number, to: number) => {
      const e = {
        bytes: 1, after: to, mergeKey: 'opacity',
        undo: () => { value = from; }, redo: () => { value = e.after; }, dispose: () => {},
        merge: (n: { after?: number }) => { e.after = n.after!; },
      };
      value = to;
      h.push(e as never);
    };
    push(1, 0.9); push(0.9, 0.8); push(0.8, 0.5);
    expect(h.length).toBe(1);
    h.undo();
    expect(value).toBe(1);
    h.redo();
    expect(value).toBe(0.5);
  });
});
