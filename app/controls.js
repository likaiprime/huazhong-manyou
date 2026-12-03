// First-person navigation without pointer lock.
//
//   drag (mouse / one finger)   look around (the picture follows the pointer)
//   W A S D / arrow keys        walk (arrows left / right and Q / E turn), Shift = brisk
//   click / tap on the floor    walk there (interact.js decides what a click means and calls walkTo)
//
//   controls.place(nameOrPose)            jump to an ANCHOR_* / SPAWN_* / pose
//   await controls.flyTo(nameOrPose, s)   camera glide; input is suspended until the promise resolves
//   controls.lock() / unlock()            suspend / resume input (nestable)
//   controls.walkTo(point)                walk to a point on the floor
//
// The visitor is a circle of radius RADIUS that slides along the collider footprints and stays on the floor mask.
// The eye stays at ENV.eye_height above the floor; a pose that is not at eye height (a close-up anchor) is kept
// until the visitor walks again, then the eye eases back.

import * as THREE from 'three';
import { clamp, damp, ease, lerp } from './anim.js';

export const WALK_FOV = 58;         // vertical degrees on landscape screens = the canonical FOV of the paintings
export const RADIUS = 0.3;
const SPEED = 1.9, RUN = 3.3, TURN = 1.9;
const PITCH_MAX = 1.36;
const DEG = Math.PI / 180;

const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Vertical FOV that keeps a frame of `aspect` x `fovV` fully visible in a viewport of `viewAspect`. */
export function fitFov(fovV, aspect, viewAspect, cap = 120) {
  if (!aspect || viewAspect >= aspect) return Math.min(cap, fovV);
  const t = (Math.tan((fovV * DEG) / 2) * aspect) / viewAspect;
  return Math.min(cap, (2 * Math.atan(t)) / DEG);
}

const KEYMAP = {
  KeyW: 'fwd', ArrowUp: 'fwd', KeyS: 'back', ArrowDown: 'back', KeyA: 'left', KeyD: 'right',
  ArrowLeft: 'turnL', KeyQ: 'turnL', ArrowRight: 'turnR', KeyE: 'turnR', ShiftLeft: 'run', ShiftRight: 'run',
};

const LOOK_RATE = 2.2;                       // rad/s at full right-joystick deflection

export class Controls {
  constructor(engine) {
    this.engine = engine;
    this.camera = engine.camera;
    this.dom = engine.canvas;
    this.world = null;
    this.pos = new THREE.Vector3();          // feet, three.js coordinates
    this.floorY = 0;
    this.lift = 0;                           // eye offset from the standing eye height
    this.yaw = this.yawGoal = 0;             // 0 looks down -Z (north), positive turns left
    this.pitch = this.pitchGoal = 0;
    this.vel = new THREE.Vector2();          // x, z
    this.view = { fov: WALK_FOV, aspect: 1, cap: 84, anchored: false };
    this.keys = new Set();
    this.stick = { x: 0, y: 0 };             // virtual joystick (joystick.js): walk, x right / y down, -1..1
    this.look = { x: 0, y: 0 };              // virtual joystick: turn the view, x right / y down, -1..1
    this.walkTarget = null;
    this.lockCount = 0;
    this.fly = null;
    this.everMoved = false;
    this.onClick = null;                     // (clientX, clientY) -> void
    this.onHover = null;                     // (clientX, clientY) | (null) -> void
    this._ptr = null;
    this._walk = { best: Infinity, since: 0 };
    this._marker = null;
    this._bind();
  }

  get locked() {
    return this.lockCount > 0 || !!this.fly;
  }

  lock() {
    this.lockCount++;
    this.keys.clear();
    this.walkTarget = null;
    this._hideMarker();
    if (this.onHover) this.onHover(null);
  }

  unlock() {
    this.lockCount = Math.max(0, this.lockCount - 1);
  }

  setWorld(world) {
    this.world = world;
    this.vel.set(0, 0);
    this.walkTarget = null;
    this._hideMarker();
  }

  get eyeHeight() {
    return this.world ? this.world.env.eyeHeight : 1.5;
  }

