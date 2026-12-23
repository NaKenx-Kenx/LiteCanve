import {
  state, uid, clone, clamp01, rgba, rgbaToCss, rgbaToHex, hexToRgba,
  rgbToHsv, hsvToRgb, sameRgb, makeGradient, persistLocalStorageLite,
  emitInvalidate, markDirty, notify
} from './state.js';

export function getGradientDef(gradRefId, inlineGrad) {
  if (gradRefId && state.shared.gradients.has(gradRefId)) {
    return state.shared.gradients.get(gradRefId);
  }
  return inlineGrad || null;
}

export function buildGradient(ctx, def, bounds) {
  if (!def || def.type === 'none' || !def.stops?.length) return null;
  const { x = 0, y = 0, w = 100, h = 100 } = bounds;
  const cx = x + (def.cx ?? 0.5) * w;
  const cy = y + (def.cy ?? 0.5) * h;
  let g;
  if (def.type === 'radial') {
    const r = Math.max(1, Math.hypot(w, h) * 0.5);
    g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  } else if (def.type === 'conic' && typeof ctx.createConicGradient === 'function') {
    g = ctx.createConicGradient(((def.angleDeg ?? 0) * Math.PI) / 180, cx, cy);
  } else {
    const rad = (((def.angleDeg ?? 0) - 90) * Math.PI) / 180;
    const dx = Math.cos(rad) * w * 0.5;
    const dy = Math.sin(rad) * h * 0.5;
    g = ctx.createLinearGradient(x + w * 0.5 - dx, y + h * 0.5 - dy, x + w * 0.5 + dx, y + h * 0.5 + dy);
  }
  const sorted = def.stops.slice().sort((a, b) => a.pos - b.pos);
  for (const s of sorted) g.addColorStop(clamp01(s.pos), rgbaToCss(s.rgba));
  return g;
}

export function resolveGradient(st, gradRefId, inlineGrad, ctx, bounds) {
  const def = gradRefId && st.shared.gradients.has(gradRefId) ? st.shared.gradients.get(gradRefId) : inlineGrad;
  return buildGradient(ctx, def, bounds);
}

export function resolveFillPaint(st, payload, ctx, bounds) {
  if (payload.fillMode === 'none') return null;
  if (payload.fillMode === 'grad' || payload.fillMode === 'shared_grad') {
    return resolveGradient(st, payload.fillGradRefId, payload.fillGradInline, ctx, bounds) || rgbaToCss(payload.fillColor || rgba(0, 0, 0, 1));
  }
  return rgbaToCss(payload.fillColor || rgba(0, 0, 0, 1));
}

export function resolveOutlinePaint(st, outline, ctx, bounds) {
  if (!outline?.enabled) return null;
  if (outline.mode === 'grad' || outline.mode === 'shared_grad') {
    return resolveGradient(st, outline.gradRefId, outline.gradInline, ctx, bounds) || rgbaToCss(outline.color);
  }
  return rgbaToCss(outline.color);
}

export function editGradientRegistry(gradId, patch) {
  const g = state.shared.gradients.get(gradId);
  if (!g) return;
  Object.assign(g, patch);
  persistLocalStorageLite();
  emitInvalidate({ gradRefId: gradId });
  markDirty({ topic: 'shared' });
}

export function saveSharedGradient(def, existingId = null) {
  const id = existingId && state.shared.gradients.has(existingId) ? existingId : uid('grd');
  const saved = clone(def);
  saved.id = id;
  if (saved.type === 'none') saved.type = 'linear';
  state.shared.gradients.set(id, saved);
  persistLocalStorageLite();
  emitInvalidate({ gradRefId: id });
  notify('shared');
  return id;
}

export function deleteSharedGradient(gradId) {
  state.shared.gradients.delete(gradId);
  persistLocalStorageLite();
  emitInvalidate({ gradRefId: gradId });
  markDirty({ topic: 'shared' });
}

