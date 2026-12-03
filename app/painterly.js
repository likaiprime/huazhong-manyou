// Light post-processing for projection-painted worlds.
//
//   scene (unlit, linear half float) ───────────────────────────────┐
//   G-buffer (object id + view depth) ─► silhouette contour lines ───┴─► composite (sRGB, sienna ink, canvas grain)
//
// The textures are the paintings, so nothing here filters the picture itself: no blur, no Kuwahara, no tone curve,
// no bloom, no vignette.  `?fx=0` skips this class entirely (plain render straight to the canvas).
//
// Per-mesh flag (userData, inherited): no_outline=1 keeps a mesh out of the G-buffer (no contour of its own).

import * as THREE from 'three';
import * as S from './shaders.js';

export const DEFAULTS = {
  lineWidth: 1.15,      // reference pixels (frame height 900)
  lineStrength: 0.78,
  lineJump: 0.035,      // relative depth jump that makes a silhouette between two objects
  lineSelfJump: 0.3,    // ... within one mesh (folds)
  lineFade0: 14.0,      // metres: lines start to fade ...
  lineFade1: 40.0,      // ... and are gone
  grain: 0.035,
};
export const DEFAULT_LINE_COLOR = '#5e2c14';     // dark sienna

const VIEWS = { '': 0, lines: 1 };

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