  // ------------------------------------------------------------------------------------------- input
  _bind() {
    const dom = this.dom;
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this._ptr) return;
      this._ptr = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t0: performance.now(), drag: false };
      try { dom.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      if (document.activeElement !== dom) dom.focus({ preventScroll: true });
    });
    dom.addEventListener('pointermove', (e) => {
      const p = this._ptr;
      if (!p || e.pointerId !== p.id) {
        if (!p && e.pointerType === 'mouse' && this.onHover) {
          if (this.locked) this.onHover(null);
          else this.onHover(e.clientX, e.clientY);
        }
        return;
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (!p.drag && Math.hypot(p.x - p.x0, p.y - p.y0) > 6) {
        p.drag = true;
        dom.classList.add('pw-dragging');
        if (this.onHover) this.onHover(null);
      }
      if (p.drag && !this.locked) {
        const k = (this.camera.fov * DEG) / Math.max(1, dom.clientHeight);
        this.yawGoal += dx * k;
        this.pitchGoal = clamp(this.pitchGoal + dy * k, -PITCH_MAX, PITCH_MAX);
        this.everMoved = true;
      }
    });
    const end = (e, cancelled) => {
      const p = this._ptr;
      if (!p || e.pointerId !== p.id) return;
      this._ptr = null;
      dom.classList.remove('pw-dragging');
      try { dom.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
      if (!cancelled && !p.drag && performance.now() - p.t0 < 600 && !this.locked && this.onClick) this.onClick(e.clientX, e.clientY);
    };
    dom.addEventListener('pointerup', (e) => end(e, false));
    dom.addEventListener('pointercancel', (e) => end(e, true));
    dom.addEventListener('pointerleave', () => this.onHover && !this._ptr && this.onHover(null));
    dom.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!KEYMAP[e.code]) return;
      if (e.code.startsWith('Arrow')) e.preventDefault();
      if (!this.locked) this.keys.add(e.code);          // physical key codes: W and ArrowUp are tracked separately
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('visibilitychange', () => this.keys.clear());
  }

  // ------------------------------------------------------------------------------------------- poses
  /** name | pose {position, quaternion, fov?, aspect?} | Object3D -> pose */
  resolve(target) {
    if (!target) return null;
    if (typeof target === 'string') return this.world ? this.world.pose(target) : null;
    if (target.isObject3D) {
      target.updateWorldMatrix(true, false);
      const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
      target.matrixWorld.decompose(position, quaternion, _s);
      const u = target.userData || {};
      return { name: target.name, kind: 'anchor', position, quaternion, fov: +u.fov_v_deg || null, aspect: +u.aspect || null };
    }
    if (target.position && target.quaternion) return target;
    return null;
  }

  /** '?at=x,y,heading[,pitch]' (Blender floor coordinates, compass degrees) -> standing pose */
  poseAt(text) {
    const v = String(text).split(',').map(Number);
    if (v.length < 2 || !v.slice(0, 2).every(Number.isFinite)) return null;
    const heading = Number.isFinite(v[2]) ? v[2] : 0, pitch = Number.isFinite(v[3]) ? v[3] : 0;
    const position = new THREE.Vector3(v[0], 0, -v[1]);
    position.y = this._floorAt(position.x, position.z) + this.eyeHeight;
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch * DEG, -heading * DEG, 0, 'YXZ'));
    return { name: '(at)', kind: 'spawn', position, quaternion, fov: null, aspect: null, pitch: pitch * DEG };
  }

  _floorAt(x, z) {
    const w = this.world;
    if (!w) return 0;
    const h = w.colliders.grid ? w.colliders.grid.height(x, z) : null;
    return h === null ? w.floorY : h;
  }

  _adopt(pose) {
    this.pos.set(pose.position.x, 0, pose.position.z);
    this.floorY = this._floorAt(this.pos.x, this.pos.z);
    this.lift = pose.kind === 'spawn' ? 0 : pose.position.y - (this.floorY + this.eyeHeight);
    if (Math.abs(this.lift) < 1e-4) this.lift = 0;
    _e.setFromQuaternion(pose.quaternion, 'YXZ');
    this.yaw = this.yawGoal = _e.y;
    this.pitch = this.pitchGoal = clamp(_e.x, -PITCH_MAX, PITCH_MAX);
    this.view = pose.fov ? { fov: pose.fov, aspect: pose.aspect || 0, cap: 120, anchored: true } : { fov: WALK_FOV, aspect: 1, cap: 84, anchored: false };
    this.vel.set(0, 0);
    this.walkTarget = null;
    this._hideMarker();
  }

  _leaveAnchor() {
    if (this.view.anchored) this.view = { fov: WALK_FOV, aspect: 1, cap: 84, anchored: false };
  }

  targetFov(view = this.view) {
    return fitFov(view.fov, view.aspect, this.camera.aspect, view.cap);
  }

  _applyCamera() {
    const c = this.camera;
    c.position.set(this.pos.x, this.floorY + this.eyeHeight + this.lift, this.pos.z);
    c.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    c.updateMatrixWorld();
  }

  /** Jump to a pose. Returns false when the name is unknown. */
  place(target) {
    const pose = this.resolve(target);
    if (!pose) return false;
    this._cancelFly();
    this._adopt(pose);
    this.camera.fov = this.targetFov();
    this.camera.updateProjectionMatrix();
    this._applyCamera();
    this.engine.invalidate(3);
    return true;
  }

  /**
   * Glide the camera to a pose. Input is suspended on the way; resolves true on arrival (false when cancelled or
   * the pose is unknown). opts: { ease, fov } - fov overrides the pose's own field of view.
   */
  flyTo(target, seconds = 1.6, opts = {}) {
    const pose = this.resolve(target);
    if (!pose) return Promise.resolve(false);
    this._cancelFly();
    const cam = this.camera;
    const from = { p: cam.position.clone(), q: cam.quaternion.clone(), fov: cam.fov };
    const view = pose.fov ? { fov: pose.fov, aspect: pose.aspect || 0, cap: 120 } : { fov: WALK_FOV, aspect: 1, cap: 84 };
    const toFov = opts.fov || this.targetFov(view);
    this.keys.clear();
    this.walkTarget = null;
    this._hideMarker();
    if (this.onHover) this.onHover(null);
    const tween = this.engine.anim.tween({
      duration: this.engine.reducedMotion ? 0 : seconds,
      ease: opts.ease || ease.inOutCubic,
      update: (k) => {
        cam.position.lerpVectors(from.p, pose.position, k);
        cam.quaternion.slerpQuaternions(from.q, pose.quaternion, k);
        cam.fov = lerp(from.fov, toFov, k);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        this.engine.invalidate(2);
      },
    });
    this.fly = tween;
    return tween.then((done) => {
      if (this.fly === tween) this.fly = null;
      if (done) {
        this._adopt(pose);
        if (opts.fov) this.view = { fov: opts.fov, aspect: 0, cap: 120, anchored: true };
        this._applyCamera();
        this.engine.invalidate(2);
      }
      return done;
    });
  }

  _cancelFly() {
    if (this.fly) {
      const f = this.fly;
      this.fly = null;
      f.cancel();
    }
  }

  /** Walk to a point on the floor (three.js coordinates). */
  walkTo(point) {
    if (this.locked) return;
    this.walkTarget = new THREE.Vector3(point.x, 0, point.z);
    this._walk.best = Infinity;
    this._walk.since = 0;
    this.everMoved = true;
    this._leaveAnchor();
    this._showMarker(point);
  }

  _showMarker(point) {
    if (!this._marker) {
      const g = new THREE.RingGeometry(0.13, 0.17, 40);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({ color: 0xffd9b0, transparent: true, opacity: 0.0, depthWrite: false, fog: false });
      this._marker = new THREE.Mesh(g, m);
      this._marker.name = '__walk_marker';
      this._marker.userData.no_outline = 1;
      this._marker.raycast = () => {};
      this._marker.renderOrder = 5;
    }
    const mk = this._marker;
    mk.position.set(point.x, (point.y !== undefined ? point.y : this.floorY) + 0.012, point.z);
    mk.material.opacity = 0.85;
    mk.scale.setScalar(0.6);
    mk.visible = true;
    if (mk.parent !== this.engine.scene) this.engine.scene.add(mk);
  }

  _hideMarker() {
    if (this._marker) this._marker.visible = false;
  }

  // ------------------------------------------------------------------------------------------- frame
  /** Advance by dt seconds. Returns true when the view changed. */
  update(dt) {
    const cam = this.camera;
    if (this.fly) return true;
    const locked = this.lockCount > 0;
    let fwd = 0, str = 0, turn = 0, run = false;
    if (!locked && this.keys.size) {
      const on = {};
      for (const code of this.keys) on[KEYMAP[code]] = 1;
      fwd = (on.fwd ? 1 : 0) - (on.back ? 1 : 0);
      str = (on.right ? 1 : 0) - (on.left ? 1 : 0);
      turn = (on.turnL ? 1 : 0) - (on.turnR ? 1 : 0);
      run = !!on.run;
    }
    let analog = 0;
    if (!locked && (this.stick.x || this.stick.y)) {               // left joystick: walk (forward = push up)
      fwd = -this.stick.y;
      str = this.stick.x;
      analog = Math.min(1, Math.hypot(this.stick.x, this.stick.y));
    }
    if (!locked && (this.look.x || this.look.y)) {                 // right joystick: turn and look up / down
      this.yawGoal -= this.look.x * LOOK_RATE * dt;
      this.pitchGoal = clamp(this.pitchGoal - this.look.y * LOOK_RATE * 0.55 * dt, -PITCH_MAX, PITCH_MAX);
      this.everMoved = true;
    }
    if (turn) {
      this.yawGoal += turn * TURN * dt;
      this.everMoved = true;
    }
    const speed = (run ? RUN : SPEED) * (analog ? 0.25 + 0.75 * analog : 1);
    let wx = 0, wz = 0;
    if (fwd || str) {
      const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
      wx = -s * fwd + c * str;
      wz = -c * fwd - s * str;
      const l = Math.hypot(wx, wz) || 1;
      wx = (wx / l) * speed;
      wz = (wz / l) * speed;
      this.walkTarget = null;
      this._hideMarker();
      this.everMoved = true;
      this._leaveAnchor();
    } else if (this.walkTarget && !locked) {
      const dx = this.walkTarget.x - this.pos.x, dz = this.walkTarget.z - this.pos.z;
      const d = Math.hypot(dx, dz);
      const w = this._walk;
      if (d < w.best - 0.02) {
        w.best = d;
        w.since = 0;
      } else w.since += dt;
      if (d < 0.07 || w.since > 0.7) {
        this.walkTarget = null;                    // arrived, or something is in the way
      } else {
        const sp = speed * Math.min(1, 0.3 + d / 0.8);
        wx = (dx / d) * sp;
        wz = (dz / d) * sp;
      }
    }

    const k = damp(dt, wx || wz ? 0.11 : 0.16);
    this.vel.x += (wx - this.vel.x) * k;
    this.vel.y += (wz - this.vel.y) * k;
    if (!wx && !wz && Math.abs(this.vel.x) + Math.abs(this.vel.y) < 0.003) this.vel.set(0, 0);

    if ((this.vel.x || this.vel.y) && dt > 0) {
      const x0 = this.pos.x, z0 = this.pos.z;
      let nx = x0 + this.vel.x * dt, nz = z0 + this.vel.y * dt;
      const col = this.world && this.world.colliders;
      if (col) [nx, nz] = col.move(x0, z0, this.vel.x * dt, this.vel.y * dt, RADIUS);
      this.pos.x = nx;
      this.pos.z = nz;
      // what the walls took away is gone: no pushing, clean sliding
      this.vel.set((nx - x0) / dt, (nz - z0) / dt);
    }
    const walking = !!(wx || wz);
    if (walking && this.lift) {
      this.lift *= 1 - damp(dt, 0.22);
      if (Math.abs(this.lift) < 0.002) this.lift = 0;
    }
    const fy = this._floorAt(this.pos.x, this.pos.z);
    this.floorY += (fy - this.floorY) * damp(dt, 0.09);
    if (Math.abs(fy - this.floorY) < 1e-4) this.floorY = fy;

    const kl = damp(dt, 0.055);
    this.yaw += (this.yawGoal - this.yaw) * kl;
    this.pitch += (this.pitchGoal - this.pitch) * kl;
    if (Math.abs(this.yawGoal - this.yaw) < 1e-5) this.yaw = this.yawGoal;
    if (Math.abs(this.pitchGoal - this.pitch) < 1e-5) this.pitch = this.pitchGoal;

    const fovGoal = this.targetFov();
    let fovChanged = false;
    if (Math.abs(cam.fov - fovGoal) > 0.01) {
      cam.fov += (fovGoal - cam.fov) * damp(dt, 0.28);
      if (Math.abs(cam.fov - fovGoal) <= 0.01) cam.fov = fovGoal;
      cam.updateProjectionMatrix();
      fovChanged = true;
    }

    _p.copy(cam.position);
    _q.copy(cam.quaternion);
    this._applyCamera();

    const mk = this._marker;
    let markerAnimating = false;
    if (mk && mk.visible) {
      markerAnimating = true;
      mk.scale.setScalar(Math.min(1, mk.scale.x + dt * 3));
      if (!this.walkTarget) {
        mk.material.opacity -= dt * 3.2;
        if (mk.material.opacity <= 0) mk.visible = false;
      }
    }
    return fovChanged || markerAnimating || _p.distanceToSquared(cam.position) > 1e-10 || Math.abs(_q.dot(cam.quaternion)) < 1 - 1e-10;
  }

  /** eye position in Blender coordinates, compass heading (0 = north / +Y, 90 = east / +X) and pitch in degrees */
  state() {
    const c = this.camera;
    _e.setFromQuaternion(c.quaternion, 'YXZ');
    const r = (v) => Math.round(v * 1000) / 1000;
    let heading = (-_e.y / DEG) % 360;
    if (heading < 0) heading += 360;
    return {
      pos: [r(c.position.x), r(-c.position.z), r(c.position.y)],
      heading_deg: r(heading),
      pitch_deg: r(_e.x / DEG),
      fov_v_deg: r(c.fov),
      flying: !!this.fly,
      locked: this.lockCount > 0,
      walking: !!this.walkTarget,
    };
  }
}
