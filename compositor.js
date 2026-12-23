import { state, clamp, clamp01, rgbaToCss, getSelectedNode, markDirty, notify, undo, redo, emitInvalidate } from './state.js';
import {
  isEffectivelyVisible, getEffectiveAlpha, selectLayer, updateTransform,
  commitNodeSnapshot, snapshotNode, deleteLayer, duplicateLayer
} from './hierarchy.js';
import { resolveGradient } from './shared_color_gradients.js';
import { lruCache } from './lru_cache.js';
import { renderVectorOrImageContent, applyWarpIfNeeded, applyEffectStack } from './renderer_shapes_warp.js';
import { renderTextLayerComposite } from './renderer_text_fx.js';

let viewportEl, canvasEl, ctx, inlineEditor;
let rafId = 0;
let dpr = 1;
let vpW = 800, vpH = 600;
let checkerPattern = null;
let drag = null;
let spaceDown = false;
let lastEraserPt = null;
let eraserDirty = false;
let eraserSnap = null;
let onStatus = () => {};
let onEditCommit = () => {};

function getChecker(c) {
  if (checkerPattern) return checkerPattern;
  const p = document.createElement('canvas');
  p.width = 20; p.height = 20;
  const px = p.getContext('2d');
  px.fillStyle = '#e5e7eb'; px.fillRect(0, 0, 20, 20);
  px.fillStyle = '#cbd5e1'; px.fillRect(0, 0, 10, 10); px.fillRect(10, 10, 10, 10);
  checkerPattern = c.createPattern(p, 'repeat');
  return checkerPattern;
}

export function drawCanvasBackground(c, canvasCfg, isExport = false) {
  const { w, h, bgMode, bgColor, bgGradRefId, bgGradInline } = canvasCfg;
  if (bgMode === 'transparent') {
    if (!isExport) {
      c.fillStyle = getChecker(c);
      c.fillRect(0, 0, w, h);
    }
    return;
  }
  if (bgMode === 'grad') {
    const g = resolveGradient(state, bgGradRefId, bgGradInline, c, { x: 0, y: 0, w, h });
    if (g) { c.fillStyle = g; c.fillRect(0, 0, w, h); return; }
  }
  if (!isExport && bgColor.a < 1) {
    c.fillStyle = getChecker(c);
    c.fillRect(0, 0, w, h);
  }
  c.fillStyle = rgbaToCss(bgColor);
  c.fillRect(0, 0, w, h);
}

export function buildLayerComposite(node, st, scale, lod) {
  if (node.kind === 'text') return renderTextLayerComposite(st, node, scale, lod);
  const raw = renderVectorOrImageContent(st, node, scale, lod);
  const warped = applyWarpIfNeeded(raw, node.fx.warp, scale, lod);
  return applyEffectStack(warped, node.fx, scale, lod);
}

export function renderSceneIntoContext(targetCtx, st, bgOverride, scale = 1, lod = 'full', isExport = false) {
  const cfg = bgOverride ? { ...st.canvas, ...bgOverride } : st.canvas;
  drawCanvasBackground(targetCtx, cfg, isExport);
  for (const id of st.hierarchy.order) {
    const node = st.hierarchy.nodes.get(id);
    if (!node || !isEffectivelyVisible(id)) continue;
    const effA = getEffectiveAlpha(id);
    if (effA <= 0.001) continue;
    let cached;
    if (isExport) {
      cached = buildLayerComposite(node, st, scale, 'full');
    } else {
      const meta = lruCache.makeKey(node, st.shared.gradients, scale, lod);
      cached = lruCache.get(meta.key);
      if (!cached) {
        cached = buildLayerComposite(node, st, lruCache.quantizeScale(scale), lod);
        lruCache.set(meta.key, cached, meta);
      }
    }
    const { x, y, w, h, rotDeg, scaleX, scaleY } = node.transform;
    const cx = x + w / 2, cy = y + h / 2;
    targetCtx.save();
    targetCtx.translate(cx, cy);
    if (rotDeg) targetCtx.rotate((rotDeg * Math.PI) / 180);
    if (scaleX !== 1 || scaleY !== 1) targetCtx.scale(scaleX, scaleY);
    targetCtx.globalAlpha = effA;
    targetCtx.globalCompositeOperation = node.blendMode || 'source-over';
    const pad = cached.pad;
    targetCtx.drawImage(cached.canvas, -w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 2);
    targetCtx.restore();
  }
}

