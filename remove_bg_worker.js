self.onmessage = (e) => {
  const { width, height, buffer, tolerance = 28 } = e.data;
  const src = new Uint8ClampedArray(buffer);
  const total = width * height;
  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);

  const sample = (x, y) => {
    const i = (y * width + x) * 4;
    return [src[i], src[i + 1], src[i + 2], src[i + 3]];
  };

  const seeds = [];
  const stepX = Math.max(1, Math.floor(width / 16));
  const stepY = Math.max(1, Math.floor(height / 16));
  for (let x = 0; x < width; x += stepX) { seeds.push(sample(x, 0)); seeds.push(sample(x, height - 1)); }
  for (let y = 0; y < height; y += stepY) { seeds.push(sample(0, y)); seeds.push(sample(width - 1, y)); }

  const refCols = [];
  for (const s of seeds) {
    if (s[3] < 20) continue;
    let matched = false;
    for (const r of refCols) {
      const dr = s[0] - r[0], dg = s[1] - r[1], db = s[2] - r[2];
      if (dr * dr + dg * dg + db * db < 625) { r[3]++; matched = true; break; }
    }
    if (!matched && refCols.length < 12) refCols.push([s[0], s[1], s[2], 1]);
  }
  refCols.sort((a, b) => b[3] - a[3]);
  const topRefs = refCols.slice(0, 6);

  const colorDist = (r, g, b, r2, g2, b2) => {
    const rmean = (r + r2) * 0.5;
    const dr = r - r2, dg = g - g2, db = b - b2;
    return Math.sqrt((((512 + rmean) * dr * dr) >> 8) + 4 * dg * dg + (((767 - rmean) * db * db) >> 8));
  };

  const tol = Math.max(8, Math.min(180, tolerance * 2.4));
  const queue = new Int32Array(total);
  let head = 0, tail = 0;

  const push = (idx) => {
    if (!visited[idx]) { visited[idx] = 1; queue[tail++] = idx; }
  };

  for (let x = 0; x < width; x++) { push(x); push((height - 1) * width + x); }
  for (let y = 1; y < height - 1; y++) { push(y * width); push(y * width + width - 1); }

  const minRefDist = (r, g, b) => {
    let best = 999;
    for (const ref of topRefs) {
      const d = colorDist(r, g, b, ref[0], ref[1], ref[2]);
      if (d < best) best = d;
    }
    return best;
  };

  while (head < tail) {
    const idx = queue[head++];
    const p = idx * 4;
    const a = src[p + 3];
    const r = src[p], g = src[p + 1], b = src[p + 2];
    const dRef = a < 20 ? 0 : minRefDist(r, g, b);
    if (dRef <= tol) {
      bgMask[idx] = 255;
      const x = idx % width;
      const y = (idx - x) / width;
      const nbs = [];
      if (x > 0) nbs.push(idx - 1);
      if (x < width - 1) nbs.push(idx + 1);
      if (y > 0) nbs.push(idx - width);
      if (y < height - 1) nbs.push(idx + width);
      for (const nb of nbs) {
        if (visited[nb]) continue;
        const np = nb * 4;
        if (src[np + 3] < 20) { push(nb); continue; }
        const stepD = colorDist(r, g, b, src[np], src[np + 1], src[np + 2]);
        if (stepD <= tol * 0.55 || minRefDist(src[np], src[np + 1], src[np + 2]) <= tol) {
          push(nb);
        }
      }
    }
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (bgMask[idx] === 255) continue;
      let bgNeighbors = 0;
      if (bgMask[idx - 1] === 255) bgNeighbors++;
      if (bgMask[idx + 1] === 255) bgNeighbors++;
      if (bgMask[idx - width] === 255) bgNeighbors++;
      if (bgMask[idx + width] === 255) bgNeighbors++;
      if (bgNeighbors > 0) {
        const p = idx * 4;
        const dRef = minRefDist(src[p], src[p + 1], src[p + 2]);
        if (dRef <= tol * 1.45) {
          const keep = Math.max(0, Math.min(1, (dRef - tol * 0.75) / (tol * 0.75)));
          bgMask[idx] = Math.round((1 - keep) * 200);
        }
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (bgMask[i] > 0) {
      src[i * 4 + 3] = Math.round(src[i * 4 + 3] * (1 - bgMask[i] / 255));
    }
  }

  self.postMessage({ width, height, buffer: src.buffer }, [src.buffer]);
};
