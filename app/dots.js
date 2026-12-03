// P1 「星尘」: the dot cloud (docs/TECH.md section 5).  dots.bin = little-endian Float32, 8 values per dot:
// [x, y, z (Blender coords, m), diameter (m), r, g, b (sRGB 0..1), glow 0..1].  Every dot becomes one instance of
// a small lumpy paint blob: unlit (the colour is the painted colour), no outline, no shadow, glow lifts it into
// the bloom range.

import * as THREE from 'three';

export const DOT_GLOW = 1.1;

function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @returns {{data: Float32Array, count: number, stride: number}} */
export function parseDots(buffer, meta) {
  const stride = Math.max(8, (meta && meta.stride) | 0 || 8);
  const available = Math.floor(buffer.byteLength / (4 * stride));
  const count = Math.max(0, Math.min(available, meta && Number.isFinite(meta.count) ? meta.count : available));
  return { data: new Float32Array(buffer, 0, count * stride), count, stride };
}

export function buildDots({ data, count, stride }) {
  const geo = new THREE.IcosahedronGeometry(0.5, count > 24000 ? 0 : 1);
  // slightly lumpy so the blobs do not read as perfect spheres
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 1 + 0.12 * Math.sin(v.x * 9.1 + v.y * 5.3) * Math.cos(v.z * 7.7 + v.x * 3.1);
    pos.setXYZ(i, v.x * k, v.y * k, v.z * k);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({ fog: false });
  mat.name = 'M_Dots';
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'P1_Dots';
  mesh.userData = { unlit: 1, no_outline: 1, no_shadow: 1, dots: count };
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  const rnd = rng32(20261202);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const e = new THREE.Euler(), c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    p.set(data[o], data[o + 2], -data[o + 1]);                      // Blender (x, y, z) -> three (x, z, -y)
    // a low-poly icosahedron covers less than its nominal disc: scale up so the painted dot area is kept
    const d = Math.max(1e-4, data[o + 3]) * (count > 24000 ? 1.146 : 1.038);
    e.set(rnd() * 6.283, rnd() * 6.283, rnd() * 6.283);
    q.setFromEuler(e);
    s.set(d * (0.86 + 0.28 * rnd()), d * (0.86 + 0.28 * rnd()), d * (0.86 + 0.28 * rnd()));
    m.compose(p, q, s);
    mesh.setMatrixAt(i, m);
    c.setRGB(data[o + 4], data[o + 5], data[o + 6], THREE.SRGBColorSpace).multiplyScalar(1 + DOT_GLOW * data[o + 7]);
    mesh.setColorAt(i, c);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}
