// URL parameters (docs/TECH.md section 5) parsed once.
//
//   ?manifest=manifest.dev.json   manifest file inside assets/ (default manifest.json)
//   ?world=p2                     start in another world
//   ?pose=ANCHOR_CAM_P5           jump to an ANCHOR_* / SPAWN_* after loading
//   ?act=fridge|tarot|tarot_draw|enter:p3   run an interaction after the pose (dispatched to interact.js)
//   ?at=x,y,heading[,pitch]       stand at Blender floor position (x, y), compass heading (0 = north, 90 = east)
//   ?fx=0                         post-processing off (contour lines and grain): plain unlit render
//   ?shot=1                       screenshot mode: HUD hidden, animations instant, fixed quality, logs READY
//   ?hold=overlay                 enter:pN keeps the painting overlay up after the world switch (dissolve check)
//   ?draw=7                       tarot_draw draws this card id instead of a random one
//   ?q=low|medium|high            pin the quality tier (default: automatic)
//   ?dpr=1.5                      cap the device pixel ratio
//   ?fxview=lines                 show the contour-line buffer
//   ?fxp=lineWidth:1.5,lineStrength:0.6,grain:0   override post parameters (see painterly.js DEFAULTS)
//   ?debug=col,stats              collider footprints / stats line

const q = new URLSearchParams(location.search);

function num(key, fallback) {
  const v = parseFloat(q.get(key));
  return Number.isFinite(v) ? v : fallback;
}

function pairs(text) {
  const out = {};
  for (const part of (text || '').split(',')) {
    const i = part.indexOf(':');
    if (i <= 0) continue;
    const v = parseFloat(part.slice(i + 1));
    if (Number.isFinite(v)) out[part.slice(0, i).trim()] = v;
  }
  return out;
}

export const params = {
  manifest: q.get('manifest') || 'manifest.json',
  world: q.get('world') || null,
  pose: q.get('pose') || null,
  act: q.get('act') || null,
  fx: q.get('fx') !== '0',
  shot: q.get('shot') === '1',
  at: q.get('at') || null,
  hold: q.get('hold') || '',
  draw: q.get('draw') !== null && q.get('draw') !== '' ? parseInt(q.get('draw'), 10) : null,
  quality: ['low', 'medium', 'high'].includes(q.get('q')) ? q.get('q') : null,
  dpr: num('dpr', 0),
  fxview: q.get('fxview') || '',
  fxp: pairs(q.get('fxp')),
  debug: new Set((q.get('debug') || '').split(',').filter(Boolean)),
};

export const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