export function addSwatch(c) {
  const n = rgba(c.r, c.g, c.b, c.a);
  if (!state.shared.palette.some((x) => sameRgb(x, n))) {
    state.shared.palette.push(n);
    persistLocalStorageLite();
    notify('shared');
  }
}

export function removeSwatch(idx) {
  state.shared.palette.splice(idx, 1);
  persistLocalStorageLite();
  notify('shared');
}

class SharedColorWheel {
  constructor() {
    this.hsv = { h: 200, s: 0.7, v: 0.8 };
    this.a = 1;
    this.onInput = null;
    this.onCommit = null;
    this.el = document.createElement('div');
    this.el.className = 'cw-root';
    this.el.innerHTML = `
      <div class="cw-top">
        <canvas class="cw-disc" width="172" height="172"></canvas>
        <div class="cw-val-wrap"><canvas class="cw-val" width="18" height="172"></canvas><div class="cw-val-thumb"></div></div>
      </div>
      <div class="cw-alpha-row">
        <label class="cw-lbl">Alpha</label>
        <input class="cw-alpha" type="range" min="0" max="1" step="0.01" value="1">
        <span class="cw-alpha-num">100%</span>
      </div>
      <div class="cw-inputs">
        <div class="cw-chip"></div>
        <input class="cw-hex" type="text" maxlength="9" aria-label="Hex color">
        <button class="btn-mini cw-drop" title="Eyedropper">Drop</button>
        <button class="btn-mini cw-save" title="Save swatch">+ Swatch</button>
      </div>
      <div class="cw-rgba-row">
        <label>R<input class="cw-r" type="number" min="0" max="255"></label>
        <label>G<input class="cw-g" type="number" min="0" max="255"></label>
        <label>B<input class="cw-b" type="number" min="0" max="255"></label>
        <label>A<input class="cw-a" type="number" min="0" max="1" step="0.01"></label>
      </div>
      <div class="cw-swatches"></div>`;
    this.disc = this.el.querySelector('.cw-disc');
    this.discCtx = this.disc.getContext('2d');
    this.valCanvas = this.el.querySelector('.cw-val');
    this.valCtx = this.valCanvas.getContext('2d');
    this.valThumb = this.el.querySelector('.cw-val-thumb');
    this.alphaSlider = this.el.querySelector('.cw-alpha');
    this.alphaNum = this.el.querySelector('.cw-alpha-num');
    this.chip = this.el.querySelector('.cw-chip');
    this.hexIn = this.el.querySelector('.cw-hex');
    this.rIn = this.el.querySelector('.cw-r');
    this.gIn = this.el.querySelector('.cw-g');
    this.bIn = this.el.querySelector('.cw-b');
    this.aIn = this.el.querySelector('.cw-a');
    this.swatchesEl = this.el.querySelector('.cw-swatches');
    this.dropBtn = this.el.querySelector('.cw-drop');
    if (typeof window.EyeDropper !== 'function') this.dropBtn.hidden = true;
    this.renderDiscBase();
    this.bind();
  }

