export type TransformParams = {
  tx: number;
  ty: number;
  scale: number;
  nw: number;
  nh: number;
  rotation: number;
  flipX: boolean;
};

/**
 * Convert pane-local screen coordinates (px, py) to natural image pixel coordinates (ix, iy).
 * Exact inverse of buildTransformString:
 *   translate(tx, ty) -> scale(s) -> translate(cx, cy) -> rotate(rot) -> scaleX(sx) -> translate(-cx, -cy)
 */
export function screenToImage(
  px: number,
  py: number,
  t: TransformParams,
): { ix: number; iy: number; nx: number; ny: number; inside: boolean } {
  if (!t.nw || !t.nh || !t.scale) {
    return { ix: 0, iy: 0, nx: 0, ny: 0, inside: false };
  }
  const cx = t.nw / 2;
  const cy = t.nh / 2;

  // Undo outer translate & scale
  let x = (px - t.tx) / t.scale - cx;
  let y = (py - t.ty) / t.scale - cy;

  // Undo rotate(rot)
  const rad = (-t.rotation * Math.PI) / 180;
  if (t.rotation !== 0) {
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    x = rx;
    y = ry;
  }

  // Undo flipX
  if (t.flipX) {
    x = -x;
  }

  const ix = x + cx;
  const iy = y + cy;
  const nx = ix / t.nw;
  const ny = iy / t.nh;
  const inside = ix >= 0 && ix < t.nw && iy >= 0 && iy < t.nh;
  return { ix, iy, nx, ny, inside };
}

/**
 * Convert normalized image coordinates (nx, ny in 0..1) to pane-local screen coordinates (px, py).
 */
export function imageToScreen(
  nx: number,
  ny: number,
  t: TransformParams,
): { px: number; py: number } {
  const cx = t.nw / 2;
  const cy = t.nh / 2;
  let x = nx * t.nw - cx;
  let y = ny * t.nh - cy;

  if (t.flipX) {
    x = -x;
  }
  if (t.rotation !== 0) {
    const rad = (t.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    x = rx;
    y = ry;
  }

  const px = t.tx + (x + cx) * t.scale;
  const py = t.ty + (y + cy) * t.scale;
  return { px, py };
}

export type SampledPixel = {
  r: number;
  g: number;
  b: number;
  a: number;
  hex: string;
};

type CachedCanvas = {
  key: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
};

const MAX_SAMPLER_CACHE = 4;
const samplerCache = new Map<string, CachedCanvas>();

function releaseCanvas(entry?: CachedCanvas) {
  if (!entry) return;
  entry.canvas.width = 0;
  entry.canvas.height = 0;
}

function toHex(n: number): string {
  return n.toString(16).padStart(2, "0").toUpperCase();
}

export function sampleImagePixel(
  key: string,
  img: HTMLImageElement,
  ix: number,
  iy: number,
): SampledPixel | null {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (!nw || !nh) return null;

  const px = Math.floor(ix);
  const py = Math.floor(iy);
  if (px < 0 || px >= nw || py < 0 || py >= nh) return null;

  let entry = samplerCache.get(key);
  if (!entry) {
    try {
      // Cap offscreen canvas to 2048px on longest edge to keep memory light on 4K/8K images
      const maxDim = 2048;
      const ratio = Math.min(1, maxDim / Math.max(nw, nh));
      const cw = Math.max(1, Math.round(nw * ratio));
      const ch = Math.max(1, Math.round(nh * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, cw, ch);
      // Test read once to detect CORS taint early
      ctx.getImageData(0, 0, 1, 1);
      entry = { key, canvas, ctx, w: cw, h: ch };
      samplerCache.set(key, entry);
      if (samplerCache.size > MAX_SAMPLER_CACHE) {
        const oldest = samplerCache.keys().next().value;
        if (oldest) {
          releaseCanvas(samplerCache.get(oldest));
          samplerCache.delete(oldest);
        }
      }
    } catch {
      return null;
    }
  } else {
    // Refresh LRU order
    samplerCache.delete(key);
    samplerCache.set(key, entry);
  }

  try {
    const sx = Math.min(entry.w - 1, Math.max(0, Math.floor((px / nw) * entry.w)));
    const sy = Math.min(entry.h - 1, Math.max(0, Math.floor((py / nh) * entry.h)));
    const d = entry.ctx.getImageData(sx, sy, 1, 1).data;
    const r = d[0];
    const g = d[1];
    const b = d[2];
    const a = d[3];
    return { r, g, b, a, hex: `#${toHex(r)}${toHex(g)}${toHex(b)}` };
  } catch {
    return null;
  }
}

export function clearSamplerCache() {
  for (const entry of samplerCache.values()) {
    releaseCanvas(entry);
  }
  samplerCache.clear();
}

export function describeColorCast(a: SampledPixel, b: SampledPixel): string {
  const dr = b.r - a.r;
  const dg = b.g - a.g;
  const db = b.b - a.b;
  const mag = Math.round(Math.sqrt(dr * dr + dg * dg + db * db));
  const fmt = (v: number) => (v >= 0 ? `+${v}` : `${v}`);
  let hint = "";
  if (mag >= 14) {
    if (dr > 10 && db > 10 && dg < Math.min(dr, db) - 8) hint = " magenta/purple";
    else if (db > 12 && db > dr + 6 && db > dg + 6) hint = " cooler/blue";
    else if (dr > 12 && dr > db + 8) hint = " warmer/red";
    else if (dg > 12 && dg > dr + 6 && dg > db + 6) hint = " greener";
    else if (dr > 10 && dg > 10 && db > 10) hint = " brighter";
    else if (dr < -10 && dg < -10 && db < -10) hint = " darker";
  }
  return `Δ(${fmt(dr)},${fmt(dg)},${fmt(db)}) |Δ|=${mag}${hint}`;
}
