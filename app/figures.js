// Walking figures: now and then one of the painted people gets up, walks a short loop and sits back down, ending
// exactly in the painted pose.
//
//   assets/figures_<world>.glb (tools/rig/build_figures.sh) holds, per figure, an armature RIG_<fig> whose bind pose IS
//   the painted pose, skinned copies RIG_<mesh> of the painted meshes (UVs only: the painted material is borrowed from
//   the world's own mesh at runtime) and four in-place clips: <fig>|rise (painted pose -> standing), <fig>|walk (walk
//   loop; ghosts glide), <fig>|step (stepping on the spot for turning; ghosts hover) and <fig>|idle.  The armature's
//   extras (pw_figure) carry the stand spot and facing, walking speed, clip lengths, the walking loops (Blender x, y)
//   and the names of the painted meshes it replaces.
//   At rest the painted meshes are drawn and the rig is hidden, so canonical views are untouched.  An outing swaps
//   them (the rig in its bind pose is the painted mesh), plays rise -> turn -> walk the loop -> turn -> rise played
//   backwards, and swaps back when the clip is at its first frame again.
//
// Rules: one outing at a time per world, chosen every 25-60 s (seeded, driven by engine dt only: the film recorder's
// fixed steps reproduce it), only for a figure within reach of the visitor, never while the controls are locked, the
// painting overlay is up, or the visitor stands within 1 m of an ANCHOR_CAM_* or near the chosen loop.  A visitor in
// the way makes the walker wait.  The enter-painting dissolve, a world switch or a jump onto a canonical view puts any
// walker back in its seat at once (under the dissolve, out of sight).
//   ?figures=0     no figures (painted meshes only)        prefers-reduced-motion / ?shot=1 / ?record: no outings
//   __pw.figures   .list() .play(name, { path }) -> promise .stop([name]) .state() .auto([on]) .ready()
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const GAP = [25, 60];               // seconds between outings (per world)
const FIRST_GAP = [14, 40];         // after entering a world
const NEAR = 11;                    // only figures this close to the visitor (metres) set out
const ANCHOR_CLEAR = 1.0;           // no outing while the visitor stands this close to a canonical view
const PATH_CLEAR = 1.2;             // ... or this close to the loop about to be walked
const BLOCK = 0.8;                  // a visitor this close to the walker (or just ahead of it) makes it wait
const ACCEL = 0.45;                 // m/s^2
const TURN = 75;                    // deg/s while stepping round
const BLEND = 0.6;                  // s: rise <-> stepping cross-fade
const SIT_HOLD = 0.25;              // s standing still before sitting down
const UP = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const sanitize = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** the same uniform Catmull-Rom as tools/rig/rig_figures.py (12 samples per segment), then arc length */
function buildPath(pts) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    for (let k = 0; k < 12; k++) {
      const t = k / 12, t2 = t * t, t3 = t2 * t;
      const c = (j) => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2
        + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3);
      out.push([c(0), c(1)]);
    }
  }
  out.push([pts[n - 1][0], pts[n - 1][1]]);
  const cum = [0];
  for (let i = 1; i < out.length; i++) cum.push(cum[i - 1] + Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]));
  const length = cum[cum.length - 1];
  const at = (s) => {
    s = Math.max(0, Math.min(length, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cum[m] <= s) lo = m;
      else hi = m;
    }
    const f = cum[hi] > cum[lo] ? (s - cum[lo]) / (cum[hi] - cum[lo]) : 0;
    return [out[lo][0] + (out[hi][0] - out[lo][0]) * f, out[lo][1] + (out[hi][1] - out[lo][1]) * f];
  };
  // facing (Blender yaw about +Z: local +Y forward) along the loop, looking a little ahead
  const heading = (s) => {
    const a = at(s - 0.15), b = at(s + 0.3);
    return Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
  };
  return { pts: out, length, at, heading };
}