  renderDiscBase() {
    const w = this.disc.width, r = w / 2, img = this.discCtx.createImageData(w, w), d = img.data;
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - r, dy = y - r, dist = Math.hypot(dx, dy);
        if (dist <= r) {
          const ang = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
          const c = hsvToRgb(ang, dist / r, 1, 1);
          const i = (y * w + x) * 4;
          d[i] = c.r; d[i + 1] = c.g; d[i + 2] = c.b; d[i + 3] = 255;
        }
      }
    }
    this.discBase = document.createElement('canvas');
    this.discBase.width = w; this.discBase.height = w;
    this.discBase.getContext('2d').putImageData(img, 0, 0);
  }

  draw() {
    const w = this.disc.width, r = w / 2, ctx = this.discCtx;
    ctx.clearRect(0, 0, w, w);
    ctx.drawImage(this.discBase, 0, 0);
    if (this.hsv.v < 1) {
      ctx.save();
      ctx.beginPath(); ctx.arc(r, r, r, 0, Math.PI * 2); ctx.clip();
      ctx.fillStyle = `rgba(0,0,0,${1 - this.hsv.v})`;
      ctx.fillRect(0, 0, w, w);
      ctx.restore();
    }
    const rad = (this.hsv.h * Math.PI) / 180;
    const px = r + Math.cos(rad) * this.hsv.s * (r - 2);
    const py = r + Math.sin(rad) * this.hsv.s * (r - 2);
    ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1; ctx.stroke();

    const vh = this.valCanvas.height, vg = this.valCtx.createLinearGradient(0, 0, 0, vh);
    vg.addColorStop(0, rgbaToCss(hsvToRgb(this.hsv.h, this.hsv.s, 1, 1)));
    vg.addColorStop(1, '#000');
    this.valCtx.fillStyle = vg;
    this.valCtx.fillRect(0, 0, this.valCanvas.width, vh);
    this.valThumb.style.top = `${(1 - this.hsv.v) * 100}%`;

    const c = hsvToRgb(this.hsv.h, this.hsv.s, this.hsv.v, this.a);
    this.alphaSlider.value = String(this.a);
    this.alphaNum.textContent = `${Math.round(this.a * 100)}%`;
    this.chip.style.background = rgbaToCss(c);
    if (document.activeElement !== this.hexIn) this.hexIn.value = rgbaToHex(c);
    if (document.activeElement !== this.rIn) this.rIn.value = c.r;
    if (document.activeElement !== this.gIn) this.gIn.value = c.g;
    if (document.activeElement !== this.bIn) this.bIn.value = c.b;
    if (document.activeElement !== this.aIn) this.aIn.value = c.a.toFixed(2);
    this.renderSwatches();
  }

  renderSwatches() {
    this.swatchesEl.innerHTML = '';
    for (const sw of state.shared.palette.slice(0, 24)) {
      const b = document.createElement('button');
      b.className = 'sw-dot';
      b.style.background = rgbaToCss(sw);
      b.title = rgbaToHex(sw);
      b.onclick = () => { this.setColor(sw); this.emit(true); };
      this.swatchesEl.appendChild(b);
    }
  }

  getColor() {
    return hsvToRgb(this.hsv.h, this.hsv.s, this.hsv.v, this.a);
  }

  setColor(c) {
    if (!c) return;
    this.hsv = rgbToHsv(c);
    this.a = clamp01(c.a ?? 1);
    this.draw();
  }

  emit(commit = false) {
    const c = this.getColor();
    this.onInput?.(c);
    if (commit) this.onCommit?.(c);
  }

  attach(color, onInput, onCommit) {
    this.onInput = onInput;
    this.onCommit = onCommit;
    this.setColor(color);
    return this.el;
  }

  bind() {
    const pickDisc = (ev, commit) => {
      const rc = this.disc.getBoundingClientRect();
      const r = rc.width / 2;
      const dx = ev.clientX - rc.left - r, dy = ev.clientY - rc.top - r;
      this.hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      this.hsv.s = Math.min(1, Math.hypot(dx, dy) / r);
      this.draw();
      this.emit(commit);
    };
    this.disc.addEventListener('pointerdown', (e) => {
      this.disc.setPointerCapture(e.pointerId);
      pickDisc(e, false);
      const mv = (ev) => pickDisc(ev, false);
      const up = (ev) => {
        pickDisc(ev, true);
        this.disc.removeEventListener('pointermove', mv);
        this.disc.removeEventListener('pointerup', up);
      };
      this.disc.addEventListener('pointermove', mv);
      this.disc.addEventListener('pointerup', up);
    });

    const pickVal = (ev, commit) => {
      const rc = this.valCanvas.getBoundingClientRect();
      this.hsv.v = 1 - clamp01((ev.clientY - rc.top) / rc.height);
      this.draw();
      this.emit(commit);
    };
    this.valCanvas.addEventListener('pointerdown', (e) => {
      this.valCanvas.setPointerCapture(e.pointerId);
      pickVal(e, false);
      const mv = (ev) => pickVal(ev, false);
      const up = (ev) => {
        pickVal(ev, true);
        this.valCanvas.removeEventListener('pointermove', mv);
        this.valCanvas.removeEventListener('pointerup', up);
      };
      this.valCanvas.addEventListener('pointermove', mv);
      this.valCanvas.addEventListener('pointerup', up);
    });

    this.alphaSlider.addEventListener('input', () => {
      this.a = clamp01(parseFloat(this.alphaSlider.value));
      this.draw();
      this.emit(false);
    });
    this.alphaSlider.addEventListener('change', () => this.emit(true));

    this.hexIn.addEventListener('change', () => {
      const c = hexToRgba(this.hexIn.value, this.a);
      this.setColor(c);
      this.emit(true);
    });
    const onRgba = () => {
      const c = rgba(+this.rIn.value, +this.gIn.value, +this.bIn.value, +this.aIn.value);
      this.setColor(c);
      this.emit(true);
    };
    [this.rIn, this.gIn, this.bIn, this.aIn].forEach((i) => i.addEventListener('change', onRgba));

    this.dropBtn.addEventListener('click', async () => {
      try {
        const res = await new window.EyeDropper().open();
        this.setColor(hexToRgba(res.sRGBHex, this.a));
        this.emit(true);
      } catch { }
    });
    this.el.querySelector('.cw-save').addEventListener('click', () => {
      addSwatch(this.getColor());
      this.renderSwatches();
    });
  }
}

