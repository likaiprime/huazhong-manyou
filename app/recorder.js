// Film recorder (?record=<shot list name>): drives the camera along smooth spline paths, steps the engine one frame
// at a time (exact 30 fps whatever the render speed) and posts every frame as JPEG to tools/record_server.py.
// Shot lists live in film_shots.js. Coordinates are Blender world coordinates (x east, y north, z up), metres.
import * as THREE from 'three';
import { SHOTS } from './film_shots.js';

const FPS = 30;
const easeInOut = (t) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)));
const toThree = (p) => new THREE.Vector3(p[0], p[2], -p[1]);

function catmull(pts, u) {               // uniform Catmull-Rom through pts (Vector3[]), u in 0..1
  const n = pts.length - 1;
  if (n === 0) return pts[0].clone();
  const f = Math.min(n - 1e-6, u * n), i = Math.floor(f), t = f - i;
  const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n, i + 2)];
  const t2 = t * t, t3 = t2 * t;
  return new THREE.Vector3().addScaledVector(p1, 2)
    .addScaledVector(new THREE.Vector3().subVectors(p2, p0), t)
    .addScaledVector(new THREE.Vector3().copy(p0).multiplyScalar(2).addScaledVector(p1, -5).addScaledVector(p2, 4).sub(p3), t2)
    .addScaledVector(new THREE.Vector3().copy(p0).multiplyScalar(-1).addScaledVector(p1, 3).addScaledVector(p2, -3).add(p3), t3)
    .multiplyScalar(0.5);
}

export async function run(engine) {
  const q = new URLSearchParams(location.search);
  const list = SHOTS[q.get('record')] || SHOTS.film;
  const only = q.get('shots') ? q.get('shots').split(',') : null;
  const post = (path, body) => fetch(path, { method: 'POST', body }).catch(() => null);
  while (!engine.ready) await new Promise((r) => setTimeout(r, 100));
  const st = document.createElement('style');            // nothing but the 3D picture in the frames
  st.textContent = 'body > *:not(canvas):not(#pw-canvas) { visibility: hidden !important; } .pw-joy { display: none !important; }';
  document.head.appendChild(st);
  engine.stopLoop();
  const W = Number(q.get('w') || 1920), H = Number(q.get('h') || 1080);   // exact film frame, whatever the window
  engine.canvas.style.cssText += `;position:fixed;left:0;top:0;width:${W}px;height:${H}px;`;
  engine.quality.maxPixels = Math.max(engine.quality.maxPixels || 0, W * H);
  engine.resize(true);
  const preview = q.has('preview');                        // only first / middle / last frame of each shot
  const cam = engine.camera, ctl = engine.controls, canvas = engine.renderer.domElement;
  const dummyFly = { cancel() {} };
  let frame = Number(q.get('start') || 0);
  const dt = 1 / FPS;
  const capture = async () => {
    const url = canvas.toDataURL('image/jpeg', 0.94);
    const blob = await (await fetch(url)).blob();
    await post('/frame/' + String(frame).padStart(5, '0'), blob);
    frame++;
  };
  const log = (m) => post('/log', m);
  for (const shot of list) {
    if (only && !only.includes(shot.id)) continue;
    await log(`shot ${shot.id} from frame ${frame}`);
    if (!engine.worlds.current || engine.worlds.current.id !== shot.world) await engine.worlds.goto(shot.world, { veil: false });
    for (let i = 0; i < 8; i++) engine.step(dt);           // let textures upload
    if (shot.figs && window.__pw.figures) await window.__pw.figures.ready();
    const n = Math.round(shot.seconds * FPS);
    if (shot.type === 'path') {
      const P = shot.keys.map((k) => toThree(k.p)), L = shot.keys.map((k) => toThree(k.l));
      const F = shot.keys.map((k) => k.fov || 55);
      const realFly = ctl.flyTo;                                // the path owns the camera: interactions fired
      ctl.flyTo = async () => true;                             // mid-shot skip their own camera glide
      for (let i = 0; i < n; i++) {
        if (preview && i !== 0 && i !== (n >> 1) && i !== n - 1) continue;
        const u = shot.linear ? i / (n - 1) : easeInOut(i / (n - 1));
        const p = catmull(P, u), l = catmull(L, u);
        const fi = u * (F.length - 1), f0 = Math.floor(fi), f1 = Math.min(F.length - 1, f0 + 1);
        ctl.fly = dummyFly;
        cam.position.copy(p); cam.up.set(0, 1, 0); cam.lookAt(l);
        cam.fov = F[f0] + (F[f1] - F[f0]) * (fi - f0); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
        if (shot.at && i === Math.round(shot.at.t * FPS)) engine.interact.act(shot.at.act);
        for (const fg of shot.figs || []) {                       // a painted figure gets up for a stroll
          if (i === Math.round(fg.t * FPS) && window.__pw.figures) window.__pw.figures.play(fg.name, fg.path !== undefined ? { path: fg.path } : {});
        }
        engine.invalidate(2); engine.step(dt);
        await capture();
      }
      ctl.fly = null; ctl.flyTo = realFly;
    } else if (shot.type === 'act') {                       // the interaction drives the camera itself
      ctl.fly = null;
      if (shot.pose) ctl.place(shot.pose);
      if (shot.poseAt) ctl.place(ctl.poseAt(shot.poseAt));
      for (let i = 0; i < (shot.lead || 0) * FPS; i++) { engine.step(dt); }
      const pr = engine.interact.act(shot.act);
      for (let i = 0; i < n; i++) { engine.invalidate(2); engine.step(dt); if (!preview || i === (n >> 1) || i === n - 1) await capture(); }
      await Promise.race([pr, new Promise((r) => setTimeout(r, 50))]);
      if (shot.after) { const a = engine.interact.act(shot.after); for (let i = 0; i < 120; i++) engine.step(dt); await Promise.race([a, new Promise((r) => setTimeout(r, 50))]); }
    }
  }
  await log(`done ${frame} frames`);
  await post('/done', String(frame));
}
