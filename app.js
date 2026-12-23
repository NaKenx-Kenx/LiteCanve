import {
  state, CANVAS_PRESETS, rgba, rgbaToCss, subscribe, getSelectedNode,
  undo, redo, markDirty, notify, emitInvalidate
} from './state.js';
import {
  createLayer, deleteLayer, duplicateLayer, reorderHierarchy, getTreeDisplayOrder,
  hasChildren, toggleCollapse, selectLayer, setLayerAlpha, setLayerVisible,
  setLayerLocked, setLayerName, updateCanvasConfig, snapshotNode, commitNodeSnapshot
} from './hierarchy.js';
import { initSharedResourcePanel, openColorPopover } from './shared_color_gradients.js';
import { initCompositor, scheduleRender, zoomFit, setZoom } from './compositor.js';
import { renderInspector } from './inspector_ui.js';
import { exportRaster } from './exporter.js';

let bgWorker = null;
let bgIdleTimer = 0;
let toastTimer = 0;
let draggedLayerId = null;

const statusMsgEl = document.getElementById('status-msg');
const statusDimEl = document.getElementById('status-dim');
const zoomReadoutEl = document.getElementById('zoom-readout');
const presetEl = document.getElementById('canvas-preset');
const cwEl = document.getElementById('canvas-w');
const chEl = document.getElementById('canvas-h');
const undoBtn = document.getElementById('btn-undo');
const redoBtn = document.getElementById('btn-redo');
const eraserBtn = document.getElementById('btn-eraser');
const layerTreeEl = document.getElementById('layer-tree');
const toastEl = document.getElementById('toast');

function setStatus(msg) {
  statusMsgEl.textContent = msg;
}

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
}

function terminateBgWorker() {
  if (bgWorker) { bgWorker.terminate(); bgWorker = null; }
  clearTimeout(bgIdleTimer);
}

function getBgWorker() {
  if (!bgWorker) bgWorker = new Worker('./remove_bg_worker.js');
  clearTimeout(bgIdleTimer);
  bgIdleTimer = setTimeout(terminateBgWorker, 60000);
  return bgWorker;
}

async function handleAutoRemoveBg() {
  const node = getSelectedNode();
  if (!node || node.kind !== 'image' || !node.payload.bitmap) {
    toast('Select an image layer first');
    return;
  }
  setStatus('Removing background…');
  try {
    const bmp = node.payload.bitmap;
    const w = node.payload.naturalW || bmp.width;
    const h = node.payload.naturalH || bmp.height;
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const octx = off.getContext('2d');
    octx.drawImage(bmp, 0, 0, w, h);
    const imgData = octx.getImageData(0, 0, w, h);

    const prev = snapshotNode(node);
    const worker = getBgWorker();
    const res = await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('Worker timeout')), 15000);
      worker.onmessage = (e) => { clearTimeout(to); resolve(e.data); };
      worker.onerror = (err) => { clearTimeout(to); reject(err); };
      worker.postMessage(
        { width: w, height: h, buffer: imgData.data.buffer, tolerance: state.ui.bgTolerance },
        [imgData.data.buffer]
      );
    });
    const outData = new ImageData(new Uint8ClampedArray(res.buffer), res.width, res.height);
    octx.putImageData(outData, 0, 0);
    node.payload.bitmap = off;
    node.payload.rev = (node.payload.rev || 0) + 1;
    commitNodeSnapshot(node.id, prev);
    emitInvalidate({ layerId: node.id });
    markDirty({ topic: 'render' });
    setStatus('Background removed (use Eraser to refine)');
    toast('Background removed');
  } catch (err) {
    state.ui.tool = 'eraser';
    notify('tool');
    setStatus('Fallback: manual eraser enabled');
    toast(`Auto BG fallback (${err.message}). Eraser ON.`);
  }
}

function toggleEraser() {
  state.ui.tool = state.ui.tool === 'eraser' ? 'select' : 'eraser';
  setStatus(state.ui.tool === 'eraser' ? 'Eraser ON — paint on selected image' : 'Ready');
  notify('tool');
  notify('inspector');
}