class SharedGradientEditor {
  constructor(wheel) {
    this.wheel = wheel;
    this.def = makeGradient('linear', 135);
    this.gradRefId = undefined;
    this.selectedStop = 0;
    this.onChange = null;
    this.el = document.createElement('div');
    this.el.className = 'ge-root';
    this.el.innerHTML = `
      <div class="ge-row">
        <label>Type</label>
        <select class="ge-type">
          <option value="linear">Linear</option>
          <option value="radial">Radial</option>
          <option value="conic">Conic</option>
        </select>
        <button class="btn-mini ge-add-stop" title="Add color stop">+ Stop</button>
        <button class="btn-mini ge-del-stop" title="Delete selected stop">Del</button>
      </div>
      <div class="ge-bar-wrap">
        <div class="ge-bar"></div>
        <div class="ge-handles"></div>
      </div>
      <div class="ge-params">
        <label class="ge-angle-lbl">Angle <span class="ge-angle-val">135°</span>
          <input class="ge-angle" type="range" min="0" max="360" step="1" value="135">
        </label>
        <label class="ge-cx-lbl">CX <input class="ge-cx" type="range" min="0" max="1" step="0.01" value="0.5"></label>
        <label class="ge-cy-lbl">CY <input class="ge-cy" type="range" min="0" max="1" step="0.01" value="0.5"></label>
      </div>
      <div class="ge-wheel-slot"></div>
      <div class="ge-shared-bar">
        <button class="btn-mini ge-save-shared">Save to Registry</button>
        <button class="btn-mini ge-detach" hidden>Detach Copy</button>
        <span class="ge-tag"></span>
      </div>
      <div class="ge-reg-list"></div>`;
    this.typeSel = this.el.querySelector('.ge-type');
    this.bar = this.el.querySelector('.ge-bar');
    this.handles = this.el.querySelector('.ge-handles');
    this.angleIn = this.el.querySelector('.ge-angle');
    this.angleVal = this.el.querySelector('.ge-angle-val');
    this.cxIn = this.el.querySelector('.ge-cx');
    this.cyIn = this.el.querySelector('.ge-cy');
    this.cxLbl = this.el.querySelector('.ge-cx-lbl');
    this.cyLbl = this.el.querySelector('.ge-cy-lbl');
    this.angleLbl = this.el.querySelector('.ge-angle-lbl');
    this.wheelSlot = this.el.querySelector('.ge-wheel-slot');
    this.detachBtn = this.el.querySelector('.ge-detach');
    this.tagEl = this.el.querySelector('.ge-tag');
    this.regList = this.el.querySelector('.ge-reg-list');
    this.bind();
  }

