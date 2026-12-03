// Interaction 3: enter a painting.
//
//   click Art_Pn (kind=interact action=enter_painting painting=pN)
//   -> glide to ANCHOR_ART_Pn_VIEW
//   -> the painting image (manifest paintings.pN.image) fades in over the view, fitted "contain", with a dark matte
//   -> behind it the world switches: P1-P3 load their own world, P4/P5 stay in the hall; camera at ANCHOR_CAM_Pn with
//      the field of view that maps the canonical frame exactly onto the overlay rectangle (controls.fitFov)
//   -> the overlay fades out over ~2 s.  The world is projection-painted from that very camera, so the hand-over is
//      nearly seamless.
// Inside P1-P3 the 「返回长厅」 button / Esc returns to ANCHOR_ART_Pn_VIEW (engine.returnToHub).

import * as THREE from 'three';
import { ease } from './anim.js';

const NUMERALS = { p1: '一', p2: '二', p3: '三', p4: '四', p5: '五', p6: '六', p7: '七' };
const FADE_IN = 0.7, FADE_OUT = 2.0;

export function installEnter(engine) {
  const { interact, controls, hud, anim } = engine;
  const paintings = engine.manifest.paintings || {};
  const loader = new THREE.TextureLoader();
  const textures = new Map();
  let entering = false;

  function paintingTexture(id) {
    const def = paintings[id];
    if (!def || !def.image) return Promise.resolve(null);
    if (!textures.has(id)) {
      textures.set(id, new Promise((resolve) => {
        loader.load(new URL(def.image, document.baseURI).href, (t) => {
          t.colorSpace = THREE.SRGBColorSpace;
          t.minFilter = THREE.LinearMipmapLinearFilter;
          resolve(t);
        }, undefined, () => {
          console.warn('[pw] painting image missing: ' + def.image);
          resolve(null);
        });
      }));
    }
    return textures.get(id);
  }

  // the matte around the picture moves a little ahead of the picture itself: on the way out the world appears around
  // the frame first, then the painting melts into it
  function fade(seconds, fromMix, toMix, fromMatte, toMatte) {
    const ov = engine.overlay;
    return anim.tween({
      duration: seconds, ease: ease.linear,
      update: (t) => {
        const k = ease.inOut(t), km = ease.inOut(Math.min(1, t / 0.6));
        ov.mix = fromMix + (toMix - fromMix) * k;
        ov.matte = fromMatte + (toMatte - fromMatte) * km;
        engine.invalidate();
      },
    });
  }

  async function enter(id) {
    const def = paintings[id];
    if (!def || entering) return false;
    entering = true;
    const P = id.toUpperCase();
    const camAnchor = `ANCHOR_CAM_${P}`;
    const target = def.world || engine.worlds.hub;
    const ov = engine.overlay;
    controls.lock();
    try {
      const here = engine.worlds.current;
      const artView = `ANCHOR_ART_${P}_VIEW`;
      const [tex] = await Promise.all([
        paintingTexture(id),
        here.id === engine.worlds.hub && here.anchors.has(artView) ? controls.flyTo(artView, 1.6) : null,
      ]);
      const aspect = def.aspect || (tex ? tex.image.width / tex.image.height : 1);
      if (tex) {
        ov.set(tex, engine.frameRect(aspect));
        ov.aspect = aspect;
        await fade(FADE_IN, 0, 1, 0, 1);
      }
      let ok = true;
      try {
        if (target !== engine.worlds.current.id) await engine.worlds.goto(target, { pose: camAnchor, veil: !tex });
        else if (!controls.place(camAnchor)) ok = false;
      } catch (err) {
        console.warn('[pw] enter ' + id + ': ' + (err && err.message ? err.message : err));
        ok = false;
      }
      if (ok && !engine.worlds.current.anchors.has(camAnchor)) console.warn(`[pw] enter ${id}: ${camAnchor} missing, the dissolve will not line up`);
      if (!ok) hud.toast(`《画${NUMERALS[id] || id}》的世界还在绘制中`, 3600);
      if (tex) {
        ov.set(tex, engine.frameRect(aspect));
        ov.aspect = aspect;
        engine.render();
        if (engine.params.hold === 'overlay' && ok) return true;
        await fade(FADE_OUT, 1, 0, 1, 0);
        ov.clear();
      }
      return ok;
    } finally {
      entering = false;
      controls.unlock();
    }
  }

  interact.register('enter_painting', {
    distance: 14,
    prompt: (node) => {
      const id = String(node.userData.painting || '').toLowerCase();
      return paintings[id] ? `走进《画${NUMERALS[id] || id}》` : null;
    },
    activate: (node) => enter(String(node.userData.painting || '').toLowerCase()),
    act: (arg) => enter(String(arg || '').toLowerCase()),
  });

  return { busy: () => entering };
}