function getHandles(t) {
  const hw = t.w / 2, hh = t.h / 2;
  return [
    { id: 'nw', x: -hw, y: -hh, cur: 'nwse-resize' },
    { id: 'n', x: 0, y: -hh, cur: 'ns-resize' },
    { id: 'ne', x: hw, y: -hh, cur: 'nesw-resize' },
    { id: 'e', x: hw, y: 0, cur: 'ew-resize' },
    { id: 'se', x: hw, y: hh, cur: 'nwse-resize' },
    { id: 's', x: 0, y: hh, cur: 'ns-resize' },
    { id: 'sw', x: -hw, y: hh, cur: 'nesw-resize' },
    { id: 'w', x: -hw, y: 0, cur: 'ew-resize' },
    { id: 'rot', x: 0, y: -hh - 28 / Math.max(0.2, state.ui.zoom), cur: 'grab' }
  ];
}

function drawSelectionOverlay(c) {
  const sel = state.hierarchy.selectedIds;
  const inv = 1 / Math.max(0.15, state.ui.zoom);
  for (const id of sel) {
    const node = state.hierarchy.nodes.get(id);
    if (!node || !node.visible) continue;
    const t = node.transform;
    const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
    c.save();
    c.translate(cx, cy);
    if (t.rotDeg) c.rotate((t.rotDeg * Math.PI) / 180);
    c.strokeStyle = node.locked ? '#f59e0b' : '#2ea8c9';
    c.lineWidth = 1.5 * inv;
    c.setLineDash(node.locked ? [5 * inv, 4 * inv] : []);
    c.strokeRect(-t.w / 2, -t.h / 2, t.w, t.h);
    c.setLineDash([]);
    if (!node.locked) {
      const hs = getHandles(t);
      c.beginPath();
      c.moveTo(0, -t.h / 2);
      c.lineTo(0, -t.h / 2 - 28 * inv);
      c.stroke();
      const sz = 7.5 * inv;
      for (const h of hs) {
        c.fillStyle = h.id === 'rot' ? '#42bcdb' : '#fff';
        c.strokeStyle = '#0f172a';
        c.lineWidth = 1.2 * inv;
        if (h.id === 'rot') {
          c.beginPath(); c.arc(h.x, h.y, sz * 0.62, 0, Math.PI * 2); c.fill(); c.stroke();
        } else {
          c.fillRect(h.x - sz / 2, h.y - sz / 2, sz, sz);
          c.strokeRect(h.x - sz / 2, h.y - sz / 2, sz, sz);
        }
      }
    }
    c.restore();
  }
}

export function renderFrame() {
  rafId = 0;
  if (!state.ui.dirty) return;
  state.ui.dirty = false;
  state.ui.skipCacheRebuild = false;
  state.ui.dirtyRects.length = 0;

  const lod = state.ui.renderMode === 'dragging' ? 'drag' : 'full';
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#14171b';
  ctx.fillRect(0, 0, vpW, vpH);

  const z = state.ui.zoom;
  const ox = vpW / 2 + state.ui.panX - (state.canvas.w * z) / 2;
  const oy = vpH / 2 + state.ui.panY - (state.canvas.h * z) / 2;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(z, z);
  ctx.shadowColor = 'rgba(0,0,0,0.48)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = 'rgba(0,0,0,0.1)';
  ctx.fillRect(0, 0, state.canvas.w, state.canvas.h);
  ctx.restore();

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(z, z);
  ctx.beginPath();
  ctx.rect(0, 0, state.canvas.w, state.canvas.h);
  ctx.clip();
  renderSceneIntoContext(ctx, state, null, Math.min(2, z * dpr), lod, false);
  ctx.restore();

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(z, z);
  drawSelectionOverlay(ctx);
  ctx.restore();
  ctx.restore();
}

export function scheduleRender() {
  if (!rafId && state.ui.dirty) {
    rafId = requestAnimationFrame(renderFrame);
  }
}

