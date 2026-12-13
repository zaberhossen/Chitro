import { STAMP_SIZE } from '../brush/stamps';
/** Canvas-space value noise used for paper grain (shared by dab shaders). */
const GRAIN = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x),
             mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float paperGrain(vec2 p) {
  return 0.55 * vnoise(p * 0.85) + 0.30 * vnoise(p * 2.1 + 17.0) + 0.15 * vnoise(p * 4.3 + 41.0);
}
`;

/**
 * Instanced dab quad. Each instance = (x, y, radius, alpha) in document px.
 * uDocToClip maps document px to clip space. It's the FBO mapping when
 * painting into the stroke buffer, or the view mapping when drawing
 * predicted dabs straight to the screen.
 */
export const DAB_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aDab;
layout(location = 2) in float aAngle;
uniform mat3 uDocToClip;
out vec2 vUV;
out vec2 vRot;   // (cos, sin) of the dab angle
out vec2 vDoc;
out float vAlpha;
out float vRadius;
out vec2 vCenter;
void main() {
  vCenter = aDab.xy;
  float r = aDab.z + 1.0;           // 1px pad so the AA edge isn't clipped
  vec2 p = aDab.xy + aCorner * r;
  vUV = aCorner * (r / aDab.z);      // 1.0 == dab edge
  vDoc = p;
  vAlpha = aDab.w;
  vRadius = aDab.z;
  vRot = vec2(cos(aAngle), sin(aAngle));
  gl_Position = vec4((uDocToClip * vec3(p, 1.0)).xy, 0.0, 1.0);
}`;

/**
 * Shared dab coverage: shape (procedural round or stamp), roundness, rotation
 * and paper grain. Returns 0..1 before flow/alpha.
 */
const MASK = /* glsl */ `
uniform int uStamp;          // -1 = procedural round, else layer in uStamps
uniform mediump sampler2DArray uStamps;
uniform float uHardness;
uniform float uRoundness;
uniform float uGrain;
uniform float uGrainScale;
uniform float uEdgeNoise;    // ragged canvas-space rim, 0..1
uniform float uSpeckle;      // worn-print holes, 0..1
uniform float uPxScale;      // device px per document px (for AA width)
${GRAIN}
float brushMask(vec2 uvIn, vec2 rot, float radius, vec2 docPos, float alpha) {
  // Into dab space: undo the rotation, then undo the squash.
  vec2 uv = vec2(rot.x * uvIn.x + rot.y * uvIn.y, -rot.y * uvIn.x + rot.x * uvIn.y);
  uv.y /= uRoundness;
  float d = length(uv);
  float a;
  if (uStamp < 0) {
    float rpx = radius * uPxScale * uRoundness;
    // Pixel-coverage edge: a 1px ramp centred on the true rim, so a 2px pencil
    // still draws a solid 2px line. (A falloff spanning the whole radius made
    // small dabs into faint cones, which made thin pencils look washed out.)
    // Dabs under 0.5px keep a 1px footprint and just get lighter.
    float edge = clamp(rpx * (1.0 - d) + 0.5, 0.0, 1.0);
    if (edge <= 0.0) return 0.0;
    float soft = 1.0 - uHardness;
    a = edge;
    if (soft > 0.0) a *= 1.0 - smoothstep(1.0 - soft, 1.0 + 0.5 / max(rpx, 0.001), d);
  } else {
    if (d >= 1.0) return 0.0;
    // Explicit LOD: implicit derivatives are undefined after the early return
    // above, which picked tiny mips and left a blurry halo around the nib.
    // The dab spans 2*radius target px over STAMP_SIZE texels.
    // Biased half a level sharper: textured edges (chisel, splats) stay crisp.
    float lod = max(0.0, log2(${STAMP_SIZE}.0 / max(2.0 * radius, 1.0)) - 0.5);
    a = textureLod(uStamps, vec3(uv * 0.5 + 0.5, float(uStamp)), lod).r;
  }
  if (uEdgeNoise > 0.0) {
    // Eat into the rim where canvas-space noise is high. Same noise for every
    // dab, so the union of dabs gets one consistent ragged edge. Thin dabs
    // (stroke tails) are spared so tapers stay sharp.
    float n = 0.62 * vnoise(docPos / (2.6 * uGrainScale)) + 0.38 * vnoise(docPos / (0.9 * uGrainScale) + 7.3);
    float rpx = max(radius * uRoundness * uPxScale, 0.5);
    float depth = uEdgeNoise * 0.5 * smoothstep(0.3, 0.85, n) * smoothstep(1.5, 6.0, radius * uRoundness);
    a *= clamp((1.0 - d - depth) * rpx + 0.5, 0.0, 1.0);
  }
  if (uSpeckle > 0.0) {
    float s = 0.55 * vnoise(docPos * 0.42 / uGrainScale + 3.1) + 0.45 * vnoise(docPos * 1.35 / uGrainScale + 19.7);
    float t = 0.80 - 0.1 * uSpeckle;
    a *= 1.0 - smoothstep(t, t + 0.03, s);
  }
  if (uGrain > 0.0) {
    float g = paperGrain(docPos / uGrainScale);
    // Light strokes only catch the grain peaks; heavy strokes fill the paper.
    // paperGrain() clusters around 0.5 (≈0.2–0.8), so the threshold sweeps
    // that band: alpha 0.4 covers about half the paper, alpha 1 all of it.
    float t = 0.78 - 0.62 * alpha;
    float tooth = smoothstep(t - 0.1, t + 0.1, g);
    a *= mix(1.0, tooth, uGrain);
  }
  return a;
}
`;