  attach(inlineDef, gradRefId, onChange) {
    this.gradRefId = gradRefId && state.shared.gradients.has(gradRefId) ? gradRefId : undefined;
    this.def = this.gradRefId ? state.shared.gradients.get(this.gradRefId) : (inlineDef || makeGradient('linear', 135));
    if (this.def.type === 'none') this.def.type = 'linear';
    if (!this.def.stops?.length) this.def.stops = makeGradient('linear', 135).stops;
    this.selectedStop = Math.min(this.selectedStop, this.def.stops.length - 1);
    this.onChange = onChange;
    this.wheelSlot.appendChild(this.wheel.el);
    this.syncWheelToStop();
    this.draw();
    return this.el;
  }

  syncWheelToStop() {
    const s = this.def.stops[this.selectedStop] || this.def.stops[0];
    this.wheel.attach(s.rgba, (c) => {
      s.rgba = c;
      this.drawBar();
      this.emit(false);
    }, (c) => {
      s.rgba = c;
      this.drawBar();
      this.emit(true);
    });
  }

  drawBar() {
    const sorted = this.def.stops.slice().sort((a, b) => a.pos - b.pos);
    const stopsCss = sorted.map((s) => `${rgbaToCss(s.rgba)} ${(s.pos * 100).toFixed(1)}%`).join(',');
    this.bar.style.background = `linear-gradient(90deg, ${stopsCss})`;
    this.handles.innerHTML = '';
    this.def.stops.forEach((s, idx) => {
      const h = document.createElement('button');
      h.className = 'ge-stop' + (idx === this.selectedStop ? ' active' : '');
      h.style.left = `${s.pos * 100}%`;
      h.style.background = rgbaToCss(s.rgba);
      h.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.selectedStop = idx;
        this.syncWheelToStop();
        this.drawBar();
        h.setPointerCapture(e.pointerId);
        const rc = this.handles.getBoundingClientRect();
        const mv = (ev) => {
          s.pos = clamp01((ev.clientX - rc.left) / rc.width);
          this.drawBar();
          this.emit(false);
        };
        const up = () => {
          h.removeEventListener('pointermove', mv);
          h.removeEventListener('pointerup', up);
          this.emit(true);
        };
        h.addEventListener('pointermove', mv);
        h.addEventListener('pointerup', up);
      });
      this.handles.appendChild(h);
    });
  }

  draw() {
    this.typeSel.value = this.def.type || 'linear';
    this.angleIn.value = String(this.def.angleDeg ?? 135);
    this.angleVal.textContent = `${Math.round(this.def.angleDeg ?? 135)}°`;
    this.cxIn.value = String(this.def.cx ?? 0.5);
    this.cyIn.value = String(this.def.cy ?? 0.5);
    const isRad = this.def.type === 'radial';
    const isCon = this.def.type === 'conic';
    this.angleLbl.hidden = isRad;
    this.cxLbl.hidden = !isRad && !isCon;
    this.cyLbl.hidden = !isRad && !isCon;
    this.detachBtn.hidden = !this.gradRefId;
    this.tagEl.textContent = this.gradRefId ? `Shared: ${this.gradRefId.slice(-5)}` : 'Inline';
    this.drawBar();
    this.drawRegistryChips();
  }

  drawRegistryChips() {
    this.regList.innerHTML = '';
    for (const [id, g] of state.shared.gradients) {
      const chip = document.createElement('button');
      chip.className = 'ge-reg-chip' + (this.gradRefId === id ? ' active' : '');
      chip.style.background = gradientPreviewCss(g);
      chip.title = `Use shared gradient ${id}`;
      chip.onclick = () => {
        this.gradRefId = id;
        this.def = g;
        this.selectedStop = 0;
        this.syncWheelToStop();
        this.draw();
        this.emit(true);
      };
      this.regList.appendChild(chip);
    }
  }

  emit(commit = false) {
    if (this.gradRefId && state.shared.gradients.has(this.gradRefId)) {
      editGradientRegistry(this.gradRefId, {});
    }
    this.onChange?.(this.def, this.gradRefId, commit);
  }

  bind() {
    this.typeSel.addEventListener('change', () => {
      this.def.type = this.typeSel.value;
      this.draw();
      this.emit(true);
    });
    this.angleIn.addEventListener('input', () => {
      this.def.angleDeg = +this.angleIn.value;
      this.angleVal.textContent = `${Math.round(this.def.angleDeg)}°`;
      this.emit(false);
    });
    this.angleIn.addEventListener('change', () => this.emit(true));
    this.cxIn.addEventListener('input', () => { this.def.cx = +this.cxIn.value; this.emit(false); });
    this.cyIn.addEventListener('input', () => { this.def.cy = +this.cyIn.value; this.emit(false); });
    this.cxIn.addEventListener('change', () => this.emit(true));
    this.cyIn.addEventListener('change', () => this.emit(true));

    this.el.querySelector('.ge-add-stop').addEventListener('click', () => {
      const c = clone(this.def.stops[this.selectedStop]?.rgba || rgba(255, 255, 255, 1));
      this.def.stops.push({ pos: 0.5, rgba: c });
      this.selectedStop = this.def.stops.length - 1;
      this.syncWheelToStop();
      this.drawBar();
      this.emit(true);
    });
    this.el.querySelector('.ge-del-stop').addEventListener('click', () => {
      if (this.def.stops.length <= 2) return;
      this.def.stops.splice(this.selectedStop, 1);
      this.selectedStop = Math.max(0, this.selectedStop - 1);
      this.syncWheelToStop();
      this.drawBar();
      this.emit(true);
    });
    this.el.querySelector('.ge-save-shared').addEventListener('click', () => {
      const id = saveSharedGradient(this.def, this.gradRefId);
      this.gradRefId = id;
      this.def = state.shared.gradients.get(id);
      this.draw();
      this.emit(true);
    });
    this.detachBtn.addEventListener('click', () => {
      this.def = clone(this.def);
      delete this.def.id;
      this.gradRefId = undefined;
      this.draw();
      this.emit(true);
    });
  }
}

