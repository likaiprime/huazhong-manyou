// The worlds inside the two living paintings (P6 「螺旋」, P7 「网络」): they move like their canvases in the hall
// (web/app/living.js), now in three dimensions.  Driven by ENV.inner (JSON written by blender/scenes/world_p6.py /
// world_p7.py) and nodes tagged inner / inner_part.
//
//   helix (P6): the double helix turns slowly about its axis (node P6_Helix).  Every surface is detail x glow: the
//               textures hold the painting divided by its own glow (assets/paintings/p6_glow.jpg); the glow is lit
//               again here from wherever the visitor stands, so the light stays in place while the ribbons turn
//               (the same idea as living.js).  The backdrop is the painting's crimson ground; the floor is glass,
//               visible only once the visitor leaves the painter's viewpoint.
//   web   (P7): the membrane network breathes (a slow wave of displacement along the normals) and a faint light
//               travels along the strands.
//
// Time is the engine's dt (never wall-clock), so __pw.step / the film recorder stay deterministic.  The animation
// eases in over the first seconds of a visit, so at the moment of the dissolve the world is exactly the painting.
// ?innerT=12 freezes the clock at 12 s (screenshots).  prefers-reduced-motion: everything stays still.

import * as THREE from 'three';

const RAMP = 5.0;                       // seconds over which the motion eases in
const HELIX_TURN_S = 48.0;              // one full turn of the helix
const WEB_BREATH_S = 9.0;               // one breath of the membrane

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// integral of the ease-in ramp from 0 to t (smoothstep(0, RAMP, s) ds)
function rampedTime(t) {
  if (t >= RAMP) return t - RAMP / 2;
  const x = t / RAMP;
  return RAMP * (x * x * x - 0.5 * x * x * x * x);
}

const VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vW;
varying vec3 vN;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// ------------------------------------------------------------------------------------------------- helix (P6)
const HELIX_COMMON = /* glsl */`
uniform sampler2D glowMap;
uniform vec2 uAxisB;          // helix axis, Blender x / y
uniform vec2 uSide;           // camera -> axis, perpendicular (Blender xy)
uniform float uNearK, uWF, uHF, uUAxis, uZC, uScale;
varying vec2 vUv;
varying vec3 vW;
varying vec3 vN;
vec3 bl(vec3 p) { return vec3(p.x, -p.z, p.y); }
float atten(float z) { return mix(1.0, 0.42, smoothstep(9.0, 55.0, abs(z - uZC))); }
vec3 glowAt(vec2 g, float z) { return texture2D(glowMap, clamp(g, vec2(0.002), vec2(0.998))).rgb * atten(z); }
// the glow where the view ray passes the helix axis (background surfaces)
vec3 rayGlow(vec3 pb) {
  vec3 cb = bl(cameraPosition);
  vec3 d = pb - cb;
  float dl = max(length(d.xy), 1e-4);
  vec2 dh = d.xy / dl;
  float s = max(dot(uAxisB - cb.xy, dh), 0.0);
  vec2 rel = cb.xy + dh * s - uAxisB;
  float sgn = dot(rel, vec2(dh.y, -dh.x)) >= 0.0 ? 1.0 : -1.0;
  float lat = sgn * length(rel) * uNearK;
  float zat = cb.z + d.z / dl * s;
  return glowAt(vec2(uUAxis + lat / uWF, 0.5 - (zat - uZC) / uHF), zat);
}
float bayer4(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  float i = q.x + q.y * 4.0;
  // 4x4 ordered dither thresholds
  float m[16];
  m[0]=0.;m[1]=8.;m[2]=2.;m[3]=10.;m[4]=12.;m[5]=4.;m[6]=14.;m[7]=6.;m[8]=3.;m[9]=11.;m[10]=1.;m[11]=9.;m[12]=15.;m[13]=7.;m[14]=13.;m[15]=5.;
  float v = 0.0;
  for (int k = 0; k < 16; k++) if (float(k) == i) v = m[k];
  return (v + 0.5) / 16.0;
}`;