/** 256x256 tileable noise; A = bristle fibres (canvas grain). */
export function makeNoiseTexture() {
  const N = 256, data = new Uint8Array(N * N * 4), rnd = rng32(90210);
  const field = (px, py) => {
    const g = new Float32Array(px * py);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return (u, v) => {
      const fx = u * px, fy = v * py;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      let tx = fx - x0, ty = fy - y0;
      tx = tx * tx * (3 - 2 * tx);
      ty = ty * ty * (3 - 2 * ty);
      const xa = ((x0 % px) + px) % px, xb = (xa + 1) % px, ya = ((y0 % py) + py) % py, yb = (ya + 1) % py;
      const a = g[ya * px + xa], b = g[ya * px + xb], c = g[yb * px + xa], d = g[yb * px + xb];
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };
  };
  const parts = [[field(24, 96), 1], [field(96, 40), 0.75], [field(128, 128), 0.6], [field(256, 256), 0.4]];
  const vals = new Float32Array(N * N);
  let lo = Infinity, hi = -Infinity;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let s = 0, w = 0;
      for (const [f, a] of parts) {
        s += f((x + 0.5) / N, (y + 0.5) / N) * a;
        w += a;
      }
      const v = s / w;
      vals[y * N + x] = v;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  for (let i = 0; i < N * N; i++) {
    const v = Math.round(((vals[i] - lo) / (hi - lo || 1)) * 255);
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 128;
    data[i * 4 + 3] = v;
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const _fsGeo = new THREE.BufferGeometry();
_fsGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
_fsGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
const _fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

function pass(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({ vertexShader: S.FULLSCREEN_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
}

function hashId(n) {
  const r = rng32(n * 2654435761 + 17);
  r();
  return [0.05 + 0.9 * r(), 0.05 + 0.9 * r()];
}

export class Painterly {
  /** half-float colour buffers are required */
  static supported(renderer) {
    const gl = renderer.getContext();
    if (!renderer.capabilities.isWebGL2) return false;
    return !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  }

  constructor(renderer, { overrides = {}, view = '' } = {}) {
    this.renderer = renderer;
    this.overrides = overrides;
    this.params = { ...DEFAULTS, ...overrides };
    this.lineColor = new THREE.Color(DEFAULT_LINE_COLOR);
    this.view = VIEWS[view] || 0;
    this.lineScale = 1;            // engine: 0 at a painter's viewpoint, 1 elsewhere
    this.w = this.h = 2;
    this.noise = makeNoiseTexture();
    this.quad = new THREE.Mesh(_fsGeo, null);
    this.quad.frustumCulled = false;

    const hf = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, stencilBuffer: false };
    this.msaa = 4;
    this.rtColor = new THREE.WebGLRenderTarget(2, 2, { ...hf, depthBuffer: true, samples: this.msaa });
    this.rtColor.depthTexture = new THREE.DepthTexture(2, 2);
    this.rtColor.depthTexture.type = THREE.UnsignedIntType;
    this.rtG = new THREE.WebGLRenderTarget(2, 2, { ...hf, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, samples: this.msaa });
    this.rtLine = new THREE.WebGLRenderTarget(2, 2, { ...hf, type: THREE.UnsignedByteType, depthBuffer: false });
    this.targets = [this.rtColor, this.rtG, this.rtLine];

    const res = new THREE.Vector2(2, 2);
    this.mLine = pass(S.LINE_FRAG, {
      tG: { value: this.rtG.texture }, tDepth: { value: this.rtColor.depthTexture }, uRes: { value: res }, uPx: { value: 1 },
      uWidth: { value: 1 }, uJump: { value: 0.04 }, uSelfJump: { value: 0.3 }, uFade0: { value: 14 }, uFade1: { value: 40 },
      uNear: { value: 0.1 }, uFar: { value: 100 },
    });
    this.mComp = pass(S.COMPOSITE_FRAG, {
      tColor: { value: this.rtColor.texture }, tLine: { value: this.rtLine.texture }, tNoise: { value: this.noise }, uRes: { value: res },
      uPx: { value: 1 }, uLineColor: { value: this.lineColor }, uLineStrength: { value: 0.8 }, uGrain: { value: 0.03 }, uView: { value: this.view },
    });
    this.res = res;
    this._gCache = new WeakMap();
    this._swap = [];
    this._cc = new THREE.Color();
  }

  /** drawing-buffer size in pixels */
  setSize(w, h) {
    w = Math.max(2, Math.floor(w));
    h = Math.max(2, Math.floor(h));
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    for (const rt of this.targets) rt.setSize(w, h);
  }

  setQuality({ msaa }) {
    if (msaa !== undefined && msaa !== this.msaa) {
      this.msaa = msaa;
      for (const rt of [this.rtColor, this.rtG]) {
        rt.samples = msaa;
        rt.dispose();
      }
    }
  }

  /** per-world settings: optional ENV extras line_color / fx = {param: value} */
  setWorld(world) {
    const extras = (world && world.env && world.env.extras) || {};
    let fx = extras.fx;
    if (typeof fx === 'string') {
      try { fx = JSON.parse(fx); } catch (e) { fx = null; }
    }
    this.params = { ...DEFAULTS, ...(fx && typeof fx === 'object' ? fx : {}), ...this.overrides };
    this.lineColor.set(DEFAULT_LINE_COLOR);
    if (typeof extras.line_color === 'string' && extras.line_color) this.lineColor.set(extras.line_color);
    this.lineColor.convertLinearToSRGB();          // the composite works on display colours
  }

  // ------------------------------------------------------------------------------------------- G-buffer
  _gMaterial(o) {
    const src = Array.isArray(o.material) ? o.material[0] : o.material;
    const rec = this._gCache.get(o);
    if (rec && rec.src === src && rec.side === (src && src.side)) return rec.g;
    let g = null;
    if (src) {
      let skip = false;
      for (let n = o; n; n = n.parent) {
        const v = n.userData && n.userData.no_outline;
        if (v !== undefined && v !== null) {
          skip = v === true || v > 0 || v === '1';
          break;
        }
      }
      const blended = src.transparent && !(src.alphaTest > 0) && src.opacity < 0.999;
      if (!skip && !blended && src.visible !== false && src.colorWrite !== false) {
        const key = o.userData.__lineId !== undefined ? o.userData.__lineId : o.id;
        g = new THREE.ShaderMaterial({
          vertexShader: S.G_VERT, fragmentShader: S.G_FRAG, side: src.side, toneMapped: false, fog: false,
          uniforms: { uId: { value: new THREE.Vector2(...hashId(key)) } },
        });
      }
    }
    if (rec && rec.g) rec.g.dispose();
    this._gCache.set(o, { src, g, side: src && src.side });
    return g;
  }

  _renderG(scene, camera) {
    const r = this.renderer, list = this._swap;
    list.length = 0;
    scene.traverseVisible((o) => {
      if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
      const g = o.isMesh && !o.isInstancedMesh ? this._gMaterial(o) : null;
      list.push(o, o.material, o.layers.mask);
      if (g) o.material = g;
      else o.layers.mask = 0;
    });
    const bg = scene.background, fog = scene.fog;
    scene.background = null;
    scene.fog = null;
    r.getClearColor(this._cc);
    const ca = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.rtG);
    r.clear();
    r.render(scene, camera);
    r.setClearColor(this._cc, ca);
    scene.background = bg;
    scene.fog = fog;
    for (let i = 0; i < list.length; i += 3) {
      list[i].material = list[i + 1];
      list[i].layers.mask = list[i + 2];
    }
    list.length = 0;
  }

  _pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, _fsCam);
  }

  // ------------------------------------------------------------------------------------------- frame
  render(scene, camera) {
    const r = this.renderer, p = this.params, w = this.w, h = this.h;
    const px = h / 900;
    this.res.set(w, h);

    r.setRenderTarget(this.rtColor);
    r.render(scene, camera);
    this._renderG(scene, camera);

    const ul = this.mLine.uniforms;
    ul.uPx.value = px;
    ul.uWidth.value = Math.max(0.8 / px, p.lineWidth);
    ul.uJump.value = p.lineJump;
    ul.uSelfJump.value = p.lineSelfJump;
    ul.uFade0.value = p.lineFade0;
    ul.uFade1.value = p.lineFade1;
    ul.uNear.value = camera.near;
    ul.uFar.value = camera.far;
    this._pass(this.mLine, this.rtLine);

    const uc = this.mComp.uniforms;
    uc.uPx.value = px;
    uc.uLineStrength.value = p.lineStrength * (this.view ? 1 : this.lineScale);
    uc.uGrain.value = p.grain;
    uc.uView.value = this.view;
    this._pass(this.mComp, null);
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    this.rtColor.depthTexture.dispose();
    this.mLine.dispose();
    this.mComp.dispose();
    this.noise.dispose();
  }
}

