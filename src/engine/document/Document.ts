/**
 * Layer stack over sparse, immutable tiles. Pure model: GPU storage is
 * reached only through the `TileRefs` interface (retain/release of slices),
 * so it can be tested without WebGL.
 *
 * Tiles are copy-on-write. A tile's pixels never change after it is
 * written. Painting allocates new tiles and swaps them into the layer's map,
 * and undo swaps the old ones back. A tile's `uid` is stable for its whole
 * life, which also makes incremental saving trivial (already-saved uids are
 * skipped).
 */
export const TILE = 256;

export interface Tile {
  /** Persistent identity (survives save/load). */
  readonly uid: number;
  /** GPU slot in the tile atlas. */
  readonly slice: number;
}

export interface TileRefs {
  retain(slice: number): void;
  release(slice: number): void;
}

/** Order matters: the index is the shader's mode number (see BLEND in shaders.ts). */
export const BLEND_MODES = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
  'hard-light', 'soft-light', 'difference', 'exclusion', 'add', 'hue', 'saturation', 'color', 'luminosity',
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
export const blendIndex = (m: BlendMode) => Math.max(0, BLEND_MODES.indexOf(m));

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  /** No painting, erasing or editing at all. */
  locked: boolean;
  /** Preserve transparency: paint only where the layer already has paint. */
  alphaLock: boolean;
  /** key = DocumentModel.tileKey(tx, ty): position-stable, survives canvas growth. */
  tiles: Map<number, Tile>;
}

export type LayerProps = Pick<Layer, 'name' | 'visible' | 'opacity' | 'blend' | 'locked' | 'alphaLock'>;

export interface TileChange {
  key: number;
  before: Tile | null;
  after: Tile | null;
}

let layerSeq = 0;
export const newLayerId = () => `L${Date.now().toString(36)}${(layerSeq++).toString(36)}`;

/**
 * Tile keys are anchored to the content, not to the canvas: growing the canvas
 * (infinite mode) only moves the origin, so keys held by layers and by undo
 * history stay valid. key = (sy + BIAS) * STRIDE + (sx + BIAS), where
 * (sx, sy) = (tx + originX, ty + originY).
 */
const KEY_STRIDE = 1 << 13;
const KEY_BIAS = 1 << 11;

/** Canvas geometry at one moment (for remapping document-sized buffers after growth). */
export interface DocGeometry {
  width: number;
  height: number;
  originX: number;
  originY: number;
}

export class DocumentModel {
  layers: Layer[] = []; // bottom → top
  activeId = '';
  tilesX: number;
  tilesY: number;
  /** Shift between canvas tile coordinates and key space (decreases as the canvas grows left/up). */
  originX = 0;
  originY = 0;
  private uidSeq = 1;

  constructor(
    public width: number,
    public height: number,
    private refs: TileRefs,
  ) {
    this.tilesX = Math.ceil(width / TILE);
    this.tilesY = Math.ceil(height / TILE);
  }

  get geometry(): DocGeometry {
    return { width: this.width, height: this.height, originX: this.originX, originY: this.originY };
  }

  /**
   * Add whole tiles of empty canvas on each side. Content keeps its keys; its
   * canvas position moves by (left, top) tiles.
   */
  grow(left: number, top: number, right: number, bottom: number) {
    this.width += (left + right) * TILE;
    this.height += (top + bottom) * TILE;
    this.tilesX = Math.ceil(this.width / TILE);
    this.tilesY = Math.ceil(this.height / TILE);
    this.originX -= left;
    this.originY -= top;
  }

  get active(): Layer {
    return this.layers.find((l) => l.id === this.activeId) ?? this.layers[this.layers.length - 1];
  }

  get activeIndex(): number {
    return this.layers.indexOf(this.active);
  }

  indexOf(id: string): number {
    return this.layers.findIndex((l) => l.id === id);
  }

  byId(id: string): Layer | undefined {
    return this.layers.find((l) => l.id === id);
  }

  nextUid(): number {
    return this.uidSeq++;
  }

  /** After loading, make sure new uids never collide with saved ones. */
  bumpUid(min: number) {
    if (this.uidSeq <= min) this.uidSeq = min + 1;
  }

  createLayer(name?: string): Layer {
    return {
      id: newLayerId(), name: name ?? this.nextLayerName(), visible: true, opacity: 1,
      blend: 'normal', locked: false, alphaLock: false, tiles: new Map(),
    };
  }

  nextLayerName(): string {
    let n = this.layers.length + 1;
    const names = new Set(this.layers.map((l) => l.name));
    while (names.has(`Layer ${n}`)) n++;
    return `Layer ${n}`;
  }

  /** A new layer sharing the same immutable tiles (no pixel copy needed). */
  duplicateLayer(src: Layer): Layer {
    const l: Layer = { ...src, id: newLayerId(), name: `${src.name} copy`, tiles: new Map(src.tiles) };
    for (const t of l.tiles.values()) this.refs.retain(t.slice);
    return l;
  }

  insertLayer(l: Layer, index: number) {
    this.layers.splice(index, 0, l);
  }

  removeLayer(l: Layer): number {
    const i = this.layers.indexOf(l);
    if (i >= 0) this.layers.splice(i, 1);
    return i;
  }

  moveLayer(from: number, to: number) {
    const [l] = this.layers.splice(from, 1);
    this.layers.splice(to, 0, l);
  }

  /** Swap a tile in a layer's map, keeping refcounts right. */
  setTile(l: Layer, key: number, t: Tile | null) {
    const old = l.tiles.get(key);
    if (old === t) return;
    if (t) {
      this.refs.retain(t.slice);
      l.tiles.set(key, t);
    } else {
      l.tiles.delete(key);
    }
    if (old) this.refs.release(old.slice);
  }

  /** Release every tile a layer holds (the layer is gone for good). */
  releaseLayer(l: Layer) {
    for (const t of l.tiles.values()) this.refs.release(t.slice);
    l.tiles.clear();
  }

  tileKey(tx: number, ty: number) {
    return (ty + this.originY + KEY_BIAS) * KEY_STRIDE + (tx + this.originX + KEY_BIAS);
  }

  tileXY(key: number): [number, number] {
    return [(key % KEY_STRIDE) - KEY_BIAS - this.originX, Math.floor(key / KEY_STRIDE) - KEY_BIAS - this.originY];
  }

  /** Row-major key (ty * tilesX + tx) used by the saved format. */
  savedKey(key: number): number {
    const [tx, ty] = this.tileXY(key);
    return ty * this.tilesX + tx;
  }

  fromSavedKey(k: number): number {
    return this.tileKey(k % this.tilesX, Math.floor(k / this.tilesX));
  }

  /** Tile keys overlapping a pixel rect. */
  tilesInRect(x: number, y: number, w: number, h: number): number[] {
    const out: number[] = [];
    const tx0 = Math.max(0, Math.floor(x / TILE));
    const ty0 = Math.max(0, Math.floor(y / TILE));
    const tx1 = Math.min(this.tilesX - 1, Math.floor((x + w - 1) / TILE));
    const ty1 = Math.min(this.tilesY - 1, Math.floor((y + h - 1) / TILE));
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) out.push(this.tileKey(tx, ty));
    return out;
  }
}