export const DAB_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vDoc;
in float vAlpha;
in float vRadius;
in vec2 vRot;
uniform vec3 uColor;
uniform float uAlphaScale;  // extra multiplier (used for predicted dabs)
uniform int uScreen;        // 0 none, 1 halftone dots, 2 line screen
uniform float uScreenSize;  // cell size, document px
out vec4 outColor;
${MASK}
void main() {
  // Screen cell coordinates, fixed to the canvas at 45°. Derivatives are
  // taken before any discard so they're well defined.
  vec2 q = mat2(0.7071, -0.7071, 0.7071, 0.7071) * vDoc / uScreenSize;
  float px = max(fwidth(q.x), 1e-4);   // one screen pixel, in cells
  float a = brushMask(vUV, vRot, vRadius, vDoc, vAlpha);
  if (a <= 0.0) discard;
  a *= vAlpha * uAlphaScale;
  // Screened ink: the amount of ink sets the dot (or line) size; each dot is solid ink.
  if (uScreen == 1) {
    // Round dots of area a per cell; past 50% the paper shows as round holes
    // on the offset grid instead (like a printed halftone).
    vec2 c = fract(q) - 0.5;
    vec2 h = fract(q + 0.5) - 0.5;
    float r = sqrt(min(a, 0.5) / 3.14159);
    float rh = sqrt(max(1.0 - a, 0.0) / 3.14159);
    float dot = clamp((r - length(c)) / px + 0.5, 0.0, 1.0);
    float hole = clamp((rh - length(h)) / px + 0.5, 0.0, 1.0);
    a = a <= 0.5 ? dot : 1.0 - hole;
  } else if (uScreen == 2) {
    float d = abs(fract(q.y) - 0.5);
    a = clamp((a * 0.5 - d) / px + 0.5, 0.0, 1.0);
  }
  if (a <= 0.0) discard;
  outColor = vec4(uColor * a, a);
}`;

/**
 * Direct brushes (smudge, blur, sharpen, wet paint, dodge, burn). Each dab
 * reads a scratch copy of the layer around it (uScratch), and the result is
 * written to the layer with blending off. So the output must be the complete
 * new pixel, including where the mask is 0.
 */
export const DIRECT_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vDoc;
in float vAlpha;
in float vRadius;
in vec2 vRot;
in vec2 vCenter;
uniform sampler2D uScratch;
uniform vec2 uRegion;        // document px of scratch texel (0,0)
uniform vec2 uScratchSize;
uniform vec2 uDelta;         // previous dab centre - this dab centre (smudge)
uniform int uMode;           // 1 smudge, 2 blur, 3 sharpen, 4 wet, 5 dodge, 6 burn
uniform vec3 uColor;
uniform float uWet;
uniform float uStrength;
uniform int uAlphaLock;
uniform sampler2D uSel;
uniform int uHasSel;
out vec4 outColor;
${MASK}
vec4 S(vec2 doc) { return texture(uScratch, (doc - uRegion) / uScratchSize); }
vec4 blurAt(vec2 p, float r) {
  // 13-tap disc blur; radius scales with the brush so big brushes blur more.
  vec4 c = S(p) * 0.2;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5235988;
    float rr = (i % 2 == 0) ? r : r * 0.5;
    c += S(p + vec2(cos(a), sin(a)) * rr) * (i % 2 == 0 ? 0.06 : 0.0733);
  }
  return c;
}
void main() {
  vec4 base = S(vDoc);
  float m = brushMask(vUV, vRot, vRadius, vDoc, vAlpha) * vAlpha * uStrength;
  if (uHasSel == 1) m *= texelFetch(uSel, ivec2(vDoc), 0).r;
  vec4 o = base;
  if (m > 0.0) {
    if (uMode == 1) {
      o = mix(base, S(vDoc + uDelta), m);
    } else if (uMode == 2) {
      o = mix(base, blurAt(vDoc, max(1.5, vRadius * 0.18)), m);
    } else if (uMode == 3) {
      vec4 b = blurAt(vDoc, max(1.5, vRadius * 0.08));
      o = clamp(base + (base - b) * m * 1.5, 0.0, 1.0);
      o.rgb = min(o.rgb, vec3(o.a));
    } else if (uMode == 4) {
      // Pick up the paint under the brush (a few taps around the centre).
      vec4 pick = vec4(0.0);
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.785398;
        pick += S(vCenter + vec2(cos(a), sin(a)) * vRadius * 0.45);
      }
      pick = (pick + S(vCenter) * 2.0) / 10.0;
      vec4 brush = vec4(uColor, 1.0);
      // Mix in premultiplied space; empty canvas doesn't dilute the colour.
      vec4 paint = mix(brush, pick.a > 0.001 ? vec4(pick.rgb / pick.a, 1.0) * pick.a + brush * (1.0 - pick.a) : brush, uWet);
      o = paint * m + base * (1.0 - m);
    } else if (uMode == 5) {
      o.rgb = base.rgb + (vec3(base.a) - base.rgb) * m * 0.5;
    } else if (uMode == 6) {
      o.rgb = base.rgb * (1.0 - m * 0.5);
    }
  }
  // Alpha lock: keep the layer's coverage, only the colour may change.
  if (uAlphaLock == 1 && o.a > 0.0) o *= base.a / o.a;
  outColor = o;
}`;

