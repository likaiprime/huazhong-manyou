// Gallery spotlights (blender/scenes/spotlights.py).  The world is unlit, so each spot's light is a decal whose
// blending this module sets up:
//   spot="wall" / "canvas"   light blending: result = paint * (1 + gain * light), i.e. the paint is brightened the way
//                            a real lamp brightens it (darks stay dark, no grey veil).  light = texture rgb * alpha.
//   spot="beam"              a faint additive cone; its sides fade out at grazing angles so it reads as lit air
//                            rather than a solid cone.
// The decals are transparent + unlit, so picking (interact.js) looks through them; they carry no_outline=1.
// ?spot=0 hides all spot light (fixtures stay), ?spotGain=1.2 scales it (tuning).
import * as THREE from 'three';

const ALPHA_SCALE = 0.5;               // the textures store light * 0.5 in alpha (a mild fallback without this script)
const GAIN = { wall: 1.3, canvas: 0.28 };
const BEAM_GAIN = 0.07;

const BEAM_VERT = /* glsl */`
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const BEAM_FRAG = /* glsl */`
uniform sampler2D map; uniform vec3 color; uniform float gain;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() {
  vec4 t = texture2D(map, vUv);
  float face = abs(dot(normalize(vN), normalize(vV)));
  float a = t.a * pow(face, 1.6) * gain;
  gl_FragColor = vec4(color * a, 1.0);
}`;

function spotKind(o, root) {
  for (let n = o; n && n !== root; n = n.parent) {
    const v = n.userData && n.userData.spot;
    if (v) return String(v);
  }
  return null;
}

export function installSpotlights(engine) {
  const q = new URLSearchParams(location.search);
  const off = q.get('spot') === '0';
  const scale = q.has('spotGain') ? Math.max(0, parseFloat(q.get('spotGain')) || 0) : 1;
  const done = new WeakSet();

  engine.onWorld((world) => {
    if (!world || !world.root) return;
    const beamMats = new Map();
    world.root.traverse((m) => {
      if (!m.isMesh || !m.material || Array.isArray(m.material)) return;
      const kind = spotKind(m, world.root);
      if (!kind) return;
      if (off) {
        m.visible = false;
        return;
      }
      const src = m.material;
      if (kind === 'beam') {
        let mat = beamMats.get(src);
        if (!mat) {
          mat = new THREE.ShaderMaterial({
            uniforms: { map: { value: src.map }, color: { value: new THREE.Color(1, 1, 1) }, gain: { value: BEAM_GAIN * scale / ALPHA_SCALE } },
            vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide,
            blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
            blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, toneMapped: false, fog: false,
          });
          if (src.color) mat.uniforms.color.value.copy(src.color);
          mat.name = 'M_Spot_Beam_Air';
          beamMats.set(src, mat);
        }
        m.material = mat;
        m.renderOrder = 3;
        return;
      }
      if (done.has(src)) return;
      done.add(src);
      const g = (GAIN[kind] ?? 0.5) * scale / ALPHA_SCALE;
      src.transparent = true;
      src.depthWrite = false;
      src.premultipliedAlpha = true;            // rgb * alpha = the light
      src.blending = THREE.CustomBlending;
      src.blendEquation = THREE.AddEquation;
      src.blendSrc = THREE.DstColorFactor;      // paint * light ...
      src.blendDst = THREE.OneFactor;           // ... + paint
      src.blendSrcAlpha = THREE.ZeroFactor;
      src.blendDstAlpha = THREE.OneFactor;
      src.color.setScalar(g);
      src.toneMapped = false;
      src.needsUpdate = true;
    });
    world.root.traverse((m) => {
      const kind = m.isMesh && spotKind(m, world.root);
      if (kind === 'wall' || kind === 'canvas') m.renderOrder = kind === 'wall' ? 1 : 2;
    });
    if (engine.invalidate) engine.invalidate(2);
  });
}
