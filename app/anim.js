// Tiny tween scheduler shared by the camera glide, HUD-independent world animations and (later) the interactions.
//
//   const t = engine.anim.tween({ duration: 0.6, ease: ease.inOutCubic, shadows: true, update: k => { ... } });
//   await t;            // resolves true when finished, false when cancelled
//   t.cancel();
//
// - `instant` (set in ?shot=1) makes every tween jump to its end state synchronously.
// - `shadows: true` tells the renderer that shadow casters move while the tween runs (the sun shadow map is
//   static otherwise).

export const ease = {
  linear: (t) => t,
  inOut: (t) => t * t * (3 - 2 * t),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inCubic: (t) => t * t * t,
  outBack: (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2),
};

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
/** frame-rate independent exponential approach factor: x += (goal - x) * damp(dt, tau) */
export const damp = (dt, tau) => (tau <= 0 ? 1 : 1 - Math.exp(-dt / tau));

export class Animator {
  constructor() {
    this.items = new Set();
    this.instant = false;
  }

  /** @returns {Promise<boolean> & {cancel: Function}} */
  tween({ duration = 0.5, ease: fn = ease.inOut, update, shadows = false, delay = 0 }) {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    const item = { t: -delay, duration: Math.max(0, duration), fn, update, shadows, resolve, done: false };
    promise.cancel = () => {
      if (item.done) return;
      item.done = true;
      this.items.delete(item);
      resolve(false);
    };
    if (this.instant || item.duration === 0) {
      item.done = true;
      if (update) update(1);
      this._shadowKick = this._shadowKick || shadows;
      resolve(true);
      return promise;
    }
    this.items.add(item);
    return promise;
  }

  /** seconds as a promise, driven by the frame clock (0 in instant mode) */
  wait(seconds) {
    return this.tween({ duration: seconds, ease: ease.linear });
  }

  get busy() {
    return this.items.size > 0;
  }

  /** true once after any shadow-affecting tween advanced (the engine reads and clears it every frame) */
  takeShadowsDirty() {
    const v = !!this._shadowKick;
    this._shadowKick = false;
    return v;
  }

  update(dt) {
    for (const item of [...this.items]) {
      if (item.done) continue;
      item.t += dt;
      if (item.t < 0) continue;
      const k = item.duration > 0 ? Math.min(1, item.t / item.duration) : 1;
      if (item.update) item.update(item.fn(k));
      if (item.shadows) this._shadowKick = true;
      if (k >= 1) {
        item.done = true;
        this.items.delete(item);
        item.resolve(true);
      }
    }
  }

  /** finish everything now (used when switching worlds) */
  flush() {
    for (const item of [...this.items]) {
      if (item.done) continue;
      item.done = true;
      if (item.update) item.update(1);
      if (item.shadows) this._shadowKick = true;
      item.resolve(true);
    }
    this.items.clear();
  }
}
