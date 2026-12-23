import { clamp, clamp01, rgbaToCss } from './state.js';
import { resolveFillPaint, resolveOutlinePaint } from './shared_color_gradients.js';

export function createSurface(w, h) {
  const cw = Math.max(1, Math.ceil(w));
  const ch = Math.max(1, Math.ceil(h));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  return { canvas: c, ctx: c.getContext('2d') };
}

export function computeFxPadding(fx, w, h, lod = 'full') {
  let pad = 4;
  if (fx.outline?.enabled) pad = Math.max(pad, fx.outline.width + 6);
  if (fx.warp?.mode && fx.warp.mode !== 'none' && lod !== 'drag') {
    const str = Math.abs(fx.warp.strength || 0) + Math.abs(fx.warp.curve || 0);
    pad = Math.max(pad, Math.ceil(Math.max(w, h) * 0.28 * Math.max(0.25, str)) + 16);
  }
  if (lod !== 'drag') {
    if (fx.glow?.enabled) pad += Math.ceil((fx.glow.radius || 0) * 1.8) + 4;
    if (fx.shadow?.enabled) {
      const sp = Math.max(0, fx.shadow.spread || 0);
      pad += Math.ceil(Math.max(Math.abs(fx.shadow.dx || 0), Math.abs(fx.shadow.dy || 0)) + (fx.shadow.blur || 0) * 1.8 + sp) + 4;
    }
    if (fx.blurPx > 0) pad += Math.ceil(fx.blurPx * 2.2);
  }
  return Math.min(240, pad);
}

export function buildGeometryPath(kind, payload, w, h) {
  const path = new Path2D();
  if (kind === 'shape') {
    const type = payload.shapeType || 'rounded';
    if (type === 'circle' || type === 'ellipse') {
      path.ellipse(w / 2, h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    } else if (type === 'triangle') {
      path.moveTo(w / 2, 0); path.lineTo(w, h); path.lineTo(0, h); path.closePath();
    } else if (type === 'diamond') {
      path.moveTo(w / 2, 0); path.lineTo(w, h / 2); path.lineTo(w / 2, h); path.lineTo(0, h / 2); path.closePath();
    } else if (type === 'rect') {
      path.rect(0, 0, w, h);
    } else {
      const r = clamp(payload.cornerRadius ?? 20, 0, Math.min(w, h) / 2);
      if (path.roundRect) path.roundRect(0, 0, w, h, r);
      else path.rect(0, 0, w, h);
    }
  } else if (kind === 'polygon') {
    const sides = Math.max(3, Math.min(24, Math.round(payload.sides ?? 6)));
    const inner = clamp(payload.innerRatio ?? 1, 0.12, 1);
    const isStar = inner < 0.99;
    const pts = [];
    const total = isStar ? sides * 2 : sides;
    const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2;
    for (let i = 0; i < total; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI * 2) / total;
      const mul = isStar && i % 2 === 1 ? inner : 1;
      pts.push({ x: cx + Math.cos(ang) * rx * mul, y: cy + Math.sin(ang) * ry * mul });
    }
    const cr = clamp(payload.cornerRadius ?? 0, 0, Math.min(w, h) * 0.25);
    if (cr > 0.5) {
      for (let i = 0; i < pts.length; i++) {
        const p0 = pts[(i - 1 + pts.length) % pts.length];
        const p1 = pts[i];
        const p2 = pts[(i + 1) % pts.length];
        const v1x = p0.x - p1.x, v1y = p0.y - p1.y;
        const v2x = p2.x - p1.x, v2y = p2.y - p1.y;
        const l1 = Math.hypot(v1x, v1y) || 1, l2 = Math.hypot(v2x, v2y) || 1;
        const rr = Math.min(cr, l1 * 0.4, l2 * 0.4);
        const sx = p1.x + (v1x / l1) * rr, sy = p1.y + (v1y / l1) * rr;
        const ex = p1.x + (v2x / l2) * rr, ey = p1.y + (v2y / l2) * rr;
        if (i === 0) path.moveTo(sx, sy); else path.lineTo(sx, sy);
        path.quadraticCurveTo(p1.x, p1.y, ex, ey);
      }
      path.closePath();
    } else {
      path.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) path.lineTo(pts[i].x, pts[i].y);
      path.closePath();
    }
  } else if (kind === 'line') {
    const cy = h / 2;
    path.moveTo(4, cy);
    path.lineTo(Math.max(5, w - 4), cy);
  }
  return path;
}

function drawLineCap(ctx, cap, x, y, dir, size, paint) {
  if (!cap || cap === 'none') return;
  ctx.save();
  ctx.fillStyle = paint;
  ctx.strokeStyle = paint;
  ctx.translate(x, y);
  ctx.scale(dir, 1);
  if (cap === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-size * 2.2, -size * 1.15);
    ctx.lineTo(-size * 2.2, size * 1.15);
    ctx.closePath();
    ctx.fill();
  } else if (cap === 'dot') {
    ctx.beginPath();
    ctx.arc(-size * 0.5, 0, size * 0.9, 0, Math.PI * 2);
    ctx.fill();
  } else if (cap === 'bar') {
    ctx.fillRect(-size * 0.35, -size * 1.4, size * 0.7, size * 2.8);
  }
  ctx.restore();
}

