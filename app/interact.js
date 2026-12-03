// Picking and dispatch: the engine side of the three interactions (the behaviours themselves live in
// interactions.js).  Meshes under a node tagged kind="interact" are interactive; `action` selects the handler.
//
//   engine.interact.register('fridge', {
//     prompt(node, world)         { return '打开冰箱'; },      // hover text, or null when nothing can be done now
//     activate(node, hit, world)  { ... },                    // click / tap (may return a promise)
//     act(arg, world)             { ... },                    // window.__pw.act('fridge') and ?act=fridge
//     distance: 9,                                            // optional reach in metres (default maxDistance)
//   });
//
//   engine.interact.pick(clientX, clientY)   -> { type: 'interact' | 'floor' | 'other', node, action, object, point, distance }
//   engine.interact.act('enter:p3')          -> promise (test hook; 'tarot_draw' = handler 'tarot' with arg 'draw')
//
// A click on an interactive thing goes to its handler; a click on a floor walks there; anything else is ignored.

import * as THREE from 'three';

const _ndc = new THREE.Vector2();
const _n = new THREE.Vector3();

// names accepted by act() that are not handler names themselves: [handler, argument]
const ACT_ALIASES = { enter: ['enter_painting', null], tarot_draw: ['tarot', 'draw'], fridge_close: ['fridge', 'close'], fridge_open: ['fridge', 'open'] };

export class Interact {
  constructor(engine) {
    this.engine = engine;
    this.handlers = new Map();
    this.raycaster = new THREE.Raycaster();
    this.maxDistance = 12;
    this.enabled = true;
    this.hover = null;              // { node, action, text }
    this._pointer = null;           // last mouse position over the canvas
    this._due = 0;
    this._stale = false;
  }

  /** @returns {Function} unregister */
  register(action, handler) {
    this.handlers.set(action, handler);
    this._stale = true;
    return () => {
      if (this.handlers.get(action) === handler) this.handlers.delete(action);
    };
  }

  setWorld() {
    this._setHover(null);
    this._stale = true;
  }

  /** What is under a screen point (client coordinates)? */
  pick(clientX, clientY) {
    const eng = this.engine, world = eng.worlds.current;
    if (!world) return null;
    const rect = eng.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    _ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = this.raycaster;
    rc.setFromCamera(_ndc, eng.camera);
    rc.far = eng.camera.far;
    const hits = rc.intersectObject(world.root, true);
    for (const h of hits) {
      const o = h.object;
      let visible = true;
      for (let n = o; n; n = n.parent) {
        if (n.visible === false) {
          visible = false;
          break;
        }
      }
      if (!visible) continue;
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      const flags = o.userData.__flags;
      const blended = mat && mat.transparent && !(mat.alphaTest > 0);
      if (blended && ((flags && flags.unlit) || mat.opacity < 0.08)) continue;     // glow cards and ghosts do not block
      const node = world.interactOf(o);
      if (node) return { type: 'interact', node, action: String(node.userData.action || ''), object: o, point: h.point, distance: h.distance };
      if (world.isFloor(o)) {
        if (h.face) {
          _n.copy(h.face.normal).transformDirection(o.matrixWorld);
          if (_n.y < 0.5) return { type: 'other', object: o, point: h.point, distance: h.distance };
        }
        return { type: 'floor', object: o, point: h.point, distance: h.distance };
      }
      return { type: 'other', object: o, point: h.point, distance: h.distance };
    }
    return null;
  }

  _reach(handler) {
    return handler && Number.isFinite(handler.distance) ? handler.distance : this.maxDistance;
  }

  _setHover(h) {
    const prev = this.hover;
    if ((prev && prev.node) === (h && h.node) && (prev && prev.text) === (h && h.text)) return;
    this.hover = h;
    const eng = this.engine;
    eng.hud.setPrompt(h ? h.text : null);
    eng.canvas.classList.toggle('pw-hot', !!h);
    for (const fn of eng.hoverListeners) fn(h, prev);
    eng.invalidate();
  }

  /** mouse moved over the canvas (null = left / dragging / locked) */
  pointer(clientX, clientY) {
    if (clientX === null || clientX === undefined) {
      this._pointer = null;
      this._setHover(null);
      return;
    }
    this._pointer = { x: clientX, y: clientY };
    this._stale = true;
  }

  /** called every frame: re-evaluates the hover prompt at most ~11 times a second, only when something changed */
  update(time, viewChanged) {
    if (viewChanged) this._stale = true;
    if (!this._stale || time < this._due) return;
    this._stale = false;
    this._due = time + 0.09;
    const p = this._pointer;
    if (!p || !this.enabled || this.engine.controls.locked) {
      this._setHover(null);
      return;
    }
    const hit = this.pick(p.x, p.y);
    let next = null;
    if (hit && hit.type === 'interact') {
      const handler = this.handlers.get(hit.action);
      if (handler && hit.distance <= this._reach(handler)) {
        const text = handler.prompt ? handler.prompt(hit.node, this.engine.worlds.current, hit) : null;
        if (text) next = { node: hit.node, action: hit.action, text };
      }
    }
    this._setHover(next);
  }

  /** click / tap. Returns 'interact' | 'walk' | null */
  click(clientX, clientY) {
    const eng = this.engine;
    if (!this.enabled || eng.controls.locked) return null;
    const hit = this.pick(clientX, clientY);
    if (!hit) return null;
    if (hit.type === 'interact') {
      const handler = this.handlers.get(hit.action);
      if (handler && handler.activate && hit.distance <= this._reach(handler)) {
        this._setHover(null);
        try {
          const r = handler.activate(hit.node, hit, eng.worlds.current);
          if (r && typeof r.catch === 'function') r.catch((err) => console.error('[pw] interaction failed', err));
        } catch (err) {
          console.error('[pw] interaction failed', err);
        }
        this._stale = true;
        return 'interact';
      }
      return null;
    }
    if (hit.type === 'floor') {
      const col = eng.worlds.current.colliders;
      if (!col.grid || col.grid.walkable(hit.point.x, hit.point.z)) {
        eng.controls.walkTo(hit.point);
        return 'walk';
      }
    }
    return null;
  }

  /**
   * Run an interaction by name (URL ?act= and window.__pw.act): 'fridge', 'tarot', 'tarot_draw', 'enter:p3' ...
   * Resolves to the handler's result, or false when no handler is registered (the engine itself has none).
   */
  async act(name) {
    const raw = String(name || '').trim();
    if (!raw) return false;
    const i = raw.indexOf(':');
    let key = i >= 0 ? raw.slice(0, i) : raw;
    let arg = i >= 0 ? raw.slice(i + 1) : null;
    if (ACT_ALIASES[key]) {
      const [k, a] = ACT_ALIASES[key];
      key = k;
      if (arg === null) arg = a;
    }
    const handler = this.handlers.get(key);
    if (!handler || !handler.act) {
      console.warn(`[pw] act("${raw}"): no handler registered for "${key}"`);
      return false;
    }
    const r = await handler.act(arg, this.engine.worlds.current);
    this.engine.invalidate(3);
    return r === undefined ? true : r;
  }
}
