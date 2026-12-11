import { TILE, type TileRefs } from '../document/Document';

/** Slices per page: 64 × 256² RGBA8 = 16 MB per page, allocated on demand. */
export const PAGE_SLICES = 64;
export const TILE_BYTES = TILE * TILE * 4;

/**
 * GPU storage for tiles: a growing list of TEXTURE_2D_ARRAY "pages".
 * A slice id is page * PAGE_SLICES + layer. Slices are refcounted; at zero
 * they go back to the free list.
 */
export class TileAtlas implements TileRefs {
  readonly pages: WebGLTexture[] = [];
  private free: number[] = [];
  private refs = new Int32Array(0);
  private fbo: WebGLFramebuffer;
  live = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.fbo = gl.createFramebuffer()!;
  }

  get bytes() {
    return this.live * TILE_BYTES;
  }

  get capacityBytes() {
    return this.pages.length * PAGE_SLICES * TILE_BYTES;
  }

  /** Allocate a cleared slice with refcount 0 (the caller retains it). */
  alloc(): number {
    if (!this.free.length) this.grow();
    const s = this.free.pop()!;
    this.bindDraw(s);
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.live++;
    return s;
  }

  retain(slice: number) {
    this.refs[slice]++;
  }

  release(slice: number) {
    if (--this.refs[slice] === 0) {
      this.free.push(slice);
      this.live--;
    } else if (this.refs[slice] < 0) {
      console.error('TileAtlas: refcount underflow', slice);
      this.refs[slice] = 0;
    }
  }

  /** Allocated but never retained (e.g. a write that got cancelled). */
  discard(slice: number) {
    if (this.refs[slice] === 0) {
      this.free.push(slice);
      this.live--;
    }
  }

  refCount(slice: number) {
    return this.refs[slice];
  }

  page(slice: number) {
    return this.pages[Math.floor(slice / PAGE_SLICES)];
  }

  layerOf(slice: number) {
    return slice % PAGE_SLICES;
  }

  /** Bind a slice as the DRAW (and plain) framebuffer. */
  bindDraw(slice: number, target: number = this.gl.FRAMEBUFFER) {
    const gl = this.gl;
    gl.bindFramebuffer(target, this.fbo);
    gl.framebufferTextureLayer(target, gl.COLOR_ATTACHMENT0, this.page(slice), 0, this.layerOf(slice));
    if (target === gl.FRAMEBUFFER) gl.viewport(0, 0, TILE, TILE);
  }

  upload(slice: number, rgba: Uint8Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.page(slice));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, this.layerOf(slice), TILE, TILE, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  private grow() {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, TILE, TILE, PAGE_SLICES);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const base = this.pages.length * PAGE_SLICES;
    this.pages.push(tex);
    const refs = new Int32Array(this.pages.length * PAGE_SLICES);
    refs.set(this.refs);
    this.refs = refs;
    for (let i = PAGE_SLICES - 1; i >= 0; i--) this.free.push(base + i);
  }

  dispose() {
    for (const p of this.pages) this.gl.deleteTexture(p);
    this.gl.deleteFramebuffer(this.fbo);
  }
}

/**
 * Non-blocking readPixels: copy into a PIXEL_PACK_BUFFER, fence, and fetch
 * the bytes once the GPU is done. The main thread never waits on the GPU.
 * The caller must have the source framebuffer bound as READ_FRAMEBUFFER.
 */
export function readPixelsAsync(
  gl: WebGL2RenderingContext, x: number, y: number, w: number, h: number,
): Promise<Uint8Array> {
  const size = w * h * 4;
  const buf = gl.createBuffer()!;
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
  gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
  gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
  gl.flush();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const r = gl.clientWaitSync(sync, 0, 0);
      if (r === gl.WAIT_FAILED) {
        gl.deleteSync(sync);
        gl.deleteBuffer(buf);
        return reject(new Error('readPixelsAsync: wait failed'));
      }
      if (r === gl.TIMEOUT_EXPIRED) return void setTimeout(poll, 2);
      gl.deleteSync(sync);
      const out = new Uint8Array(size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(buf);
      resolve(out);
    };
    poll();
  });
}