const HELIX_RIBBON = HELIX_COMMON + /* glsl */`
uniform sampler2D map;
uniform vec3 uHaze;
uniform float uLive;          // 0 = the painter's still picture; 1 = once the helix moves or the visitor walks
void main() {
  vec3 pb = bl(vW);
  float lat = dot(pb.xy - uAxisB, uSide) * uNearK;
  vec3 L = glowAt(vec2(uUAxis + lat / uWF, 0.5 - (pb.z - uZC) / uHF), pb.z);
  float ndv = abs(dot(normalize(vN), normalize(cameraPosition - vW)));
  float sh = 0.70 + 0.32 * pow(ndv, 0.8) + 0.12 * pow(ndv, 10.0);     // = p6_helix.shade
  // clamp the texture footprint: at a silhouette the section is seen edge-on and the mip level would otherwise jump
  // to a blur of the whole atlas (a thin dark outline around every ribbon)
  vec2 gx = dFdx(vUv), gy = dFdy(vUv);
  float lim = 6.0 / 1024.0;
  gx *= min(1.0, lim / max(length(gx), 1e-8));
  gy *= min(1.0, lim / max(length(gy), 1e-8));
  vec3 col = textureGrad(map, vUv, gx, gy).rgb * uScale * L * sh;
  // soft light at the turning edges of the bands (the painted ribbons melt into their own glow)
  float rim = pow(1.0 - ndv, 3.0);
  col = mix(col, L * vec3(1.55, 1.25, 1.32), uLive * rim * 0.55);
  float dist = distance(vW, cameraPosition);
  col = mix(col, L * uHaze, smoothstep(28.0, 85.0, dist));
  // the ribbons are soft light: they part around a visitor who walks through them
  float a = smoothstep(0.3, 1.3, dist);
  if (a < 0.999 && a <= bayer4(gl_FragCoord.xy)) discard;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const HELIX_PLATE = HELIX_COMMON + /* glsl */`
