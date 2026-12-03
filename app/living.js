// Living paintings: canvases tagged living="helix" | "web" (blender/scenes/gallery.py) are animated in an endless loop.
//   helix: the twisted ribbons turn about their axis. Turning a helix = sliding it along its axis by one period per
//          turn, so the painting's own ribbons are slid by one measured period (0.206 of the height) and cross-faded
//          into a seamless loop. The painted glow stays where it is: ribbons are divided by a blurred copy of the
//          painting (assets/paintings/p6_glow.jpg), moved, and lit again by the unmoved glow.
//   web:   the membrane network sways and breathes (a slow, time-periodic domain warp) and a faint light travels
//          along the strands. Every time term is a whole multiple of the loop angle, so the loop has no seam.
// ?livingT=0.25 freezes the loop at that fraction (screenshots). prefers-reduced-motion: pictures stay still.
import * as THREE from 'three';

const LOOP_S = { helix: 10.0, web: 16.0 };
const HELIX_PERIOD = 323 / 1568;
const NEAR = 16;                       // animate only within this distance (metres) of the camera

const VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const HELIX = /* glsl */`
uniform sampler2D map; uniform sampler2D glow; uniform float phase; uniform float period;
varying vec2 vUv;
vec3 detail(vec2 p) { return texture2D(map, p).rgb / max(texture2D(glow, p).rgb, vec3(0.03)); }
void main() {
  vec2 uv = vUv;
  vec2 a = vec2(uv.x, uv.y + phase * period);
  vec2 b = vec2(uv.x, uv.y - (1.0 - phase) * period);
  // one clean slide for most of the turn; cross-fade to the copy one period back only near the end of it
  float tb = smoothstep(0.72, 1.0, phase);
  float fa = 1.0 - smoothstep(0.93, 1.0, a.y);        // feathered: sample a runs off the canvas bottom
  float fb = smoothstep(0.0, 0.07, b.y);               // sample b runs off the top
  float pa = (1.0 - tb) * fa, pb = tb * fb;
  float rem = max(0.0, 1.0 - pa - pb);
  vec3 A = detail(a), B = detail(b);
  vec3 d = pa * A + pb * B + rem * mix(A, B, fb);
  vec3 col = d * texture2D(glow, uv).rgb;
  float m = smoothstep(0.08, 0.20, uv.x) * (1.0 - smoothstep(0.88, 0.98, uv.x));   // only the ribbon column moves
  m *= smoothstep(0.0, 0.02, uv.y) * (1.0 - smoothstep(0.98, 1.0, uv.y));
  gl_FragColor = vec4(mix(texture2D(map, uv).rgb, col, m), 1.0);
  #include <colorspace_fragment>
}`;

const WEB = /* glsl */`
uniform sampler2D map; uniform float t;
varying vec2 vUv;
void main() {
  vec2 uv = vUv;
  vec2 w = vec2(sin(uv.y * 6.0 + t) * 0.016 + sin((uv.x + uv.y) * 9.0 - 2.0 * t) * 0.009 + sin(uv.x * 14.0 + 3.0 * t) * 0.004,
                cos(uv.x * 5.0 - t) * 0.016 + sin((uv.x - uv.y) * 8.0 + 2.0 * t) * 0.009 + cos(uv.y * 13.0 - 3.0 * t) * 0.004);
  float edge = smoothstep(0.0, 0.07, uv.x) * smoothstep(0.0, 0.07, uv.y) * smoothstep(0.0, 0.07, 1.0 - uv.x) * smoothstep(0.0, 0.07, 1.0 - uv.y);
  vec2 c = vec2(0.5) + 0.04 * vec2(cos(t), sin(t));
  vec2 breathe = c + (uv - c) * (1.0 + 0.022 * sin(t));          // holes open and close a little
  vec2 p = uv + (breathe - uv + w) * edge;                         // canvas border stays put
  vec3 col = texture2D(map, p).rgb;
  float lum = dot(col, vec3(0.3, 0.5, 0.2));
  float strand = smoothstep(0.18, 0.42, lum);                       // the pale strands (linear light)
  float wave = 0.5 + 0.5 * sin((uv.x * 1.3 + uv.y * 0.9) * 11.0 - 2.0 * t);
  col *= 1.0 + 0.12 * strand * wave * wave;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

export function installLiving(engine) {
  const q = new URLSearchParams(location.search);
  const frozen = q.has('livingT') ? Math.max(0, Math.min(1, parseFloat(q.get('livingT')) || 0)) : null;
  const still = engine.reducedMotion && frozen === null;
  const loader = new THREE.TextureLoader();
  let glowTex = null;
  const getGlow = () => {
    if (!glowTex) {
      glowTex = loader.load(new URL('assets/paintings/p6_glow.jpg', document.baseURI).href, () => engine.invalidate && engine.invalidate(2));
      glowTex.colorSpace = THREE.SRGBColorSpace;
    }
    return glowTex;
  };
  let items = [];
  const pos = new THREE.Vector3();

  engine.onWorld((world) => {
    items = [];
    if (!world || !world.root) return;
    world.root.traverse((node) => {
      const kind = node.userData && node.userData.living;
      if (kind !== 'helix' && kind !== 'web') return;
      node.traverse((m) => {
        if (!m.isMesh || !m.material || !m.material.map) return;          // the image face, not the canvas edge
        const map = m.material.map;
        const uniforms = kind === 'helix'
          ? { map: { value: map }, glow: { value: getGlow() }, phase: { value: frozen ?? 0 }, period: { value: HELIX_PERIOD } }
          : { map: { value: map }, t: { value: (frozen ?? 0) * Math.PI * 2 } };
        const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: kind === 'helix' ? HELIX : WEB, toneMapped: false });
        mat.name = 'M_Living_' + kind;
        m.material = mat;
        items.push({ kind, mesh: m, uniforms });
      });
    });
  });

  engine.onUpdate((dt, time) => {
    if (!items.length || still || frozen !== null) return false;
    const cam = engine.camera;
    let changed = false;
    for (const it of items) {
      it.mesh.getWorldPosition(pos);
      if (cam && cam.position.distanceTo(pos) > NEAR) continue;
      const f = (time / LOOP_S[it.kind]) % 1;
      if (it.kind === 'helix') it.uniforms.phase.value = f;
      else it.uniforms.t.value = f * Math.PI * 2;
      changed = true;
    }
    return changed;
  });
}
