import { describe, expect, it } from 'vitest';
import { WebMMuxer, vint } from '../timelapse/webm';

interface El { id: number; start: number; dataStart: number; end: number }

function readId(b: Uint8Array, p: number): { id: number; len: number } {
  const first = b[p]!;
  let len = 1;
  while (len <= 4 && !(first & (0x80 >> (len - 1)))) len++;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i]!;
  return { id, len };
}

function readSize(b: Uint8Array, p: number): { size: number; len: number } {
  const first = b[p]!;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  let size = first & (0xff >> len);
  for (let i = 1; i < len; i++) size = size * 256 + b[p + i]!;
  return { size, len };
}

function children(b: Uint8Array, from: number, to: number): El[] {
  const out: El[] = [];
  let p = from;
  while (p < to) {
    const { id, len } = readId(b, p);
    const s = readSize(b, p + len);
    const dataStart = p + len + s.len;
    out.push({ id, start: p, dataStart, end: dataStart + s.size });
    p = dataStart + s.size;
  }
  expect(p).toBe(to);
  return out;
}

const kids = (b: Uint8Array, e: El) => children(b, e.dataStart, e.end);
const find = (b: Uint8Array, e: El, id: number) => kids(b, e).find((k) => k.id === id)!;
const uint = (b: Uint8Array, e: El) => {
  let v = 0;
  for (let i = e.dataStart; i < e.end; i++) v = v * 256 + b[i]!;
  return v;
};
const str = (b: Uint8Array, e: El) => String.fromCharCode(...b.subarray(e.dataStart, e.end));

const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, SEEKHEAD: 0x114d9b74, INFO: 0x1549a966,
  TRACKS: 0x1654ae6b, CLUSTER: 0x1f43b675, CUES: 0x1c53bb6b };

function bytes(...v: number[]) { return new Uint8Array(v); }

function build() {
  const m = new WebMMuxer({ width: 640, height: 480, codec: 'V_VP9' });
  const f0 = bytes(1, 2, 3, 4);
  const f1 = bytes(5, 6, 7);
  const f2 = bytes(8, 9, 10);
  m.addFrame(f0, 0, true);
  m.addFrame(f1, 33, false);
  m.addFrame(f2, 66, true);
  return { file: m.finish(100), frames: [f0, f1, f2] };
}

describe('vint', () => {
  it('encodes sizes', () => {
    expect(Array.from(vint(1))).toEqual([0x81]);
    expect(Array.from(vint(127))).toEqual([0x40, 0x7f]);
    expect(Array.from(vint(300))).toEqual([0x41, 0x2c]);
    expect(Array.from(vint(0, 8))).toEqual([0x01, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe('WebMMuxer', () => {
  it('builds a valid structure', () => {
    const { file, frames } = build();
    const top = children(file, 0, file.length);
    expect(top.map((e) => e.id)).toEqual([ID.EBML, ID.SEGMENT]);
    expect(str(file, find(file, top[0]!, 0x4282))).toBe('webm');
    const seg = top[1]!;
    const sk = kids(file, seg);
    expect(sk.map((e) => e.id)).toEqual([ID.SEEKHEAD, ID.INFO, ID.TRACKS, ID.CLUSTER, ID.CLUSTER, ID.CUES]);

    const entry = find(file, sk[2]!, 0xae);
    expect(str(file, find(file, entry, 0x86))).toBe('V_VP9');
    const video = find(file, entry, 0xe0);
    expect(uint(file, find(file, video, 0xb0))).toBe(640);
    expect(uint(file, find(file, video, 0xba))).toBe(480);

    const got: { payload: number[]; flags: number }[] = [];
    for (const c of [sk[3]!, sk[4]!]) {
      for (const b of kids(file, c).filter((k) => k.id === 0xa3)) {
        expect(file[b.dataStart]).toBe(0x81);
        got.push({ payload: Array.from(file.subarray(b.dataStart + 4, b.end)), flags: file[b.dataStart + 3]! });
      }
    }
    expect(got.map((g) => g.payload)).toEqual(frames.map((f) => Array.from(f)));
    expect(got.map((g) => g.flags)).toEqual([0x80, 0, 0x80]);

    const points = kids(file, sk[5]!);
    expect(points.length).toBe(2);
    for (const p of points) {
      const pos = uint(file, find(file, find(file, p, 0xb7), 0xf1));
      expect(readId(file, seg.dataStart + pos).id).toBe(ID.CLUSTER);
    }
  });

  it('SeekHead points at Info/Tracks/Cues', () => {
    const { file } = build();
    const seg = children(file, 0, file.length)[1]!;
    const sk = kids(file, seg);
    const seeks = kids(file, sk[0]!);
    expect(seeks.length).toBe(3);
    const ids: number[] = [];
    for (const s of seeks) {
      const idEl = find(file, s, 0x53ab);
      const target = readId(file, idEl.dataStart).id;
      const pos = uint(file, find(file, s, 0x53ac));
      expect(readId(file, seg.dataStart + pos).id).toBe(target);
      ids.push(target);
    }
    expect(ids).toEqual([ID.INFO, ID.TRACKS, ID.CUES]);
  });

  it('starts a new cluster when relative timecode would overflow', () => {
    const m = new WebMMuxer({ width: 2, height: 2, codec: 'V_VP8' });
    m.addFrame(bytes(1), 0, true);
    m.addFrame(bytes(2), 40000, false);
    expect(m.frameCount).toBe(2);
    const file = m.finish(40033);
    const seg = children(file, 0, file.length)[1]!;
    expect(kids(file, seg).filter((e) => e.id === ID.CLUSTER).length).toBe(2);
  });

  it('throws when the first frame is not a keyframe', () => {
    const m = new WebMMuxer({ width: 2, height: 2, codec: 'V_VP9' });
    expect(() => m.addFrame(bytes(1), 0, false)).toThrow();
  });

  it('throws on decreasing timestamps', () => {
    const m = new WebMMuxer({ width: 2, height: 2, codec: 'V_VP9' });
    m.addFrame(bytes(1), 10, true);
    expect(() => m.addFrame(bytes(1), 5, false)).toThrow();
  });
});
