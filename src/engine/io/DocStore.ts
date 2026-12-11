import type { RGB } from '../brush/types';
import { BLEND_MODES, type BlendMode, TILE, type Layer } from '../document/Document';
import type { Engine } from '../Engine';
import { deflate, done, inflate, openDB, req } from './db';

export interface SavedLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend?: BlendMode;
  locked?: boolean;
  alphaLock?: boolean;
  /** Flat pairs: [tileKey, tileUid, tileKey, tileUid, ...] */
  tiles: number[];
}

export interface SavedDoc {
  id: string;
  name: string;
  width: number;
  height: number;
  paper: RGB;
  paperVisible: boolean;
  activeId: string;
  layers: SavedLayer[]; // bottom → top
  createdAt: number;
  updatedAt: number;
  format: 1;
  /** Infinite canvas: grows as you pan/draw past its edge. */
  infinite?: boolean;
}

export type DocMeta = Pick<SavedDoc, 'id' | 'name' | 'width' | 'height' | 'createdAt' | 'updatedAt' | 'infinite'> & { layerCount: number };

interface TileRecord {
  docId: string;
  uid: number;
  /** deflate-raw of 256×256 premultiplied RGBA */
  data: Blob;
}

/**
 * Local document storage (IndexedDB).
 *
 * Tiles are immutable and keyed by uid, so saving is incremental: only tiles
 * created since the last save are read back from the GPU and written. Tiles
 * no longer referenced by any layer are deleted after each save.
 */
export class DocStore {
  private constructor(private db: IDBDatabase) {}

  static async open(): Promise<DocStore> {
    // Ask the browser not to evict our data under storage pressure.
    void navigator.storage?.persist?.().catch(() => {});
    return new DocStore(await openDB());
  }