function renderLayerTree() {
  const ids = getTreeDisplayOrder();
  layerTreeEl.innerHTML = '';
  if (!ids.length) {
    const emp = document.createElement('div');
    emp.className = 'layer-empty';
    emp.textContent = 'No layers yet. Add Text/Shape or import a file.';
    layerTreeEl.appendChild(emp);
    return;
  }

  for (const id of ids) {
    const node = state.hierarchy.nodes.get(id);
    if (!node) continue;
    const row = document.createElement('div');
    row.className = 'layer-row' + (state.hierarchy.selectedIds.includes(id) ? ' selected' : '');
    row.style.paddingLeft = `${6 + node.depth * 14}px`;
    row.draggable = true;
    row.setAttribute('role', 'treeitem');

    const top = document.createElement('div');
    top.className = 'layer-top';

    const caret = document.createElement('button');
    caret.className = 'l-caret';
    const kids = hasChildren(id);
    caret.textContent = kids ? (state.hierarchy.collapsedIds.has(id) ? '▸' : '▾') : '';
    caret.onclick = (e) => { e.stopPropagation(); if (kids) toggleCollapse(id); };

    const kindBadge = document.createElement('span');
    kindBadge.className = 'l-kind';
    kindBadge.textContent = node.kind === 'polygon' ? 'PLY' : node.kind === 'shape' ? 'SHP' : node.kind === 'image' ? 'IMG' : node.kind === 'line' ? 'LIN' : 'TXT';

    const nameEl = document.createElement('span');
    nameEl.className = 'l-name';
    nameEl.textContent = node.name;
    nameEl.ondblclick = (e) => {
      e.stopPropagation();
      const inp = document.createElement('input');
      inp.className = 'l-name-in';
      inp.value = node.name;
      nameEl.replaceWith(inp);
      inp.focus(); inp.select();
      const save = () => setLayerName(id, inp.value || node.name);
      inp.onblur = save;
      inp.onkeydown = (ke) => { if (ke.key === 'Enter') inp.blur(); };
    };

    const visBtn = document.createElement('button');
    visBtn.className = 'l-ico' + (node.visible ? '' : ' off');
    visBtn.textContent = node.visible ? '◉' : '○';
    visBtn.title = 'Toggle visibility';
    visBtn.onclick = (e) => { e.stopPropagation(); setLayerVisible(id, !node.visible); };

    const lockBtn = document.createElement('button');
    lockBtn.className = 'l-ico' + (node.locked ? ' active' : '');
    lockBtn.textContent = node.locked ? '▣' : '□';
    lockBtn.title = node.locked ? 'Unlock' : 'Lock';
    lockBtn.onclick = (e) => { e.stopPropagation(); setLayerLocked(id, !node.locked); };

    top.append(caret, kindBadge, nameEl, visBtn, lockBtn);

    const aRow = document.createElement('div');
    aRow.className = 'l-alpha-row';
    const aLbl = document.createElement('span');
    aLbl.textContent = `${Math.round(node.alpha * 100)}%`;
    const aSlider = document.createElement('input');
    aSlider.type = 'range'; aSlider.min = '0'; aSlider.max = '1'; aSlider.step = '0.01';
    aSlider.value = String(node.alpha);
    let prevA = node.alpha;
    aSlider.onpointerdown = (e) => { e.stopPropagation(); prevA = node.alpha; };
    aSlider.onclick = (e) => e.stopPropagation();
    aSlider.oninput = (e) => {
      e.stopPropagation();
      const v = parseFloat(aSlider.value);
      aLbl.textContent = `${Math.round(v * 100)}%`;
      setLayerAlpha(id, v, false);
    };
    aSlider.onchange = (e) => {
      e.stopPropagation();
      setLayerAlpha(id, parseFloat(aSlider.value), true, prevA);
    };
    aRow.append(aSlider, aLbl);

    row.append(top, aRow);
    row.onclick = (e) => selectLayer(id, e.shiftKey);

    row.ondragstart = (e) => {
      draggedLayerId = id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
    };
    row.ondragover = (e) => {
      if (!draggedLayerId || draggedLayerId === id) return;
      e.preventDefault();
      const rc = row.getBoundingClientRect();
      const y = (e.clientY - rc.top) / rc.height;
      row.classList.remove('drop-above', 'drop-below', 'drop-nest');
      row.classList.add(y < 0.28 ? 'drop-above' : y > 0.72 ? 'drop-below' : 'drop-nest');
    };
    row.ondragleave = () => row.classList.remove('drop-above', 'drop-below', 'drop-nest');
    row.ondrop = (e) => {
      e.preventDefault();
      const mode = row.classList.contains('drop-above') ? 'above' : row.classList.contains('drop-below') ? 'below' : 'nest';
      row.classList.remove('drop-above', 'drop-below', 'drop-nest');
      if (draggedLayerId && draggedLayerId !== id) reorderHierarchy(draggedLayerId, id, mode);
      draggedLayerId = null;
    };
    row.ondragend = () => {
      draggedLayerId = null;
      layerTreeEl.querySelectorAll('.layer-row').forEach((r) => r.classList.remove('drop-above', 'drop-below', 'drop-nest'));
    };

    layerTreeEl.appendChild(row);
  }
}

