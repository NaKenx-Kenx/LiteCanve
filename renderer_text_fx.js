import { SYSTEM_FONTS, clamp01, persistLocalStorageLite, markDirty } from './state.js';
import { resolveFillPaint, resolveOutlinePaint } from './shared_color_gradients.js';
import { createSurface, computeFxPadding, applyWarpIfNeeded, applyEffectStack } from './renderer_shapes_warp.js';

const loadedFonts = new Set(SYSTEM_FONTS.map((f) => f.toLowerCase()));
const loadingFonts = new Map();

export function isSystemFont(family) {
  return SYSTEM_FONTS.some((f) => f.toLowerCase() === String(family || '').toLowerCase());
}

export function ensureFontLoaded(family, st) {
  if (!family) return;
  const key = family.toLowerCase();
  if (loadedFonts.has(key) || loadingFonts.has(key) || isSystemFont(family)) return;
  const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:ital,wght@0,400;0,700;1,400;1,700&display=swap`;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
  const p = (document.fonts ? document.fonts.load(`400 24px "${family}"`) : Promise.resolve())
    .then(() => {
      loadedFonts.add(key);
      loadingFonts.delete(key);
      if (st && !st.shared.fontRegistry.includes(family)) {
        st.shared.fontRegistry.push(family);
        persistLocalStorageLite();
      }
      markDirty({ topic: 'render' });
    })
    .catch(() => { loadingFonts.delete(key); });
  loadingFonts.set(key, p);
}

function measureTracked(ctx, text, spacing) {
  if (!text) return 0;
  if (!spacing) return ctx.measureText(text).width;
  let w = 0;
  for (let i = 0; i < text.length; i++) w += ctx.measureText(text[i]).width + (i < text.length - 1 ? spacing : 0);
  return w;
}

function layoutWrappedLines(ctx, text, maxW, spacing) {
  const rawLines = String(text ?? '').split('\n');
  const out = [];
  const limit = Math.max(24, maxW);
  for (const para of rawLines) {
    if (!para) { out.push(''); continue; }
    const words = para.split(/(\s+)/);
    let line = '';
    for (const tok of words) {
      const test = line + tok;
      if (line && measureTracked(ctx, test.trimEnd(), spacing) > limit) {
        out.push(line.trimEnd());
        line = tok.trimStart();
      } else {
        line = test;
      }
    }
    if (line.length) out.push(line.trimEnd());
  }
  return out.length ? out : [''];
}

function drawTextRun(ctx, mode, text, x, y, spacing) {
  if (!spacing) {
    if (mode === 'stroke') ctx.strokeText(text, x, y);
    else ctx.fillText(text, x, y);
    return;
  }
  let cx = x;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (mode === 'stroke') ctx.strokeText(ch, cx, y);
    else ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
}

export function renderTextLayerComposite(st, layer, scale, lod) {
  const p = layer.payload;
  ensureFontLoaded(p.fontFamily, st);
  const w = Math.max(20, layer.transform.w);
  const h = Math.max(20, layer.transform.h);
  const pad = computeFxPadding(layer.fx, w, h, lod);
  const surf = createSurface((w + pad * 2) * scale, (h + pad * 2) * scale);
  const ctx = surf.ctx;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(pad, pad);

  const fontSize = Math.max(6, p.size ?? 48);
  const weight = p.bold ? '700' : '400';
  const style = p.italic ? 'italic' : 'normal';
  const fam = `"${p.fontFamily || 'Inter'}", sans-serif`;
  ctx.font = `${style} ${weight} ${fontSize}px ${fam}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const ls = Number(p.letterSpacing || 0);
  const lh = fontSize * Math.max(0.7, Number(p.lineHeight || 1.2));
  const lines = layoutWrappedLines(ctx, p.text, w, ls);
  const totalH = lines.length * lh;
  const startY = Math.max(0, (h - totalH) * 0.5);
  const bounds = { x: 0, y: startY, w, h: Math.max(fontSize, totalH) };

  const fillPaint = resolveFillPaint(st, p, ctx, bounds) || '#111827';
  const hasOutline = layer.fx.outline?.enabled && layer.fx.outline.alpha > 0 && layer.fx.outline.width > 0;
  const strokePaint = hasOutline ? resolveOutlinePaint(st, layer.fx.outline, ctx, bounds) : null;

  const lineX = (line) => {
    const lw = measureTracked(ctx, line, ls);
    if (p.align === 'right') return w - lw;
    if (p.align === 'center') return (w - lw) * 0.5;
    return 0;
  };

  if (hasOutline && strokePaint) {
    ctx.save();
    ctx.globalAlpha = clamp01(layer.fx.outline.alpha);
    ctx.strokeStyle = strokePaint;
    ctx.lineWidth = layer.fx.outline.width * 2;
    ctx.lineJoin = layer.fx.outline.join || 'round';
    ctx.miterLimit = 2;
    lines.forEach((line, i) => {
      drawTextRun(ctx, 'stroke', line, lineX(line), startY + i * lh + (lh - fontSize) * 0.5, ls);
    });
    ctx.restore();
  }

  ctx.save();
  ctx.fillStyle = fillPaint;
  lines.forEach((line, i) => {
    const x = lineX(line);
    const y = startY + i * lh + (lh - fontSize) * 0.5;
    drawTextRun(ctx, 'fill', line, x, y, ls);
    const lw = measureTracked(ctx, line, ls);
    if (p.underline) {
      ctx.fillRect(x, y + fontSize * 0.96, lw, Math.max(1.5, fontSize * 0.065));
    }
    if (p.strikethrough) {
      ctx.fillRect(x, y + fontSize * 0.52, lw, Math.max(1.5, fontSize * 0.065));
    }
  });
  ctx.restore();

  ctx.restore();
  const warped = applyWarpIfNeeded({ canvas: surf.canvas, pad, scale }, layer.fx.warp, scale, lod);
  return applyEffectStack(warped, layer.fx, scale, lod);
}