export function screenToCanvas(sx, sy) {
  const rc = canvasEl.getBoundingClientRect();
  const lx = sx - rc.left, ly = sy - rc.top;
  const z = state.ui.zoom;
  const ox = vpW / 2 + state.ui.panX - (state.canvas.w * z) / 2;
  const oy = vpH / 2 + state.ui.panY - (state.canvas.h * z) / 2;
  return { x: (lx - ox) / z, y: (ly - oy) / z };
}

function toLocal(pt, t) {
  const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
  const dx = pt.x - cx, dy = pt.y - cy;
  const r = -(t.rotDeg || 0) * Math.PI / 180;
  return { x: dx * Math.cos(r) - dy * Math.sin(r), y: dx * Math.sin(r) + dy * Math.cos(r) };
}

function hitHandle(pt, node) {
  if (!node || node.locked || !node.visible) return null;
  const lp = toLocal(pt, node.transform);
  const thr = 10 / Math.max(0.15, state.ui.zoom);
  for (const h of getHandles(node.transform)) {
    if (Math.hypot(lp.x - h.x, lp.y - h.y) <= thr) return h.id;
  }
  return null;
}

function hitTest(pt) {
  for (let i = state.hierarchy.order.length - 1; i >= 0; i--) {
    const id = state.hierarchy.order[i];
    const node = state.hierarchy.nodes.get(id);
    if (!node || !isEffectivelyVisible(id)) continue;
    const lp = toLocal(pt, node.transform);
    const pad = node.kind === 'line' ? 10 : 0;
    if (Math.abs(lp.x) <= node.transform.w / 2 + pad && Math.abs(lp.y) <= node.transform.h / 2 + pad) {
      return node;
    }
  }
  return null;
}

function resizeCanvas() {
  const rc = viewportEl.getBoundingClientRect();
  vpW = Math.max(100, rc.width);
  vpH = Math.max(100, rc.height);
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvasEl.width = Math.round(vpW * dpr);
  canvasEl.height = Math.round(vpH * dpr);
  state.ui.dirty = true;
  scheduleRender();
}

export function zoomFit() {
  const pad = 48;
  const z = Math.min((vpW - pad) / state.canvas.w, (vpH - pad) / state.canvas.h);
  state.ui.zoom = clamp(z, 0.05, 4);
  state.ui.panX = 0;
  state.ui.panY = 0;
  state.ui.dirty = true;
  notify('zoom');
  scheduleRender();
}

export function setZoom(z) {
  state.ui.zoom = clamp(z, 0.05, 6);
  state.ui.dirty = true;
  notify('zoom');
  scheduleRender();
}

function eraseAt(node, pt) {
  const p = node.payload;
  if (!p.bitmap) return;
  if (!(p.bitmap instanceof HTMLCanvasElement)) {
    const c = document.createElement('canvas');
    c.width = p.naturalW || p.bitmap.width;
    c.height = p.naturalH || p.bitmap.height;
    c.getContext('2d').drawImage(p.bitmap, 0, 0);
    p.bitmap = c;
  }
  const lp = toLocal(pt, node.transform);
  const u = (lp.x + node.transform.w / 2) / node.transform.w;
  const v = (lp.y + node.transform.h / 2) / node.transform.h;
  const x = u * p.bitmap.width;
  const y = v * p.bitmap.height;
  const rad = (state.ui.eraserSize / Math.max(1, node.transform.w)) * p.bitmap.width * 0.5;
  const ec = p.bitmap.getContext('2d');
  ec.save();
  ec.globalCompositeOperation = 'destination-out';
  ec.beginPath();
  if (lastEraserPt) {
    ec.lineWidth = rad * 2;
    ec.lineCap = 'round';
    ec.moveTo(lastEraserPt.x, lastEraserPt.y);
    ec.lineTo(x, y);
    ec.stroke();
  } else {
    ec.arc(x, y, rad, 0, Math.PI * 2);
    ec.fill();
  }
  ec.restore();
  lastEraserPt = { x, y };
  p.rev = (p.rev || 0) + 1;
  eraserDirty = true;
  emitInvalidate({ layerId: node.id });
  markDirty({ topic: 'render' });
}

