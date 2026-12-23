import {
  state, uid, clone, clamp, clamp01, zeroFx, defaultPayload,
  pushUndoPatch, notify, markDirty, emitInvalidate, revokeObjectUrl
} from './state.js';

export function buildLayerNode(kind, payload = {}, opts = {}) {
  const base = defaultPayload(kind);
  const merged = { ...base, ...payload };
  const cw = state.canvas.w, ch = state.canvas.h;
  const defaults = {
    text: { w: Math.min(600, cw * 0.65), h: 120 },
    shape: { w: Math.round(Math.min(cw, ch) * 0.28), h: Math.round(Math.min(cw, ch) * 0.28) },
    line: { w: Math.round(cw * 0.35), h: 36 },
    polygon: { w: Math.round(Math.min(cw, ch) * 0.28), h: Math.round(Math.min(cw, ch) * 0.28) },
    image: { w: merged.naturalW || 360, h: merged.naturalH || 360 }
  };
  const d = defaults[kind] || { w: 240, h: 240 };
  let w = opts.w ?? d.w;
  let h = opts.h ?? d.h;
  if (kind === 'image' && opts.fit !== false && merged.naturalW > 0 && merged.naturalH > 0 && !opts.w) {
    const maxDim = Math.min(cw, ch) * 0.72;
    const sc = Math.min(1, maxDim / Math.max(merged.naturalW, merged.naturalH));
    w = Math.max(16, Math.round(merged.naturalW * sc));
    h = Math.max(16, Math.round(merged.naturalH * sc));
  }
  const parentId = opts.parentId && state.hierarchy.nodes.has(opts.parentId) ? opts.parentId : null;
  const parentDepth = parentId ? (state.hierarchy.nodes.get(parentId)?.depth ?? 0) : -1;
  const count = state.hierarchy.order.length + 1;
  return {
    id: opts.id || uid('lyr'),
    name: opts.name || `${kind[0].toUpperCase()}${kind.slice(1)} ${count}`,
    kind,
    parentId,
    depth: parentDepth + 1,
    visible: opts.visible !== false,
    locked: !!opts.locked,
    alpha: clamp01(opts.alpha ?? 1),
    blendMode: opts.blendMode || 'source-over',
    transform: {
      x: opts.x ?? Math.round((cw - w) / 2),
      y: opts.y ?? Math.round((ch - h) / 2),
      w,
      h,
      rotDeg: opts.rotDeg ?? 0,
      scaleX: opts.scaleX ?? 1,
      scaleY: opts.scaleY ?? 1
    },
    fx: opts.fx ? { ...zeroFx(), ...clone(opts.fx) } : zeroFx(),
    payload: merged
  };
}

export function createLayer(kind, payload = {}, opts = {}, recordUndo = true) {
  const prevOrder = state.hierarchy.order.slice();
  const prevSel = state.hierarchy.selectedIds.slice();
  const node = buildLayerNode(kind, payload, opts);
  state.hierarchy.nodes.set(node.id, node);
  state.hierarchy.order.push(node.id);
  state.hierarchy.selectedIds = [node.id];
  if (recordUndo) {
    pushUndoPatch({
      op: 'add', node: clone(node), nodes: [clone(node)],
      prevOrder, nextOrder: state.hierarchy.order.slice(), prevSel
    });
  }
  markDirty({ topic: 'all' });
  return node;
}

export function appendLayers(nodes, selectLast = true) {
  if (!nodes.length) return;
  const prevOrder = state.hierarchy.order.slice();
  const prevSel = state.hierarchy.selectedIds.slice();
  for (const n of nodes) {
    state.hierarchy.nodes.set(n.id, n);
    state.hierarchy.order.push(n.id);
  }
  recomputeDepths();
  if (selectLast) state.hierarchy.selectedIds = [nodes[nodes.length - 1].id];
  pushUndoPatch({
    op: 'add', nodes: nodes.map(clone),
    prevOrder, nextOrder: state.hierarchy.order.slice(), prevSel
  });
  markDirty({ topic: 'all' });
}

export function getDescendants(rootId) {
  const out = [];
  const stack = [rootId];
  while (stack.length) {
    const pid = stack.pop();
    for (const id of state.hierarchy.order) {
      const n = state.hierarchy.nodes.get(id);
      if (n && n.parentId === pid) {
        out.push(id);
        stack.push(id);
      }
    }
  }
  return out;
}