/** Attribute-less full-screen triangle. */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Screen compositor. Layers are pre-flattened into three textures:
 *   below (layers under the active one), active, above.
 * The live stroke buffer is merged into the active layer on the fly, so the
 * per-pixel cost is the same for 2 layers or 200.
 * Stroke modes: 0 = none, 1 = paint, 2 = erase.
 */
/**
 * Layer blend modes (W3C Compositing Level 1 / Photoshop formulas) on
 * premultiplied colours. Mode indices match BLEND_MODES in Document.ts.
 */
export const BLEND = /* glsl */ `
float bLum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 bClip(vec3 c) {
  float l = bLum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-6);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-6);
  return c;
}
vec3 bSetLum(vec3 c, float l) { return bClip(c + (l - bLum(c))); }
float bSat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
vec3 bSetSat(vec3 c, float s) {
  float mx = max(max(c.r, c.g), c.b), mn = min(min(c.r, c.g), c.b);
  return mx > mn ? (c - mn) * s / (mx - mn) : vec3(0.0);
}
vec3 bScreen(vec3 b, vec3 s) { return b + s - b * s; }
vec3 bHard(vec3 b, vec3 s) {
  return mix(b * 2.0 * s, bScreen(b, 2.0 * s - 1.0), step(0.5, s));
}
vec3 bSoft(vec3 b, vec3 s) {
  vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
  return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
}
vec3 bDodge(vec3 b, vec3 s) {
  vec3 r = min(vec3(1.0), b / max(1.0 - s, 1e-5));
  r = mix(r, vec3(1.0), step(1.0, s));
  return mix(r, vec3(0.0), step(b, vec3(0.0)));
}
vec3 bBurn(vec3 b, vec3 s) {
  vec3 r = 1.0 - min(vec3(1.0), (1.0 - b) / max(s, 1e-5));
  r = mix(r, vec3(0.0), step(s, vec3(0.0)));
  return mix(r, vec3(1.0), step(1.0, b));
}
vec3 blendRGB(vec3 b, vec3 s, int m) {
  if (m == 1) return b * s;
  if (m == 2) return bScreen(b, s);
  if (m == 3) return bHard(s, b);
  if (m == 4) return min(b, s);
  if (m == 5) return max(b, s);
  if (m == 6) return bDodge(b, s);
  if (m == 7) return bBurn(b, s);
  if (m == 8) return bHard(b, s);
  if (m == 9) return bSoft(b, s);
  if (m == 10) return abs(b - s);
  if (m == 11) return b + s - 2.0 * b * s;
  if (m == 12) return min(b + s, vec3(1.0));
  if (m == 13) return bSetLum(bSetSat(s, bSat(b)), bLum(b));
  if (m == 14) return bSetLum(bSetSat(b, bSat(s)), bLum(b));
  if (m == 15) return bSetLum(s, bLum(b));
  if (m == 16) return bSetLum(b, bLum(s));
  return s;
}
/** Source s over backdrop b, both premultiplied. */
vec4 blendPM(vec4 b, vec4 s, int m) {
  if (m == 0) return s + b * (1.0 - s.a);
  if (s.a <= 0.0) return b;
  vec3 Cs = s.rgb / s.a;
  vec3 Cb = b.a > 0.0 ? b.rgb / b.a : vec3(0.0);
  vec3 B = clamp(blendRGB(Cb, Cs, m), 0.0, 1.0);
  vec3 co = s.rgb * (1.0 - b.a) + s.a * b.a * B + b.rgb * (1.0 - s.a);
  return vec4(co, s.a + b.a * (1.0 - s.a));
}
`;

