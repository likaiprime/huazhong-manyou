// Boot: manifest -> engine -> start world.  Every failure ends in a readable message on the loading screen.

import { params, reducedMotion } from './params.js';
import { Hud } from './hud.js';
import { Engine } from './engine.js';
import { installInteractions } from './interactions.js';
import { installLiving } from './living.js';
import { installSpotlights } from './spotlights.js';
import { installJoysticks } from './joystick.js';
import { installInnerLiving } from './inner_living.js';
import { installFigures } from './figures.js';

const hud = new Hud({ shot: params.shot, reducedMotion });

function manifestUrl(name) {
  // a bare file name lives in assets/; anything with a slash is relative to the page
  const rel = name.includes('/') ? name : 'assets/' + name;
  const url = new URL(rel, document.baseURI);
  if (url.origin !== location.origin) throw new Error('manifest 必须和页面同源');
  return url.href;
}

async function loadManifest() {
  const url = manifestUrl(params.manifest);
  let res;
  try {
    res = await fetch(url, { cache: 'no-cache' });
  } catch (err) {
    const e = new Error('目录文件读不到');
    e.lines = [{ code: params.manifest }, location.protocol === 'file:' ? '页面需要通过本地服务器打开：tools/serve.sh 8801，然后访问 http://127.0.0.1:8801/' : '请检查网络或服务器是否在运行。'];
    throw e;
  }
  if (!res.ok) {
    const e = new Error('目录文件不存在');
    e.lines = [{ code: `assets/${params.manifest}`, note: `（HTTP ${res.status}）` }];
    throw e;
  }
  let m;
  try {
    m = await res.json();
  } catch (err) {
    const e = new Error('目录文件不是有效的 JSON');
    e.lines = [{ code: `assets/${params.manifest}` }, String(err && err.message)];
    throw e;
  }
  if (!m || typeof m.worlds !== 'object' || !Object.keys(m.worlds).length) {
    const e = new Error('目录文件里没有任何世界');
    e.lines = [{ code: `assets/${params.manifest}` }];
    throw e;
  }
  if (!m.start || !m.worlds[m.start.world]) m.start = { world: Object.keys(m.worlds)[0], spawn: null };
  return m;
}

function devLink() {
  const u = new URL(location.href);
  u.searchParams.set('manifest', 'manifest.dev.json');
  return { href: u.href, text: '改用占位的开发场景（?manifest=manifest.dev.json）' };
}

function report(err) {
  console.error('[pw] boot failed:', err && err.message ? err.message : err);
  if (err && err.name === 'WorldLoadError') {
    const lines = ['下面这些文件还没有放到 web/ 里，或者读不出来：'];
    for (const f of err.failures) lines.push({ code: f.url, note: f.status ? `（HTTP ${f.status}）` : `（${f.message}）` });
    lines.push('模型导出后刷新本页即可。');
    hud.fatal(err.message, lines, params.manifest === 'manifest.json' ? [devLink()] : []);
  } else if (err && err.lines) {
    hud.fatal(err.message, err.lines, params.manifest === 'manifest.json' ? [] : [{ href: location.pathname, text: '回到默认目录（manifest.json）' }]);
  } else if (err && /webgl/i.test(String(err.message))) {
    hud.fatal('这台设备没有开启 WebGL 2', ['画中漫游需要 WebGL 2 才能绘制。请换用较新的 Chrome / Edge / Safari / Firefox，或打开浏览器的硬件加速。']);
  } else {
    hud.fatal('启动时出错', [String((err && err.message) || err)]);
  }
}

// tools/shot.sh drives the page on Chrome's virtual clock (--virtual-time-budget).  Once the document has loaded,
// timers fire instantly and the clock leaps to the next timer - or straight to the end of the budget - whenever the
// page is idle, even while textures are still decoding on other threads; the screenshot would then show the loading
// screen.  In ?shot=1 mode a 1 ms interval that burns a few milliseconds of real CPU per tick therefore ties
// virtual time to real time until READY.  (Clocks are frozen inside a task on the virtual clock, so the burn is a
// fixed amount of work, never a wait for a deadline.)
function burn(n) {
  let x = 0.5;
  for (let i = 0; i < n; i++) x = Math.sin(x + i * 1e-3) + 0.1;
  return x;
}

function startShotPacer() {
  if (!params.shot) return () => {};
  const id = setInterval(() => burn(180000), 1);
  return () => clearInterval(id);
}

async function boot() {
  const stopPacer = startShotPacer();
  try {
    await bootInner();
  } finally {
    stopPacer();
  }
}

async function bootInner() {
  hud.loading.progress(0.02, '正在翻开画册');
  const manifest = await loadManifest();
  const canvas = document.getElementById('pw-canvas');
  const engine = new Engine({ canvas, hud, manifest, params, reducedMotion });
  window.__pw = engine.api;
  installInteractions(engine);
  installLiving(engine);
  installSpotlights(engine);
  installJoysticks(engine);
  installInnerLiving(engine);
  installFigures(engine);
  if (new URLSearchParams(location.search).has('record')) import('./recorder.js').then((m) => m.run(engine));
  await engine.start();
  hud.loading.done();
  hud.showHint(10000);
  const s = engine.api.state();
  console.log(`READY world=${s.world} pos=${s.pos.join(',')} heading=${s.heading_deg} fx=${s.fx ? 1 : 0} buffer=${s.buffer.join('x')} meshes=${s.counts.meshes} tris=${s.counts.triangles} colliders=${s.counts.colliders}`);
}

boot().catch(report);
