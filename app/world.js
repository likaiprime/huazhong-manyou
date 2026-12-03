// World manager: loads the GLBs of a world, turns the metadata of docs/TECH.md section 4 into runtime structures
// and switches between worlds.
//
//   world.node(name)                 any named node (Fridge_Door, Tarot_Card_Proto, Art_P3 ...)
//   world.pose(name)                 ANCHOR_* / SPAWN_* -> { position (eye), quaternion, fov, aspect, kind, node }
//   world.interactOf(object)         the kind="interact" ancestor of a mesh (or null)
//   world.setLightGroup('fridge', true, 0.3)    fade the LIGHT_* hints tagged group="fridge"
//   world.adopt(object)              apply flags / materials / shadows to objects added at runtime
//   world.colliders                  footprints + walk grid (collide.js)
//   worlds.goto('p2', { pose })      switch world (loads on demand, disposes worlds that are no longer needed)

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Colliders, Footprint, WalkGrid } from './collide.js';
import { parseDots, buildDots } from './dots.js';

export const GLOW_LIT = 0.9;      // emissive lift (x albedo) per unit of `glow` on lit meshes
export const GLOW_UNLIT = 0.55;   // brightness lift per unit of `glow` on unlit meshes
const BACKDROP_SIZE = 150;        // metres: larger meshes are backdrop (sea, sky): never cast, never fitted
const DEFAULT_GROUND = '#b98f6e';

const _v = new THREE.Vector3();
const _box = new THREE.Box3();

export class LoadError extends Error {
  constructor(url, status, detail = '') {
    super(`无法加载 ${url}${status ? `（HTTP ${status}）` : ''}${detail ? `：${detail}` : ''}`);
    this.name = 'LoadError';
    this.url = url;
    this.status = status;
  }
}

export const truthy = (v) =>
  v === true || v === 'true' || (typeof v === 'number' && v > 0) || (typeof v === 'string' && parseFloat(v) > 0);

export function parseColor(v, fallback = '#ffffff') {
  const c = new THREE.Color(fallback);
  if (typeof v === 'string' && v.trim()) {
    const s = v.trim();
    c.set(/^[0-9a-f]{6}$/i.test(s) ? '#' + s : s);
  } else if (Array.isArray(v) && v.length >= 3) {
    c.setRGB(+v[0], +v[1], +v[2], THREE.SRGBColorSpace);
  } else if (typeof v === 'number') {
    c.setHex(v);
  }
  return c;
}

const num = (v, fallback) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : fallback);

/** fetch -> ArrayBuffer with byte progress and readable errors */
export async function fetchBuffer(url, onProgress) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-cache' });
  } catch (err) {
    throw new LoadError(url, 0, '网络请求失败');
  }
  if (!res.ok) throw new LoadError(url, res.status);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) {
    const buf = await res.arrayBuffer();
    if (onProgress) onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (onProgress) onProgress(loaded, Math.max(total, loaded));
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out.buffer;
}