export function renderVectorOrImageContent(st, layer, scale, lod) {
  const w = Math.max(1, layer.transform.w);
  const h = Math.max(1, layer.transform.h);
  const pad = computeFxPadding(layer.fx, w, h, lod);
  const surf = createSurface((w + pad * 2) * scale, (h + pad * 2) * scale);
  const ctx = surf.ctx;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(pad, pad);
  const bounds = { x: 0, y: 0, w, h };

  if (layer.kind === 'image') {
    const p = layer.payload;
    const src = p.bitmap;
    if (src) {
      ctx.save();
      if (p.flipX || p.flipY) {
        ctx.translate(p.flipX ? w : 0, p.flipY ? h : 0);
        ctx.scale(p.flipX ? -1 : 1, p.flipY ? -1 : 1);
      }
      ctx.drawImage(src, 0, 0, w, h);
      ctx.restore();
    }
    if (layer.fx.outline?.enabled && layer.fx.outline.alpha > 0) {
      const sp = resolveOutlinePaint(st, layer.fx.outline, ctx, bounds);
      ctx.save();
      ctx.globalAlpha = clamp01(layer.fx.outline.alpha);
      ctx.strokeStyle = sp;
      ctx.lineWidth = layer.fx.outline.width;
      ctx.lineJoin = layer.fx.outline.join || 'round';
      ctx.strokeRect(0, 0, w, h);
      ctx.restore();
    }
  } else if (layer.kind === 'line') {
    const p = layer.payload;
    const paint = resolveFillPaint(st, p, ctx, bounds) || rgbaToCss({ r: 20, g: 24, b: 32, a: 1 });
    const sw = Math.max(1, p.strokeWidth ?? 6);
    const cy = h / 2;
    const sx = p.startCap && p.startCap !== 'none' ? sw * 1.4 : 2;
    const ex = w - (p.endCap && p.endCap !== 'none' ? sw * 1.4 : 2);
    if (layer.fx.outline?.enabled && layer.fx.outline.alpha > 0) {
      const op = resolveOutlinePaint(st, layer.fx.outline, ctx, bounds);
      ctx.save();
      ctx.globalAlpha = clamp01(layer.fx.outline.alpha);
      ctx.strokeStyle = op;
      ctx.lineWidth = sw + layer.fx.outline.width * 2;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(Math.max(sx + 1, ex), cy); ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.strokeStyle = paint;
    ctx.lineWidth = sw;
    ctx.lineCap = p.lineStyle === 'dotted' ? 'round' : 'butt';
    if (p.lineStyle === 'dashed') ctx.setLineDash([sw * 2.5, sw * 1.5]);
    else if (p.lineStyle === 'dotted') ctx.setLineDash([sw * 0.2, sw * 1.8]);
    ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(Math.max(sx + 1, ex), cy); ctx.stroke();
    ctx.restore();
    drawLineCap(ctx, p.startCap, 2, cy, -1, sw, paint);
    drawLineCap(ctx, p.endCap, w - 2, cy, 1, sw, paint);
  } else {
    const path = buildGeometryPath(layer.kind, layer.payload, w, h);
    const fillPaint = resolveFillPaint(st, layer.payload, ctx, bounds);
    if (fillPaint) {
      ctx.fillStyle = fillPaint;
      ctx.fill(path);
    }
    if (layer.fx.outline?.enabled && layer.fx.outline.alpha > 0) {
      const sp = resolveOutlinePaint(st, layer.fx.outline, ctx, bounds);
      ctx.save();
      ctx.globalAlpha = clamp01(layer.fx.outline.alpha);
      ctx.strokeStyle = sp;
      ctx.lineWidth = Math.max(0.5, layer.fx.outline.width);
      ctx.lineJoin = layer.fx.outline.join || 'round';
      ctx.stroke(path);
      ctx.restore();
    }
  }
  ctx.restore();
  return { canvas: surf.canvas, pad, scale };
}

export function applyWarpIfNeeded(contentSurf, warp, scale, lod = 'full') {
  if (!warp || warp.mode === 'none' || lod === 'drag') return contentSurf;
  const src = contentSurf.canvas;
  const w = src.width, h = src.height;
  const str = clamp(warp.strength ?? 0, -1, 1);
  const crv = clamp(warp.curve ?? 0, -1, 1);
  if (Math.abs(str) < 0.005 && Math.abs(crv) < 0.005) return contentSurf;

  const out = createSurface(w, h);
  const octx = out.ctx;
  const segs = clamp(Math.round(warp.segments ?? 24), 8, 64);
  const mode = warp.mode;
  const cx = w / 2, cy = h / 2;

  if (mode === 'arc' || mode === 'arch' || mode === 'wave' || mode === 'flag') {
    const sliceW = w / segs;
    const amp = h * 0.24 * str;
    for (let i = 0; i < segs; i++) {
      const sx = i * sliceW;
      const u = ((sx + sliceW / 2) / w) * 2 - 1;
      let dy = 0, scaleY = 1;
      if (mode === 'arc') {
        dy = (u * u - 0.33) * amp + u * h * 0.1 * crv;
      } else if (mode === 'arch') {
        dy = (1 - Math.cos(u * Math.PI * 0.5)) * amp - amp * 0.35;
        scaleY = 1 - Math.abs(u) * 0.18 * Math.abs(crv);
      } else if (mode === 'wave') {
        dy = Math.sin(u * Math.PI * (1 + Math.abs(crv))) * amp * 0.85;
      } else if (mode === 'flag') {
        dy = Math.sin((u + 1) * Math.PI * 1.15) * amp * 0.9;
        scaleY = 1 + Math.cos(u * Math.PI) * crv * 0.12;
      }
      const dh = h * scaleY;
      octx.drawImage(src, sx, 0, sliceW + 0.8, h, sx, cy - dh / 2 + dy, sliceW + 0.8, dh);
    }
  } else {
    const bands = segs;
    const sliceH = h / bands;
    for (let i = 0; i < bands; i++) {
      const sy = i * sliceH;
      const v = ((sy + sliceH / 2) / h) * 2 - 1;
      let scaleX = 1, dy = 0;
      if (mode === 'bulge') {
        const bulge = Math.cos(v * Math.PI * 0.5);
        scaleX = 1 + bulge * str * 0.32;
        dy = v * bulge * h * crv * 0.08;
      } else if (mode === 'fisheye') {
        const r = clamp01(Math.abs(v));
        scaleX = 1 + (1 - r * r) * str * 0.36;
        dy = -Math.sign(v) * r * (1 - r) * h * str * 0.06;
      }
      const dw = w * Math.max(0.2, scaleX);
      octx.drawImage(src, 0, sy, w, sliceH + 0.8, cx - dw / 2, sy + dy, dw, sliceH + 0.8);
    }
  }
  return { canvas: out.canvas, pad: contentSurf.pad, scale };
}

function makeTinted(src, colorCss) {
  const s = createSurface(src.width, src.height);
  s.ctx.drawImage(src, 0, 0);
  s.ctx.globalCompositeOperation = 'source-in';
  s.ctx.fillStyle = colorCss;
  s.ctx.fillRect(0, 0, src.width, src.height);
  return s.canvas;
}

function dilateAlpha(src, colorCss, spreadPx) {
  if (spreadPx <= 0.5) return makeTinted(src, colorCss);
  const s = createSurface(src.width, src.height);
  const steps = Math.max(8, Math.min(20, Math.ceil(spreadPx * 1.6)));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    s.ctx.drawImage(src, Math.cos(a) * spreadPx, Math.sin(a) * spreadPx);
  }
  s.ctx.drawImage(src, 0, 0);
  s.ctx.globalCompositeOperation = 'source-in';
  s.ctx.fillStyle = colorCss;
  s.ctx.fillRect(0, 0, src.width, src.height);
  return s.canvas;
}