function openInlineText(node) {
  if (!node || node.kind !== 'text' || node.locked) return;
  const t = node.transform;
  const z = state.ui.zoom;
  const ox = vpW / 2 + state.ui.panX - (state.canvas.w * z) / 2;
  const oy = vpH / 2 + state.ui.panY - (state.canvas.h * z) / 2;
  inlineEditor.value = node.payload.text || '';
  inlineEditor.style.left = `${ox + t.x * z}px`;
  inlineEditor.style.top = `${oy + t.y * z}px`;
  inlineEditor.style.width = `${Math.max(80, t.w * z)}px`;
  inlineEditor.style.height = `${Math.max(40, t.h * z)}px`;
  inlineEditor.style.fontSize = `${Math.max(12, Math.min(64, (node.payload.size || 48) * z))}px`;
  inlineEditor.style.textAlign = node.payload.align || 'center';
  inlineEditor.hidden = false;
  inlineEditor.focus();
  inlineEditor.select();
  const prev = snapshotNode(node);
  state.ui.editingTextId = node.id;

  const finish = () => {
    inlineEditor.removeEventListener('blur', finish);
    inlineEditor.removeEventListener('keydown', onKey);
    const val = inlineEditor.value;
    inlineEditor.hidden = true;
    state.ui.editingTextId = null;
    if (val !== node.payload.text) {
      node.payload.text = val;
      commitNodeSnapshot(node.id, prev);
      emitInvalidate({ layerId: node.id });
      markDirty({ topic: 'inspector' });
    }
    onEditCommit();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) finish();
  };
  inlineEditor.addEventListener('blur', finish);
  inlineEditor.addEventListener('keydown', onKey);
}

