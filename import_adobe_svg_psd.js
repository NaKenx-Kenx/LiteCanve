import { state, clamp01, rgba, hexToRgba, makeGradient, registerObjectUrl } from './state.js';
import { buildLayerNode, appendLayers, createLayer } from './hierarchy.js';
import { saveSharedGradient } from './shared_color_gradients.js';

const PSD_BLEND = {
  norm: 'source-over', mul: 'multiply', scrn: 'screen', over: 'overlay',
  dark: 'darken', lite: 'lighten', div: 'color-dodge', idiv: 'color-burn',
  hLit: 'hard-light', sLit: 'soft-light', diff: 'difference', smud: 'exclusion',
  hue: 'hue', sat: 'saturation', colr: 'color', lum: 'luminosity'
};

function parseCssColor(str, fallback = rgba(0, 0, 0, 1)) {
  if (!str || str === 'none' || str === 'transparent') return null;
  const s = str.trim();
  if (s.startsWith('#')) return hexToRgba(s, 1);
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const parts = m[1].split(',').map((v) => parseFloat(v.trim()));
    return rgba(parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] !== undefined ? parts[3] : 1);
  }
  const probe = document.createElement('canvas').getContext('2d');
  probe.fillStyle = '#010203';
  probe.fillStyle = s;
  if (probe.fillStyle.startsWith('#')) return hexToRgba(probe.fillStyle, 1);
  return fallback;
}

function getSvgAttr(el, name) {
  const inline = el.style?.[name];
  if (inline) return inline;
  return el.getAttribute(name);
}

function parseTransform(tfStr) {
  let tx = 0, ty = 0, sx = 1, sy = 1, rot = 0;
  if (!tfStr) return { tx, ty, sx, sy, rot };
  const re = /(translate|scale|rotate)\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(tfStr))) {
    const vals = m[2].split(/[\s,]+/).map(Number);
    if (m[1] === 'translate') { tx += vals[0] || 0; ty += vals[1] || 0; }
    else if (m[1] === 'scale') { sx *= vals[0] ?? 1; sy *= vals[1] ?? vals[0] ?? 1; }
    else if (m[1] === 'rotate') { rot += vals[0] || 0; }
  }
  return { tx, ty, sx, sy, rot };
}

