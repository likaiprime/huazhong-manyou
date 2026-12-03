// Interaction 2: the tarot table of P5.
//
// Table_Top / Table_Legs carry action="tarot" (older exports: "tarot_table").  The deck is built here, in three.js:
// 22 thin rounded-corner cards (0.07 x 0.117 m) with the painted back (tarot/back.jpg) on one side and the card
// (tarot/NN.jpg) on the other, stacked at ANCHOR_TAROT_SPREAD.
//
//   click the table / deck   glide to ANCHOR_TAROT_VIEW, the cards fan out face down on the free east part of the table
//   hover a card             it lifts a little            click it   it rises, flips, floats to ANCHOR_TAROT_REVEAL
//   caption                  numeral, Chinese and English name, reading_zh; 「再抽一张」 puts it back
//   Esc / walking away       the cards are gathered into a stack again

import * as THREE from 'three';
import { ease, damp } from './anim.js';

const W = 0.07, H = 0.117, T = 0.0008, R = 0.008;
// The orange hand sculpture fills the table up to x 0.81 m: only a 16 cm strip of flat top is free at its east end,
// so the fan opens across the table's depth (32 cm), its pivot tucked against the hand, the cards pointing east.
const FAN_R = 0.115;             // radius of the card centres around the pivot (m)
const FAN_PX = -0.13;            // pivot, spread-frame x (m): 0.80 in the world, at the hand's east edge
const FAN_DEG = 48;              // half opening of the fan
const LIFT = 0.022;              // hover lift (m)
const REVEAL_SCALE = 2.05;
const GATHER_DIST = 2.2;         // walking farther than this from the spread gathers the cards
const EDGE_COLOR = '#efe3c8';
const UP = new THREE.Vector3(0, 1, 0);

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** card geometries (shared by all cards): face (+Z, front), back (-Z) and the thin edge band */
function cardGeometries() {
  const shape = roundedRect(W, H, R);
  const face = new THREE.ShapeGeometry(shape, 6);
  const uv = face.attributes.uv, pos = face.attributes.position;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + W / 2) / W, (pos.getY(i) + H / 2) / H);
  face.translate(0, 0, T / 2);
  const back = face.clone();
  back.rotateY(Math.PI);                       // faces -Z; the mirrored u reads correctly from behind
  const pts = shape.getSpacedPoints(96);
  const verts = [], idx = [];
  for (let i = 0; i < pts.length; i++) {
    verts.push(pts[i].x, pts[i].y, T / 2, pts[i].x, pts[i].y, -T / 2);
    if (i < pts.length - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const edge = new THREE.BufferGeometry();
  edge.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  edge.setIndex(idx);
  return { face, back, edge };
}

export function installTarot(engine) {
  const { interact, controls, anim, hud } = engine;
  const loader = new THREE.TextureLoader();
  const texCache = new Map();
  let data = null, dataPromise = null, geos = null, backMat = null, edgeMat = null;
  let T0 = null;                  // per-world tarot state (the hub only)
  const ui = captionUi();

  function tex(file) {
    if (texCache.has(file)) return texCache.get(file);
    const p = new Promise((resolve) => {
      loader.load(new URL(file, document.baseURI).href, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = engine.maxAnisotropy;
        resolve(t);
      }, undefined, () => {
        console.warn('[pw] tarot texture missing: ' + file);
        resolve(null);
      });
    });
    texCache.set(file, p);
    return p;
  }

  function loadData() {
    if (dataPromise) return dataPromise;
    const url = engine.manifest.tarot || 'assets/tarot/tarot.json';
    const base = new URL(url, document.baseURI);
    dataPromise = fetch(base.href, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
      if (!d || !Array.isArray(d.cards) || !d.cards.length) {
        console.warn('[pw] tarot.json missing or empty: ' + base.href);
        return null;
      }
      data = { cards: d.cards, back: new URL(d.back || 'back.jpg', base).href, dir: base.href };
      return data;
    });
    return dataPromise;
  }

  // ------------------------------------------------------------------------------------------- the deck
  function build(world) {
    if (!world.__tarotP) world.__tarotP = buildDeck(world);
    return world.__tarotP;
  }

  async function buildDeck(world) {
    world.__tarot = null;
    const spread = world.anchors.get('ANCHOR_TAROT_SPREAD');
    if (!spread) return null;
    const d = await loadData();
    if (!d) return null;
    if (!geos) {
      geos = cardGeometries();
      backMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
      edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(EDGE_COLOR), fog: false });
      tex(d.back).then((t) => {
        backMat.map = t;
        backMat.needsUpdate = true;
        engine.invalidate(2);
      });
    }
    spread.updateWorldMatrix(true, false);
    const frame = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
    spread.matrixWorld.decompose(frame.p, frame.q, frame.s);
    // keep the deck flat on the table whatever the anchor's tilt: only its heading counts
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(frame.q);
    const yaw = Math.atan2(-fwd.x, -fwd.z);
    frame.q.setFromAxisAngle(UP, yaw);

    const deck = new THREE.Group();
    deck.name = 'Tarot_Deck';
    deck.userData = { kind: 'interact', action: 'tarot', no_shadow: 1 };
    const n = d.cards.length;
    const cards = [];
    for (let i = 0; i < n; i++) {
      const g = new THREE.Group();
      g.name = 'Tarot_Card_' + i;
      const faceMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(EDGE_COLOR), fog: false });
      const face = new THREE.Mesh(geos.face, faceMat);
      const back = new THREE.Mesh(geos.back, backMat);
      const edge = new THREE.Mesh(geos.edge, edgeMat);
      for (const m of [face, back, edge]) {
        m.userData.card = i;
        m.userData.__lineId = 900000 + i;     // one silhouette per card in the contour pass
        g.add(m);
      }
      edge.userData.no_outline = 1;
      const c = { i, g, faceMat, id: null, base: { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: 1 }, lift: 0, liftGoal: 0, tween: null };
      cards.push(c);
      deck.add(g);
    }
    world.root.add(deck);
    const st = { world, deck, cards, frame, state: 'stack', hover: null, drawn: null, busy: false, used: new Set() };
    for (const c of cards) {
      slot(st, c, 'stack');
      apply(c);
    }
    world.__tarot = st;
    engine.invalidate(3);
    return st;
  }

  /** local (spread frame) -> world */
  function toWorld(st, x, y, z, yawLocal, faceUp) {
    const p = new THREE.Vector3(x, y, z).applyQuaternion(st.frame.q).add(st.frame.p);
    // flat card: face down = local -Z of the card points up, card top (+Y) points along (sin a, 0, -cos a) of the frame
    const q = st.frame.q.clone()
      .multiply(new THREE.Quaternion().setFromAxisAngle(UP, yawLocal))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), faceUp ? -Math.PI / 2 : -Math.PI / 2))
      .multiply(new THREE.Quaternion().setFromAxisAngle(UP, faceUp ? 0 : Math.PI));
    return { p, q };
  }

  function slotPose(st, c, layout) {
    const n = st.cards.length, i = c.i;
    if (layout === 'stack') {
      const jitter = Math.sin(i * 12.9898) * 0.035;
      return toWorld(st, Math.sin(i * 4.1) * 0.0015, 0.0012 + i * (T + 0.00025), Math.cos(i * 3.3) * 0.0015, jitter, false);
    }
    const a = THREE.MathUtils.degToRad(-FAN_DEG + (2 * FAN_DEG * i) / Math.max(1, n - 1));
    const x = FAN_PX + Math.cos(a) * FAN_R, z = Math.sin(a) * FAN_R;
    return toWorld(st, x, 0.001 + i * (T + 0.0002), z, -a - Math.PI / 2, false);
  }

  function slot(st, c, layout) {
    const s = slotPose(st, c, layout);
    c.base.p.copy(s.p);
    c.base.q.copy(s.q);
    c.base.s = 1;
  }

  function apply(c) {
    c.g.position.copy(c.base.p);
    c.g.position.y += c.lift;
    c.g.quaternion.copy(c.base.q);
    c.g.scale.setScalar(c.base.s);
  }

  /** move a card from its current base pose to `to` along a small arc */
  function moveCard(c, to, { duration = 0.5, delay = 0, arc = 0.03, scale = 1, easeFn = ease.inOutCubic } = {}) {
    if (c.tween) c.tween.cancel();
    const fp = c.base.p.clone(), fq = c.base.q.clone(), fs = c.base.s;
    c.tween = anim.tween({
      duration, delay, ease: easeFn,
      update: (k) => {
        c.base.p.lerpVectors(fp, to.p, k);
        c.base.p.y += Math.sin(Math.PI * k) * arc;
        c.base.q.slerpQuaternions(fq, to.q, k);
        c.base.s = fs + (scale - fs) * k;
        apply(c);
        engine.invalidate();
      },
    });
    return c.tween;
  }

  async function layout(st, name, { stagger = 0.03, duration = 0.55 } = {}) {
    const order = name === 'fan' ? st.cards : [...st.cards].reverse();
    const ps = order.map((c, j) => {
      c.liftGoal = 0;
      return moveCard(c, slotPose(st, c, name), { duration, delay: j * stagger, arc: name === 'fan' ? 0.02 : 0.015 });
    });
    st.state = name === 'fan' ? 'fanning' : 'gathering';
    await Promise.all(ps);
    st.state = name === 'fan' ? 'fan' : 'stack';
  }

  // ------------------------------------------------------------------------------------------- caption
  function captionUi() {
    const el = document.getElementById('pw-card');
    const again = document.getElementById('pw-card-again');
    if (again) {
      again.addEventListener('click', (e) => {
        e.stopPropagation();
        again.blur();
        drawAgain();
      });
    }
    return {
      show(card) {
        if (!el) return;
        el.querySelector('.pw-card-num').textContent = card.numeral || '';
        el.querySelector('.pw-card-zh').textContent = card.name_zh || '';
        el.querySelector('.pw-card-en').textContent = card.name_en || '';
        el.querySelector('.pw-card-reading').textContent = card.reading_zh || '';
        el.hidden = false;
        if (engine.params.shot) el.classList.add('pw-on');
        else requestAnimationFrame(() => el.classList.add('pw-on'));
      },
      hide() {
        if (!el) return;
        el.classList.remove('pw-on');
        el.hidden = true;
      },
    };
  }

  // ------------------------------------------------------------------------------------------- actions
  function current() {
    const w = engine.worlds.current;
    return w && w.__tarot ? w.__tarot : null;
  }

  async function open() {
    const world = engine.worlds.current;
    const st = world && (await build(world));
    if (!st) return false;
    if (st.state === 'fan' || st.state === 'drawn') return true;
    if (st.busy) return false;
    st.busy = true;
    controls.lock();
    try {
      // the faces are needed the moment a card turns over: start fetching them now
      for (const c of data.cards) tex(new URL(c.image, data.dir).href);
      if (world.anchors.has('ANCHOR_TAROT_VIEW')) await controls.flyTo('ANCHOR_TAROT_VIEW', 1.4);
      await layout(st, 'fan', { stagger: 0.035, duration: 0.6 });
    } finally {
      st.busy = false;
      controls.unlock();
    }
    hud.toast('选一张牌', 2200);
    return true;
  }

  function pickId(st) {
    const forced = engine.params.draw;
    if (Number.isInteger(forced) && data.cards.some((c) => c.id === forced) && !st.used.has(forced)) return forced;
    let free = data.cards.filter((c) => !st.used.has(c.id));
    if (!free.length) {
      st.used.clear();
      free = data.cards;
    }
    return free[Math.floor(Math.random() * free.length)].id;
  }

  async function draw(c) {
    const st = current();
    if (!st || st.busy || st.state !== 'fan') return false;
    st.busy = true;
    controls.lock();
    try {
      const id = pickId(st);
      st.used.add(id);
      const card = data.cards.find((k) => k.id === id);
      c.id = id;
      const t = await tex(new URL(card.image, data.dir).href);
      c.faceMat.map = t;
      c.faceMat.color.set(0xffffff);
      c.faceMat.needsUpdate = true;
      st.hover = null;
      for (const k of st.cards) k.liftGoal = 0;
      c.lift = 0;
      st.drawn = c;
      st.state = 'drawing';
      const slotQ = c.base.q.clone();
      // 1. rise
      const up = { p: c.base.p.clone().add(new THREE.Vector3(0, 0.11, 0)), q: slotQ };
      await moveCard(c, up, { duration: 0.35, arc: 0, easeFn: ease.outCubic });
      // 2. flip about the card's long axis while rising a little more
      const flipped = slotQ.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI));
      const p0 = c.base.p.clone();
      if (c.tween) c.tween.cancel();
      c.tween = anim.tween({
        duration: 0.5, ease: ease.inOutCubic,
        update: (k) => {
          c.base.p.copy(p0).y += 0.05 * k;
          c.base.q.copy(slotQ).multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI * k));
          apply(c);
          engine.invalidate();
        },
      });
      await c.tween;
      c.base.q.copy(flipped);
      // 3. float to the reader
      const reveal = st.world.pose('ANCHOR_TAROT_REVEAL');
      if (reveal) {
        const q = reveal.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI));
        await moveCard(c, { p: reveal.position.clone(), q }, { duration: 0.85, arc: 0.04, scale: REVEAL_SCALE });
      }
      st.state = 'drawn';
      ui.show(card);
      return true;
    } finally {
      st.busy = false;
      controls.unlock();
    }
  }

  /** the drawn card goes back into its place in the fan, face down */
  async function putBack(st, fast = false) {
    const c = st.drawn;
    if (!c) return;
    ui.hide();
    st.drawn = null;
    const home = slotPose(st, c, st.state === 'gathering' ? 'stack' : 'fan');
    const above = { p: home.p.clone().add(new THREE.Vector3(0, 0.14, 0)), q: home.q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI)) };
    await moveCard(c, above, { duration: fast ? 0.35 : 0.6, arc: 0.02, scale: 1 });
    const q0 = above.q.clone(), p0 = above.p.clone();
    if (c.tween) c.tween.cancel();
    c.tween = anim.tween({
      duration: fast ? 0.3 : 0.45, ease: ease.inOutCubic,
      update: (k) => {
        c.base.p.lerpVectors(p0, home.p, k);
        c.base.q.copy(q0).multiply(new THREE.Quaternion().setFromAxisAngle(UP, -Math.PI * k));
        apply(c);
        engine.invalidate();
      },
    });
    await c.tween;
    c.base.q.copy(home.q);
    apply(c);
  }

  async function drawAgain() {
    const st = current();
    if (!st || st.busy || st.state !== 'drawn') return false;
    st.busy = true;
    controls.lock();
    try {
      st.state = 'fan';
      await putBack(st);
    } finally {
      st.busy = false;
      controls.unlock();
    }
    hud.toast('再选一张', 1800);
    return true;
  }

  async function gather() {
    const st = current();
    if (!st || st.busy || st.state === 'stack' || st.state === 'gathering') return false;
    st.busy = true;
    try {
      if (st.drawn) {
        st.state = 'fan';
        await putBack(st, true);
      }
      await layout(st, 'stack', { stagger: 0.012, duration: 0.45 });
    } finally {
      st.busy = false;
    }
    return true;
  }

  async function act(arg) {
    const ok = await open();
    if (!ok) return false;
    if (arg === 'draw') {
      const st = current();
      return draw(st.cards[Math.floor(st.cards.length / 2)]);
    }
    if (arg === 'gather') return gather();
    return true;
  }

  // ------------------------------------------------------------------------------------------- picking / frame
  const handler = {
    distance: 6,
    prompt: (node, world, hit) => {
      const st = world.__tarot;
      if (!world.__tarotP) build(world);
      if (st && st.busy) return null;
      if (!st || st.state === 'stack') return '抽一张牌';
      if (st.state === 'fan' && hit && hit.object && hit.object.userData.card !== undefined) {
        st.hover = st.cards[hit.object.userData.card];
        for (const c of st.cards) c.liftGoal = c === st.hover ? LIFT : 0;
        engine.invalidate();
        return '翻开这一张';
      }
      return null;
    },
    activate: (node, hit, world) => {
      const st = world.__tarot;
      if (!st || st.state === 'stack') return open();
      if (st.state === 'fan' && hit && hit.object && hit.object.userData.card !== undefined) return draw(st.cards[hit.object.userData.card]);
      return null;
    },
    act: (arg) => act(arg),
  };
  interact.register('tarot', handler);
  interact.register('tarot_table', handler);

  engine.onHover((h) => {
    const st = current();
    if (!st || (h && h.action === 'tarot' && st.hover)) return;
    if (st.hover) {
      st.hover = null;
      for (const c of st.cards) c.liftGoal = 0;
      engine.invalidate();
    }
  });

  engine.onUpdate((dt) => {
    const st = current();
    if (!st) return false;
    let moving = false;
    if (st.hover && (st.state !== 'fan' || !interact.hover)) {
      st.hover = null;
      for (const c of st.cards) c.liftGoal = 0;
    }
    for (const c of st.cards) {
      if (Math.abs(c.liftGoal - c.lift) < 1e-4) {
        if (c.lift !== c.liftGoal) {
          c.lift = c.liftGoal;
          apply(c);
          moving = true;
        }
        continue;
      }
      c.lift += (c.liftGoal - c.lift) * damp(dt, 0.07);
      apply(c);
      moving = true;
    }
    // walking away from the table gathers the cards
    if ((st.state === 'fan' || st.state === 'drawn') && !st.busy && !controls.locked) {
      const cam = engine.camera.position;
      if (Math.hypot(cam.x - st.frame.p.x, cam.z - st.frame.p.z) > GATHER_DIST) gather();
    }
    return moving;
  });

  engine.onWorld((world, prev) => {
    ui.hide();
    if (prev && prev.__tarot) {
      // leaving the hall: the cards are stacked again when we come back
      const st = prev.__tarot;
      st.drawn = null;
      st.hover = null;
      st.busy = false;
      for (const c of st.cards) {
        if (c.tween) c.tween.cancel();
        c.lift = c.liftGoal = 0;
        slot(st, c, 'stack');
        apply(c);
      }
      st.state = 'stack';
    }
    if (world.anchors.has('ANCHOR_TAROT_SPREAD')) build(world);
  });

  return {
    active: () => {
      const st = current();
      return !!st && st.state !== 'stack';
    },
    gather,
    drawAgain,
  };
}