  async list(): Promise<DocMeta[]> {
    const tx = this.db.transaction('docs');
    const docs = (await req(tx.objectStore('docs').getAll())) as SavedDoc[];
    return docs
      .map(({ id, name, width, height, createdAt, updatedAt, layers, infinite }) => ({ id, name, width, height, createdAt, updatedAt, infinite, layerCount: layers.length }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(id: string): Promise<SavedDoc | undefined> {
    return req(this.db.transaction('docs').objectStore('docs').get(id));
  }

  async thumbnail(id: string): Promise<Blob | undefined> {
    return req(this.db.transaction('thumbs').objectStore('thumbs').get(id));
  }

  async rename(id: string, name: string) {
    const tx = this.db.transaction('docs', 'readwrite');
    const store = tx.objectStore('docs');
    const doc = (await req(store.get(id))) as SavedDoc | undefined;
    if (doc) store.put({ ...doc, name });
    await done(tx);
  }

  async delete(id: string) {
    const tx = this.db.transaction(['docs', 'thumbs', 'tiles'], 'readwrite');
    tx.objectStore('docs').delete(id);
    tx.objectStore('thumbs').delete(id);
    const keys = await req(tx.objectStore('tiles').index('docId').getAllKeys(id));
    for (const k of keys) tx.objectStore('tiles').delete(k);
    await done(tx);
  }

  async tileUids(docId: string): Promise<Set<number>> {
    const keys = await req(this.db.transaction('tiles').objectStore('tiles').index('docId').getAllKeys(docId));
    return new Set(keys.map((k) => (k as [string, number])[1]));
  }

  /**
   * Save `engine`'s document. `saved` is the set of tile uids already in the
   * database for this doc; it is updated in place.
   */
  async save(engine: Engine, meta: { id: string; name: string; createdAt: number }, saved: Set<number>) {
    const atlas = engine.renderer.atlas;
    const layers = engine.layers;

    // 1) Snapshot the layer stack now; the user may keep drawing while we read back.
    const savedLayers: SavedLayer[] = [];
    const pending: { uid: number; slice: number }[] = [];
    const referenced = new Set<number>();
    for (const l of layers) {
      const flat: number[] = [];
      for (const [key, t] of l.tiles) {
        flat.push(engine.doc.savedKey(key), t.uid);
        referenced.add(t.uid);
        if (!saved.has(t.uid) && !pending.some((p) => p.uid === t.uid)) {
          atlas.retain(t.slice); // keep the slice alive during the async read
          pending.push({ uid: t.uid, slice: t.slice });
        }
      }
      savedLayers.push({
        id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
        blend: l.blend, locked: l.locked, alphaLock: l.alphaLock, tiles: flat,
      });
    }
    const paper = engine.paper;
    const doc: SavedDoc = {
      id: meta.id, name: meta.name, width: engine.doc.width, height: engine.doc.height,
      paper: [...paper.color], paperVisible: paper.visible, activeId: engine.doc.activeId,
      layers: savedLayers, createdAt: meta.createdAt, updatedAt: Date.now(), format: 1, infinite: engine.infinite || undefined,
    };

    // 2) Read back + compress new tiles, a few at a time (async: no GPU stall).
    const records: TileRecord[] = [];
    try {
      for (let i = 0; i < pending.length; i += 16) {
        const batch = pending.slice(i, i + 16);
        const bytes = await Promise.all(batch.map((p) => engine.renderer.readTile(p.slice)));
        const blobs = await Promise.all(bytes.map((b) => deflate(b)));
        batch.forEach((p, j) => records.push({ docId: meta.id, uid: p.uid, data: blobs[j] }));
      }
    } finally {
      for (const p of pending) atlas.release(p.slice);
    }
    const thumb = await engine.documentThumbnail().catch(() => undefined);

    // 3) One transaction: new tiles, doc record, thumbnail, GC of orphans.
    const tx = this.db.transaction(['docs', 'thumbs', 'tiles'], 'readwrite');
    const tiles = tx.objectStore('tiles');
    for (const r of records) tiles.put(r);
    tx.objectStore('docs').put(doc);
    if (thumb) tx.objectStore('thumbs').put(thumb, meta.id);
    const existing = await req(tiles.index('docId').getAllKeys(meta.id));
    const removed: number[] = [];
    for (const k of existing) {
      const uid = (k as [string, number])[1];
      if (!referenced.has(uid)) {
        tiles.delete(k);
        removed.push(uid);
      }
    }
    await done(tx);
    for (const r of records) saved.add(r.uid);
    for (const u of removed) saved.delete(u);
    return { tilesWritten: records.length, tilesRemoved: removed.length };
  }

  /** Load a saved document into a freshly created (empty) engine of the same size. */
  async load(engine: Engine, id: string): Promise<{ doc: SavedDoc; saved: Set<number> }> {
    const doc = await this.get(id);
    if (!doc) throw new Error('Document not found');
    const tx = this.db.transaction('tiles');
    const records = (await req(tx.objectStore('tiles').index('docId').getAll(id))) as TileRecord[];
    const blobByUid = new Map(records.map((r) => [r.uid, r.data]));

    const model = engine.doc;
    const layers: Layer[] = [];
    let maxUid = 0;
    const expected = TILE * TILE * 4;
    for (const sl of doc.layers) {
      const layer: Layer = {
        id: sl.id, name: sl.name, visible: sl.visible, opacity: sl.opacity,
        blend: sl.blend && BLEND_MODES.includes(sl.blend) ? sl.blend : 'normal',
        locked: !!sl.locked, alphaLock: !!sl.alphaLock, tiles: new Map(),
      };
      const pairs: [number, number][] = [];
      for (let i = 0; i < sl.tiles.length; i += 2) pairs.push([sl.tiles[i], sl.tiles[i + 1]]);
      const bytes = await Promise.all(pairs.map(([, uid]) => {
        const b = blobByUid.get(uid);
        return b ? inflate(b) : Promise.resolve(null);
      }));
      pairs.forEach(([key, uid], j) => {
        maxUid = Math.max(maxUid, uid);
        const b = bytes[j];
        if (!b || b.length !== expected) {
          console.warn(`Missing or corrupt tile ${uid} in layer ${sl.name}`);
          return;
        }
        model.setTile(layer, model.fromSavedKey(key), { uid, slice: engine.renderer.uploadTile(b) });
      });
      layers.push(layer);
    }
    model.layers = layers;
    model.activeId = doc.layers.some((l) => l.id === doc.activeId) ? doc.activeId : layers[layers.length - 1]?.id ?? '';
    model.bumpUid(maxUid);
    if (!layers.length) {
      const l = model.createLayer('Layer 1');
      model.insertLayer(l, 0);
      model.activeId = l.id;
    }
    engine.setPaper(doc.paper, doc.paperVisible);
    engine.documentReplaced();
    return { doc, saved: new Set(records.map((r) => r.uid)) };
  }
}

/**
 * Debounced autosave for one open document. Saves 1.5 s after the last
 * change, never while a stroke is in progress, and on tab hide.
 */
export class AutoSaver {
  private timer = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private disposed = false;
  status: 'saved' | 'pending' | 'saving' | 'error' = 'saved';
  onStatus: (s: AutoSaver['status'], err?: unknown) => void = () => {};

  constructor(
    private store: DocStore,
    private engine: Engine,
    public meta: { id: string; name: string; createdAt: number },
    private saved: Set<number>,
  ) {
    document.addEventListener('visibilitychange', this.onHide);
    window.addEventListener('pagehide', this.onHide);
    window.addEventListener('beforeunload', this.onUnload);
  }

  /** Unsaved work: ask before leaving (the save starts anyway, and usually wins). */
  private onUnload = (e: BeforeUnloadEvent) => {
    if (this.status === 'pending' || this.status === 'saving') {
      void this.flush();
      e.preventDefault();
    }
  };

  private onHide = (e?: Event) => {
    if ((e?.type === 'pagehide' || document.visibilityState === 'hidden') && this.status === 'pending') void this.flush();
  };

  schedule() {
    if (this.disposed) return;
    this.setStatus('pending');
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 1500);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.engine.isDrawing) {
      this.timer = window.setTimeout(() => void this.flush(), 500);
      return;
    }
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.setStatus('saving');
    this.running = (async () => {
      try {
        await this.store.save(this.engine, this.meta, this.saved);
        this.setStatus(this.again ? 'pending' : 'saved');
      } catch (err) {
        console.error('Autosave failed', err);
        this.setStatus('error', err);
      } finally {
        this.running = null;
      }
      if (this.again && !this.disposed) {
        this.again = false;
        await this.flush();
      }
    })();
    return this.running;
  }

  private setStatus(s: AutoSaver['status'], err?: unknown) {
    this.status = s;
    this.onStatus(s, err);
  }

  /** Save if needed, then stop. */
  async dispose() {
    document.removeEventListener('visibilitychange', this.onHide);
    window.removeEventListener('pagehide', this.onHide);
    window.removeEventListener('beforeunload', this.onUnload);
    if (this.status === 'pending' || this.running) await this.flush();
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
