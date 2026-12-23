import { clamp, rgba } from './state.js';
import { renderSceneIntoContext } from './compositor.js';

function canvasToBmpBlob(canvas) {
  const w = canvas.width, h = canvas.height;
  const img = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const rowSize = Math.floor((24 * w + 31) / 32) * 4;
  const pixBytes = rowSize * h;
  const buf = new ArrayBuffer(54 + pixBytes);
  const dv = new DataView(buf);
  dv.setUint16(0, 0x424d, false);
  dv.setUint32(2, 54 + pixBytes, true);
  dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, w, true);
  dv.setInt32(22, h, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true);
  dv.setUint32(34, pixBytes, true);
  let pos = 54;
  for (let y = h - 1; y >= 0; y--) {
    let col = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = img[i + 3] / 255;
      dv.setUint8(pos++, Math.round(img[i + 2] * a + 255 * (1 - a)));
      dv.setUint8(pos++, Math.round(img[i + 1] * a + 255 * (1 - a)));
      dv.setUint8(pos++, Math.round(img[i] * a + 255 * (1 - a)));
      col += 3;
    }
    while (col++ < rowSize) dv.setUint8(pos++, 0);
  }
  return new Blob([buf], { type: 'image/bmp' });
}

export async function exportRaster(st, options) {
  const format = (options.format || 'png').toLowerCase();
  const scale = clamp(Number(options.scale) || 1, 0.75, 4.0);
  const quality = clamp(Number(options.quality) || 0.92, 0.1, 1.0);
  const outW = Math.max(1, Math.round(st.canvas.w * scale));
  const outH = Math.max(1, Math.round(st.canvas.h * scale));

  const exp = document.createElement('canvas');
  exp.width = outW;
  exp.height = outH;
  const ctx = exp.getContext('2d', { alpha: format !== 'jpeg' });
  ctx.scale(scale, scale);

  let bgOverride = null;
  if (format === 'png' && options.autoTransparentPng) {
    bgOverride = { bgMode: st.canvas.bgMode === 'grad' ? 'grad' : 'transparent' };
  } else if (format === 'jpeg' || format === 'bmp') {
    bgOverride = { bgMode: 'solid', bgColor: options.matteColor || rgba(255, 255, 255, 1) };
  }

  renderSceneIntoContext(ctx, st, bgOverride, scale, 'full', true);

  let blob;
  if (format === 'bmp') {
    blob = canvasToBmpBlob(exp);
  } else {
    const mime = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
    blob = await new Promise((res) => exp.toBlob(res, mime, quality));
  }
  if (!blob) throw new Error(`Export format ${format} unsupported by browser`);

  const ext = format === 'jpeg' ? 'jpg' : format;
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `litecanve_${outW}x${outH}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { outW, outH, bytes: blob.size, ext };
}