export function deleteLayer(layerId) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  const ids = new Set([layerId, ...getDescendants(layerId)]);
  const prevOrder = state.hierarchy.order.slice();
  const prevSel = state.hierarchy.selectedIds.slice();
  const removed = [];
  for (const id of ids) {
    const n = state.hierarchy.nodes.get(id);
    if (n) {
      removed.push(clone(n));
      if (n.payload?.objectUrl && !state.history.limit) revokeObjectUrl(n.payload.objectUrl);
      if (n.payload?.objectUrl) {
        revokeObjectUrl(n.payload.objectUrl);
        n.payload.objectUrl = null;
      }
      state.hierarchy.nodes.delete(id);
      emitInvalidate({ layerId: id });
    }
  }
  state.hierarchy.order = state.hierarchy.order.filter((id) => !ids.has(id));
  state.hierarchy.selectedIds = state.hierarchy.selectedIds.filter((id) => !ids.has(id));
  pushUndoPatch({
    op: 'delete', nodes: removed, prevOrder,
    nextOrder: state.hierarchy.order.slice(), prevSel
  });
  markDirty({ topic: 'all' });
}

export function duplicateLayer(layerId) {
  const src = state.hierarchy.nodes.get(layerId);
  if (!src) return null;
  const c = clone(src);
  c.id = uid('lyr');
  c.name = `${src.name} copy`;
  c.transform.x += 24;
  c.transform.y += 24;
  if (c.payload?.objectUrl) c.payload.objectUrl = null;
  const prevOrder = state.hierarchy.order.slice();
  const prevSel = state.hierarchy.selectedIds.slice();
  state.hierarchy.nodes.set(c.id, c);
  const idx = state.hierarchy.order.indexOf(layerId);
  state.hierarchy.order.splice(idx >= 0 ? idx + 1 : state.hierarchy.order.length, 0, c.id);
  state.hierarchy.selectedIds = [c.id];
  pushUndoPatch({
    op: 'add', nodes: [clone(c)], prevOrder,
    nextOrder: state.hierarchy.order.slice(), prevSel
  });
  markDirty({ topic: 'all' });
  return c;
}

function captureMeta() {
  const m = {};
  for (const [id, n] of state.hierarchy.nodes) m[id] = { parentId: n.parentId, depth: n.depth };
  return m;
}

export function recomputeDepths() {
  const nodes = state.hierarchy.nodes;
  const depthOf = (id, seen = new Set()) => {
    const n = nodes.get(id);
    if (!n || !n.parentId || !nodes.has(n.parentId) || seen.has(id)) return 0;
    seen.add(id);
    return 1 + depthOf(n.parentId, seen);
  };
  for (const [id, n] of nodes) {
    if (n.parentId && !nodes.has(n.parentId)) n.parentId = null;
    n.depth = depthOf(id);
  }
}

export function reorderHierarchy(draggedId, targetId, dropMode = 'above') {
  if (!draggedId || !targetId || draggedId === targetId) return;
  const nodes = state.hierarchy.nodes;
  const dragged = nodes.get(draggedId);
  const target = nodes.get(targetId);
  if (!dragged || !target) return;
  const desc = new Set(getDescendants(draggedId));
  if (desc.has(targetId)) return;

  const prevOrder = state.hierarchy.order.slice();
  const prevMeta = captureMeta();
  const movingIds = new Set([draggedId, ...desc]);
  const movingBlock = prevOrder.filter((id) => movingIds.has(id));
  const remaining = prevOrder.filter((id) => !movingIds.has(id));

  const targetIdx = remaining.indexOf(targetId);
  if (targetIdx < 0) return;

  if (dropMode === 'nest') {
    dragged.parentId = targetId;
    remaining.splice(targetIdx, 0, ...movingBlock);
    state.hierarchy.collapsedIds.delete(targetId);
  } else if (dropMode === 'above') {
    dragged.parentId = target.parentId;
    remaining.splice(targetIdx + 1, 0, ...movingBlock);
  } else {
    dragged.parentId = target.parentId;
    remaining.splice(targetIdx, 0, ...movingBlock);
  }

  state.hierarchy.order = remaining;
  recomputeDepths();
  pushUndoPatch({
    op: 'reorder', prevOrder, nextOrder: remaining.slice(),
    prevMeta, nextMeta: captureMeta()
  });
  markDirty({ topic: 'all' });
}

export function getTreeDisplayOrder() {
  const nodes = state.hierarchy.nodes;
  const order = state.hierarchy.order;
  const collapsed = state.hierarchy.collapsedIds;
  const result = [];
  const childrenMap = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const n = nodes.get(id);
    if (!n) continue;
    const key = n.parentId && nodes.has(n.parentId) ? n.parentId : '__root__';
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key).push(id);
  }
  const walk = (key) => {
    const list = childrenMap.get(key);
    if (!list) return;
    for (const id of list) {
      result.push(id);
      if (!collapsed.has(id)) walk(id);
    }
  };
  walk('__root__');
  return result;
}