export function gradientPreviewCss(g) {
  if (!g || !g.stops?.length) return 'transparent';
  const sorted = g.stops.slice().sort((a, b) => a.pos - b.pos);
  const s = sorted.map((x) => `${rgbaToCss(x.rgba)} ${(x.pos * 100).toFixed(0)}%`).join(',');
  if (g.type === 'radial') return `radial-gradient(circle at ${(g.cx ?? 0.5) * 100}% ${(g.cy ?? 0.5) * 100}%, ${s})`;
  if (g.type === 'conic') return `conic-gradient(from ${g.angleDeg ?? 0}deg at ${(g.cx ?? 0.5) * 100}% ${(g.cy ?? 0.5) * 100}%, ${s})`;
  return `linear-gradient(${g.angleDeg ?? 135}deg, ${s})`;
}

export const sharedColorWheel = new SharedColorWheel();
export const sharedGradientEditor = new SharedGradientEditor(sharedColorWheel);

let popoverEl = null;
let bodyEl = null;
let titleEl = null;

function ensurePopover() {
  if (popoverEl) return;
  popoverEl = document.getElementById('shared-popover');
  bodyEl = popoverEl.querySelector('.sp-body');
  titleEl = popoverEl.querySelector('.sp-title');
  popoverEl.querySelector('.sp-close').addEventListener('click', closeSharedPopover);
  document.addEventListener('pointerdown', (e) => {
    if (popoverEl.hidden) return;
    if (popoverEl.contains(e.target) || e.target.closest('[data-pop-trigger]')) return;
    closeSharedPopover();
  });
}

