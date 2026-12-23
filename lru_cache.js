import { hashStr, onCacheInvalidate } from './state.js';

const memGB = typeof navigator !== 'undefined' ? (navigator.deviceMemory || 4) : 4;
const MAX_ENTRIES = memGB <= 2 ? 24 : 64;
const MAX_BYTES = (memGB <= 2 ? 32 : 96) * 1024 * 1024;

export class LayerLRUCache {
  constructor(maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.map = new Map();
    this.bytes = 0;
  }

  quantizeScale(s) {
    if (s <= 0.6) return 0.5;
    if (s <= 1.25) return 1;
    if (s <= 2.2) return 2;
    return Math.min(4, Math.round(s * 2) / 2);
  }

  makeKey(node, gradients, scale, lod) {
    const p = node.payload;
    const contentRaw = JSON.stringify([
      node.kind, node.transform.w | 0, node.transform.h | 0,
      p.text, p.fontFamily, p.size, p.bold, p.italic, p.underline, p.strikethrough,
      p.letterSpacing, p.lineHeight, p.align, p.fillMode, p.fillColor, p.fillGradRefId,
      p.fillGradRefId ? gradients.get(p.fillGradRefId) : p.fillGradInline,
      p.shapeType, p.cornerRadius, p.lineStyle, p.startCap, p.endCap, p.strokeWidth,
      p.sides, p.innerRatio, p.flipX, p.flipY, p.rev || 0, p.naturalW, p.naturalH
    ]);
    const fxRaw = JSON.stringify([
      node.fx,
      node.fx.outline?.gradRefId ? gradients.get(node.fx.outline.gradRefId) : null
    ]);
    const refs = [p.fillGradRefId, node.fx.outline?.gradRefId].filter(Boolean);
    return {
      key: `${node.id}|${hashStr(contentRaw)}|${hashStr(fxRaw)}|${this.quantizeScale(scale)}|${lod}`,
      layerId: node.id,
      refs
    };
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return null;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value, meta) {
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.map.delete(key);
    }
    const c = value.canvas;
    const estBytes = Math.max(1024, (c.width || 1) * (c.height || 1) * 4);
    this.map.set(key, { value, bytes: estBytes, layerId: meta.layerId, refs: meta.refs });
    this.bytes += estBytes;
    while (this.map.size > this.maxEntries || (this.bytes > this.maxBytes && this.map.size > 1)) {
      const oldestKey = this.map.keys().next().value;
      const oldest = this.map.get(oldestKey);
      this.bytes -= oldest.bytes;
      this.map.delete(oldestKey);
    }
  }

  invalidateLayer(layerId) {
    for (const [k, v] of this.map) {
      if (v.layerId === layerId) {
        this.bytes -= v.bytes;
        this.map.delete(k);
      }
    }
  }

  invalidateByGradRef(gradRefId) {
    for (const [k, v] of this.map) {
      if (v.refs.includes(gradRefId)) {
        this.bytes -= v.bytes;
        this.map.delete(k);
      }
    }
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }
}

export const lruCache = new LayerLRUCache();

onCacheInvalidate((info) => {
  if (!info || info.all) lruCache.clear();
  else if (info.layerId) lruCache.invalidateLayer(info.layerId);
  else if (info.gradRefId) lruCache.invalidateByGradRef(info.gradRefId);
});