/** Fold one layer into the running flatten: out = blend(dst, src, mode). Document space, 1:1 texels. */
export const BLEND_PASS_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uDst;
uniform sampler2D uSrc;
uniform int uMode;
out vec4 outColor;
${BLEND}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  outColor = blendPM(texelFetch(uDst, p, 0), texelFetch(uSrc, p, 0), uMode);
}`;

/** Max separately-blended segments above the active layer. */
export const MAX_ABOVE = 6;

export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uBelow;
uniform sampler2D uActive;
uniform sampler2D uStroke;
uniform sampler2D uAbove0;
uniform sampler2D uAbove1;
uniform sampler2D uAbove2;
uniform sampler2D uAbove3;
uniform sampler2D uAbove4;
uniform sampler2D uAbove5;
uniform int uAboveMode[6];
uniform int uAboveCount;
uniform int uActiveMode;
uniform int uAlphaLock;      // stroke only paints where the layer already has paint
uniform sampler2D uSel;      // selection mask (R8, document space)
uniform int uHasSel;
uniform float uAnts;         // marching-ants phase
uniform mat3 uScreenToDoc;   // device px (top-left origin) -> document px
uniform vec2 uDocSize;
uniform float uScreenH;
uniform float uStrokeOpacity;
uniform float uLodBias;      // < 0: sharper zoomed-out view (see Renderer)
uniform int uStrokeMode;
uniform float uActiveOpacity; // 0 when hidden
uniform vec3 uPaper;
uniform float uPaperAlpha;    // 0 = transparent background (export)
uniform vec3 uBackdrop;
uniform int uExport;          // 1 = flatten pass into an offscreen target
uniform int uInfinite;        // 1 = paper continues past the canvas edge
uniform int uPattern;         // 0 none, 1 dots, 2 grid, 3 ruled lines
uniform float uPatSpacing;    // document px between dots/lines
uniform vec2 uPatOrigin;      // anchors the pattern to the content (moves when the canvas grows)
uniform vec4 uPatColor;       // rgb + strength
uniform float uZoom;          // device px per document px
uniform float uDpr;
out vec4 outColor;
${BLEND}
// Coverage of one pattern level with cell size s (document px), drawn with
// constant on-screen thickness.
float patLevel(vec2 p, float s) {
  vec2 d = abs(fract(p / s + 0.5) - 0.5) * s * uZoom;   // device px to the nearest line/dot
  if (uPattern == 1) {
    float r = 1.15 * uDpr;
    return 1.0 - smoothstep(r - 0.6, r + 0.6, length(d));
  }
  float w = 0.5 * uDpr;
  float lx = 1.0 - smoothstep(w - 0.5, w + 0.5, d.x);
  float ly = 1.0 - smoothstep(w - 0.5, w + 0.5, d.y);
  return uPattern == 3 ? ly : max(lx, ly);
}
/** Selection state at a document point; nothing is selected past the canvas edge. */
bool selIn(vec2 p) {
  if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, uDocSize))) return false;
  return texture(uSel, p / uDocSize).r >= 0.5;
}

float pattern(vec2 dp) {
  if (uPattern == 0) return 0.0;
  vec2 p = dp + uPatOrigin;
  // Zoomed out, step up to every 4th dot/line and cross-fade between levels.
  float minPx = 9.0 * uDpr;
  float lv = max(0.0, log2(minPx / (uPatSpacing * uZoom)) / 2.0);
  float k = floor(lv);
  float f = fract(lv);
  float s0 = uPatSpacing * pow(4.0, k);
  float fine = patLevel(p, s0);
  float coarse = patLevel(p, s0 * 4.0);
  float a = max(fine * (1.0 - f), coarse);
  // Grid: every 4th line a little stronger.
  if (uPattern == 2) a = max(a * 0.7, coarse);
  return a;
}
void main() {
  vec2 sp = vec2(gl_FragCoord.x, uScreenH - gl_FragCoord.y);
  vec2 dp = (uScreenToDoc * vec3(sp, 1.0)).xy;
  // Fractional pixel coverage for a crisp, anti-aliased document edge.
  vec2 fw = fwidth(dp);
  vec2 inside = clamp(min(dp, uDocSize - dp) / max(fw, vec2(1e-4)) + 0.5, 0.0, 1.0);
  float cover = inside.x * inside.y;
  // What shows past the canvas edge: the desk, or (infinite mode) more paper.
  vec3 outside = uBackdrop;
  if (uInfinite == 1 && uExport == 0) {
    outside = uPaper;
    if (uPaperAlpha == 0.0) { vec2 c = floor(sp / 10.0); outside = vec3(mod(c.x + c.y, 2.0) < 1.0 ? 0.80 : 0.94); }
    else outside = mix(outside, uPatColor.rgb, pattern(dp) * uPatColor.a);
  }
  if (cover <= 0.0) {
    // Flatten passes that reach past the canvas (letterboxed frames): paper or transparent.
    outColor = uExport == 1 ? vec4(uPaper, 1.0) * uPaperAlpha : vec4(outside, 1.0);
    return;
  }
  vec2 uv = dp / uDocSize;
  vec4 A = texture(uActive, uv, uLodBias);
  if (uStrokeMode != 0) {
    vec4 S = texture(uStroke, uv) * uStrokeOpacity;
    if (uAlphaLock == 1) S *= A.a;
    if (uHasSel == 1) S *= texture(uSel, uv).r;
    A = uStrokeMode == 1 ? S + A * (1.0 - S.a) : A * (1.0 - S.a);
  }
  A *= uActiveOpacity;
  vec4 C = blendPM(texture(uBelow, uv, uLodBias), A, uActiveMode);
  if (uAboveCount > 0) C = blendPM(C, texture(uAbove0, uv, uLodBias), uAboveMode[0]);
  if (uAboveCount > 1) C = blendPM(C, texture(uAbove1, uv, uLodBias), uAboveMode[1]);
  if (uAboveCount > 2) C = blendPM(C, texture(uAbove2, uv, uLodBias), uAboveMode[2]);
  if (uAboveCount > 3) C = blendPM(C, texture(uAbove3, uv, uLodBias), uAboveMode[3]);
  if (uAboveCount > 4) C = blendPM(C, texture(uAbove4, uv, uLodBias), uAboveMode[4]);
  if (uAboveCount > 5) C = blendPM(C, texture(uAbove5, uv, uLodBias), uAboveMode[5]);
  // Background: paper colour, or a checkerboard on screen when it's transparent.
  vec4 bg = vec4(uPaper, 1.0) * uPaperAlpha;
  if (uPaperAlpha == 0.0 && uExport == 0) {
    vec2 c = floor(sp / 10.0);
    bg = vec4(vec3(mod(c.x + c.y, 2.0) < 1.0 ? 0.80 : 0.94), 1.0);
  }
  C = C + bg * (1.0 - C.a);
  if (uExport == 1) { outColor = C; return; }   // premultiplied, may be transparent
  // Guide pattern: shows on bare paper, fades out under paint.
  if (uPattern != 0 && uPaperAlpha > 0.0) {
    float bare = 1.0 - smoothstep(0.015, 0.1, distance(C.rgb, uPaper));
    C.rgb = mix(C.rgb, uPatColor.rgb, pattern(dp) * uPatColor.a * bare);
  }
  if (uHasSel == 1) {
    // Marching ants: pixels whose inside/outside state differs from a neighbour one
    // screen pixel away (both sides of the edge), dashed along screen diagonals.
    // Neighbour sampling (not fwidth) so edges that fall on a 2x2 quad boundary still show.
    vec2 ex = (uScreenToDoc * vec3(1.0, 0.0, 0.0)).xy;
    vec2 ey = (uScreenToDoc * vec3(0.0, 1.0, 0.0)).xy;
    bool s0 = selIn(dp);
    if (s0 != selIn(dp + ex) || s0 != selIn(dp - ex) || s0 != selIn(dp + ey) || s0 != selIn(dp - ey)) {
      float dash = mod(floor((sp.x + sp.y) / 5.0 + uAnts), 2.0);
      C = dash < 1.0 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(1.0);
    }
  }
  outColor = vec4(mix(outside, C.rgb, cover), 1.0);
}`;