uniform sampler2D map;
uniform mat4 uCanonVP;
uniform vec4 uPlate;          // u0, u1, v0, v1 of the canonical picture covered by the plate
uniform sampler2D wrapMap;
uniform float uCanon;         // 1 near the painter's viewpoint; away from it the plate gives way to the plain ground
void main() {
  vec4 c = uCanonVP * vec4(vW, 1.0);
  vec2 ndc = c.xy / c.w;
  vec2 img = vec2(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  vec2 uv = vec2((img.x - uPlate.x) / (uPlate.y - uPlate.x), (img.y - uPlate.z) / (uPlate.w - uPlate.z));
  vec3 det = uCanon > 0.001 ? texture2D(map, uv).rgb : vec3(0.0);
  if (uCanon < 0.999) det = mix(texture2D(wrapMap, vUv).rgb, det, uCanon);
  vec3 col = det * uScale * rayGlow(bl(vW));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const HELIX_WRAP = HELIX_COMMON + /* glsl */`
uniform sampler2D map;
void main() {
  vec3 col = texture2D(map, vUv).rgb * uScale * rayGlow(bl(vW));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const HELIX_GLASS = HELIX_COMMON + /* glsl */`
uniform float uShow, uTime, uFloorR, uR;
void main() {
  vec3 pb = bl(vW);
  vec3 cb = bl(cameraPosition);
  float r = length(pb.xy - cb.xy);                       // distance from the visitor's feet
  float ra = length(pb.xy - uAxisB);                     // distance from the helix axis
  float rings = 0.5 + 0.5 * sin(r * 4.0 - uTime * 0.8);
  float near = exp(-r / 1.8) * (0.25 + 0.75 * rings * rings);          // ripples around the visitor's feet
  float base = exp(-abs(ra - uR) / 0.7) * 0.6 + exp(-ra / 1.2) * 0.3;  // where the ribbons pass the glass
  float rim = exp(-abs(ra - uFloorR + 0.4) / 0.18);                  // the edge of the walkable glass
  float far = 1.0 - smoothstep(6.0, 24.0, r);
  float a = uShow * clamp(0.006 + 0.11 * near + 0.07 * base * far + 0.12 * rim * (1.0 - smoothstep(3.0, 12.0, r)), 0.0, 0.5);
  vec3 L = rayGlow(pb);
  vec3 col = mix(vec3(1.0, 0.70, 0.78), L * 2.4 + 0.04, 0.45);
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}`;

function helixWorld(world, cfg, engine) {
  const L = cfg.light;
  const root = world.node('P6_Helix');
  if (!root) return null;
  const glow = new THREE.TextureLoader().load(new URL('assets/paintings/p6_glow.jpg', document.baseURI).href, () => engine.invalidate(3));
  glow.colorSpace = THREE.SRGBColorSpace;
  glow.flipY = false;
  glow.minFilter = THREE.LinearFilter;
  glow.generateMipmaps = false;
  const hj = (() => { try { return JSON.parse(root.userData.helix); } catch (e) { return {}; } })();
  const axisB = new THREE.Vector2(hj.AX || 0, hj.AY || 0);
  const common = {
    glowMap: { value: glow }, uAxisB: { value: axisB }, uSide: { value: new THREE.Vector2(1, 0) }, uNearK: { value: 1 },
    uWF: { value: L.WF }, uHF: { value: L.HF }, uUAxis: { value: L.U_AXIS }, uZC: { value: L.ZC }, uScale: { value: cfg.scale || 2 },
  };
  // the painter's camera, for the projective plate
  const canon = new THREE.PerspectiveCamera(cfg.cam.vfov, cfg.cam.aspect, 0.5, 2000);
  const pose = world.pose('ANCHOR_CAM_P6');
  if (pose) {
    canon.position.copy(pose.position);
    canon.quaternion.copy(pose.quaternion);
  }
  canon.updateMatrixWorld(true);
  canon.updateProjectionMatrix();
  const canonVP = new THREE.Matrix4().multiplyMatrices(canon.projectionMatrix, canon.matrixWorldInverse);
  const glassU = { uShow: { value: 0 }, uTime: { value: 0 }, uFloorR: { value: cfg.floor_r || 27 }, uR: { value: hj.R || 1.9 } };
  const plateU = { uCanon: { value: 1 }, wrapMap: { value: null } };
  const ribU = { uLive: { value: 0 } };
  const mats = [];
  const make = (frag, extra, opts = {}) => {
    const m = new THREE.ShaderMaterial({ uniforms: { ...common, ...extra }, vertexShader: VERT, fragmentShader: frag, toneMapped: false, side: THREE.DoubleSide, ...opts });
    mats.push(m);
    return m;
  };
  world.root.traverse((o) => {
    if (!o.isMesh) return;
    const part = o.userData.inner_part || (o.parent && o.parent.userData.inner_part);
    const src = Array.isArray(o.material) ? o.material[0] : o.material;
    const map = src && src.map;
    if (part === 'ribbon') o.material = make(HELIX_RIBBON, { ...ribU, map: { value: map }, uHaze: { value: new THREE.Vector3(0.75, 0.62, 0.66) } });
    else if (part === 'plate') o.material = make(HELIX_PLATE, { ...plateU, map: { value: map }, uCanonVP: { value: canonVP }, uPlate: { value: new THREE.Vector4(cfg.plate_u[0], cfg.plate_u[1], cfg.plate_v[0], cfg.plate_v[1]) } });
    else if (part === 'wrap') {
      if (map) map.wrapS = THREE.RepeatWrapping;
      plateU.wrapMap.value = map;
      o.material = make(HELIX_WRAP, { map: { value: map } });
    } else if (part === 'glass') {
      // not `transparent`: the picker treats blended unlit meshes as see-through, but the glass must take clicks
      o.material = make(HELIX_GLASS, glassU, {
        transparent: false, depthWrite: false, blending: THREE.CustomBlending,
        blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      });
      o.renderOrder = 10;
    }
  });
  const anchor = pose ? { p: pose.position.clone(), q: pose.quaternion.clone() } : null;
  const v = new THREE.Vector2();
  return {
    mats,
    update(t, animate) {
      const cam = engine.camera;
      // camera-dependent light frame (Blender xy = three x, -z)
      v.set(axisB.x - cam.position.x, axisB.y + cam.position.z);
      const dist = v.length();
      if (dist > 1e-5) v.divideScalar(dist);
      common.uSide.value.set(v.y, -v.x);
      common.uNearK.value = smooth(0.5 * (hj.R || 1.9), 2.0 * (hj.R || 1.9), dist);
      // the glass appears once the visitor leaves the painter's viewpoint
      let show = 1, canonW = 0;
      if (anchor) {
        const d = cam.position.distanceTo(anchor.p);
        const ang = (2 * Math.acos(Math.min(1, Math.abs(cam.quaternion.dot(anchor.q))))) * 57.2958;
        show = smooth(0.12, 1.0, d / 1.2 + ang / 25);
        // the painted ground (with the paint seen through the helix) belongs to the painter's view only
        canonW = 1 - smooth(0.4, 3.0, d / 3 + ang / 30);
      }
      glassU.uShow.value = show;
      plateU.uCanon.value = plateU.wrapMap.value ? canonW : 1;
      // exactly the painting while it is still and seen from the painter's place; living otherwise
      ribU.uLive.value = 1 - (anchor ? 1 - smooth(0.05, 0.6, cam.position.distanceTo(anchor.p) / 1.2) : 0) * (1 - smooth(1.5, RAMP + 3, t));
      glassU.uTime.value = t;
      // clockwise seen from above: the ribbons climb, as on the canvas in the hall
      root.rotation.y = -(rampedTime(t) / HELIX_TURN_S) * Math.PI * 2;
      return animate;
    },
  };
}

// ------------------------------------------------------------------------------------------------- web (P7)
// Surfaces carry uv = canonical image coordinates of the rest position, aCol = colour fitted to the painting,
// aVis.x = 1 where the painter's camera sees them (painted) -> exact picture from ANCHOR_CAM_P7 while still.
const WEB_VERT = /* glsl */`
uniform float uAmp, uRamp, uTime;
uniform vec3 uCenter;
attribute vec2 aVis;
attribute vec3 aCol;
varying vec2 vUv;
varying vec3 vCol;
varying float vVis;
varying float vLight;
varying vec3 vW;
varying vec3 vN;
void main() {
  vUv = uv;
  vCol = aCol;
  vVis = aVis.x;
  vec3 p = position;
  vec3 rd = normalize(p - uCenter);
  float w = 6.2831853 / ${WEB_BREATH_S.toFixed(1)};
  // the membrane swells and thins (front and back move apart along their normals) ...
  float swell = sin(w * uTime + dot(p, vec3(0.23, 0.31, -0.19)));
  // ... and the whole web heaves in a slow wave that runs round the chamber
  float heave = sin(w * 0.5 * uTime - atan(rd.x, -rd.z) * 2.0 + rd.y * 3.0);
  p += normal * (uAmp * 0.45 * swell * uRamp) + rd * (uAmp * heave * uRamp);
  // a faint light that travels along the strands, rising from the floor to the oculus
  float band = fract(asin(clamp(rd.y, -1.0, 1.0)) * 0.9 - uTime * 0.045 + 0.13 * sin(atan(rd.x, -rd.z) * 3.0));
  vLight = uRamp * exp(-pow((band - 0.5) / 0.07, 2.0));
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vW = wp.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const WEB_FRAG = /* glsl */`
uniform sampler2D paintMap;
uniform float uGlow, uMargin, uEdge;
uniform vec3 uNdv;            // the |n.v| part of the colour fitted to the painting
uniform vec3 uHaze;
varying vec2 vUv;
varying vec3 vCol;
varying float vVis;
varying float vLight;
varying vec3 vW;
varying vec3 vN;
float h3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
void main() {
  float ndv = abs(dot(normalize(vN), normalize(cameraPosition - vW)));
  vec3 proc = max(vCol + uNdv * ndv, vec3(0.0));
  // rounded strands: a little darker where they turn away; deeper layers sink into the crimson haze
  proc *= mix(0.62, 1.04, smoothstep(0.0, 0.75, ndv));
  // soft mottling, like the glazes of the canvas
  proc *= 0.9 + 0.2 * vnoise(vW * 0.45) + 0.08 * vnoise(vW * 1.7 + 7.0);
  float dist = distance(vW, cameraPosition);
  proc = mix(proc, uHaze, smoothstep(9.0, 34.0, dist) * 0.55);
  // beyond the frame the picture is folded back at its edges (the geometry there is built the same way)
  vec2 t = abs((vUv - uEdge) / (1.0 - 2.0 * uEdge));
  vec2 mu = uEdge + (1.0 - abs(1.0 - t)) * (1.0 - 2.0 * uEdge);
  vec3 painted = texture2D(paintMap, clamp(mu, vec2(0.0005), vec2(0.9995))).rgb;
  // beyond the frame (wide screens) the painted picture fades into the fitted colours
  vec2 o2 = max(-vUv, vUv - 1.0);
  float outside = max(o2.x, o2.y);
  float keep = 1.0 - smoothstep(0.0, uMargin, outside);
  vec3 col = mix(proc, painted, clamp(vVis, 0.0, 1.0) * keep);
  col *= 1.0 + uGlow * vLight;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const FLOOR_VERT = /* glsl */`
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FLOOR_FRAG = /* glsl */`
uniform vec3 uCenter;
uniform float uWallR, uTime, uRamp;
varying vec3 vW;
void main() {
  float r = length(vW.xz - uCenter.xz);
  float rv = length(vW.xz - cameraPosition.xz);
  vec3 base = vec3(0.034, 0.0045, 0.012);                                     // linear, about #34060f
  vec3 pink = vec3(0.62, 0.07, 0.24);
  float wall = exp(-abs(r - uWallR) / 1.6);                                    // the web's glow on the floor
  float pool = exp(-rv / 2.2) * (0.6 + 0.4 * uRamp * (0.5 + 0.5 * sin(rv * 3.0 - uTime * 0.9)));
  float far = smoothstep(uWallR + 2.0, uWallR + 18.0, r);
  vec3 col = base * (1.0 + 0.6 * exp(-r / 7.0)) + pink * (0.05 * wall + 0.035 * pool);
  col *= 1.0 - 0.6 * far;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

function webWorld(world, cfg, engine) {
  const paint = new THREE.TextureLoader().load(new URL('assets/paintings/p7.jpg', document.baseURI).href, () => engine.invalidate(3));
  paint.colorSpace = THREE.SRGBColorSpace;
  paint.flipY = false;
  paint.anisotropy = 4;
  const c = cfg.center || [0, 0, 0];
  const center = new THREE.Vector3(c[0], c[2], -c[1]);
  const shared = { uTime: { value: 0 }, uRamp: { value: 0 } };
  const radii = cfg.radii || [10.5, 17, 27];
  let n = 0;
  world.root.traverse((o) => {
    if (!o.isMesh) return;
    const part = o.userData.inner_part;
    if (part === 'web1' || part === 'web2' || part === 'vault') {
      const g = o.geometry;
      if (!g.getAttribute('uv1') || !g.getAttribute('color')) return;
      g.setAttribute('aVis', g.getAttribute('uv1'));
      g.setAttribute('aCol', g.getAttribute('color'));
      o.material = new THREE.ShaderMaterial({
        uniforms: { ...shared, uCenter: { value: center }, paintMap: { value: paint },
          uAmp: { value: Number(o.userData.breathe) || 0 }, uGlow: { value: part === 'vault' ? 0.0 : 0.3 },
          uMargin: { value: cfg.margin || 0.12 }, uEdge: { value: cfg.edge || 0 }, uHaze: { value: new THREE.Vector3(0.06, 0.004, 0.018) }, uNdv: { value: new THREE.Vector3(...((cfg.ndv && cfg.ndv[part]) || [0, 0, 0])) } },
        vertexShader: WEB_VERT, fragmentShader: WEB_FRAG, toneMapped: false, side: THREE.DoubleSide,
      });
      o.frustumCulled = false;            // the breathing moves vertices past the bounding sphere
      n++;
    } else if (part === 'floor') {
      o.material = new THREE.ShaderMaterial({
        uniforms: { ...shared, uCenter: { value: center }, uWallR: { value: radii[0] - 1.0 } },
        vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG, toneMapped: false,
      });
    }
  });
  if (!n) return null;
  return {
    update(t, animate) {
      shared.uTime.value = t;
      shared.uRamp.value = smooth(0, RAMP, t);
      return animate;
    },
  };
}

// ------------------------------------------------------------------------------------------------- install
export function installInnerLiving(engine) {
  const q = new URLSearchParams(location.search);
  const frozen = q.has('innerT') ? Math.max(0, parseFloat(q.get('innerT')) || 0) : null;
  const still = engine.reducedMotion && frozen === null;
  let active = null;
  let t = 0;

  engine.onWorld((world) => {
    active = null;
    t = frozen ?? 0;
    const raw = world && world.env && world.env.extras && world.env.extras.inner;
    if (!raw) return;
    let cfg = null;
    try { cfg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { console.warn('[pw] ENV.inner is not JSON'); return; }
    try {
      if (cfg.kind === 'helix') active = helixWorld(world, cfg, engine);
      else if (cfg.kind === 'web') active = webWorld(world, cfg, engine);
    } catch (err) {
      console.warn('[pw] inner_living: ' + (err && err.message ? err.message : err));
      active = null;
    }
    if (active) active.update(t, false);
  });

  engine.onUpdate((dt) => {
    if (!active) return false;
    const animate = !still && frozen === null;
    if (animate) t += dt;
    return active.update(t, animate);
  });
}