function distToPolyline(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

// ------------------------------------------------------------------------------------------------ one figure
class Figure {
  constructor(name, meta, root, clips, world) {
    this.name = name;
    this.meta = meta;
    this.root = root;
    this.world = world;
    this.kind = meta.kind || 'man';
    this.paths = (meta.paths || []).map(buildPath);
    this.speed = meta.speed || 0.45;
    this.home = { pos: root.position.clone(), quat: root.quaternion.clone(), yaw: meta.yaw };
    this.meshes = [];
    root.traverse((o) => {
      if (o.isSkinnedMesh) this.meshes.push(o);
    });
    this.originals = [];
    this.mixer = new THREE.AnimationMixer(root);
    this.act = {};
    this.dur = {};
    for (const key of ['rise', 'walk', 'step', 'idle']) {
      const clip = clips.get(`${name}|${key}`);
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      a.setLoop(key === 'rise' ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
      a.clampWhenFinished = true;
      a.play();
      a.setEffectiveTimeScale(0);         // time is set by hand every frame
      a.setEffectiveWeight(0);
      this.act[key] = a;
      this.dur[key] = clip.duration;
    }
    this.ok = !!(this.act.rise && this.act.walk && this.act.step && this.paths.length);
    this.phase = 'rest';
    this.root.visible = false;
    this._done = null;
  }

  /** hide / show the painted meshes this rig stands for */
  bind(world) {
    const why = [];
    this.originals = [];
    for (const src of this.meta.src || []) {
      const n = world.nodes.get(sanitize(src)) || world.nodes.get(src);
      if (n) this.originals.push(n);
      else why.push(`painted mesh "${src}" missing`);
    }
    // borrow the painted (world-converted) material and the contour id of each painted mesh
    const box = new THREE.Box3(), box2 = new THREE.Box3();
    this.root.updateMatrixWorld(true);
    for (const m of this.meshes) {
      const src = sanitize(String(m.userData.src || m.name.replace(/^RIG_/, '')));
      const node = world.nodes.get(src);
      let pm = null;
      if (node) node.traverse((o) => {
        if (!pm && o.isMesh) pm = o;
      });
      if (!pm) {
        why.push(`no painted mesh for ${m.name}`);
        continue;
      }
      m.material = Array.isArray(pm.material) ? pm.material[0] : pm.material;
      m.userData.__lineId = pm.userData.__lineId !== undefined ? pm.userData.__lineId : pm.id;
      m.userData.__flags = pm.userData.__flags;
      m.frustumCulled = false;
      // the rig was built from this mesh: in its bind pose it must cover the same place
      m.skeleton.update();
      box.makeEmpty();                              // posed (= bind pose here) vertices, in world space
      const n = m.geometry.attributes.position.count;
      for (let i = 0; i < n; i += 3) box.expandByPoint(m.getVertexPosition(i, _v).applyMatrix4(m.matrixWorld));
      node.updateWorldMatrix(true, true);
      box2.setFromObject(node);
      const err = Math.max(box.min.distanceTo(box2.min), box.max.distanceTo(box2.max));
      if (err > 0.04) why.push(`${m.name} is ${err.toFixed(2)} m off its painted mesh (rebuild: sh tools/rig/build_figures.sh)`);
    }
    if (why.length) {
      this.ok = false;
      console.warn(`[pw:figures] ${this.name} stays seated: ${why.join('; ')}`);
    }
  }

  get busy() {
    return this.phase !== 'rest';
  }

  /** begin an outing along loop `pi`; resolves 'done' (back in the seat) or 'snapped' */
  start(pi) {
    if (!this.ok || this.busy) return Promise.resolve(false);
    this.path = this.paths[pi];
    this.pathIndex = pi;
    this.phase = 'rise';
    this.t = 0;
    this.s = 0;
    this.v = 0;
    this.loco = 0;            // seconds into the stepping / walking loop
    this.walkW = 0;
    this.riseW = 1;
    this.yaw = this.home.yaw;
    this.waited = 0;
    for (const o of this.originals) o.visible = false;
    this.root.visible = true;
    this._pose(0);
    return new Promise((res) => {
      this._done = res;
    });
  }

  /** back in the seat now (painted meshes shown) */
  snap() {
    if (!this.busy) return;
    this._finish('snapped');
  }

  _finish(how) {
    this.phase = 'rest';
    for (const a of Object.values(this.act)) a.setEffectiveWeight(0);
    this.root.position.copy(this.home.pos);
    this.root.quaternion.copy(this.home.quat);
    this.root.visible = false;
    for (const o of this.originals) o.visible = true;
    const r = this._done;
    this._done = null;
    if (r) r(how);
  }

  _place(x, y, yaw) {
    this.root.position.set(x, this.home.pos.y, -y);
    this.root.quaternion.setFromAxisAngle(UP, yaw);
  }

  /** set clip times / weights and apply them */
  _pose(riseTime) {
    const A = this.act;
    const loco = 1 - this.riseW;
    A.rise.time = Math.max(0, Math.min(this.dur.rise, riseTime));
    A.rise.setEffectiveWeight(this.riseW);
    if (this.kind === 'man') {                     // stepping and walking share one foot phase
      const ph = this.loco % this.dur.walk;
      A.walk.time = ph;
      A.step.time = (ph / this.dur.walk) * this.dur.step;
    } else {
      A.walk.time = this.loco % this.dur.walk;
      A.step.time = this.loco % this.dur.step;
    }
    A.walk.setEffectiveWeight(loco * this.walkW);
    A.step.setEffectiveWeight(loco * (1 - this.walkW));
    this.mixer.update(0);
  }

  _turnToward(target, dt) {
    const d = wrapAngle(target - this.yaw);
    const step = THREE.MathUtils.degToRad(TURN) * dt;
    this.yaw += Math.abs(d) <= step ? d : Math.sign(d) * step;
    return Math.abs(wrapAngle(target - this.yaw));
  }

  /** advance by dt; `blocked(x, y)` says whether a visitor stands at / just ahead of (x, y) */
  update(dt, blocked) {
    if (!this.busy) return false;
    this.t += dt;
    const P = this.path;
    let riseTime = this.dur.rise;
    if (this.phase === 'rise') {
      riseTime = this.t;
      this.riseW = 1;
      if (this.t >= this.dur.rise) this._next('turnOut');
    } else if (this.phase === 'turnOut') {
      this.riseW = 1 - smooth(this.t / BLEND);
      this.loco += dt;
      const left = this._turnToward(P.heading(0.25), dt * smooth(this.t / 0.3 + 0.2));
      this._place(...P.at(0), this.yaw);
      if (this.t >= BLEND && left < 0.03) this._next('walk');
    } else if (this.phase === 'walk') {
      this.riseW = 0;
      const pos = P.at(this.s);
      const ahead = P.at(this.s + 0.7);
      const stop = blocked(pos[0], pos[1]) || blocked(ahead[0], ahead[1]);
      const rem = P.length - this.s;
      const target = stop ? 0 : Math.min(this.speed, Math.sqrt(2 * ACCEL * Math.max(0, rem)) + 0.03);
      this.v += Math.max(-ACCEL * dt * 1.6, Math.min(ACCEL * dt, target - this.v));
      this.v = Math.max(0, this.v);
      this.s = Math.min(P.length, this.s + this.v * dt);
      const u = this.v / this.speed;
      this.walkW = smooth((u - 0.04) / 0.45);
      this.loco += dt * (this.walkW * u + (1 - this.walkW));
      this._turnToward(P.heading(this.s), dt * (0.6 + 2.5 * u));
      this._place(...P.at(this.s), this.yaw);
      this.waited = stop ? this.waited + dt : 0;
      if (rem <= 0.002) {
        this.walkW = 0;
        this._next('turnIn');
      }
    } else if (this.phase === 'turnIn') {
      this.riseW = 0;
      this.walkW = 0;
      this.loco += dt;
      const left = this._turnToward(this.home.yaw, dt);
      this._place(...P.at(P.length), this.yaw);
      if (left < 0.003 && this.t > 0.4) {
        this.yaw = this.home.yaw;
        this._next('sit');
      }
    } else if (this.phase === 'sit') {
      this.root.position.copy(this.home.pos);
      this.root.quaternion.copy(this.home.quat);
      this.riseW = smooth(this.t / BLEND);
      if (this.t < BLEND) this.loco += dt;
      riseTime = this.dur.rise - Math.max(0, this.t - SIT_HOLD);
      if (riseTime <= 0) {
        this._finish('done');
        return true;
      }
    }
    this._pose(riseTime);
    return true;
  }

  _next(phase) {
    this.phase = phase;
    this.t = 0;
  }

  where() {
    const p = this.root.position;
    return [p.x, -p.z];
  }
}

// ------------------------------------------------------------------------------------------------ install
export function installFigures(engine) {
  const q = new URLSearchParams(location.search);
  const api = {
    list: () => [],
    play: () => Promise.resolve(false),
    stop: () => 0,
    state: () => ({ enabled: false }),
    auto: () => false,
    ready: () => Promise.resolve(false),
  };
  if (engine.api) engine.api.figures = api;
  if (q.get('figures') === '0') return api;

  let auto = !(engine.reducedMotion || (engine.params && engine.params.shot) || q.has('record'));
  if (q.get('figures') === 'auto') auto = true;
  const loader = new GLTFLoader();
  const sets = new Map();             // World -> { figs: Map, rng, timer, loading: Promise }
  let lastCam = null;
  const cam2 = () => {
    const p = engine.camera.position;
    return [p.x, -p.z];
  };

  async function load(world) {
    const url = world.def && world.def.figures;
    if (!url) return null;
    const base = new URL('.', document.baseURI).href;
    const res = await fetch(new URL(url, base).href, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const gltf = await loader.parseAsync(await res.arrayBuffer(), new URL(url, base).href.replace(/[^/]*$/, ''));
    const clips = new Map();
    for (const c of gltf.animations) {
      // keys start at frame 1 (t = 1/30): start every clip at 0
      let t0 = Infinity;
      for (const tr of c.tracks) t0 = Math.min(t0, tr.times[0]);
      const seen = new Set();                     // channels share their time arrays: shift each array once
      if (t0 > 0 && t0 < Infinity) for (const tr of c.tracks) {
        if (seen.has(tr.times)) continue;
        seen.add(tr.times);
        for (let i = 0; i < tr.times.length; i++) tr.times[i] -= t0;
      }
      c.resetDuration();
      clips.set(c.name, c);
    }
    const figs = new Map();
    const scene = gltf.scene;
    const roots = [];
    scene.traverse((o) => {
      if (o.userData && o.userData.pw_figure) roots.push(o);
    });
    for (const root of roots) {
      let meta;
      try {
        meta = JSON.parse(root.userData.pw_figure);
      } catch (e) {
        continue;
      }
      root.updateMatrixWorld(true);
      // keep the GLB transform, re-parented under the world (identity) root
      scene.updateMatrixWorld(true);
      root.matrixWorld.decompose(root.position, root.quaternion, root.scale);
      world.root.add(root);
      const f = new Figure(meta.figure, meta, root, clips, world);
      f.bind(world);
      figs.set(f.name, f);
    }
    return figs;
  }

  function setFor(world) {
    if (!world || world.disposed) return null;
    let s = sets.get(world);
    if (!s) {
      const rng = mulberry32(hash('pw-figures:' + world.id));
      s = { figs: new Map(), rng, timer: FIRST_GAP[0] + rng() * (FIRST_GAP[1] - FIRST_GAP[0]), loading: null };
      if (world.def && world.def.figures) {
        s.loading = load(world).then((figs) => {
          if (figs) s.figs = figs;
          engine.invalidate(2);
          return true;
        }).catch((err) => {
          console.warn('[pw:figures] ' + (err && err.message ? err.message : err));
          return false;
        });
      } else s.loading = Promise.resolve(false);
      sets.set(world, s);
    }
    return s;
  }

  const current = () => setFor(engine.worlds && engine.worlds.current);
  const outing = (s) => s && [...s.figs.values()].find((f) => f.busy);
  const snapAll = (s) => {
    let n = 0;
    if (s) for (const f of s.figs.values()) if (f.busy) {
      f.snap();
      n++;
    }
    if (n) engine.invalidate(2);
    return n;
  };

  function nearAnchor(world, x, y, r) {
    for (const [name, a] of world.anchors) {
      if (!name.startsWith('ANCHOR_CAM_')) continue;
      const p = a.getWorldPosition(new THREE.Vector3());
      if (Math.hypot(p.x - x, -p.z - y) < r) return name;
    }
    return null;
  }

  function choose(s, world) {
    const [cx, cy] = cam2();
    if (nearAnchor(world, cx, cy, ANCHOR_CLEAR)) return null;
    const cands = [];
    for (const f of s.figs.values()) {
      if (!f.ok) continue;
      const [hx, hy] = f.meta.spot;
      const d = Math.hypot(hx - cx, hy - cy);
      if (d > NEAR || d < 1.0) continue;
      const paths = f.paths.map((p, i) => i).filter((i) => distToPolyline(cx, cy, f.paths[i].pts) >= PATH_CLEAR);
      if (paths.length) cands.push([f, paths]);
    }
    if (!cands.length) return null;
    const [f, paths] = cands[Math.floor(s.rng() * cands.length) % cands.length];
    return [f, paths[Math.floor(s.rng() * paths.length) % paths.length]];
  }

  const blocked = (x, y) => {
    const [cx, cy] = cam2();
    return Math.hypot(x - cx, y - cy) < BLOCK;
  };

  engine.onWorld((world, prev) => {
    for (const [w, s] of sets) {
      if (w !== world) snapAll(s);
      if (w.disposed) sets.delete(w);
    }
    setFor(world);
    lastCam = null;
  });

  engine.onUpdate((dt) => {
    const world = engine.worlds && engine.worlds.current;
    const s = setFor(world);
    if (!s || !s.figs.size) return false;
    const ov = engine.overlay;
    // a jump onto a canonical view (pose / dissolve) finds everybody seated
    const [cx, cy] = cam2();
    const jumped = lastCam && Math.hypot(cx - lastCam[0], cy - lastCam[1]) > 0.5 && nearAnchor(world, cx, cy, 0.3);
    lastCam = [cx, cy];
    if ((ov && ov.active && ov.mix > 0.97) || jumped) return snapAll(s) > 0;
    let changed = false;
    const walker = outing(s);
    if (walker) changed = walker.update(dt, blocked) || changed;
    else if (auto) {
      const quiet = !engine.controls.locked && !(ov && ov.active);
      s.timer -= dt;
      if (s.timer <= 0) {
        const pick = quiet ? choose(s, world) : null;
        if (pick) {
          pick[0].start(pick[1]);
          s.timer = GAP[0] + s.rng() * (GAP[1] - GAP[0]);
          changed = true;
        } else s.timer = 4 + s.rng() * 4;       // try again soon
      }
    }
    return changed;
  });

  // ------------------------------------------------------------------------------------------- __pw.figures
  api.ready = () => {
    const s = current();
    return s ? s.loading.then(() => [...s.figs.keys()]) : Promise.resolve([]);
  };
  api.list = () => {
    const s = current();
    return s ? [...s.figs.values()].map((f) => ({ name: f.name, label: f.meta.label, kind: f.kind, ok: f.ok, phase: f.phase, paths: f.paths.map((p) => +p.length.toFixed(2)) })) : [];
  };
  api.play = (name, opts = {}) => {
    const s = current();
    const f = s && s.figs.get(name);
    if (!f || !f.ok) return Promise.resolve(false);
    const other = outing(s);
    if (other && other !== f) return Promise.resolve(false);
    if (f.busy) return Promise.resolve(false);
    const pi = Number.isInteger(opts.path) ? Math.max(0, Math.min(f.paths.length - 1, opts.path)) : Math.floor(s.rng() * f.paths.length) % f.paths.length;
    engine.invalidate(2);
    return f.start(pi);
  };
  api.stop = (name) => {
    const s = current();
    if (!s) return 0;
    if (!name) return snapAll(s);
    const f = s.figs.get(name);
    if (f && f.busy) {
      f.snap();
      engine.invalidate(2);
      return 1;
    }
    return 0;
  };
  api.state = () => {
    const s = current();
    const out = { enabled: true, auto, timer: s ? +s.timer.toFixed(2) : null, figures: {} };
    if (s) for (const f of s.figs.values()) {
      out.figures[f.name] = { phase: f.phase, ok: f.ok, path: f.busy ? f.pathIndex : null, s: f.busy ? +f.s.toFixed(3) : 0, v: f.busy ? +f.v.toFixed(3) : 0, pos: f.where().map((v) => +v.toFixed(3)) };
    }
    return out;
  };
  api.auto = (on) => {
    if (on !== undefined) auto = !!on;
    return auto;
  };
  return api;
}
