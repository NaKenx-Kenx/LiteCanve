export const CANVAS_PRESETS = [
  { id: 'custom', label: 'Custom', w: 1080, h: 1080 },
  { id: 'sq_1080', label: 'Square 1:1 (1080×1080)', w: 1080, h: 1080 },
  { id: 'story_9_16', label: 'Portrait 9:16 (1080×1920)', w: 1080, h: 1920 },
  { id: 'hd_16_9', label: 'HD 16:9 (1280×720)', w: 1280, h: 720 },
  { id: 'fhd_16_9', label: 'Full HD 16:9 (1920×1080)', w: 1920, h: 1080 },
  { id: 'post_4_5', label: 'Feed 4:5 (1080×1350)', w: 1080, h: 1350 },
  { id: 'banner_3_1', label: 'Banner 3:1 (1500×500)', w: 1500, h: 500 },
  { id: 'a4_print', label: 'A4 150dpi (1240×1754)', w: 1240, h: 1754 },
  { id: 'card_1050', label: 'Card (1050×600)', w: 1050, h: 600 },
  { id: 'icon_512', label: 'Icon (512×512)', w: 512, h: 512 }
];

export const BLEND_MODES = [
  'source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference',
  'exclusion', 'hue', 'saturation', 'color', 'luminosity'
];

export const SYSTEM_FONTS = [
  'Inter', 'Arial', 'Helvetica', 'Verdana', 'Trebuchet MS', 'Tahoma',
  'Georgia', 'Times New Roman', 'Palatino Linotype', 'Courier New',
  'Lucida Console', 'Impact', 'Comic Sans MS', 'system-ui'
];

export const GOOGLE_FONTS = [
  'Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Oswald',
  'Raleway', 'Nunito', 'Work Sans', 'DM Sans', 'Plus Jakarta Sans',
  'Space Grotesk', 'Syne', 'Outfit', 'Rubik', 'Barlow', 'Kanit',
  'Bebas Neue', 'Anton', 'Archivo Black', 'Teko', 'Righteous',
  'Permanent Marker', 'Bangers', 'Pacifico', 'Lobster', 'Dancing Script',
  'Great Vibes', 'Caveat', 'Satisfy', 'Sacramento', 'Shadows Into Light',
  'Playfair Display', 'Merriweather', 'Lora', 'Libre Baskerville',
  'Cormorant Garamond', 'Cinzel', 'Abril Fatface', 'DM Serif Display',
  'Fira Code', 'JetBrains Mono', 'Source Code Pro', 'IBM Plex Mono',
  'Space Mono', 'Fraunces', 'Bricolage Grotesque', 'Instrument Serif'
];

const LS_KEY = 'litecanve_shared_v1';
let uidSeq = 1;

export const uid = (p = 'l') => `${p}_${Date.now().toString(36)}_${(uidSeq++).toString(36)}`;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v) => clamp(Number.isFinite(v) ? v : 0, 0, 1);

export const rgba = (r = 0, g = 0, b = 0, a = 1) => ({
  r: Math.round(clamp(r, 0, 255)),
  g: Math.round(clamp(g, 0, 255)),
  b: Math.round(clamp(b, 0, 255)),
  a: clamp01(a)
});

export const clone = (v) => {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(clone);
  if (v instanceof Map) return new Map([...v].map(([k, val]) => [k, clone(val)]));
  if (v instanceof Set) return new Set([...v]);
  if (typeof ImageBitmap !== 'undefined' && v instanceof ImageBitmap) return v;
  if (typeof HTMLCanvasElement !== 'undefined' && v instanceof HTMLCanvasElement) return v;
  if (typeof OffscreenCanvas !== 'undefined' && v instanceof OffscreenCanvas) return v;
  const o = {};
  for (const k in v) o[k] = clone(v[k]);
  return o;
};

export const rgbaToCss = (c, mulA = 1) =>
  `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${(clamp01(c.a) * clamp01(mulA)).toFixed(3)})`;

