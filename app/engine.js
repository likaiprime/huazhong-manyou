// Engine: renderer, frame loop, quality control and the glue between worlds, controls, picking, HUD and the
// painterly renderer.  One instance per page; `engine.api` is published as window.__pw.
//
// Extension points for the interaction layer (see web/README.md):
//   engine.interact.register(action, handler)      click / hover / act dispatch
//   engine.controls.flyTo(pose, seconds)           camera glide (suspends input, returns a promise)
//   engine.anim.tween({ duration, update, shadows })   animations that respect ?shot=1 and keep the frame alive
//   engine.worlds.goto(id, { pose })               world switch;   engine.worlds.current -> World (nodes, poses, lights)
//   engine.overlay                                 a picture over the frame that dissolves in paint patches
//   engine.hud                                     title / hint / prompt / button / veil / toast
//   engine.onUpdate(fn)                            per-frame callback (dt, time)
//   engine.onHover(fn) / engine.onWorld(fn)        hover and world-change notifications
//   engine.invalidate() / engine.shadowsDirty()    ask for a redraw / a new sun shadow map

import * as THREE from 'three';
import { Animator } from './anim.js';
import { Controls, WALK_FOV, fitFov } from './controls.js';
import { Interact } from './interact.js';
import { WorldManager } from './world.js';
import { Painterly, Overlay } from './painterly.js';

export const TIERS = {
  low: { name: 'low', maxPixels: 0.9e6, shadow: 2048, msaa: 0 },
  medium: { name: 'medium', maxPixels: 1.6e6, shadow: 3072, msaa: 4 },
  high: { name: 'high', maxPixels: 2.6e6, shadow: 4096, msaa: 4 },
};
const TIER_ORDER = ['low', 'medium', 'high'];
const GROUND = '#17120e';

