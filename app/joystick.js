// Two game-style virtual joysticks for touch screens: the left one walks (push up = forward, sideways = step
// aside), the right one turns the view (sideways = turn, up / down = look up / down). Analog: a small push is a
// slow move. They sit in the bottom corners, clear of the phone's safe areas, and only take touches that start on
// them, so tapping objects and the floor elsewhere still works. Shown on touch screens; ?joy=1 forces them on,
// ?joy=0 off.
const R = 46;          // knob travel in CSS px
const DEAD = 0.12;     // dead zone (fraction of the travel)

const CSS = `
.pw-joy { position: fixed; bottom: calc(22px + env(safe-area-inset-bottom, 0px)); width: 132px; height: 132px;
  border-radius: 50%; touch-action: none; user-select: none; -webkit-user-select: none; z-index: 30;
  background: radial-gradient(circle at 50% 50%, rgba(244,236,220,0.10) 0 54%, rgba(244,236,220,0.04) 55% 100%);
  border: 1.5px solid rgba(244,236,220,0.38); box-shadow: 0 2px 14px rgba(23,18,14,0.35);
  transition: opacity 260ms ease; }
.pw-joy.pw-left { left: calc(22px + env(safe-area-inset-left, 0px)); }
.pw-joy.pw-right { right: calc(22px + env(safe-area-inset-right, 0px)); }
.pw-joy .pw-knob { position: absolute; left: 50%; top: 50%; width: 56px; height: 56px; margin: -28px 0 0 -28px;
  border-radius: 50%; background: rgba(244,236,220,0.62); border: 1.5px solid rgba(200,100,40,0.75);
  box-shadow: 0 2px 10px rgba(23,18,14,0.45); will-change: transform; }
.pw-joy.pw-active .pw-knob { background: rgba(238,138,78,0.85); }
.pw-joy .pw-joy-label { position: absolute; left: 0; right: 0; bottom: -20px; text-align: center; font-size: 12px;
  letter-spacing: 0.18em; color: rgba(244,236,220,0.78); text-shadow: 0 1px 3px rgba(0,0,0,0.6);
  font-family: var(--pw-serif, serif); pointer-events: none; }
.pw-joy.pw-hidden { opacity: 0; pointer-events: none; }
@media (max-height: 430px) { .pw-joy { width: 112px; height: 112px; bottom: calc(12px + env(safe-area-inset-bottom, 0px)); } }
@media (prefers-reduced-motion: reduce) { .pw-joy { transition: none; } }`;

function makeStick(side, label, onChange) {
  const el = document.createElement('div');
  el.className = 'pw-joy pw-' + side;
  el.setAttribute('role', 'application');
  el.setAttribute('aria-label', label + '摇杆');
  el.innerHTML = '<div class="pw-knob"></div><div class="pw-joy-label"></div>';
  el.querySelector('.pw-joy-label').textContent = label;
  const knob = el.querySelector('.pw-knob');
  let id = null, cx = 0, cy = 0;
  const set = (x, y) => {
    knob.style.transform = `translate(${x * R}px, ${y * R}px)`;
    const m = Math.hypot(x, y);
    const k = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD) / (m || 1);
    onChange(x * k, y * k);
  };
  const move = (e) => {
    let x = (e.clientX - cx) / R, y = (e.clientY - cy) / R;
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    set(x, y);
  };
  el.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    e.preventDefault(); e.stopPropagation();
    id = e.pointerId;
    const r = el.getBoundingClientRect();
    cx = r.left + r.width / 2; cy = r.top + r.height / 2;
    try { el.setPointerCapture(id); } catch (err) { /* synthetic events */ }
    el.classList.add('pw-active');
    move(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === id) { e.preventDefault(); move(e); } });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    el.classList.remove('pw-active');
    set(0, 0);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  return { el, reset: () => { id = null; el.classList.remove('pw-active'); set(0, 0); } };
}

export function installJoysticks(engine) {
  const q = new URLSearchParams(location.search);
  const forced = q.get('joy');
  const touch = (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) || (navigator.maxTouchPoints || 0) > 0;
  if (forced === '0' || (!touch && forced !== '1')) return null;
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const c = engine.controls;
  const walk = makeStick('left', '行走', (x, y) => { c.stick.x = x; c.stick.y = y; if (x || y) engine.invalidate(2); });
  const look = makeStick('right', '视角', (x, y) => { c.look.x = x; c.look.y = y; if (x || y) engine.invalidate(2); });
  document.body.append(walk.el, look.el);
  // keep the joysticks out of the way while the camera glides or a painting dissolves
  engine.onUpdate(() => {
    const hide = c.locked;
    for (const s of [walk, look]) {
      if (hide && !s.el.classList.contains('pw-hidden')) { s.el.classList.add('pw-hidden'); s.reset(); }
      else if (!hide && s.el.classList.contains('pw-hidden')) s.el.classList.remove('pw-hidden');
    }
    return (c.stick.x || c.stick.y || c.look.x || c.look.y) ? true : false;
  });
  if (engine.hud && engine.hud.setHint) {
    engine.hud.setHint('左摇杆行走 · 右摇杆转向 · 点击物件互动');
    if (engine.hud.showHint) engine.hud.showHint(9000);
  }
  return { walk, look };
}