export const rgbaToHex = (c) =>
  '#' + [c.r, c.g, c.b].map((n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('');

export const hexToRgba = (hex, a = 1) => {
  const s = String(hex || '').replace('#', '').trim();
  if (s.length === 3) {
    return rgba(parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16), a);
  }
  if (s.length >= 6) {
    return rgba(
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
      s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : a
    );
  }
  return rgba(0, 0, 0, a);
};

export const rgbToHsv = ({ r, g, b }) => {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return { h: h * 360, s: max ? d / max : 0, v: max };
};

export const hsvToRgb = (h, s, v, a = 1) => {
  const hh = ((h % 360) + 360) % 360 / 60;
  const i = Math.floor(hh), f = hh - i;
  const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const m = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return rgba(m[0] * 255, m[1] * 255, m[2] * 255, a);
};

export const sameRgb = (a, b) => a.r === b.r && a.g === b.g && a.b === b.b && Math.abs(a.a - b.a) < 0.01;

export const makeGradient = (type = 'linear', angleDeg = 135, stops = null, cx = 0.5, cy = 0.5, id = undefined) => ({
  ...(id ? { id } : {}),
  type,
  angleDeg,
  cx,
  cy,
  stops: stops || [
    { pos: 0, rgba: rgba(59, 130, 246, 1) },
    { pos: 1, rgba: rgba(16, 185, 129, 1) }
  ]
});

export const zeroFx = () => ({
  outline: {
    enabled: false, width: 4, join: 'round', mode: 'solid',
    color: rgba(15, 23, 42, 1), gradRefId: undefined,
    gradInline: makeGradient('linear', 90, [
      { pos: 0, rgba: rgba(251, 191, 36, 1) },
      { pos: 1, rgba: rgba(239, 68, 68, 1) }
    ]),
    alpha: 1
  },
  shadow: {
    enabled: false, dx: 6, dy: 8, blur: 16, spread: 0,
    color: rgba(0, 0, 0, 1), alpha: 0.45
  },
  glow: {
    enabled: false, radius: 18, intensity: 0.85,
    color: rgba(56, 189, 248, 1), alpha: 0.9
  },
  warp: {
    mode: 'none', strength: 0.4, curve: 0, segments: 24
  },
  blurPx: 0
});

export const defaultPayload = (kind) => {
  switch (kind) {
    case 'text':
      return {
        text: 'Type text',
        fontFamily: 'Inter',
        size: 72,
        bold: true,
        italic: false,
        underline: false,
        strikethrough: false,
        letterSpacing: 0,
        lineHeight: 1.2,
        align: 'center',
        fillMode: 'solid',
        fillColor: rgba(20, 24, 32, 1),
        fillGradRefId: undefined,
        fillGradInline: makeGradient('linear', 90, [
          { pos: 0, rgba: rgba(14, 165, 233, 1) },
          { pos: 1, rgba: rgba(20, 184, 166, 1) }
        ])
      };
    case 'shape':
      return {
        shapeType: 'rounded',
        cornerRadius: 24,
        fillMode: 'solid',
        fillColor: rgba(56, 163, 209, 1),
        fillGradRefId: undefined,
        fillGradInline: makeGradient('linear', 135)
      };
    case 'line':
      return {
        lineStyle: 'solid',
        startCap: 'none',
        endCap: 'arrow',
        strokeWidth: 8,
        fillMode: 'solid',
        fillColor: rgba(30, 41, 59, 1),
        fillGradRefId: undefined,
        fillGradInline: makeGradient('linear', 0)
      };
    case 'polygon':
      return {
        sides: 6,
        innerRatio: 1,
        cornerRadius: 0,
        fillMode: 'solid',
        fillColor: rgba(20, 184, 166, 1),
        fillGradRefId: undefined,
        fillGradInline: makeGradient('conic', 0)
      };
    case 'image':
      return {
        bitmap: null,
        srcName: 'image',
        naturalW: 0,
        naturalH: 0,
        objectUrl: null,
        flipX: false,
        flipY: false
      };
    default:
      return {};
  }
};

export function createInitialState() {
  const saved = loadSharedLite();
  const state = {
    canvas: {
      w: 1080,
      h: 1080,
      preset: 'sq_1080',
      bgMode: 'solid',
      bgColor: rgba(255, 255, 255, 1),
      bgGradRefId: undefined,
      bgGradInline: makeGradient('linear', 135, [
        { pos: 0, rgba: rgba(241, 245, 249, 1) },
        { pos: 1, rgba: rgba(203, 213, 225, 1) }
      ])
    },
    shared: {
      palette: saved.palette || [
        rgba(15, 23, 42, 1), rgba(255, 255, 255, 1), rgba(56, 163, 209, 1),
        rgba(20, 184, 166, 1), rgba(245, 158, 11, 1), rgba(239, 68, 68, 1),
        rgba(100, 116, 139, 1), rgba(34, 197, 94, 1)
      ],
      gradients: saved.gradients || new Map(),
      fontRegistry: saved.fontRegistry || [...SYSTEM_FONTS]
    },
    hierarchy: {
      order: [],
      nodes: new Map(),
      selectedIds: [],
      collapsedIds: new Set()
    },
    history: {
      undo: [],
      redo: [],
      limit: 30
    },
    ui: {
      zoom: 1,
      panX: 0,
      panY: 0,
      renderMode: 'idle',
      tool: 'select',
      eraserSize: 28,
      bgTolerance: 28,
      dirty: true,
      skipCacheRebuild: false,
      dirtyRects: [],
      editingTextId: null
    }
  };
  return state;
}

export const state = createInitialState();

const listeners = new Set();
const objectUrls = new Set();
const invalidationHooks = new Set();

export const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const onCacheInvalidate = (fn) => {
  invalidationHooks.add(fn);
  return () => invalidationHooks.delete(fn);
};

export const notify = (topic = 'all') => {
  for (const fn of listeners) fn(topic);
};

export const emitInvalidate = (info) => {
  for (const fn of invalidationHooks) fn(info);
};

export const registerObjectUrl = (url) => {
  if (url) objectUrls.add(url);
  return url;
};

export const revokeObjectUrl = (url) => {
  if (url && objectUrls.has(url)) {
    URL.revokeObjectURL(url);
    objectUrls.delete(url);
  }
};

export const markDirty = ({ skipCacheRebuild = false, rect = null, topic = 'render' } = {}) => {
  state.ui.dirty = true;
  if (!skipCacheRebuild) state.ui.skipCacheRebuild = false;
  else if (!state.ui.skipCacheRebuild && topic === 'alpha') state.ui.skipCacheRebuild = true;
  if (rect) state.ui.dirtyRects.push(rect);
  notify(topic);
};

export function pushUndoPatch(patch) {
  const h = state.history;
  h.undo.push(patch);
  if (h.undo.length > h.limit) h.undo.shift();
  h.redo.length = 0;
  notify('history');
}

function applyPatch(patch, dir) {
  const inv = dir === 'undo';
  switch (patch.op) {
    case 'add': {
      const nodes = patch.nodes || [patch.node];
      if (inv) {
        for (const n of nodes) state.hierarchy.nodes.delete(n.id);
        state.hierarchy.order = patch.prevOrder.slice();
        state.hierarchy.selectedIds = patch.prevSel.slice();
      } else {
        for (const n of nodes) state.hierarchy.nodes.set(n.id, clone(n));
        state.hierarchy.order = patch.nextOrder.slice();
        state.hierarchy.selectedIds = nodes.map((n) => n.id);
      }
      break;
    }
    case 'delete': {
      if (inv) {
        for (const n of patch.nodes) state.hierarchy.nodes.set(n.id, clone(n));
        state.hierarchy.order = patch.prevOrder.slice();
        state.hierarchy.selectedIds = patch.prevSel.slice();
      } else {
        for (const n of patch.nodes) state.hierarchy.nodes.delete(n.id);
        state.hierarchy.order = patch.nextOrder.slice();
        state.hierarchy.selectedIds = [];
      }
      break;
    }
    case 'reorder': {
      state.hierarchy.order = (inv ? patch.prevOrder : patch.nextOrder).slice();
      const map = inv ? patch.prevMeta : patch.nextMeta;
      for (const [id, m] of Object.entries(map)) {
        const node = state.hierarchy.nodes.get(id);
        if (node) { node.parentId = m.parentId; node.depth = m.depth; }
      }
      break;
    }
    case 'update': {
      const node = state.hierarchy.nodes.get(patch.id);
      if (!node) break;
      const snap = inv ? patch.prev : patch.next;
      Object.assign(node, clone(snap));
      emitInvalidate({ layerId: patch.id });
      break;
    }
    case 'canvas': {
      Object.assign(state.canvas, clone(inv ? patch.prev : patch.next));
      emitInvalidate({ all: true });
      break;
    }
    default: break;
  }
  state.ui.skipCacheRebuild = false;
  state.ui.dirty = true;
  notify('all');
}

export function undo() {
  const p = state.history.undo.pop();
  if (!p) return false;
  state.history.redo.push(p);
  applyPatch(p, 'undo');
  return true;
}

export function redo() {
  const p = state.history.redo.pop();
  if (!p) return false;
  state.history.undo.push(p);
  applyPatch(p, 'redo');
  return true;
}

export function persistLocalStorageLite() {
  try {
    const data = {
      palette: state.shared.palette.slice(0, 64),
      gradients: [...state.shared.gradients.entries()].slice(0, 40),
      fontRegistry: state.shared.fontRegistry.slice(0, 80)
    };
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch { }
}

function loadSharedLite() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return {
      palette: Array.isArray(parsed.palette) ? parsed.palette : null,
      gradients: Array.isArray(parsed.gradients) ? new Map(parsed.gradients) : null,
      fontRegistry: Array.isArray(parsed.fontRegistry) ? parsed.fontRegistry : null
    };
  } catch {
    return {};
  }
}

export const getSelectedNode = () => {
  const id = state.hierarchy.selectedIds[0];
  return id ? state.hierarchy.nodes.get(id) || null : null;
};

export function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36);
}