export function applyEffectStack(contentSurf, fx, scale, lod = 'full') {
  const src = contentSurf.canvas;
  if (lod === 'drag') return contentSurf;
  const hasGlow = fx.glow?.enabled && fx.glow.alpha > 0 && fx.glow.radius > 0;
  const hasShadow = fx.shadow?.enabled && fx.shadow.alpha > 0;
  const hasBlur = (fx.blurPx || 0) > 0.1;
  if (!hasGlow && !hasShadow && !hasBlur) return contentSurf;

  const out = createSurface(src.width, src.height);
  const ctx = out.ctx;

  if (hasShadow) {
    const sh = fx.shadow;
    const dilated = dilateAlpha(src, rgbaToCss(sh.color, 1), Math.max(0, (sh.spread || 0) * scale));
    ctx.save();
    ctx.globalAlpha = clamp01(sh.alpha * sh.color.a);
    ctx.filter = sh.blur > 0 ? `blur(${(sh.blur * scale).toFixed(1)}px)` : 'none';
    ctx.drawImage(dilated, (sh.dx || 0) * scale, (sh.dy || 0) * scale);
    ctx.restore();
  }

  if (hasGlow) {
    const gl = fx.glow;
    const tint = makeTinted(src, rgbaToCss(gl.color, 1));
    const passes = Math.max(1, Math.min(3, Math.ceil((gl.intensity || 0.8) * 2.2)));
    for (let i = 0; i < passes; i++) {
      const r = (gl.radius || 12) * (0.45 + i * 0.45) * scale;
      ctx.save();
      ctx.globalAlpha = clamp01(gl.alpha * gl.color.a * (0.55 / passes + 0.35));
      ctx.filter = `blur(${r.toFixed(1)}px)`;
      ctx.drawImage(tint, 0, 0);
      ctx.restore();
    }
  }

  ctx.save();
  if (hasBlur) ctx.filter = `blur(${(fx.blurPx * scale).toFixed(1)}px)`;
  ctx.drawImage(src, 0, 0);
  ctx.restore();

  return { canvas: out.canvas, pad: contentSurf.pad, scale };
}