export class Engine {
  constructor({ canvas, hud, manifest, params, reducedMotion = false }) {
    this.canvas = canvas;
    this.hud = hud;
    this.manifest = manifest;
    this.params = params;
    this.reducedMotion = reducedMotion;
    this.ready = false;
    this.time = 0;
    this.frames = 0;
    this.fps = 60;
    this.renderMs = 0;
    this.updaters = new Set();
    this.hoverListeners = new Set();
    this.worldListeners = new Set();
    this._dirty = 0;
    this._shadowDirty = true;
    this._lastRenderTime = -1;
    this._dtAvg = 1 / 60;
    this._meas = { acc: 0, n: 0, slow: 0, settle: 60, lastRendered: false };

    this.anim = new Animator();
    this.anim.instant = !!params.shot;

    const renderer = (this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: !params.fx, alpha: false, stencil: false, powerPreference: 'high-performance',
    }));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;           // unlit worlds: texture colours straight to the screen
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = false;                   // switched on only for ENV.lighting = "lit"
    renderer.shadowMap.type = THREE.PCFShadowMap;         // honours light.shadow.radius -> soft sun shadows
    renderer.shadowMap.autoUpdate = false;                // static worlds: redraw the map only when asked
    renderer.info.autoReset = false;
    renderer.setClearColor(GROUND, 1);
    this.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(GROUND);
    this.camera = new THREE.PerspectiveCamera(WALK_FOV, 1, 0.06, 800);
    this.camera.rotation.order = 'YXZ';

    const mobile = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.autoQuality = !params.quality && !params.shot;
    this.quality = TIERS[params.quality || (params.shot ? 'high' : mobile ? 'medium' : 'high')];

    this.fx = null;
    if (params.fx) {
      if (Painterly.supported(renderer)) {
        this.fx = new Painterly(renderer, { overrides: params.fxp, view: params.fxview });
        this.fx.setQuality(this.quality);
      } else console.warn('[pw] half-float render targets are not available: painterly post-processing is off');
    }
    this.overlay = new Overlay(renderer, GROUND);

    this.controls = new Controls(this);
    this.interact = new Interact(this);
    this.controls.onClick = (x, y) => this.interact.click(x, y);
    this.controls.onHover = (x, y) => this.interact.pointer(x, y);
    this.worlds = new WorldManager(this, manifest);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      hud.toast('画面暂时中断，正在恢复…', 6000);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.shadowsDirty();
      this.invalidate(4);
    });
    window.addEventListener('resize', () => {
      if (this.resize(false) && this.worlds.current) this.render();
    });
    document.addEventListener('visibilitychange', () => {
      this._lastT = 0;
      this.invalidate(2);
    });

    this._tick = this._tick.bind(this);
    this.api = this._makeApi();
    this.resize(true);
  }

  // ------------------------------------------------------------------------------------------- public helpers
  /** redraw during the next `frames` animation frames */
  invalidate(frames = 2) {
    if (frames > this._dirty) this._dirty = frames;
  }

  /** a shadow caster moved: rebuild the sun shadow map on the next frame */
  shadowsDirty() {
    this._shadowDirty = true;
    this.invalidate(2);
  }

  /** per-frame callback (dt seconds, time). Return false from fn to say "nothing changed". Returns unsubscribe. */
  onUpdate(fn) {
    this.updaters.add(fn);
    return () => this.updaters.delete(fn);
  }

  /** fn(hover | null, previous) whenever the hovered interactive node changes */
  onHover(fn) {
    this.hoverListeners.add(fn);
    return () => this.hoverListeners.delete(fn);
  }

  /** fn(world, previousWorld) after every world switch */
  onWorld(fn) {
    this.worldListeners.add(fn);
    return () => this.worldListeners.delete(fn);
  }

  /**
   * Where a centred frame of `aspect` (a canonical painting view) sits on screen with the fit rule used for
   * anchors: { x0, y0, x1, y1 } in 0..1 (origin bottom left) and { left, top, width, height } in CSS pixels.
   */
  frameRect(aspect) {
    const va = this.camera.aspect, w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    let fw = 1, fh = 1;
    if (va >= aspect) fw = aspect / va;
    else fh = va / aspect;
    const x0 = (1 - fw) / 2, y0 = (1 - fh) / 2;
    return { x0, y0, x1: x0 + fw, y1: y0 + fh, left: x0 * w, top: y0 * h, width: fw * w, height: fh * h };
  }

  // ------------------------------------------------------------------------------------------- sizing / quality
  resize(force) {
    const canvas = this.canvas, p = this.params;
    const w = Math.max(1, canvas.clientWidth || window.innerWidth || 1);
    const h = Math.max(1, canvas.clientHeight || window.innerHeight || 1);
    let pr = Math.min(window.devicePixelRatio || 1, p.dpr > 0 ? p.dpr : 2);
    if (p.shot && !(p.dpr > 0)) pr = 1;
    const budget = this.quality.maxPixels;
    if (w * h * pr * pr > budget) pr = Math.sqrt(budget / (w * h));
    if (!force && w === this._w && h === this._h && Math.abs(pr - this._pr) < 1e-3) return false;
    this._w = w;
    this._h = h;
    this._pr = pr;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    if (this.controls) this.camera.fov = this.controls.fly ? this.camera.fov : this.controls.targetFov();
    this.camera.updateProjectionMatrix();
    const buf = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.fx) this.fx.setSize(buf.x, buf.y);
    this.bufferSize = [buf.x, buf.y];
    this._meas.settle = 40;
    this.invalidate(3);
    return true;
  }

  setQuality(name) {
    const tier = TIERS[name];
    if (!tier || tier === this.quality) return;
    this.quality = tier;
    if (this.fx) this.fx.setQuality(tier);
    const world = this.worlds.current;
    if (world && world.lighting === 'lit') world.fitSun(tier.shadow);
    this.shadowsDirty();
    this.resize(true);
  }

  _measure(dt) {
    const m = this._meas;
    const counted = m.lastRendered;
    if (!this.autoQuality || !counted || document.hidden) {
      m.acc = 0;
      m.n = 0;
      return;
    }
    if (m.settle > 0) {
      m.settle--;
      return;
    }
    m.acc += dt;
    if (++m.n < 45) return;
    const avg = m.acc / m.n;
    m.acc = 0;
    m.n = 0;
    if (avg > 0.0235) m.slow += avg > 0.04 ? 2 : 1;
    else m.slow = 0;
    if (m.slow >= 2) {
      m.slow = 0;
      const i = TIER_ORDER.indexOf(this.quality.name);
      if (i > 0) {
        console.info(`[pw] frame time ${(avg * 1000).toFixed(1)} ms: quality ${this.quality.name} -> ${TIER_ORDER[i - 1]}`);
        this.setQuality(TIER_ORDER[i - 1]);
      }
    }
  }

  // ------------------------------------------------------------------------------------------- worlds
  onWorldChanged(world, prev) {
    const env = world.env, scene = this.scene, cam = this.camera;
    scene.background = env.background ? env.background.clone() : new THREE.Color(GROUND);
    scene.fog = env.fogColor && env.fogFar > env.fogNear && env.fogFar > 0 ? new THREE.Fog(env.fogColor.clone(), env.fogNear, env.fogFar) : null;
    const sphere = world.bounds.isEmpty() ? null : world.bounds.getBoundingSphere(new THREE.Sphere());
    cam.near = 0.06;
    cam.far = sphere ? Math.max(120, (sphere.radius + sphere.center.length()) * 2.2) : 800;
    cam.updateProjectionMatrix();
    const lit = world.lighting === 'lit';
    this.renderer.toneMapping = lit ? THREE.LinearToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = lit ? env.exposure || 1 : 1;
    this.renderer.shadowMap.enabled = lit;
    if (lit) world.fitSun(this.quality.shadow);
    if (this.fx) this.fx.setWorld(world);
    this.controls.setWorld(world);
    this.interact.setWorld(world);
    this.hud.setTitle(world.title);
    this.hud.showHint(9000);
    if (world.id !== this.worlds.hub) this.hud.setButton('返回长厅', () => this.returnToHub());
    else this.hud.setButton(null);
    if (this.params.debug.has('col')) world.debugColliders();
    for (const fn of this.worldListeners) fn(world, prev);
    this._meas.settle = 60;
    this.shadowsDirty();
  }

  /** leave a painting world: back to the hub, in front of the painting that was entered when its anchor exists */
  returnToHub() {
    const cur = this.worlds.current;
    if (!cur || cur.id === this.worlds.hub || this.controls.locked) return Promise.resolve(false);
    const anchor = `ANCHOR_ART_${cur.id.toUpperCase()}_VIEW`;
    const hub = this.worlds.cache.get(this.worlds.hub);
    this.overlay.clear();
    return this.worlds.goto(this.worlds.hub, { pose: hub && hub.anchors.has(anchor) ? anchor : null }).then(() => true);
  }

  /** compile programs and draw the first frames of a freshly activated world */
  async warmUp() {
    const r = this.renderer;
    this.resize(false);
    this.shadowsDirty();
    // Parallel shader compilation keeps the page responsive while a world comes in.  Screenshot mode runs on a
    // virtual clock (timers fire instantly, the GPU does not), so there the programs are compiled synchronously by
    // the first draw instead.
    if (!this.params.shot && r.compileAsync) {
      try {
        r.setRenderTarget(this.fx ? this.fx.rtColor : null);
        await Promise.race([r.compileAsync(this.scene, this.camera), new Promise((resolve) => setTimeout(resolve, 6000))]);
      } catch (err) {
        console.warn('[pw] shader precompile skipped:', err && err.message);
      }
      r.setRenderTarget(null);
    }
    this.controls.update(0);
    this.render();
    this.render();
    this.invalidate(4);
  }

  // ------------------------------------------------------------------------------------------- frame
  render() {
    const r = this.renderer;
    const t0 = performance.now();
    r.info.reset();
    if (this._shadowDirty) {
      r.shadowMap.needsUpdate = true;
      this._shadowDirty = false;
    }
    if (this.fx) {
      this.fx.lineScale = this._lineFade();
      this.fx.render(this.scene, this.camera);
    } else {
      r.setRenderTarget(null);
      r.render(this.scene, this.camera);
    }
    if (this.overlay.active && this.overlay.aspect) this.overlay.set(this.overlay.texture, this.frameRect(this.overlay.aspect));
    this.overlay.render();
    this.frames++;
    this._lastRenderTime = this.time;
    this.renderMs += (performance.now() - t0 - this.renderMs) * 0.1;
  }

  /**
   * Contour lines trace the geometry, the paint traces the painting: at a painter's viewpoint (ANCHOR_CAM_*) the two
   * coincide only approximately, so the lines fade out there and the view is exactly the painting.  They come back
   * within about a metre or twenty degrees.
   */
  _lineFade() {
    const w = this.worlds.current;
    if (!w) return 1;
    if (!w.__camAnchors) w.__camAnchors = [...w.anchors.keys()].filter((n) => n.startsWith('ANCHOR_CAM_')).map((n) => w.pose(n));
    const cam = this.camera;
    let best = Infinity;
    for (const a of w.__camAnchors) {
      const d = cam.position.distanceTo(a.position);
      const ang = (2 * Math.acos(Math.min(1, Math.abs(cam.quaternion.dot(a.quaternion))))) * 57.2958;
      best = Math.min(best, d / 0.9 + ang / 20);
    }
    const t = Math.min(1, Math.max(0, (best - 0.15) / 0.85));
    return t * t * (3 - 2 * t);
  }

  /** advance the simulation by dt seconds and draw if anything changed (also used by tests: __pw.step) */
  step(dt) {
    this.time += dt;
    this.resize(false);
    this.anim.update(dt);
    let changed = this.controls.update(dt);
    this.interact.update(this.time, changed);
    for (const fn of this.updaters) if (fn(dt, this.time) !== false) changed = true;
    if (this.anim.busy) changed = true;
    if (this.anim.takeShadowsDirty()) this._shadowDirty = true;
    if (changed || this._shadowDirty) this.invalidate(2);
    if (this.time - this._lastRenderTime > 0.5) this.invalidate(1);     // heartbeat
    const draw = this._dirty > 0 && !!this.worlds.current;
    if (draw) {
      this._dirty--;
      this.render();
    }
    this._meas.lastRendered = draw;
    return draw;
  }

  _tick(t) {
    this._raf = requestAnimationFrame(this._tick);
    const dt = this._lastT ? Math.min(0.1, Math.max(0, (t - this._lastT) / 1000)) : 1 / 60;
    this._lastT = t;
    if (dt > 0) {
      this._dtAvg += (dt - this._dtAvg) * 0.06;
      this.fps = 1 / this._dtAvg;
    }
    this._measure(dt);
    this.step(dt);
    if (this.params.debug.has('stats')) this._stats();
  }

  startLoop() {
    if (this._raf) return;
    this._lastT = 0;
    this._raf = requestAnimationFrame(this._tick);
  }

  stopLoop() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _stats() {
    if (this.frames % 20) return;
    const i = this.renderer.info, w = this.worlds.current;
    this.hud.setStats(`${this.fps.toFixed(0)} fps  ${this.renderMs.toFixed(1)} ms cpu  ${i.render.calls} calls  ${(i.render.triangles / 1000).toFixed(0)}k tris\n` +
      `${this.bufferSize.join('x')}  ${this.quality.name}${this.fx ? '' : '  fx off'}  ${w ? w.id : ''}`);
  }

  // ------------------------------------------------------------------------------------------- boot
  /** load the start world, apply ?world / ?pose / ?act, start the loop */
  async start() {
    const p = this.params, m = this.manifest;
    let id = (m.start && m.start.world) || Object.keys(m.worlds)[0];
    if (p.world) {
      if (this.worlds.has(p.world)) id = p.world;
      else console.warn(`[pw] ?world=${p.world}: no such world in the manifest (using ${id})`);
    }
    await this.worlds.goto(id, { veil: false });
    if (p.pose && !this.controls.place(p.pose)) console.warn(`[pw] ?pose=${p.pose}: no such ANCHOR_/SPAWN_ in world "${id}"`);
    if (p.at && !p.pose) this.controls.place(this.controls.poseAt(p.at));
    this.startLoop();
    if (p.act) {
      try {
        await this.interact.act(p.act);
      } catch (err) {
        console.error('[pw] ?act failed', err);
      }
    }
    this.controls.update(0);
    this.render();
    this.render();
    this.ready = true;
    this.invalidate(4);
  }

  _makeApi() {
    const eng = this;
    return {
      /** switch world: __pw.goto('p2') -> promise(world id) */
      goto: (id, opts) => eng.worlds.goto(id, opts || {}).then((w) => {
        eng.render();
        return w.id;
      }),
      /** jump to an ANCHOR_* / SPAWN_* of the current world: true when found */
      pose: (name) => {
        const ok = eng.controls.place(name);
        if (ok) eng.render();
        return ok;
      },
      /** run an interaction: 'fridge' | 'tarot' | 'tarot_draw' | 'enter:p3' -> promise (false while unimplemented) */
      act: (name) => eng.interact.act(name),
      /** camera glide to a pose: promise(true) on arrival */
      flyTo: (name, seconds) => eng.controls.flyTo(name, seconds),
      /** advance n fixed steps without waiting for animation frames (deterministic tests) */
      step: (dt = 1 / 60, n = 1) => {
        for (let i = 0; i < n; i++) eng.step(dt);
        return eng.api.state();
      },
      state: () => {
        const w = eng.worlds.current, info = eng.renderer.info;
        const c = eng.camera;
        return {
          ready: eng.ready,
          world: w ? w.id : null,
          title: w ? w.title : null,
          manifest: eng.params.manifest,
          ...eng.controls.state(),
          camera: { position: c.position.toArray().map((v) => +v.toFixed(4)), quaternion: c.quaternion.toArray().map((v) => +v.toFixed(5)), near: c.near, far: +c.far.toFixed(1) },
          fps: Math.round(eng.fps * 10) / 10,
          render_ms: Math.round(eng.renderMs * 100) / 100,
          frames: eng.frames,
          fx: !!eng.fx,
          quality: eng.quality.name,
          pixel_ratio: Math.round(eng._pr * 1000) / 1000,
          buffer: eng.bufferSize,
          hover: eng.interact.hover ? { action: eng.interact.hover.action, node: eng.interact.hover.node.name, text: eng.interact.hover.text } : null,
          counts: {
            ...(w ? w.stats : {}),
            draw_calls: info.render.calls,
            triangles_drawn: info.render.triangles,
            gpu_geometries: info.memory.geometries,
            gpu_textures: info.memory.textures,
            programs: info.programs ? info.programs.length : 0,
          },
          lighting: w ? w.lighting : null,
          lights: w ? w.lights.map((l) => ({ name: l.node.name, type: l.type, group: l.group, on: l.on, intensity: l.light ? +l.light.intensity.toFixed(3) : null })) : [],
          anchors: w ? [...w.anchors.keys()] : [],
          spawns: w ? [...w.spawns.keys()] : [],
          worlds: Object.keys(eng.manifest.worlds || {}),
          cached: [...eng.worlds.cache.keys()],
          actions: [...eng.interact.handlers.keys()],
        };
      },
      engine: eng,
    };
  }
}

export { fitFov };