/** The flat painting over the frame ("contain" rectangle) with a matte around it; used by "enter the painting". */
export class Overlay {
  constructor(renderer, matteColor = '#17120e') {
    this.renderer = renderer;
    this.texture = null;
    this.mix = 0;            // painting opacity (1 = fully shown)
    this.matte = 0;          // matte opacity outside the rectangle
    this.aspect = 0;         // when set, the engine re-fits the rectangle to the viewport every frame
    this.rect = new THREE.Vector4(0, 0, 1, 1);
    this.material = new THREE.ShaderMaterial({
      vertexShader: S.FULLSCREEN_VERT, fragmentShader: S.OVERLAY_FRAG, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tImage: { value: null }, uRect: { value: this.rect }, uMix: { value: 0 }, uMatte: { value: 0 }, uMatteColor: { value: new THREE.Color(matteColor) } },
    });
    this.quad = new THREE.Mesh(_fsGeo, this.material);
    this.quad.frustumCulled = false;
  }

  get active() {
    return !!this.texture && (this.mix > 0.001 || this.matte > 0.001);
  }

  /** texture: THREE.Texture (sRGB); rect: {x0, y0, x1, y1} in 0..1 screen uv (origin bottom left) */
  set(texture, rect) {
    this.texture = texture;
    if (rect) this.rect.set(rect.x0, rect.y0, rect.x1, rect.y1);
  }

  clear() {
    this.texture = null;
    this.aspect = 0;
    this.mix = 0;
    this.matte = 0;
  }

  render() {
    if (!this.active) return;
    const r = this.renderer, u = this.material.uniforms;
    u.tImage.value = this.texture;
    u.uMix.value = this.mix;
    u.uMatte.value = this.matte;
    const auto = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(null);
    r.render(this.quad, _fsCam);
    r.autoClear = auto;
  }

  dispose() {
    this.material.dispose();
  }
}