export function initCompositor({ statusCb, editCommitCb }) {
  viewportEl = document.getElementById('viewport');
  canvasEl = document.getElementById('main-canvas');
  inlineEditor = document.getElementById('inline-text-editor');
  ctx = canvasEl.getContext('2d');
  onStatus = statusCb || onStatus;
  onEditCommit = editCommitCb || onEditCommit;

  new ResizeObserver(resizeCanvas).observe(viewportEl);
  resizeCanvas();
  zoomFit();

  canvasEl.addEventListener('pointerdown', (e) => {
    viewportEl.focus();
    const pt = screenToCanvas(e.clientX, e.clientY);
    if (e.button === 1 || spaceDown) {
      drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: state.ui.panX, py: state.ui.panY };
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }
    const sel = getSelectedNode();
    if (state.ui.tool === 'eraser' && sel?.kind === 'image' && !sel.locked) {
      eraserSnap = snapshotNode(sel);
      lastEraserPt = null;
      eraserDirty = false;
      eraseAt(sel, pt);
      drag = { kind: 'erase', node: sel };
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }
    const h = sel ? hitHandle(pt, sel) : null;
    if (h) {
      state.ui.renderMode = 'dragging';
      drag = {
        kind: h === 'rot' ? 'rot' : 'resize', handle: h, node: sel,
        startPt: pt, startT: { ...sel.transform }, prevSnap: snapshotNode(sel)
      };
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }
    const hit = hitTest(pt);
    if (hit) {
      selectLayer(hit.id, e.shiftKey);
      if (!hit.locked) {
        state.ui.renderMode = 'dragging';
        drag = {
          kind: 'move', node: hit, startPt: pt,
          startT: { ...hit.transform }, prevSnap: snapshotNode(hit)
        };
        canvasEl.setPointerCapture(e.pointerId);
      }
    } else {
      selectLayer(null);
    }
  });

  canvasEl.addEventListener('pointermove', (e) => {
    const pt = screenToCanvas(e.clientX, e.clientY);
    if (!drag) {
      const sel = getSelectedNode();
      const h = sel ? hitHandle(pt, sel) : null;
      canvasEl.style.cursor = spaceDown ? 'grab' : state.ui.tool === 'eraser' ? 'crosshair' : h ? (getHandles(sel.transform).find((x) => x.id === h)?.cur || 'default') : hitTest(pt) ? 'move' : 'default';
      return;
    }
    if (drag.kind === 'pan') {
      state.ui.panX = drag.px + (e.clientX - drag.sx);
      state.ui.panY = drag.py + (e.clientY - drag.sy);
      state.ui.dirty = true;
      scheduleRender();
    } else if (drag.kind === 'erase') {
      eraseAt(drag.node, pt);
    } else if (drag.kind === 'move') {
      updateTransform(drag.node.id, {
        x: Math.round(drag.startT.x + (pt.x - drag.startPt.x)),
        y: Math.round(drag.startT.y + (pt.y - drag.startPt.y))
      }, false);
    } else if (drag.kind === 'rot') {
      const t = drag.startT;
      const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
      let ang = (Math.atan2(pt.y - cy, pt.x - cx) * 180 / Math.PI) + 90;
      if (e.shiftKey) ang = Math.round(ang / 15) * 15;
      updateTransform(drag.node.id, { rotDeg: Math.round(ang * 10) / 10 }, false);
    } else if (drag.kind === 'resize') {
      const st = drag.startT;
      const rad = (st.rotDeg || 0) * Math.PI / 180;
      const dx = pt.x - drag.startPt.x, dy = pt.y - drag.startPt.y;
      const lx = dx * Math.cos(-rad) - dy * Math.sin(-rad);
      const ly = dx * Math.sin(-rad) + dy * Math.cos(-rad);
      let w = st.w, h = st.h, offX = 0, offY = 0;
      const hd = drag.handle;
      if (hd.includes('e')) { w = Math.max(12, st.w + lx); offX = (w - st.w) / 2; }
      if (hd.includes('w')) { w = Math.max(12, st.w - lx); offX = -(w - st.w) / 2; }
      if (hd.includes('s')) { h = Math.max(12, st.h + ly); offY = (h - st.h) / 2; }
      if (hd.includes('n')) { h = Math.max(12, st.h - ly); offY = -(h - st.h) / 2; }
      if (e.shiftKey && (hd.length === 2)) {
        const aspect = st.w / Math.max(1, st.h);
        if (Math.abs(w - st.w) > Math.abs(h - st.h)) h = Math.max(12, w / aspect);
        else w = Math.max(12, h * aspect);
      }
      const wx = offX * Math.cos(rad) - offY * Math.sin(rad);
      const wy = offX * Math.sin(rad) + offY * Math.cos(rad);
      updateTransform(drag.node.id, {
        w: Math.round(w), h: Math.round(h),
        x: Math.round(st.x + st.w / 2 + wx - w / 2),
        y: Math.round(st.y + st.h / 2 + wy - h / 2)
      }, false);
    }
  });

  const endDrag = () => {
    if (!drag) return;
    if (drag.kind === 'erase' && eraserDirty && drag.node) {
      commitNodeSnapshot(drag.node.id, eraserSnap);
      onStatus('Manual erase applied');
    } else if (drag.kind === 'move' || drag.kind === 'resize' || drag.kind === 'rot') {
      const moved = JSON.stringify(drag.startT) !== JSON.stringify(drag.node.transform);
      state.ui.renderMode = 'idle';
      if (moved) {
        if (drag.kind === 'resize') emitInvalidate({ layerId: drag.node.id });
        commitNodeSnapshot(drag.node.id, drag.prevSnap);
        notify('inspector');
      }
      markDirty({ skipCacheRebuild: drag.kind !== 'resize', topic: 'render' });
    }
    drag = null;
    lastEraserPt = null;
    state.ui.renderMode = 'idle';
  };
  canvasEl.addEventListener('pointerup', endDrag);
  canvasEl.addEventListener('pointercancel', endDrag);

  canvasEl.addEventListener('dblclick', (e) => {
    const hit = hitTest(screenToCanvas(e.clientX, e.clientY));
    if (hit?.kind === 'text') openInlineText(hit);
  });

  viewportEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(state.ui.zoom * factor);
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space') { spaceDown = true; e.preventDefault(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault(); redo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      const s = getSelectedNode();
      if (s) duplicateLayer(s.id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const s = getSelectedNode();
      if (s && !s.locked) deleteLayer(s.id);
    } else if (e.key.toLowerCase() === 'e') {
      state.ui.tool = state.ui.tool === 'eraser' ? 'select' : 'eraser';
      notify('tool');
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const s = getSelectedNode();
      if (!s || s.locked) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const prev = snapshotNode(s);
      updateTransform(s.id, {
        x: s.transform.x + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0),
        y: s.transform.y + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0)
      }, false);
      commitNodeSnapshot(s.id, prev);
    }
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });
}