function positionPopover(anchorEl) {
  const rc = anchorEl.getBoundingClientRect();
  const pw = 264, ph = popoverEl.offsetHeight || 360;
  let left = rc.left - pw - 8;
  if (left < 10) left = Math.min(window.innerWidth - pw - 10, rc.right + 8);
  let top = Math.min(window.innerHeight - ph - 10, Math.max(10, rc.top));
  popoverEl.style.left = `${left}px`;
  popoverEl.style.top = `${top}px`;
}

export function openColorPopover(anchorEl, title, color, onInput, onCommit) {
  ensurePopover();
  titleEl.textContent = title;
  bodyEl.innerHTML = '';
  bodyEl.appendChild(sharedColorWheel.attach(color, onInput, onCommit));
  popoverEl.hidden = false;
  positionPopover(anchorEl);
}

export function openGradientPopover(anchorEl, title, inlineDef, gradRefId, onChange) {
  ensurePopover();
  titleEl.textContent = title;
  bodyEl.innerHTML = '';
  bodyEl.appendChild(sharedGradientEditor.attach(inlineDef, gradRefId, onChange));
  popoverEl.hidden = false;
  positionPopover(anchorEl);
}

export function closeSharedPopover() {
  if (!popoverEl) return;
  popoverEl.hidden = true;
}

export function initSharedResourcePanel(paletteEl, gradRegEl, onSwatchPick, onGradPick) {
  const render = () => {
    paletteEl.innerHTML = '';
    state.shared.palette.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.className = 'sw-dot';
      btn.style.background = rgbaToCss(c);
      btn.title = `${rgbaToHex(c)} (right-click delete)`;
      btn.dataset.popTrigger = '1';
      btn.onclick = () => onSwatchPick?.(clone(c));
      btn.oncontextmenu = (e) => { e.preventDefault(); removeSwatch(idx); };
      paletteEl.appendChild(btn);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'sw-add';
    addBtn.textContent = '+';
    addBtn.dataset.popTrigger = '1';
    addBtn.title = 'Add swatch';
    addBtn.onclick = () => {
      openColorPopover(addBtn, 'Add Palette Swatch', rgba(56, 163, 209, 1), () => {}, (c) => addSwatch(c));
    };
    paletteEl.appendChild(addBtn);

    gradRegEl.innerHTML = '';
    for (const [id, g] of state.shared.gradients) {
      const wrap = document.createElement('div');
      wrap.className = 'gr-item';
      const btn = document.createElement('button');
      btn.className = 'gr-swatch';
      btn.style.background = gradientPreviewCss(g);
      btn.title = `Gradient ${id} (click apply, right-click edit)`;
      btn.dataset.popTrigger = '1';
      btn.onclick = () => onGradPick?.(id, g);
      btn.oncontextmenu = (e) => {
        e.preventDefault();
        openGradientPopover(btn, `Edit ${id.slice(-5)}`, g, id, () => {});
      };
      const del = document.createElement('button');
      del.className = 'gr-del';
      del.textContent = '×';
      del.title = 'Delete shared gradient';
      del.onclick = (e) => { e.stopPropagation(); deleteSharedGradient(id); };
      wrap.append(btn, del);
      gradRegEl.appendChild(wrap);
    }
    const newG = document.createElement('button');
    newG.className = 'btn-mini gr-new';
    newG.textContent = '+ Gradient';
    newG.dataset.popTrigger = '1';
    newG.onclick = () => {
      const draft = makeGradient('linear', 135);
      const id = saveSharedGradient(draft);
      openGradientPopover(newG, 'Edit Shared Gradient', state.shared.gradients.get(id), id, () => {});
    };
    gradRegEl.appendChild(newG);
  };
  render();
  return render;
}
