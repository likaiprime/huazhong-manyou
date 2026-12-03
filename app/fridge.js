// Interaction 1: the fridge under the right-hand man of P5.
//
// Every node tagged action="fridge" (and its descendants) is clickable.  Fridge_Door has its origin on the hinge
// and swings about its local Y axis in three.js (= Blender local +Z) by +open_deg: outward, away from the body.
// The world is unlit, so "the light comes on" is a brightness switch: the interior (Fridge_Shelf, Fridge_EggTray,
// Fridge_Egg_*, Fridge_Lamp and the cavity walls of Fridge_Body) goes from DIM to full colour while the door opens,
// and the lamp glows.

import * as THREE from 'three';
import { ease, clamp } from './anim.js';

const INTERIOR = /^Fridge_(Shelf|EggTray|Egg_\d+|Lamp|Interior|Cavity)/;
const DIM = 0.55;
const LAMP_PEAK = 1.75;          // the lamp colour multiplier when fully on (clamps toward white)
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function haloTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,246,214,1)');
  grd.addColorStop(0.25, 'rgba(255,234,190,0.55)');
  grd.addColorStop(0.6, 'rgba(255,220,170,0.12)');
  grd.addColorStop(1, 'rgba(255,220,170,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Bounding box of the hollow inside a fridge body mesh (local coordinates) or null when it has none. */
function cavityBox(geometry) {
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox, pos = geometry.attributes.position;
  const m = 0.015, box = new THREE.Box3(), v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    // well inside the outer shell on every side except the open front (+Z = Blender -Y)
    if (v.x > bb.min.x + m && v.x < bb.max.x - m && v.y > bb.min.y + m && v.y < bb.max.y - m && v.z > bb.min.z + m && v.z < bb.max.z - m * 0.5) box.expandByPoint(v);
  }
  if (box.isEmpty()) return null;
  box.expandByScalar(0.006);
  box.max.z = Math.max(box.max.z, bb.max.z - 0.004);
  return box;
}

function dimmableBody(mesh, uniforms) {
  const box = cavityBox(mesh.geometry);
  if (!box) return false;
  const mat = mesh.material.clone();
  uniforms.uCavMin = { value: box.min.clone() };
  uniforms.uCavMax = { value: box.max.clone() };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCavPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCavPos = transformed;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCavPos;\nuniform vec3 uCavMin;\nuniform vec3 uCavMax;\nuniform float uDim;')
      .replace('#include <map_fragment>', '#include <map_fragment>\nif (all(greaterThan(vCavPos, uCavMin)) && all(lessThan(vCavPos, uCavMax))) diffuseColor.rgb *= uDim;');
  };
  mat.customProgramCacheKey = () => 'pw-fridge-cavity';
  mesh.material = mat;
  return true;
}

export function installFridge(engine) {
  const { interact, controls, anim } = engine;
  const states = new WeakMap();
  let halo = null;

  function setup(world) {
    if (states.has(world)) return states.get(world);
    const door = world.node('Fridge_Door');
    if (!door) {
      states.set(world, null);
      return null;
    }
    const s = { door, rest: door.quaternion.clone(), openDeg: Number(door.userData.open_deg) || 105, angle: 0, open: false, busy: null, parts: [], lamp: null, halo: null, uniforms: { uDim: { value: DIM } } };
    for (const [name, node] of world.nodes) {
      if (!INTERIOR.test(name)) continue;
      node.traverse((m) => {
        if (!m.isMesh || m.userData.__fridgeDim) return;
        m.userData.__fridgeDim = true;
        m.material = m.material.clone();
        const item = { mesh: m, base: m.material.color.clone(), lamp: /Lamp/.test(name) };
        s.parts.push(item);
        if (item.lamp) s.lamp = item;
      });
    }
    const body = world.node('Fridge_Body');
    if (body && body.isMesh) dimmableBody(body, s.uniforms);
    if (s.lamp) {
      halo = halo || haloTexture();
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: halo, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
      sp.name = '__fridge_halo';
      sp.userData.no_outline = 1;
      sp.raycast = () => {};
      sp.scale.setScalar(0.28);
      sp.visible = false;
      s.lamp.mesh.add(sp);
      s.halo = sp;
    }
    states.set(world, s);
    light(s, 0);
    return s;
  }

  function light(s, k) {
    const dim = DIM + (1 - DIM) * k;
    for (const p of s.parts) p.mesh.material.color.copy(p.base).multiplyScalar(p.lamp ? DIM + (LAMP_PEAK - DIM) * k : dim);
    s.uniforms.uDim.value = dim;
    if (s.halo) {
      s.halo.material.opacity = 0.75 * k;
      s.halo.visible = k > 0.01;
    }
  }

  function setAngle(s, deg) {
    s.angle = deg;
    s.door.quaternion.copy(s.rest).multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, THREE.MathUtils.degToRad(deg)));
    // the interior lights up with the opening (most of it in the first half of the swing)
    light(s, clamp(deg / (s.openDeg * 0.6), 0, 1));
    engine.invalidate();
  }

  async function toggle(open) {
    const world = engine.worlds.current;
    const s = world && setup(world);
    if (!s) return false;
    if (open === undefined) open = !s.open;
    if (s.busy) await s.busy;
    if (open === s.open) return true;
    s.open = open;
    const run = async () => {
      controls.lock();
      try {
        if (open && world.anchors.has('ANCHOR_FRIDGE_VIEW')) await controls.flyTo('ANCHOR_FRIDGE_VIEW', 1.3);
        const from = s.angle, to = open ? s.openDeg : 0;
        await anim.tween({ duration: open ? 1.1 : 0.8, ease: open ? ease.inOutCubic : ease.inOut, update: (k) => setAngle(s, from + (to - from) * k) });
      } finally {
        controls.unlock();
      }
    };
    s.busy = run();
    try {
      await s.busy;
    } finally {
      s.busy = null;
    }
    return true;
  }

  engine.onWorld((world) => setup(world));

  interact.register('fridge', {
    distance: 7,
    prompt: (node, world) => {
      const s = setup(world);
      if (!s || s.busy) return null;
      return s.open ? '关上冰箱' : '打开冰箱';
    },
    activate: () => toggle(),
    act: (arg) => toggle(arg === 'open' ? true : arg === 'close' ? false : undefined),
  });

  return {
    isOpen: () => {
      const w = engine.worlds.current;
      const s = w && states.get(w);
      return !!(s && s.open);
    },
    close: () => toggle(false),
  };
}