export function hasChildren(id) {
  for (const n of state.hierarchy.nodes.values()) if (n.parentId === id) return true;
  return false;
}

export function isEffectivelyVisible(id) {
  const nodes = state.hierarchy.nodes;
  let cur = nodes.get(id);
  let guard = 0;
  while (cur && guard++ < 32) {
    if (!cur.visible) return false;
    cur = cur.parentId ? nodes.get(cur.parentId) : null;
  }
  return true;
}

export function getEffectiveAlpha(id) {
  const nodes = state.hierarchy.nodes;
  let a = 1, cur = nodes.get(id), guard = 0;
  while (cur && guard++ < 32) {
    a *= clamp01(cur.alpha);
    cur = cur.parentId ? nodes.get(cur.parentId) : null;
  }
  return clamp01(a);
}

export function toggleCollapse(id) {
  if (state.hierarchy.collapsedIds.has(id)) state.hierarchy.collapsedIds.delete(id);
  else state.hierarchy.collapsedIds.add(id);
  notify('layers');
}

export function selectLayer(id, additive = false) {
  if (!id) {
    state.hierarchy.selectedIds = [];
  } else if (additive) {
    const s = new Set(state.hierarchy.selectedIds);
    if (s.has(id)) s.delete(id); else s.add(id);
    state.hierarchy.selectedIds = [...s];
  } else {
    state.hierarchy.selectedIds = [id];
  }
  state.ui.dirty = true;
  notify('selection');
}

export function setLayerAlpha(layerId, alpha, commit = false, prevAlpha = null) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  const val = clamp01(alpha);
  if (commit && prevAlpha !== null && prevAlpha !== val) {
    pushUndoPatch({ op: 'update', id: layerId, prev: { alpha: prevAlpha }, next: { alpha: val } });
  }
  node.alpha = val;
  markDirty({ skipCacheRebuild: true, topic: 'alpha' });
}

export function setLayerVisible(layerId, visible) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  pushUndoPatch({ op: 'update', id: layerId, prev: { visible: node.visible }, next: { visible: !!visible } });
  node.visible = !!visible;
  markDirty({ skipCacheRebuild: true, topic: 'all' });
}

export function setLayerLocked(layerId, locked) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  pushUndoPatch({ op: 'update', id: layerId, prev: { locked: node.locked }, next: { locked: !!locked } });
  node.locked = !!locked;
  notify('layers');
}

export function setLayerName(layerId, name) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node || !name.trim()) return;
  pushUndoPatch({ op: 'update', id: layerId, prev: { name: node.name }, next: { name: name.trim() } });
  node.name = name.trim();
  notify('layers');
}

export function setLayerBlendMode(layerId, blendMode) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  pushUndoPatch({ op: 'update', id: layerId, prev: { blendMode: node.blendMode }, next: { blendMode } });
  node.blendMode = blendMode;
  markDirty({ skipCacheRebuild: true, topic: 'all' });
}

export function commitNodeSnapshot(layerId, prevSnap) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  const nextSnap = {
    transform: clone(node.transform),
    payload: clone(node.payload),
    fx: clone(node.fx),
    alpha: node.alpha,
    blendMode: node.blendMode
  };
  pushUndoPatch({ op: 'update', id: layerId, prev: prevSnap, next: nextSnap });
}

export function snapshotNode(node) {
  return {
    transform: clone(node.transform),
    payload: clone(node.payload),
    fx: clone(node.fx),
    alpha: node.alpha,
    blendMode: node.blendMode
  };
}

export function updateTransform(layerId, patch, invalidate = false) {
  const node = state.hierarchy.nodes.get(layerId);
  if (!node) return;
  Object.assign(node.transform, patch);
  if (patch.w !== undefined) node.transform.w = Math.max(8, node.transform.w);
  if (patch.h !== undefined) node.transform.h = Math.max(4, node.transform.h);
  if (invalidate) emitInvalidate({ layerId });
  markDirty({ skipCacheRebuild: !invalidate, topic: 'render' });
}

export function updateCanvasConfig(patch, recordUndo = true) {
  const prev = clone(state.canvas);
  Object.assign(state.canvas, patch);
  state.canvas.w = Math.round(clamp(state.canvas.w, 16, 8192));
  state.canvas.h = Math.round(clamp(state.canvas.h, 16, 8192));
  if (recordUndo) pushUndoPatch({ op: 'canvas', prev, next: clone(state.canvas) });
  emitInvalidate({ all: true });
  markDirty({ topic: 'all' });
}