function rasterizeSvgElement(el, vbW, vbH, defsXml) {
  const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="${vbW}" height="${vbH}"><defs>${defsXml}</defs>${el.outerHTML}</svg>`;
  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url = registerObjectUrl(URL.createObjectURL(blob));
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(vbW));
      c.height = Math.max(1, Math.round(vbH));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve({ canvas: c, url });
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function trimCanvasAlpha(src) {
  const w = src.width, h = src.height;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 2) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const tw = maxX - minX + 1, th = maxY - minY + 1;
  const c = document.createElement('canvas');
  c.width = tw; c.height = th;
  c.getContext('2d').drawImage(src, minX, minY, tw, th, 0, 0, tw, th);
  return { canvas: c, x: minX, y: minY, w: tw, h: th };
}

export async function parseSvgToLiteLayers(svgText, fileName = 'graphic.svg') {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') throw new Error('Invalid SVG file');

  const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const svgW = vb.length === 4 && vb[2] > 0 ? vb[2] : (parseFloat(root.getAttribute('width')) || state.canvas.w);
  const svgH = vb.length === 4 && vb[3] > 0 ? vb[3] : (parseFloat(root.getAttribute('height')) || state.canvas.h);
  const fit = Math.min(1, (Math.min(state.canvas.w, state.canvas.h) * 0.85) / Math.max(svgW, svgH));
  const offX = (state.canvas.w - svgW * fit) / 2;
  const offY = (state.canvas.h - svgH * fit) / 2;

  const gradMap = new Map();
  const defsEl = root.querySelector('defs');
  const defsXml = defsEl ? defsEl.innerHTML : '';
  root.querySelectorAll('linearGradient, radialGradient').forEach((gEl) => {
    const id = gEl.getAttribute('id');
    if (!id) return;
    const isRad = gEl.tagName.toLowerCase() === 'radialGradient';
    const stops = [...gEl.querySelectorAll('stop')].map((st) => {
      const offRaw = st.getAttribute('offset') || '0';
      const pos = offRaw.endsWith('%') ? parseFloat(offRaw) / 100 : parseFloat(offRaw);
      const col = parseCssColor(getSvgAttr(st, 'stop-color') || '#000') || rgba(0, 0, 0, 1);
      const op = parseFloat(getSvgAttr(st, 'stop-opacity') ?? '1');
      col.a = clamp01(Number.isFinite(op) ? op : 1);
      return { pos: clamp01(Number.isFinite(pos) ? pos : 0), rgba: col };
    });
    if (stops.length < 2) return;
    let angle = 90;
    if (!isRad) {
      const x1 = parseFloat(gEl.getAttribute('x1') ?? 0), y1 = parseFloat(gEl.getAttribute('y1') ?? 0);
      const x2 = parseFloat(gEl.getAttribute('x2') ?? 1), y2 = parseFloat(gEl.getAttribute('y2') ?? 0);
      angle = (Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI + 90 + 360) % 360;
    }
    const def = makeGradient(isRad ? 'radial' : 'linear', angle, stops,
      parseFloat(gEl.getAttribute('cx') ?? 0.5) || 0.5,
      parseFloat(gEl.getAttribute('cy') ?? 0.5) || 0.5);
    gradMap.set(id, saveSharedGradient(def));
  });

  const layers = [];
  const resolveSvgPaint = (val) => {
    if (!val || val === 'none') return { mode: 'none' };
    const urlM = String(val).match(/url\(#([^)]+)\)/);
    if (urlM && gradMap.has(urlM[1])) return { mode: 'shared_grad', gradRefId: gradMap.get(urlM[1]) };
    const col = parseCssColor(val);
    return col ? { mode: 'solid', color: col } : { mode: 'none' };
  };

  async function walk(parent, accTf, groupId) {
    for (const el of parent.children) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'metadata') continue;
      const tf = parseTransform(el.getAttribute('transform'));
      const curTf = {
        tx: accTf.tx + tf.tx * accTf.sx,
        ty: accTf.ty + tf.ty * accTf.sy,
        sx: accTf.sx * tf.sx,
        sy: accTf.sy * tf.sy,
        rot: accTf.rot + tf.rot
      };
      const op = clamp01(parseFloat(getSvgAttr(el, 'opacity') ?? '1'));
      const fillSpec = resolveSvgPaint(getSvgAttr(el, 'fill') ?? (tag === 'line' ? 'none' : '#000000'));
      const strokeSpec = resolveSvgPaint(getSvgAttr(el, 'stroke'));
      const strokeW = parseFloat(getSvgAttr(el, 'stroke-width') ?? '0') || 0;
      const name = el.getAttribute('id') || `${fileName.replace(/\.svg$/i, '')}_${tag}`;

      if (tag === 'g') {
        await walk(el, curTf, groupId);
        continue;
      }

      if (tag === 'rect') {
        const x = (parseFloat(el.getAttribute('x')) || 0) * curTf.sx + curTf.tx;
        const y = (parseFloat(el.getAttribute('y')) || 0) * curTf.sy + curTf.ty;
        const w = (parseFloat(el.getAttribute('width')) || 100) * curTf.sx;
        const h = (parseFloat(el.getAttribute('height')) || 100) * curTf.sy;
        const rx = (parseFloat(el.getAttribute('rx')) || 0) * fit;
        const node = buildLayerNode('shape', {
          shapeType: rx > 0 ? 'rounded' : 'rect',
          cornerRadius: rx,
          fillMode: fillSpec.mode === 'shared_grad' ? 'grad' : fillSpec.mode,
          fillColor: fillSpec.color || rgba(0, 0, 0, 1),
          fillGradRefId: fillSpec.gradRefId
        }, {
          name, alpha: op, parentId: groupId,
          x: offX + x * fit, y: offY + y * fit,
          w: Math.max(8, w * fit), h: Math.max(8, h * fit), rotDeg: curTf.rot
        });
        if (strokeSpec.mode !== 'none' && strokeW > 0) {
          node.fx.outline = {
            ...node.fx.outline, enabled: true, width: strokeW * fit,
            mode: strokeSpec.mode === 'shared_grad' ? 'grad' : 'solid',
            color: strokeSpec.color || rgba(0, 0, 0, 1), gradRefId: strokeSpec.gradRefId
          };
        }
        layers.push(node);
      } else if (tag === 'circle' || tag === 'ellipse') {
        const cx = (parseFloat(el.getAttribute('cx')) || 0) * curTf.sx + curTf.tx;
        const cy = (parseFloat(el.getAttribute('cy')) || 0) * curTf.sy + curTf.ty;
        const rx = (parseFloat(tag === 'circle' ? el.getAttribute('r') : el.getAttribute('rx')) || 50) * curTf.sx;
        const ry = (parseFloat(tag === 'circle' ? el.getAttribute('r') : el.getAttribute('ry')) || rx) * curTf.sy;
        const node = buildLayerNode('shape', {
          shapeType: tag === 'circle' ? 'circle' : 'ellipse',
          fillMode: fillSpec.mode === 'shared_grad' ? 'grad' : fillSpec.mode,
          fillColor: fillSpec.color || rgba(0, 0, 0, 1),
          fillGradRefId: fillSpec.gradRefId
        }, {
          name, alpha: op, parentId: groupId,
          x: offX + (cx - rx) * fit, y: offY + (cy - ry) * fit,
          w: Math.max(8, rx * 2 * fit), h: Math.max(8, ry * 2 * fit), rotDeg: curTf.rot
        });
        if (strokeSpec.mode !== 'none' && strokeW > 0) {
          node.fx.outline = {
            ...node.fx.outline, enabled: true, width: strokeW * fit,
            mode: strokeSpec.mode === 'shared_grad' ? 'grad' : 'solid',
            color: strokeSpec.color || rgba(0, 0, 0, 1), gradRefId: strokeSpec.gradRefId
          };
        }
        layers.push(node);
      } else if (tag === 'line') {
        const x1 = (parseFloat(el.getAttribute('x1')) || 0) * curTf.sx + curTf.tx;
        const y1 = (parseFloat(el.getAttribute('y1')) || 0) * curTf.sy + curTf.ty;
        const x2 = (parseFloat(el.getAttribute('x2')) || 100) * curTf.sx + curTf.tx;
        const y2 = (parseFloat(el.getAttribute('y2')) || 0) * curTf.sy + curTf.ty;
        const len = Math.max(12, Math.hypot(x2 - x1, y2 - y1) * fit);
        const ang = (Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI) + curTf.rot;
        const mx = offX + ((x1 + x2) / 2) * fit;
        const my = offY + ((y1 + y2) / 2) * fit;
        const sw = Math.max(2, (strokeW || 4) * fit);
        layers.push(buildLayerNode('line', {
          strokeWidth: sw, startCap: 'none', endCap: 'none',
          fillMode: strokeSpec.mode === 'shared_grad' ? 'grad' : 'solid',
          fillColor: strokeSpec.color || rgba(0, 0, 0, 1), fillGradRefId: strokeSpec.gradRefId
        }, { name, alpha: op, x: mx - len / 2, y: my - sw, w: len, h: Math.max(20, sw * 2), rotDeg: ang }));
      } else if (tag === 'text') {
        const txt = (el.textContent || '').trim();
        if (!txt) continue;
        const x = (parseFloat(el.getAttribute('x')) || 0) * curTf.sx + curTf.tx;
        const y = (parseFloat(el.getAttribute('y')) || 40) * curTf.sy + curTf.ty;
        const fs = Math.max(10, (parseFloat(getSvgAttr(el, 'font-size')) || 36) * fit);
        const fam = (getSvgAttr(el, 'font-family') || 'Inter').split(',')[0].replace(/['"]/g, '').trim();
        const estW = Math.max(120, txt.length * fs * 0.62);
        layers.push(buildLayerNode('text', {
          text: txt, fontFamily: fam, size: Math.round(fs),
          bold: /bold|[6-9]00/i.test(String(getSvgAttr(el, 'font-weight') || '')),
          italic: /italic/i.test(String(getSvgAttr(el, 'font-style') || '')),
          align: getSvgAttr(el, 'text-anchor') === 'middle' ? 'center' : getSvgAttr(el, 'text-anchor') === 'end' ? 'right' : 'left',
          fillMode: fillSpec.mode === 'shared_grad' ? 'grad' : 'solid',
          fillColor: fillSpec.color || rgba(15, 23, 42, 1), fillGradRefId: fillSpec.gradRefId
        }, { name, alpha: op, x: offX + x * fit, y: offY + (y - fs * 0.9) * fit, w: estW, h: Math.round(fs * 1.4), rotDeg: curTf.rot }));
      } else if (tag === 'path' || tag === 'polygon' || tag === 'polyline' || tag === 'image') {
        const ras = await rasterizeSvgElement(el, svgW, svgH, defsXml);
        if (!ras) continue;
        const trimmed = trimCanvasAlpha(ras.canvas);
        if (!trimmed) continue;
        layers.push(buildLayerNode('image', {
          bitmap: trimmed.canvas, srcName: `${name}.svg`,
          naturalW: trimmed.w, naturalH: trimmed.h, objectUrl: ras.url
        }, {
          name, alpha: op, fit: false,
          x: offX + trimmed.x * fit, y: offY + trimmed.y * fit,
          w: Math.max(8, trimmed.w * fit), h: Math.max(8, trimmed.h * fit)
        }));
      }
    }
  }

  await walk(root, { tx: 0, ty: 0, sx: 1, sy: 1, rot: 0 }, null);
  return layers;
}

function readAscii(dv, pos, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(dv.getUint8(pos + i));
  return s;
}

function decodePackBits(src, start, byteLen, expectedLen) {
  const out = new Uint8Array(expectedLen);
  let p = start, end = start + byteLen, o = 0;
  while (p < end && o < expectedLen) {
    const n = (src[p++] << 24) >> 24;
    if (n >= 0) {
      const cnt = n + 1;
      for (let i = 0; i < cnt && p < end && o < expectedLen; i++) out[o++] = src[p++];
    } else if (n > -128) {
      const cnt = 1 - n;
      const val = src[p++];
      for (let i = 0; i < cnt && o < expectedLen; i++) out[o++] = val;
    }
  }
  return out;
}

function decodeChannel(bytes, dv, pos, expectedLen, rowCount) {
  const comp = dv.getUint16(pos);
  pos += 2;
  if (comp === 0) {
    return bytes.subarray(pos, pos + expectedLen);
  }
  if (comp === 1) {
    const out = new Uint8Array(expectedLen);
    const rowLens = [];
    for (let r = 0; r < rowCount; r++) { rowLens.push(dv.getUint16(pos)); pos += 2; }
    const rowStride = expectedLen / Math.max(1, rowCount);
    let o = 0;
    for (let r = 0; r < rowCount; r++) {
      const row = decodePackBits(bytes, pos, rowLens[r], rowStride);
      out.set(row, o);
      o += rowStride;
      pos += rowLens[r];
    }
    return out;
  }
  return null;
}

function channelsToCanvas(w, h, chMap, colorMode) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const n = w * h;
  const rCh = chMap.get(0), gCh = chMap.get(1), bCh = chMap.get(2), aCh = chMap.get(-1);
  for (let i = 0; i < n; i++) {
    if (colorMode === 1) {
      const v = rCh ? rCh[i] : 0;
      d[i * 4] = v; d[i * 4 + 1] = v; d[i * 4 + 2] = v;
    } else {
      d[i * 4] = rCh ? rCh[i] : 0;
      d[i * 4 + 1] = gCh ? gCh[i] : (rCh ? rCh[i] : 0);
      d[i * 4 + 2] = bCh ? bCh[i] : (rCh ? rCh[i] : 0);
    }
    d[i * 4 + 3] = aCh ? aCh[i] : 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export async function parsePsdToLiteLayers(buffer, fileName = 'file.psd') {
  const dv = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (readAscii(dv, 0, 4) !== '8BPS') throw new Error('Not a valid PSD file (missing 8BPS signature)');
  const version = dv.getUint16(4);
  if (version !== 1) throw new Error('PSB large format not supported in Lite parser');
  const docChannels = dv.getUint16(12);
  const docH = dv.getUint32(14);
  const docW = dv.getUint32(18);
  const depth = dv.getUint16(22);
  const colorMode = dv.getUint16(24);
  if (depth !== 8) throw new Error(`Only 8-bit PSD supported (got ${depth}-bit)`);

  let p = 26;
  const colorModeLen = dv.getUint32(p); p += 4 + colorModeLen;
  const imgResLen = dv.getUint32(p); p += 4 + imgResLen;
  const layerMaskLen = dv.getUint32(p); p += 4;
  const layerMaskEnd = p + layerMaskLen;

  const fit = Math.min(1, (Math.min(state.canvas.w, state.canvas.h) * 0.85) / Math.max(docW, docH));
  const offX = (state.canvas.w - docW * fit) / 2;
  const offY = (state.canvas.h - docH * fit) / 2;
  const layers = [];

  if (layerMaskLen > 8 && (colorMode === 3 || colorMode === 1)) {
    const layerInfoLen = dv.getUint32(p); p += 4;
    if (layerInfoLen > 0) {
      let layerCount = dv.getInt16(p); p += 2;
      layerCount = Math.abs(layerCount);
      const recs = [];
      for (let i = 0; i < layerCount && p < layerMaskEnd; i++) {
        const top = dv.getInt32(p); p += 4;
        const left = dv.getInt32(p); p += 4;
        const bottom = dv.getInt32(p); p += 4;
        const right = dv.getInt32(p); p += 4;
        const numCh = dv.getUint16(p); p += 2;
        const chInfo = [];
        for (let c = 0; c < numCh; c++) {
          const cid = dv.getInt16(p); p += 2;
          const clen = dv.getUint32(p); p += 4;
          chInfo.push({ id: cid, len: clen });
        }
        p += 4;
        const blendKey = readAscii(dv, p, 4); p += 4;
        const opacity = dv.getUint8(p++);
        p++;
        const flags = dv.getUint8(p++);
        p++;
        const extraLen = dv.getUint32(p); p += 4;
        const extraStart = p;
        const maskLen = dv.getUint32(p); p += 4 + maskLen;
        const brLen = dv.getUint32(p); p += 4 + brLen;
        const nameLen = dv.getUint8(p++);
        const name = readAscii(dv, p, nameLen).trim() || `PSD Layer ${i + 1}`;
        p = extraStart + extraLen;
        recs.push({ top, left, bottom, right, chInfo, blendKey, opacity, visible: (flags & 2) === 0, name });
      }
      for (const r of recs) {
        const w = r.right - r.left, h = r.bottom - r.top;
        const chMap = new Map();
        let failed = false;
        for (const ch of r.chInfo) {
          const chStart = p;
          p += ch.len;
          if (w <= 0 || h <= 0 || (ch.id !== -1 && ch.id < 0)) continue;
          const dec = decodeChannel(bytes, dv, chStart, w * h, h);
          if (!dec) { failed = true; break; }
          chMap.set(ch.id, dec);
        }
        if (failed || w <= 0 || h <= 0 || !chMap.size) continue;
        const canvas = channelsToCanvas(w, h, chMap, colorMode);
        layers.push(buildLayerNode('image', {
          bitmap: canvas, srcName: `${fileName}:${r.name}`, naturalW: w, naturalH: h
        }, {
          name: r.name, visible: r.visible, alpha: clamp01(r.opacity / 255),
          blendMode: PSD_BLEND[r.blendKey] || 'source-over', fit: false,
          x: offX + r.left * fit, y: offY + r.top * fit,
          w: Math.max(4, w * fit), h: Math.max(4, h * fit)
        }));
      }
    }
  }

  if (layers.length) return layers;

  p = layerMaskEnd;
  if (p + 2 < bytes.length) {
    const comp = dv.getUint16(p); p += 2;
    const n = docW * docH;
    const chMap = new Map();
    if (comp === 0) {
      for (let c = 0; c < Math.min(4, docChannels); c++) {
        chMap.set(c === 3 ? -1 : c, bytes.subarray(p + c * n, p + (c + 1) * n));
      }
    } else if (comp === 1) {
      const rowLens = [];
      for (let i = 0; i < docH * docChannels; i++) { rowLens.push(dv.getUint16(p)); p += 2; }
      for (let c = 0; c < docChannels; c++) {
        const out = new Uint8Array(n);
        let o = 0;
        for (let r = 0; r < docH; r++) {
          const rl = rowLens[c * docH + r];
          out.set(decodePackBits(bytes, p, rl, docW), o);
          p += rl; o += docW;
        }
        if (c < 3 || c === 3) chMap.set(c === 3 ? -1 : c, out);
      }
    }
    if (chMap.size) {
      const c = channelsToCanvas(docW, docH, chMap, colorMode);
      return [buildLayerNode('image', {
        bitmap: c, srcName: fileName, naturalW: docW, naturalH: docH
      }, { name: fileName.replace(/\.psd$/i, '') })];
    }
  }
  throw new Error('Unsupported PSD compression/color mode');
}

export async function importDeviceFiles(fileList, onStatus = () => {}) {
  const files = [...fileList];
  let imported = 0;
  for (const file of files) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    try {
      if (['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif'].includes(ext)) {
        const url = registerObjectUrl(URL.createObjectURL(file));
        let bmp;
        try {
          bmp = await createImageBitmap(file);
        } catch {
          bmp = await new Promise((res, rej) => {
            const img = new Image();
            img.onload = () => res(img);
            img.onerror = rej;
            img.src = url;
          });
        }
        createLayer('image', {
          bitmap: bmp, srcName: file.name,
          naturalW: bmp.width, naturalH: bmp.height, objectUrl: url
        }, { name: file.name.replace(/\.[^.]+$/, '') });
        imported++;
        onStatus(`Imported ${file.name}`);
      } else if (ext === 'svg') {
        const txt = await file.text();
        const nodes = await parseSvgToLiteLayers(txt, file.name);
        if (nodes.length) { appendLayers(nodes); imported += nodes.length; }
        onStatus(`Imported ${nodes.length} SVG layer(s)`);
      } else if (ext === 'psd') {
        const buf = await file.arrayBuffer();
        const nodes = await parsePsdToLiteLayers(buf, file.name);
        if (nodes.length) { appendLayers(nodes); imported += nodes.length; }
        onStatus(`Imported ${nodes.length} PSD layer(s)`);
      } else {
        onStatus(`Unsupported file: .${ext}`);
      }
    } catch (err) {
      onStatus(`Import error (${file.name}): ${err.message}`);
    }
  }
  return imported;
}
