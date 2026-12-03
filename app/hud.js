// HUD: quiet Chinese serif captions over the picture.  Markup and styles live in index.html.
//
//   hud.setTitle('长厅')                     location title (top left)
//   hud.setHint(text) / hud.showHint(ms)     one-line hint (bottom centre), fades by itself
//   hud.setPrompt('打开冰箱') / setPrompt(null)   contextual hover prompt slot
//   hud.setButton('返回长厅', fn) / setButton(null)   the single button slot (top right)
//   await hud.veil(true, { label }) / hud.veil(false)   full-screen fade used when worlds change
//   hud.toast('…', ms)                       short notice
//   hud.loading.progress(0..1, label) / .done() / hud.fatal(title, lines, links)

export const DEFAULT_HINT = '拖动环顾 · WASD 或点击地面行走 · 点击物件互动';

const $ = (sel) => document.querySelector(sel);

export class Hud {
  constructor({ shot = false, reducedMotion = false } = {}) {
    this.shot = shot;
    this.reduced = reducedMotion;
    this.root = $('#pw-hud');
    this.elTitle = $('#pw-title');
    this.elButton = $('#pw-button');
    this.elPrompt = $('#pw-prompt');
    this.elHint = $('#pw-hint');
    this.elToast = $('#pw-toast');
    this.elStats = $('#pw-stats');
    this.elVeil = $('#pw-veil');
    this.elLoading = $('#pw-loading');
    this._buttonHandler = null;
    this._hintTimer = 0;
    this._toastTimer = 0;
    this._prompt = null;
    if (shot && this.root) this.root.style.display = 'none';
    if (this.elButton) {
      this.elButton.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._buttonHandler) this._buttonHandler();
        this.elButton.blur();
      });
    }
    this.setHint(DEFAULT_HINT);
    const self = this;
    this.loading = {
      progress(fraction, label) {
        const f = Math.max(0, Math.min(1, fraction || 0));
        const bar = self.elLoading?.querySelector('.pw-bar');
        const fill = bar?.querySelector('i');
        if (fill) fill.style.transform = `scaleX(${f.toFixed(4)})`;
        if (bar) bar.setAttribute('aria-valuenow', String(Math.round(f * 100)));
        const st = self.elLoading?.querySelector('.pw-status');
        if (st) st.textContent = `${label || '加载中'} · ${Math.round(f * 100)}%`;
      },
      done() {
        const el = self.elLoading;
        if (!el) return;
        if (self.shot || self.reduced) el.style.transition = 'none';
        el.classList.add('pw-off');
        el.setAttribute('aria-hidden', 'true');
        setTimeout(() => (el.style.display = 'none'), self.shot || self.reduced ? 0 : 800);
      },
    };
  }

  setTitle(text, sub = '') {
    const el = this.elTitle;
    if (!el) return;
    el.textContent = text || '';
    if (sub) {
      const s = document.createElement('small');
      s.textContent = sub;
      el.appendChild(s);
    }
    el.classList.toggle('pw-on', !!text);
  }

  setHint(text) {
    if (this.elHint) this.elHint.textContent = text || '';
  }

  /** show the hint line, then let it fade (ms = 0 keeps it) */
  showHint(ms = 9000) {
    if (!this.elHint) return;
    clearTimeout(this._hintTimer);
    this.elHint.classList.add('pw-on');
    if (ms > 0) this._hintTimer = setTimeout(() => this.elHint.classList.remove('pw-on'), ms);
  }

  hideHint() {
    clearTimeout(this._hintTimer);
    this.elHint?.classList.remove('pw-on');
  }

  /** contextual prompt, e.g. 「打开冰箱」; null hides it */
  setPrompt(text) {
    if (text === this._prompt) return;
    this._prompt = text;
    const el = this.elPrompt;
    if (!el) return;
    if (text) el.textContent = text;
    el.classList.toggle('pw-on', !!text);
  }

  setButton(label, handler) {
    const el = this.elButton;
    if (!el) return;
    this._buttonHandler = label ? handler : null;
    el.hidden = !label;
    if (label) el.textContent = label;
  }

  toast(text, ms = 3200) {
    const el = this.elToast;
    if (!el) return;
    clearTimeout(this._toastTimer);
    el.textContent = text;
    el.classList.add('pw-on');
    this._toastTimer = setTimeout(() => el.classList.remove('pw-on'), ms);
  }

  setStats(text) {
    if (!this.elStats) return;
    this.elStats.hidden = !text;
    this.elStats.textContent = text || '';
  }

  /** fade the whole picture out (true) or back in (false); resolves when the fade has finished */
  veil(on, { label = '' } = {}) {
    const el = this.elVeil;
    if (!el) return Promise.resolve();
    const lab = el.querySelector('.pw-veil-label');
    if (on && lab) lab.textContent = label;
    if (on) this.veilProgress(0);
    const instant = this.shot || this.reduced;
    el.style.transition = instant ? 'none' : '';
    el.classList.toggle('pw-on', !!on);
    this.setPrompt(null);
    if (instant) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, 440));
  }

  veilProgress(fraction) {
    const fill = this.elVeil?.querySelector('.pw-bar i');
    if (fill) fill.style.transform = `scaleX(${Math.max(0, Math.min(1, fraction || 0)).toFixed(4)})`;
  }

  /**
   * Readable full-page error (missing GLB, bad manifest, WebGL unavailable ...).
   * lines: strings or {code: 'path'} items; links: [{href, text}]
   */
  fatal(title, lines = [], links = []) {
    const el = this.elLoading;
    if (!el) return;
    el.style.display = '';
    el.style.transition = 'none';
    el.classList.remove('pw-off');
    el.removeAttribute('aria-hidden');
    const st = el.querySelector('.pw-status');
    if (st) st.textContent = '';
    const bar = el.querySelector('.pw-bar');
    if (bar) bar.style.visibility = 'hidden';
    const box = el.querySelector('.pw-error');
    if (!box) return;
    box.textContent = '';
    const b = document.createElement('b');
    b.textContent = title;
    box.appendChild(b);
    let list = null;
    for (const line of lines) {
      if (line && typeof line === 'object' && line.code) {
        if (!list) {
          list = document.createElement('ul');
          box.appendChild(list);
        }
        const li = document.createElement('li');
        const code = document.createElement('code');
        code.textContent = line.code;
        li.appendChild(code);
        if (line.note) li.appendChild(document.createTextNode(' ' + line.note));
        list.appendChild(li);
      } else {
        list = null;
        const d = document.createElement('div');
        d.textContent = String(line);
        box.appendChild(d);
      }
    }
    for (const link of links) {
      const d = document.createElement('div');
      const a = document.createElement('a');
      a.href = link.href;
      a.textContent = link.text;
      d.appendChild(a);
      box.appendChild(d);
    }
    box.hidden = false;
    if (this.root && !this.shot) this.root.classList.add('pw-hidden');
  }
}