/** nearest value of a userData key on the object or its ancestors (stops at `stop`) */
function inherited(o, key, stop) {
  for (let n = o; n && n !== stop; n = n.parent) {
    const v = n.userData ? n.userData[key] : undefined;
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

const TEX_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'bumpMap'];

export class World {
  constructor(id, def, engine) {
    this.id = id;
    this.def = def || {};
    this.title = this.def.title || id;
    this.engine = engine;
    this.root = new THREE.Group();
    this.root.name = 'WORLD_' + id;
    this.nodes = new Map();
    this.anchors = new Map();
    this.spawns = new Map();
    this.interactables = [];
    this.floors = [];
    this.floorSet = new WeakSet();
    this.colliders = new Colliders();
    this.lights = [];               // { node, light, type, group, intensity, on }
    this.sun = null;
    this.env = { background: null, fogColor: null, fogNear: 0, fogFar: 0, eyeHeight: 1.5, exposure: 1, lighting: 'unlit', extras: {} };
    this.lighting = 'unlit';        // ENV.lighting: "unlit" (default, projection-painted) | "lit" (legacy path)
    this.bounds = new THREE.Box3();         // everything that is drawn
    this.shadowBounds = new THREE.Box3();   // shadow casters only
    this.floorY = 0;
    this.materials = new Set();
    this._matCache = new Map();
    this.dots = null;
    this.warnings = [];
    this.disposed = false;
    this.active = false;
    this.stats = { meshes: 0, triangles: 0, materials: 0, textures: 0, colliders: 0, floors: 0, anchors: 0, spawns: 0, interactables: 0, lights: 0, dots: 0 };
  }

  // ------------------------------------------------------------------------------------------- building
  build(scenes, dots) {
    for (const s of scenes) this.root.add(s);
    if (dots) {
      this.dots = buildDots(dots);
      this.root.add(this.dots);
    }
    this.root.updateMatrixWorld(true);

    const colliderNodes = [], lightNodes = [], foreignLights = [];
    let envNode = null;
    this.root.traverse((o) => {
      if (!envNode && o !== this.root && (String(o.userData.kind || '').toLowerCase() === 'env' || o.name === 'ENV')) envNode = o;
    });
    if (envNode) this._readEnv(envNode);
    this.root.traverse((o) => {
      if (o === this.root) return;
      if (o.name && !this.nodes.has(o.name)) this.nodes.set(o.name, o);
      if (o.isLight) {
        foreignLights.push(o);
        return;
      }
      const kind = String(o.userData.kind || '').toLowerCase();
      const name = o.name || '';
      if (kind === 'collider' || name.startsWith('COL_')) colliderNodes.push(o);
      else if (kind === 'anchor' || name.startsWith('ANCHOR_')) this.anchors.set(name, o);
      else if (kind === 'spawn' || name.startsWith('SPAWN_')) this.spawns.set(name, o);
      else if (kind === 'light' || (name.startsWith('LIGHT_') && !o.isMesh)) lightNodes.push(o);
      else if (kind === 'env' || name === 'ENV') { /* read above */ }
      else if (kind === 'floor') o.traverse((m) => m.isMesh && !this.floorSet.has(m) && (this.floorSet.add(m), this.floors.push(m)));
      if (kind === 'interact') this.interactables.push(o);
    });

    // real glTF lights would double the LIGHT_* hints: drop them
    for (const l of foreignLights) {
      this.warnings.push(`glTF light "${l.name}" ignored (the viewer builds lights from LIGHT_* hints)`);
      l.removeFromParent();
    }

    // colliders: footprint, then invisible and unpickable
    const colliderMeshes = new Set();
    for (const node of colliderNodes) {
      node.traverse((m) => {
        if (!m.isMesh || colliderMeshes.has(m)) return;
        colliderMeshes.add(m);
        if (m.userData.shape === undefined && node.userData.shape !== undefined) m.userData.shape = node.userData.shape;
        const fp = Footprint.fromMesh(m);
        if (fp) this.colliders.add(fp);
        else this.warnings.push(`collider "${m.name}" has no usable footprint`);
        m.visible = false;
        m.raycast = () => {};
        m.castShadow = m.receiveShadow = false;
        m.userData.__collider = true;
      });
    }

    // meshes: flags, materials, shadows, bounds
    this.root.traverse((o) => {
      if (o.isMesh && !o.userData.__collider) this._setupMesh(o);
    });

    for (const n of lightNodes) this._buildLight(n);

    // floors -> walkable mask; the base floor height comes from the first spawn
    if (this.floors.length) this.colliders.grid = WalkGrid.fromMeshes(this.floors);
    const firstSpawn = this.spawns.values().next().value;
    if (firstSpawn) this.floorY = firstSpawn.getWorldPosition(_v).y;
    else if (this.floors.length) {
      _box.setFromObject(this.floors[0]);
      this.floorY = _box.max.y;
    }

    this._countStats();
    return this;
  }

  _flags(mesh) {
    return {
      unlit: this.lighting !== 'lit' || truthy(inherited(mesh, 'unlit', this.root)),
      glow: Math.max(0, Math.min(4, num(inherited(mesh, 'glow', this.root), 0))),
      noShadow: truthy(inherited(mesh, 'no_shadow', this.root)),
      noOutline: truthy(inherited(mesh, 'no_outline', this.root)),
    };
  }

  _setupMesh(mesh) {
    const f = this._flags(mesh);
    mesh.userData.__flags = f;
    if (!(mesh.isInstancedMesh && mesh.userData.dots)) {
      if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((m) => this._material(m, f));
      else if (mesh.material) mesh.material = this._material(mesh.material, f);
    } else {
      this.materials.add(mesh.material);
    }
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const blended = !!mat && mat.transparent && !(mat.alphaTest > 0);
    _box.setFromObject(mesh);
    const size = _box.isEmpty() ? 0 : _box.getSize(_v).length();
    const backdrop = size > BACKDROP_SIZE;
    const lit = this.lighting === 'lit';
    mesh.castShadow = lit && !f.unlit && !f.noShadow && !blended && !backdrop && !mesh.isInstancedMesh;
    mesh.receiveShadow = lit && !f.unlit;
    if (!_box.isEmpty()) {
      this.bounds.union(_box);
      if (mesh.castShadow) this.shadowBounds.union(_box);
    }
  }

  _material(src, f) {
    const key = src.uuid + (f.unlit ? '|u|' : '|l|') + f.glow;
    let m = this._matCache.get(key);
    if (m) return m;
    if (f.unlit) {
      if (src.isMeshBasicMaterial) m = src.clone();
      else {
        // projection-painted: the base-colour texture IS the paint (the exporter also mirrors it as emissive)
        m = new THREE.MeshBasicMaterial({
          color: src.color ? src.color.clone() : new THREE.Color(1, 1, 1), map: src.map || src.emissiveMap || null, transparent: src.transparent,
          opacity: src.opacity, alphaTest: src.alphaTest, side: src.side, depthWrite: src.depthWrite, vertexColors: src.vertexColors,
        });
        m.name = src.name;
      }
      m.fog = false;                              // skies and glow cards are not fogged
      // `glow` only lifts unlit glow cards inside LIT worlds: in a painted world the paint already carries the glow
      if (f.glow > 0 && this.lighting === 'lit') m.color.multiplyScalar(1 + GLOW_UNLIT * f.glow);
    } else {
      m = f.glow > 0 ? src.clone() : src;
      if ('metalness' in m) m.metalness = 0;     // no environment map: metals would only go black
      if (f.glow > 0 && m.emissive) {
        const lift = GLOW_LIT * f.glow / Math.max(m.emissiveIntensity || 1, 1e-3);
        if (m.emissiveMap) m.emissiveIntensity = (m.emissiveIntensity || 1) * (1 + f.glow);
        else {
          m.emissiveMap = m.map || null;
          m.emissive.add(_tmpColor.copy(m.color).multiplyScalar(lift));
        }
      }
    }
    const aniso = this.engine ? this.engine.maxAnisotropy : 1;
    for (const slot of TEX_SLOTS) {
      const t = m[slot];
      if (t && t.isTexture && t.anisotropy < aniso) {
        t.anisotropy = aniso;
        t.needsUpdate = true;
      }
    }
    this._matCache.set(key, m);
    this.materials.add(m);
    return m;
  }

  _readEnv(node) {
    const u = node.userData, e = this.env;
    if (u.background) e.background = parseColor(u.background);
    if (u.fog_color) e.fogColor = parseColor(u.fog_color);
    e.fogNear = num(u.fog_near, 0);
    e.fogFar = num(u.fog_far, 0);
    e.eyeHeight = num(u.eye_height, 1.5);
    e.exposure = num(u.exposure, 1);
    e.lighting = String(u.lighting || 'unlit').toLowerCase() === 'lit' ? 'lit' : 'unlit';
    this.lighting = e.lighting;
    e.extras = u;                                 // optional keys (line_color, line_strength, paint ...) are read by the renderer
  }

  _buildLight(node) {
    const u = node.userData;
    let type = String(u.type || '').toLowerCase();
    if (!type) type = /SUN/i.test(node.name) ? 'sun' : /HEMI|SKY|AMBIENT/i.test(node.name) ? 'hemi' : 'point';
    const color = parseColor(u.color, '#ffffff');
    const group = u.group ? String(u.group) : null;
    if (this.lighting !== 'lit') {
      // unlit world: a LIGHT_* hint is only a brightness switch for its group (the interactions handle it)
      this.lights.push({ node, light: null, type: type || 'point', group, intensity: num(u.intensity, 1), on: !group });
      return;
    }
    let light, intensity;
    if (type === 'sun' || type === 'directional') {
      type = 'sun';
      intensity = num(u.intensity, 3);
      light = new THREE.DirectionalLight(color, intensity);
      // direction of travel = local -Z in Blender = local -Y in three.js
      light.userData.dir = new THREE.Vector3(0, -1, 0).transformDirection(node.matrixWorld).normalize();
      light.castShadow = u.cast_shadow === undefined ? true : truthy(u.cast_shadow);
      light.position.copy(light.userData.dir).multiplyScalar(-50);
      this.root.add(light, light.target);
      if (!this.sun && !group) this.sun = light;
    } else if (type === 'hemi' || type === 'hemisphere' || type === 'ambient') {
      type = 'hemi';
      intensity = num(u.intensity, 1.5);
      light = new THREE.HemisphereLight(color, parseColor(u.ground_color, DEFAULT_GROUND), intensity);
      this.root.add(light);
    } else {
      type = 'point';
      intensity = num(u.intensity, 1);
      light = new THREE.PointLight(color, intensity, Math.max(0, num(u.distance, 0)), 2);
      light.castShadow = truthy(u.cast_shadow);
      if (light.castShadow) {
        light.shadow.mapSize.set(512, 512);
        light.shadow.camera.near = 0.05;
        light.shadow.camera.far = light.distance > 0 ? light.distance : 12;
        light.shadow.bias = -0.003;
        light.shadow.radius = 2;
      }
      node.add(light);                            // follows the hint (and whatever the hint is parented to)
    }
    light.name = node.name + '__light';
    if (group) light.intensity = 0;               // stays in the scene at 0 so toggling never recompiles shaders
    this.lights.push({ node, light, type, group, intensity, on: !group });
  }

  /** Fit the sun's orthographic shadow frustum to the shadow casters (static scene -> one tight map). */
  fitSun(maxSize = 4096) {
    const light = this.sun;
    if (!light) return;
    const box = this.shadowBounds;
    if (!light.castShadow || box.isEmpty()) {
      light.castShadow = false;
      return;
    }
    const dir = light.userData.dir;
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = size.length() / 2;
    light.position.copy(c).addScaledVector(dir, -(radius + 8));
    light.target.position.copy(c);
    const up = size.z >= size.x ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    if (Math.abs(up.dot(dir)) > 0.98) up.set(0, 1, 0);
    const cam = light.shadow.camera;
    cam.up.copy(up);
    const rot = new THREE.Matrix4().lookAt(light.position, c, up);
    const inv = rot.clone().invert();
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < 8; i++) {
      _v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(light.position).applyMatrix4(inv);
      minX = Math.min(minX, _v.x); maxX = Math.max(maxX, _v.x);
      minY = Math.min(minY, _v.y); maxY = Math.max(maxY, _v.y);
      minZ = Math.min(minZ, _v.z); maxZ = Math.max(maxZ, _v.z);
    }
    const pad = 0.4;
    cam.left = minX - pad; cam.right = maxX + pad; cam.bottom = minY - pad; cam.top = maxY + pad;
    cam.near = Math.max(0.1, -maxZ - pad);
    cam.far = -minZ + pad;
    cam.updateProjectionMatrix();
    // square texels: the long side gets maxSize, the short side proportionally less
    const w = cam.right - cam.left, h = cam.top - cam.bottom, long = Math.max(w, h);
    const texel = long / maxSize;
    const sx = Math.max(256, Math.min(maxSize, Math.ceil(w / texel / 64) * 64));
    const sy = Math.max(256, Math.min(maxSize, Math.ceil(h / texel / 64) * 64));
    if (light.shadow.map && (light.shadow.mapSize.x !== sx || light.shadow.mapSize.y !== sy)) {
      light.shadow.map.dispose();
      light.shadow.map = null;
    }
    light.shadow.mapSize.set(sx, sy);
    light.shadow.radius = Math.max(1, Math.min(5, 0.028 / texel));
    light.shadow.bias = -0.00012;
    light.shadow.normalBias = Math.max(0.012, texel * 2.5);
    light.shadow.needsUpdate = true;
    light.updateMatrixWorld(true);
    light.target.updateMatrixWorld(true);
    this.shadowTexel = texel;
  }

  _countStats() {
    const s = this.stats, textures = new Set();
    s.meshes = s.triangles = 0;
    this.root.traverse((o) => {
      if (!o.isMesh || o.userData.__collider) return;
      s.meshes++;
      const g = o.geometry;
      const n = g.index ? g.index.count : g.attributes.position ? g.attributes.position.count : 0;
      s.triangles += Math.floor(n / 3) * (o.isInstancedMesh ? o.count : 1);
    });
    for (const m of this.materials) for (const slot of TEX_SLOTS) if (m[slot]) textures.add(m[slot]);
    s.materials = this.materials.size;
    s.textures = textures.size;
    s.colliders = this.colliders.list.length;
    s.floors = this.floors.length;
    s.anchors = this.anchors.size;
    s.spawns = this.spawns.size;
    s.interactables = this.interactables.length;
    s.lights = this.lights.length;
    s.dots = this.dots ? this.dots.count : 0;
  }

  // ------------------------------------------------------------------------------------------- queries
  node(name) {
    return this.nodes.get(name) || null;
  }

  isFloor(object) {
    for (let n = object; n && n !== this.root; n = n.parent) if (this.floorSet.has(n)) return true;
    return false;
  }

  /** the kind="interact" node a mesh belongs to (a click on a descendant counts) */
  interactOf(object) {
    for (let n = object; n && n !== this.root; n = n.parent) if (n.userData && n.userData.kind === 'interact') return n;
    return null;
  }

  /**
   * View pose of an ANCHOR_* (eye at the origin, forward = Blender local +Y = three.js local -Z) or a SPAWN_*
   * (origin on the floor, eye lifted by the eye height, level gaze).
   */
  pose(name) {
    const a = this.anchors.get(name);
    if (a) {
      a.updateWorldMatrix(true, false);
      const position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
      a.matrixWorld.decompose(position, quaternion, scale);
      const fov = num(a.userData.fov_v_deg, 0), aspect = num(a.userData.aspect, 0);
      return { name, kind: 'anchor', node: a, position, quaternion, fov: fov > 0 ? fov : null, aspect: aspect > 0 ? aspect : null };
    }
    const s = this.spawns.get(name);
    if (s) {
      s.updateWorldMatrix(true, false);
      const position = s.getWorldPosition(new THREE.Vector3());
      const fwd = new THREE.Vector3(0, 0, -1).transformDirection(s.matrixWorld);
      const yaw = Math.atan2(-fwd.x, -fwd.z);
      position.y += this.env.eyeHeight;
      const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
      return { name, kind: 'spawn', node: s, position, quaternion, fov: null, aspect: null };
    }
    return null;
  }

  /** where to stand when nothing better is known */
  defaultPose() {
    for (const n of ['SPAWN_' + this.id.toUpperCase(), ...this.spawns.keys()]) {
      const p = this.pose(n);
      if (p) return p;
    }
    // no spawn (yet): stand where the painter stood, at eye height, looking level along the painter's heading
    const cams = [...this.anchors.keys()].filter((n) => n.startsWith('ANCHOR_CAM_')).sort();
    for (const n of ['ANCHOR_CAM_' + this.id.toUpperCase(), 'ANCHOR_CAM_P5', ...cams, ...this.anchors.keys()]) {
      const p = this.levelPose(n);
      if (p) return p;
    }
    const c = this.bounds.isEmpty() ? new THREE.Vector3() : this.shadowBounds.isEmpty() ? this.bounds.getCenter(new THREE.Vector3()) : this.shadowBounds.getCenter(new THREE.Vector3());
    c.y = this.floorY + this.env.eyeHeight;
    return { name: '(centre)', kind: 'spawn', node: null, position: c, quaternion: new THREE.Quaternion(), fov: null, aspect: null };
  }

  /** An anchor turned into a standing pose: same floor position and heading, eye height, level gaze. */
  levelPose(name) {
    const a = this.pose(name);
    if (!a) return null;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(a.quaternion);
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    const position = a.position.clone();
    const h = this.colliders.grid ? this.colliders.grid.height(position.x, position.z) : null;
    position.y = (h === null ? this.floorY : h) + this.env.eyeHeight;
    return { name: name + ' (level)', kind: 'spawn', node: a.node, position, quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ')), fov: null, aspect: null };
  }

  /** Fade the LIGHT_* hints of a group ("fridge") in or out. Resolves when done. */
  setLightGroup(group, on, seconds = 0.3) {
    const items = this.lights.filter((l) => l.group === group && l.light);
    if (!items.length) return Promise.resolve(false);
    const from = items.map((l) => l.light.intensity);
    for (const l of items) l.on = !!on;
    const anim = this.engine && this.engine.anim;
    const apply = (k) => {
      items.forEach((l, i) => (l.light.intensity = from[i] + ((on ? l.intensity : 0) - from[i]) * k));
      if (this.engine) this.engine.invalidate();
    };
    if (!anim) {
      apply(1);
      return Promise.resolve(true);
    }
    return anim.tween({ duration: seconds, update: apply });
  }

  /** Objects added at runtime (cloned cards ...) get the same flag / material / shadow treatment. */
  adopt(object) {
    if (!object.parent) this.root.add(object);
    object.updateWorldMatrix(true, true);
    object.traverse((o) => o.isMesh && this._setupMesh(o));
    if (this.engine) this.engine.shadowsDirty();
    return object;
  }

  /** ?debug=col : collider footprints as line loops on the floor */
  debugColliders() {
    const g = new THREE.Group();
    g.name = '__debug_colliders';
    const mat = new THREE.LineBasicMaterial({ color: 0xff3355, depthTest: false, fog: false });
    for (const fp of this.colliders.list) {
      const pts = [];
      if (fp.type === 'circle') for (let i = 0; i < 28; i++) pts.push(new THREE.Vector3(fp.cx + Math.cos((i / 28) * 6.2832) * fp.r, this.floorY + 0.03, fp.cz + Math.sin((i / 28) * 6.2832) * fp.r));
      else for (const p of fp.pts) pts.push(new THREE.Vector3(p[0], this.floorY + 0.03, p[1]));
      const loop = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat);
      loop.renderOrder = 999;
      loop.raycast = () => {};
      loop.userData.no_outline = 1;
      g.add(loop);
    }
    this.root.add(g);
    return g;
  }

  // ------------------------------------------------------------------------------------------- lifecycle
  activate(scene) {
    scene.add(this.root);
    this.active = true;
  }

  deactivate(scene) {
    scene.remove(this.root);
    this.active = false;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const geos = new Set(), mats = new Set(this.materials), texs = new Set();
    this.root.traverse((o) => {
      if (o.geometry) geos.add(o.geometry);
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
      if (o.isLight && o.shadow && o.shadow.map) o.shadow.map.dispose();
      if (o.isLight && o.dispose) o.dispose();
    });
    for (const m of mats) {
      for (const slot of TEX_SLOTS) if (m[slot] && m[slot].isTexture) texs.add(m[slot]);
      m.dispose();
    }
    for (const t of texs) {
      t.dispose();
      const img = t.image;
      if (img && typeof img.close === 'function') {
        try { img.close(); } catch (e) { /* already closed */ }
      }
    }
    for (const g of geos) g.dispose();
    this.root.clear();
    this.nodes.clear();
    this.anchors.clear();
    this.spawns.clear();
    this.interactables.length = 0;
    this.floors.length = 0;
    this.colliders = new Colliders();
    this.lights.length = 0;
    this._matCache.clear();
    this.materials.clear();
  }
}