async function handleFiles(fileList) {
  if (!fileList?.length) return;
  setStatus('Loading importer…');
  const mod = await import('./import_adobe_svg_psd.js');
  await mod.importDeviceFiles(fileList, (m) => { setStatus(m); toast(m); });
}

function initExportModal() {
  const modal = document.getElementById('export-modal');
  const fmtSel = document.getElementById('exp-format');
  const scIn = document.getElementById('exp-scale');
  const scVal = document.getElementById('exp-scale-val');
  const qIn = document.getElementById('exp-quality');
  const qVal = document.getElementById('exp-quality-val');
  const qRow = document.getElementById('exp-quality-row');
  const trIn = document.getElementById('exp-auto-trans');
  const trRow = document.getElementById('exp-trans-row');
  const matteRow = document.getElementById('exp-matte-row');
  const matteBtn = document.getElementById('exp-matte-btn');
  const dimsEl = document.getElementById('exp-dims');
  let matteColor = rgba(255, 255, 255, 1);

  const matteFill = document.createElement('span');
  matteFill.style.background = rgbaToCss(matteColor);
  matteBtn.appendChild(matteFill);
  matteBtn.onclick = () => openColorPopover(matteBtn, 'JPG Matte Color', matteColor, (c) => {
    matteColor = c; matteFill.style.background = rgbaToCss(c);
  }, (c) => { matteColor = c; });

  const sync = () => {
    const f = fmtSel.value;
    const sc = parseFloat(scIn.value);
    scVal.textContent = `${sc.toFixed(2)}×`;
    qVal.textContent = `${Math.round(parseFloat(qIn.value) * 100)}%`;
    trRow.hidden = f !== 'png';
    matteRow.hidden = f !== 'jpeg' && f !== 'bmp';
    qRow.hidden = f === 'png' || f === 'bmp';
    dimsEl.textContent = `Output: ${Math.round(state.canvas.w * sc)} × ${Math.round(state.canvas.h * sc)} px (${f.toUpperCase()})`;
  };

  document.getElementById('btn-export-open').onclick = () => { sync(); modal.hidden = false; };
  document.getElementById('exp-close').onclick = () => { modal.hidden = true; };
  document.getElementById('exp-cancel').onclick = () => { modal.hidden = true; };
  fmtSel.onchange = sync;
  scIn.oninput = sync;
  qIn.oninput = sync;
  document.getElementById('exp-download').onclick = async () => {
    try {
      setStatus('Exporting…');
      const res = await exportRaster(state, {
        format: fmtSel.value,
        scale: parseFloat(scIn.value),
        quality: parseFloat(qIn.value),
        autoTransparentPng: trIn.checked,
        matteColor
      });
      modal.hidden = true;
      const kb = (res.bytes / 1024).toFixed(1);
      toast(`Exported ${res.outW}×${res.outH} ${res.ext.toUpperCase()} (${kb} KB)`);
      setStatus(`Exported ${res.outW}×${res.outH}.${res.ext}`);
    } catch (err) {
      toast(`Export failed: ${err.message}`);
    }
  };
}

function syncTopbar() {
  presetEl.value = state.canvas.preset;
  if (document.activeElement !== cwEl) cwEl.value = String(state.canvas.w);
  if (document.activeElement !== chEl) chEl.value = String(state.canvas.h);
  statusDimEl.textContent = `${state.canvas.w} × ${state.canvas.h} px`;
  zoomReadoutEl.textContent = `${Math.round(state.ui.zoom * 100)}%`;
  undoBtn.disabled = state.history.undo.length === 0;
  redoBtn.disabled = state.history.redo.length === 0;
  eraserBtn.classList.toggle('active', state.ui.tool === 'eraser');
}