/**
 * Draw sparse tiles (instanced) from one texture-array page into a target.
 * Instance = (tx, ty, layer-in-page).
 */
export const TILE_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aCorner;   // 0..1
layout(location = 1) in vec3 aTile;
uniform mat3 uDocToClip;
uniform float uTile;
out vec2 vUV;
flat out float vLayer;
void main() {
  vec2 p = (aTile.xy + aCorner) * uTile;
  vUV = aCorner;
  vLayer = aTile.z;
  gl_Position = vec4((uDocToClip * vec3(p, 1.0)).xy, 0.0, 1.0);
}`;

export const TILE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform mediump sampler2DArray uPage;
uniform float uOpacity;
in vec2 vUV;
flat in float vLayer;
out vec4 outColor;
void main() {
  outColor = texture(uPage, vec3(vUV, vLayer)) * uOpacity;
}`;

/** Commit pass: stroke buffer → layer, through fixed-function blending. */
export const COMMIT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uStroke;
uniform float uOpacity;
uniform sampler2D uSel;
uniform int uHasSel;
out vec4 outColor;
// Interleaved gradient noise: cheap, well-distributed per-pixel dither.
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 c = texelFetch(uStroke, ivec2(gl_FragCoord.xy), 0) * uOpacity;
  if (uHasSel == 1) c *= texelFetch(uSel, ivec2(gl_FragCoord.xy), 0).r;
  if (c.a <= 0.0) discard;
  // The stroke buffer is 16-bit; the layer is 8-bit. Dithering by ±½ LSB
  // before the blend turns soft-airbrush banding into invisible noise.
  float n = (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = max(c + vec4(n), vec4(0.0));
}`;

/**
 * Copy an uploaded image (or a coloured R8 mask) into a render target at
 * uOrigin. Drawn as a full-screen triangle scissored to the image rect.
 */
export const IMAGE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uImg;
uniform ivec2 uOrigin;
uniform int uIsMask;
uniform vec4 uColor;          // premultiplied, for masks
out vec4 outColor;
void main() {
  vec4 t = texelFetch(uImg, ivec2(gl_FragCoord.xy) - uOrigin, 0);
  outColor = uIsMask == 1 ? uColor * t.r : t;
}`;