const _tmpColor = new THREE.Color();

export class WorldManager {
  constructor(engine, manifest) {
    this.engine = engine;
    this.manifest = manifest;
    this.hub = (manifest.start && manifest.start.world) || Object.keys(manifest.worlds || {})[0];
    this.cache = new Map();
    this.current = null;
    this.loader = new GLTFLoader();
    this._queue = Promise.resolve();

  }

  has(id) {
    return !!(this.manifest.worlds && this.manifest.worlds[id]);
  }

  titleOf(id) {
    return (this.has(id) && this.manifest.worlds[id].title) || id;
  }

  /** Load (or fetch from the cache) one world. onProgress(fraction 0..1, label). Throws LoadError(s). */
  async load(id, onProgress) {
    if (this.cache.has(id)) return this.cache.get(id);
    const def = this.manifest.worlds[id];
    if (!def) throw new Error(`manifest 里没有名为 "${id}" 的世界`);
    const files = (def.glbs || []).map((url) => ({ url, loaded: 0, total: 0, kind: 'glb' }));
    if (def.dots) files.push({ url: def.dots, loaded: 0, total: 0, kind: 'dots' });
    const label = `正在取来「${def.title || id}」`;
    const report = () => {
      if (!onProgress) return;
      let f = 0;
      for (const it of files) f += it.total > 0 ? it.loaded / it.total : it.done ? 1 : 0;
      onProgress(0.86 * (files.length ? f / files.length : 1), label);
    };
    report();
    const base = new URL('.', document.baseURI).href;
    const results = await Promise.allSettled(files.map(async (it) => {
      const buf = await fetchBuffer(new URL(it.url, base).href, (l, t) => {
        it.loaded = l;
        it.total = t;
        report();
      });
      it.done = true;
      report();
      if (it.kind === 'dots') {
        if (/\.json$/i.test(it.url)) {            // base64 packing for hosts that do not serve .bin
          const j = JSON.parse(new TextDecoder().decode(buf));
          const bin = Uint8Array.from(atob(j.b64), (c) => c.charCodeAt(0));
          return parseDots(bin.buffer, { count: j.count, stride: j.stride });
        }
        let meta = def.dots_meta || null;          // manifest may carry it (assets served from /_blob/ have no sidecar)
        if (!meta) try {
          const r = await fetch(new URL(it.url.replace(/\.bin$/i, '.json'), base).href, { cache: 'no-cache' });
          if (r.ok) meta = await r.json();
        } catch (e) { /* the sidecar is optional */ }
        return parseDots(buf, meta);
      }
      try {
        const gltf = await this.loader.parseAsync(buf, new URL(it.url, base).href.replace(/[^/]*$/, ''));
        return gltf;
      } catch (err) {
        throw new LoadError(it.url, 0, '不是有效的 GLB（' + (err && err.message ? err.message : err) + '）');
      }
    }));
    const failed = results.map((r, i) => ({ r, it: files[i] })).filter((x) => x.r.status === 'rejected');
    if (failed.length) {
      // a missing GLB is skipped with a warning (worlds arrive piece by piece); only a world with no GLB at all fails
      const anyGlb = results.some((r, i) => r.status === 'fulfilled' && files[i].kind === 'glb');
      const hard = anyGlb ? [] : failed.filter((x) => x.it.kind === 'glb');
      for (const x of failed) console.warn('[pw] skipped: ' + (x.r.reason && x.r.reason.message ? x.r.reason.message : x.r.reason));
      if (hard.length) {
        const err = new Error(`「${def.title || id}」还缺 ${hard.length} 个文件`);
        err.name = 'WorldLoadError';
        err.world = id;
        err.failures = hard.map((x) => ({ url: x.it.url, status: x.r.reason && x.r.reason.status, message: String((x.r.reason && x.r.reason.message) || x.r.reason) }));
        throw err;
      }
    }
    if (onProgress) onProgress(0.9, `正在铺开「${def.title || id}」`);
    const scenes = [], world = new World(id, def, this.engine);
    let dots = null;
    results.forEach((r, i) => {
      if (r.status !== 'fulfilled') return;
      if (files[i].kind === 'dots') dots = r.value;
      else {
        const s = r.value.scene || (r.value.scenes && r.value.scenes[0]);
        if (s) {
          s.name = files[i].url.replace(/^.*\//, '');
          scenes.push(s);
        }
      }
    });
    world.build(scenes, dots);
    for (const w of world.warnings) console.warn(`[pw:${id}] ${w}`);
    this.cache.set(id, world);
    return world;
  }

  /**
   * Switch to a world. opts: { pose: name | pose object, veil: true, onProgress }.
   * The hub world (manifest.start.world) stays cached; any other world is disposed when it is left.
   */
  goto(id, opts = {}) {
    const run = () => this._goto(id, opts);
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  async _goto(id, { pose = null, veil = true, onProgress = null } = {}) {
    const eng = this.engine, hud = eng.hud;
    if (!this.has(id)) throw new Error(`manifest 里没有名为 "${id}" 的世界`);
    const first = !this.current;
    const same = this.current && this.current.id === id;
    if (same) {
      if (pose) eng.controls.place(pose);
      return this.current;
    }
    const useVeil = !first && veil;
    eng.controls.lock();
    try {
      if (useVeil) await hud.veil(true, { label: this.titleOf(id) });
      eng.anim.flush();
      const world = await this.load(id, (f, label) => {
        if (onProgress) onProgress(f, label);
        else if (first) hud.loading.progress(f, label);
        else hud.veilProgress(f);
      });
      const prev = this.current;
      if (prev) {
        prev.deactivate(eng.scene);
        if (prev.id !== this.hub) {
          this.cache.delete(prev.id);
          prev.dispose();
        }
      }
      world.activate(eng.scene);
      this.current = world;
      eng.onWorldChanged(world, prev);
      const start = this.manifest.start || {};
      const wanted = pose || (id === start.world && start.spawn) || null;
      if (!(wanted && eng.controls.place(wanted))) eng.controls.place(world.defaultPose());
      await eng.warmUp();
      if (first) hud.loading.progress(1, `「${world.title}」`);
      else hud.veilProgress(1);
      return world;
    } catch (err) {
      if (useVeil) hud.veil(false);
      throw err;
    } finally {
      eng.controls.unlock();
      if (useVeil && this.current && this.current.id === id) hud.veil(false);
    }
  }
}