function bootstrap() {
  CANVAS_PRESETS.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.label;
    presetEl.appendChild(o);
  });
  presetEl.onchange = () => {
    const p = CANVAS_PRESETS.find((x) => x.id === presetEl.value);
    if (p && p.id !== 'custom') { updateCanvasConfig({ preset: p.id, w: p.w, h: p.h }); zoomFit(); }
  };
  cwEl.onchange = () => { updateCanvasConfig({ w: parseInt(cwEl.value, 10) || 1080, preset: 'custom' }); zoomFit(); };
  chEl.onchange = () => { updateCanvasConfig({ h: parseInt(chEl.value, 10) || 1080, preset: 'custom' }); zoomFit(); };

  const fileIn = document.getElementById('file-import');
  document.getElementById('btn-import').onclick = () => fileIn.click();
  fileIn.onchange = () => { handleFiles(fileIn.files); fileIn.value = ''; };

  document.getElementById('btn-remove-bg').onclick = handleAutoRemoveBg;
  eraserBtn.onclick = toggleEraser;
  undoBtn.onclick = undo;
  redoBtn.onclick = redo;

  document.getElementById('add-text').onclick = () => createLayer('text');
  document.getElementById('add-shape').onclick = () => createLayer('shape');
  document.getElementById('add-line').onclick = () => createLayer('line');
  document.getElementById('add-polygon').onclick = () => createLayer('polygon');

  document.getElementById('btn-layer-dup').onclick = () => { const s = getSelectedNode(); if (s) duplicateLayer(s.id); };
  document.getElementById('btn-layer-del').onclick = () => { const s = getSelectedNode(); if (s && !s.locked) deleteLayer(s.id); };
  document.getElementById('btn-select-canvas').onclick = () => selectLayer(null);

  document.getElementById('zoom-out').onclick = () => setZoom(state.ui.zoom * 0.85);
  document.getElementById('zoom-in').onclick = () => setZoom(state.ui.zoom * 1.15);
  document.getElementById('zoom-fit').onclick = zoomFit;
  document.getElementById('zoom-100').onclick = () => setZoom(1);

  const vp = document.getElementById('viewport');
  const ov = document.getElementById('drop-overlay');
  vp.addEventListener('dragover', (e) => { e.preventDefault(); ov.hidden = false; });
  vp.addEventListener('dragleave', (e) => { if (!vp.contains(e.relatedTarget)) ov.hidden = true; });
  vp.addEventListener('drop', (e) => { e.preventDefault(); ov.hidden = true; handleFiles(e.dataTransfer.files); });

  const renderShared = initSharedResourcePanel(
    document.getElementById('shared-palette'),
    document.getElementById('shared-gradients'),
    (c) => {
      const node = getSelectedNode();
      if (!node) { updateCanvasConfig({ bgMode: 'solid', bgColor: c }); return; }
      if (node.kind === 'image') return;
      const prev = snapshotNode(node);
      node.payload.fillMode = 'solid';
      node.payload.fillColor = c;
      commitNodeSnapshot(node.id, prev);
      emitInvalidate({ layerId: node.id });
      markDirty({ topic: 'all' });
    },
    (id) => {
      const node = getSelectedNode();
      if (!node) { updateCanvasConfig({ bgMode: 'grad', bgGradRefId: id }); return; }
      if (node.kind === 'image') return;
      const prev = snapshotNode(node);
      node.payload.fillMode = 'shared_grad';
      node.payload.fillGradRefId = id;
      commitNodeSnapshot(node.id, prev);
      emitInvalidate({ layerId: node.id });
      markDirty({ topic: 'all' });
    }
  );

  const refreshInspector = () => renderInspector({ onAutoRemoveBg: handleAutoRemoveBg, onToggleEraser: toggleEraser });
  initCompositor({ statusCb: setStatus, editCommitCb: refreshInspector });
  initExportModal();

  subscribe((topic) => {
    if (topic === 'shared') { renderShared(); refreshInspector(); }
    if (topic === 'all' || topic === 'layers' || topic === 'selection') renderLayerTree();
    if (topic === 'all' || topic === 'selection' || topic === 'inspector' || topic === 'tool') refreshInspector();
    syncTopbar();
    if (state.ui.dirty) scheduleRender();
  });

  syncTopbar();
  renderLayerTree();
  refreshInspector();
  scheduleRender();
}

bootstrap();
