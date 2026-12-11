import type { CodecRequest, CodecResponse } from './codec.worker';
import type { DocSnapshot } from './snapshot';

type Req = CodecRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

/** Main-thread client for the codec worker (created on first use). */
class CodecClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: CodecResponse & { ok: true }) => void; reject: (e: Error) => void }>();

  private run(req: Req, transfer: Transferable[] = []): Promise<CodecResponse & { ok: true }> {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...req, id }, transfer);
    });
  }

  /** The snapshot's pixel buffers are transferred (unusable afterwards). */
  async writePsd(snap: DocSnapshot): Promise<Blob> {
    return (await this.run({ op: 'psd-write', snap }, buffers(snap))).blob!;
  }
  async writeNative(snap: DocSnapshot): Promise<Blob> {
    return (await this.run({ op: 'native-write', snap }, buffers(snap))).blob!;
  }
  async tiff(rgba: Uint8ClampedArray, width: number, height: number, alpha: boolean): Promise<Blob> {
    return (await this.run({ op: 'tiff', rgba, width, height, alpha }, [rgba.buffer])).blob!;
  }
  async readPsd(data: ArrayBuffer): Promise<DocSnapshot> {
    return (await this.run({ op: 'psd-read', data }, [data])).snap!;
  }
  async readNative(data: ArrayBuffer): Promise<DocSnapshot> {
    return (await this.run({ op: 'native-read', data }, [data])).snap!;
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./codec.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<CodecResponse>) => {
      const r = e.data;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      if (r.ok) p.resolve(r);
      else p.reject(new Error(r.error));
    };
    w.onerror = (e) => {
      const err = new Error(`File worker crashed: ${e.message || 'out of memory?'}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      w.terminate();
      this.worker = null;
    };
    this.worker = w;
    return w;
  }
}

function buffers(s: DocSnapshot): ArrayBuffer[] {
  const out = s.layers.map((l) => l.rgba.buffer as ArrayBuffer);
  if (s.composite) out.push(s.composite.buffer as ArrayBuffer);
  return [...new Set(out)].filter((b) => b.byteLength > 0);
}

export const codecs = new CodecClient();