/** out = src × selection (or src where there's no selection): lifting / copying selected pixels. */
export const EXTRACT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform sampler2D uSel;
uniform int uHasSel;
uniform int uInvert;          // 1 = output alpha = selection (for "clear selected" via blending)
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float m = uHasSel == 1 ? texelFetch(uSel, p, 0).r : 1.0;
  outColor = uInvert == 1 ? vec4(m) : texelFetch(uSrc, p, 0) * m;
}`;

/** Linear / radial gradient from uColor (at A) to transparent (at B), into the stroke buffer. */
export const GRADIENT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uA;
uniform vec2 uB;
uniform int uRadial;
uniform vec3 uColor;
out vec4 outColor;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 d = uB - uA;
  float t = uRadial == 1
    ? length(p - uA) / max(length(d), 1e-3)
    : dot(p - uA, d) / max(dot(d, d), 1e-6);
  float a = 1.0 - clamp(t, 0.0, 1.0);
  a = clamp(a + (ign(p) - 0.5) / 255.0, 0.0, 1.0);   // dither: no banding in long gradients
  outColor = vec4(uColor * a, a);
}`;

/** Draw the lifted pixels through a homography (uInv: document px → float px). Anti-aliased edges, mip-filtered when shrinking. */
export const FLOAT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uFloat;
uniform mat3 uInv;
uniform vec2 uSize;
out vec4 outColor;
void main() {
  vec3 q = uInv * vec3(gl_FragCoord.xy, 1.0);
  vec2 s = q.xy / q.z;
  vec4 c = texture(uFloat, s / uSize);
  vec2 e = min(s, uSize - s);
  float cov = q.z > 0.0 ? clamp(min(e.x, e.y) + 0.5, 0.0, 1.0) : 0.0;
  outColor = c * cov;
}`;
