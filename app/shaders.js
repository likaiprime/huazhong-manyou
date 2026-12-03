// GLSL for the light post pipeline (painterly.js).  GLSL1-style dialect (texture2D / gl_FragColor / varying),
// translated to GLSL ES 3.00 by three.js ShaderMaterial.
//
// The worlds are projection-painted: their textures ARE the paintings.  Post-processing therefore never blurs,
// recolours or flattens the image.  It only adds
//   - thin dark-sienna contour lines at silhouettes (object boundaries with a real depth jump), and
//   - a faint canvas grain.
//
//   tColor  scene colour, linear (half float)      tG  r,g = object id hash, b = view depth (m), a = 1 where drawn

export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const TO_DISPLAY = /* glsl */ `
vec3 toDisplay(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}`;

// ------------------------------------------------------------------------------------------------ G-buffer
export const G_VERT = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
varying float vZ;
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vZ = -mvPosition.z;
}`;                                     // skinning chunks: the walking figures (figures.js) are SkinnedMeshes

export const G_FRAG = /* glsl */ `
uniform vec2 uId;
varying float vZ;
void main() {
  gl_FragColor = vec4(uId, vZ, 1.0);
}`;

// ------------------------------------------------------------------------------------------------ contour lines
// A pixel is inked when it lies on the NEAR side of a silhouette: a neighbour within `rad` pixels belongs to another
// object (or to nothing) AND is clearly farther away (relative depth jump).  Touching surfaces of different meshes
// (wall meets ceiling, foot on floor) have no depth jump and stay clean; a single mesh folding over itself only
// counts when the jump is large.
export const LINE_FRAG = /* glsl */ `
uniform sampler2D tG;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform float uPx;
uniform float uWidth;
uniform float uJump;
uniform float uSelfJump;
uniform float uFade0;
uniform float uFade1;
uniform float uNear;
uniform float uFar;
varying vec2 vUv;

float edgeTo(vec4 c, vec2 uv) {
  vec4 n = texture2D(tG, uv);
  float zc = c.b;
  float zn = n.a > 0.5 ? n.b : 1.0e5;
  float jump = (zn - zc) / max(zc, 1.0e-3);          // > 0: neighbour is behind
  bool other = n.a < 0.5 || abs(n.r - c.r) + abs(n.g - c.g) > 2.0e-3;
  float thr = other ? uJump : uSelfJump;
  return smoothstep(thr, thr * 1.8, jump);
}

void main() {
  vec4 c = texture2D(tG, vUv);
  if (c.a < 0.5) { gl_FragColor = vec4(0.0); return; }
  vec2 o = uWidth * uPx / uRes;
  vec2 d = o * 0.70710678;
  float e = 0.0;
  e = max(e, edgeTo(c, vUv + vec2(o.x, 0.0)));
  e = max(e, edgeTo(c, vUv - vec2(o.x, 0.0)));
  e = max(e, edgeTo(c, vUv + vec2(0.0, o.y)));
  e = max(e, edgeTo(c, vUv - vec2(0.0, o.y)));
  e = max(e, edgeTo(c, vUv + d));
  e = max(e, edgeTo(c, vUv - d));
  e = max(e, edgeTo(c, vUv + vec2(d.x, -d.y)));
  e = max(e, edgeTo(c, vUv - vec2(d.x, -d.y)));
  e *= 1.0 - smoothstep(uFade0, uFade1, c.b);
  // something drawn without a contour (no_outline, sky) but nearer than this surface hides the line
  float dz = texture2D(tDepth, vUv).r;
  float zMain = (uNear * uFar) / max(uFar - dz * (uFar - uNear), 1.0e-6);
  if (zMain < c.b * 0.97 - 0.02) e = 0.0;
  gl_FragColor = vec4(e, 0.0, 0.0, 1.0);
}`;

// ------------------------------------------------------------------------------------------------ composite
export const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tLine;
uniform sampler2D tNoise;
uniform vec2 uRes;
uniform float uPx;
uniform vec3 uLineColor;
uniform float uLineStrength;
uniform float uGrain;
uniform int uView;
varying vec2 vUv;
${TO_DISPLAY}
void main() {
  vec3 col = toDisplay(max(texture2D(tColor, vUv).rgb, 0.0));
  // a light tent filter keeps the 1-2 px lines smooth
  vec2 px = 0.6 / uRes;
  float L = texture2D(tLine, vUv).r * 0.4
          + (texture2D(tLine, vUv + px).r + texture2D(tLine, vUv - px).r
          + texture2D(tLine, vUv + vec2(px.x, -px.y)).r + texture2D(tLine, vUv - vec2(px.x, -px.y)).r) * 0.15;
  vec3 lineCol = mix(uLineColor * 0.75, uLineColor, smoothstep(0.15, 0.7, dot(col, vec3(0.299, 0.587, 0.114))));
  col = mix(col, lineCol, clamp(L * uLineStrength, 0.0, 1.0));
  // faint canvas grain, fixed to the screen like the weave of a canvas
  vec2 rp = vUv * uRes / uPx;
  float fibre = texture2D(tNoise, rp / 256.0).a - 0.5;
  float weave = sin(rp.x * 2.1) * sin(rp.y * 2.1);
  col *= 1.0 + (fibre * 0.8 + weave * 0.2) * uGrain;
  if (uView == 1) col = vec3(1.0 - L);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

// ------------------------------------------------------------------------------------------------ overlay
// The flat painting laid over the frame ("contain" rectangle) with a dark matte around it.  Drawn last, straight to
// the canvas, in both fx modes.  uMix = painting opacity, uMatte = opacity of the matte outside the rectangle.
export const OVERLAY_FRAG = /* glsl */ `
uniform sampler2D tImage;
uniform vec4 uRect;        // x0, y0, x1, y1 in uv (origin bottom left)
uniform float uMix;
uniform float uMatte;
uniform vec3 uMatteColor;
varying vec2 vUv;
void main() {
  vec2 p = (vUv - uRect.xy) / (uRect.zw - uRect.xy);
  bool inside = p.x >= 0.0 && p.y >= 0.0 && p.x <= 1.0 && p.y <= 1.0;
  vec4 c = inside ? vec4(texture2D(tImage, p).rgb, uMix) : vec4(uMatteColor, uMatte);
  if (c.a <= 0.001) discard;
  gl_FragColor = c;
  #include <colorspace_fragment>
}`;
