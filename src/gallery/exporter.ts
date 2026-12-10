import type { LiteMcpApp } from "../ui/mcp-bridge";
import type { Annotation, OverlayStyle, ViewMode } from "./types";

const MAX_COMPOSITE_EDGE = 2048;

export async function copyTextToClipboard(app: LiteMcpApp, text: string): Promise<void> {
  // 1. Standard Async Clipboard API
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Blocked by sandbox iframe policy -> try fallback
  }

  // 2. Legacy execCommand fallback
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (ok) return;
  } catch {
    // Fall through to MCP server OS clipboard
  }

  // 3. Guaranteed local MCP server OS clipboard (0 model tokens)
  const res = await app.callServerTool<{ isError?: boolean; content?: Array<{ text?: string }> }>(
    "gallery_copy_clipboard",
    { kind: "text", text },
    12000,
  );
  if (res?.isError) {
    throw new Error(res.content?.[0]?.text || "Could not copy text to clipboard");
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Failed to encode PNG"));
    }, "image/png");
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read PNG blob"));
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.readAsDataURL(blob);
  });
}

async function writePngBlobToClipboard(app: LiteMcpApp, blob: Blob): Promise<void> {
  // 1. Try browser ClipboardItem first
  try {
    const ClipItem = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (navigator.clipboard && typeof navigator.clipboard.write === "function" && ClipItem) {
      await navigator.clipboard.write([new ClipItem({ "image/png": blob })]);
      return;
    }
  } catch {
    // Blocked by sandbox iframe policy -> fall back to local MCP OS clipboard
  }

  // 2. Guaranteed local MCP server OS clipboard
  const pngBase64 = await blobToBase64(blob);
  const res = await app.callServerTool<{ isError?: boolean; content?: Array<{ text?: string }> }>(
    "gallery_copy_clipboard",
    { kind: "image", pngBase64 },
    15000,
  );
  if (res?.isError) {
    throw new Error(res.content?.[0]?.text || "Could not copy image to clipboard");
  }
}

export async function copySingleImageToClipboard(
  app: LiteMcpApp,
  img: HTMLImageElement,
  filePath?: string,
): Promise<void> {
  // If file is on disk, try server OS clipboard directly for lossless speed on large files,
  // or browser clipboard for small/in-memory images
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;

  if (filePath && nw * nh > 2048 * 2048) {
    const res = await app.callServerTool<{ isError?: boolean; content?: Array<{ text?: string }> }>(
      "gallery_copy_clipboard",
      { kind: "image", path: filePath },
      15000,
    );
    if (!res?.isError) return;
  }

  try {
    const scale = Math.min(1, MAX_COMPOSITE_EDGE / Math.max(nw || 1, nh || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(nw * scale));
    canvas.height = Math.max(1, Math.round(nh * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas);
    await writePngBlobToClipboard(app, blob);
    return;
  } catch {
    if (filePath) {
      const res = await app.callServerTool<{ isError?: boolean; content?: Array<{ text?: string }> }>(
        "gallery_copy_clipboard",
        { kind: "image", path: filePath },
        15000,
      );
      if (res?.isError) {
        throw new Error(res.content?.[0]?.text || "Could not copy image");
      }
      return;
    }
    throw new Error("Could not copy image to clipboard");
  }
}

export type CompositeExportParams = {
  mode: ViewMode;
  imgA: HTMLImageElement;
  imgB?: HTMLImageElement;
  nwA: number;
  nhA: number;
  nwB: number;
  nhB: number;
  paneW: number;
  paneH: number;
  isFit: boolean;
  tx: number;
  ty: number;
  scale: number;
  txB: number;
  tyB: number;
  scaleB: number;
  rotation: number;
  flipX: boolean;
  splitRatio: number;
  overlayStyle: OverlayStyle;
  overlayOpacity: number;
  diffGain: number;
  bgColor: string;
  annotationsA?: Annotation[];
  annotationsB?: Annotation[];
  gridCells?: Array<{ img: HTMLImageElement; nw: number; nh: number; label: string }>;
  gridCols?: number;
};

function drawTransformedImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  tx: number,
  ty: number,
  scale: number,
  nw: number,
  nh: number,
  rotation: number,
  flipX: boolean,
  dpr: number,
) {
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.translate(tx, ty);
  ctx.scale(scale, scale);
  if (rotation !== 0 || flipX) {
    const cx = nw / 2;
    const cy = nh / 2;
    ctx.translate(cx, cy);
    ctx.rotate((rotation * Math.PI) / 180);
    if (flipX) ctx.scale(-1, 1);
    ctx.translate(-cx, -cy);
  }
  ctx.drawImage(img, 0, 0, nw, nh);
  ctx.restore();
}

function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  anns: Annotation[] | undefined,
  offsetX: number,
  tx: number,
  ty: number,
  scale: number,
  nw: number,
  nh: number,
  rotation: number,
  flipX: boolean,
  dpr: number,
) {
  if (!anns || !anns.length || !nw || !nh) return;
  const project = (nx: number, ny: number) => {
    const cx = nw / 2;
    const cy = nh / 2;
    let x = nx * nw - cx;
    let y = ny * nh - cy;
    if (flipX) x = -x;
    if (rotation !== 0) {
      const rad = (rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rx = x * cos - y * sin;
      const ry = x * sin + y * cos;
      x = rx;
      y = ry;
    }
    return {
      px: (offsetX + tx + (x + cx) * scale) * dpr,
      py: (ty + (y + cy) * scale) * dpr,
    };
  };

  ctx.save();
  const lw = Math.max(2, Math.round(2 * dpr));
  ctx.font = `700 ${Math.round(12 * dpr)}px system-ui, sans-serif`;
  anns.forEach((ann, i) => {
    if (ann.kind === "box" && ann.w && ann.h) {
      const p1 = project(ann.x, ann.y);
      const p2 = project(ann.x + ann.w, ann.y + ann.h);
      const x = Math.min(p1.px, p2.px);
      const y = Math.min(p1.py, p2.py);
      const w = Math.abs(p2.px - p1.px);
      const h = Math.abs(p2.py - p1.py);
      ctx.fillStyle = "rgba(239, 68, 68, 0.16)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = lw;
      ctx.strokeRect(x, y, w, h);
    } else {
      const p = project(ann.x, ann.y);
      const r = 11 * dpr;
      ctx.beginPath();
      ctx.arc(p.px, p.py, r, 0, Math.PI * 2);
      ctx.fillStyle = "#ef4444";
      ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), p.px, p.py + 0.5 * dpr);
    }
  });
  ctx.restore();
}

function applyChannelScale(
  canvas: HTMLCanvasElement,
  rMul: number,
  gMul: number,
  bMul: number,
) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.min(255, Math.round(d[i] * rMul));
    d[i + 1] = Math.min(255, Math.round(d[i + 1] * gMul));
    d[i + 2] = Math.min(255, Math.round(d[i + 2] * bMul));
  }
  ctx.putImageData(imgData, 0, 0);
}

export async function copyCompositeViewToClipboard(
  app: LiteMcpApp,
  p: CompositeExportParams,
): Promise<void> {
  // Grid mode export
  if (p.mode === "grid" && p.gridCells && p.gridCells.length > 0) {
    const cols = p.gridCols || 2;
    const rows = Math.ceil(p.gridCells.length / cols);
    const cellW = Math.min(720, Math.floor(MAX_COMPOSITE_EDGE / cols));
    const cellH = Math.min(720, Math.floor(MAX_COMPOSITE_EDGE / rows));
    const gap = 4;
    const canvas = document.createElement("canvas");
    canvas.width = cols * cellW + (cols - 1) * gap;
    canvas.height = rows * cellH + (rows - 1) * gap;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = p.bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    p.gridCells.forEach((cell, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const ox = col * (cellW + gap);
      const oy = row * (cellH + gap);
      const s = Math.min(cellW / (cell.nw || 1), cellH / (cell.nh || 1));
      const dw = cell.nw * s;
      const dh = cell.nh * s;
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, cellW, cellH);
      ctx.clip();
      ctx.drawImage(cell.img, ox + (cellW - dw) / 2, oy + (cellH - dh) / 2, dw, dh);
      ctx.restore();
    });

    const blob = await canvasToBlob(canvas);
    await writePngBlobToClipboard(app, blob);
    return;
  }

  // Compute output canvas geometry:
  // - At Fit: render tight around the image frame (clean, no wasted sidebars!)
  // - When zoomed in: render exact visible viewport so close-up framing is preserved!
  const useTightFrame = p.isFit && p.rotation === 0;
  let outW: number;
  let outH: number;
  let dpr: number;
  let txA: number;
  let tyA: number;
  let sA: number;
  let txB: number;
  let tyB: number;
  let sB: number;
  let splitLineX: number;

  if (useTightFrame) {
    const maxEdge = p.mode === "side" ? 1024 : MAX_COMPOSITE_EDGE;
    const fitRatio = Math.min(1, maxEdge / Math.max(p.nwA || 1, p.nhA || 1));
    const singleW = Math.max(1, Math.round(p.nwA * fitRatio));
    const singleH = Math.max(1, Math.round(p.nhA * fitRatio));
    outW = p.mode === "side" ? singleW * 2 + 2 : singleW;
    outH = singleH;
    dpr = 1;
    txA = 0;
    tyA = 0;
    sA = fitRatio;
    if (p.imgB && p.nwB && p.nhB) {
      const ratioB = Math.min(p.nwA / p.nwB, p.nhA / p.nhB);
      sB = sA * ratioB;
      txB = (singleW - p.nwB * sB) / 2;
      tyB = (singleH - p.nhB * sB) / 2;
    } else {
      sB = sA;
      txB = 0;
      tyB = 0;
    }
    // Map pane splitRatio onto tight image coordinates
    const paneSplitX = p.splitRatio * p.paneW;
    const normSplitX = (paneSplitX - p.tx) / (p.nwA * p.scale || 1);
    splitLineX = Math.max(0, Math.min(singleW, Math.round(normSplitX * singleW)));
  } else {
    const baseW = Math.max(1, Math.round(p.paneW));
    const baseH = Math.max(1, Math.round(p.paneH));
    const fullW = p.mode === "side" ? baseW * 2 + 2 : baseW;
    dpr = Math.min(window.devicePixelRatio || 1, 2, MAX_COMPOSITE_EDGE / Math.max(fullW, baseH));
    outW = Math.max(1, Math.round(fullW * dpr));
    outH = Math.max(1, Math.round(baseH * dpr));
    txA = p.tx;
    tyA = p.ty;
    sA = p.scale;
    txB = p.txB;
    tyB = p.tyB;
    sB = p.scaleB;
    splitLineX = Math.round(p.splitRatio * outW);
  }

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = p.bgColor;
  ctx.fillRect(0, 0, outW, outH);

  if (p.mode === "side" && p.imgB) {
    const halfW = Math.floor((outW - 2) / 2);
    // Left: A
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, halfW, outH);
    ctx.clip();
    drawTransformedImage(ctx, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
    ctx.restore();

    // Divider
    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    ctx.fillRect(halfW, 0, 2, outH);

    // Right: B
    const rightStart = halfW + 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rightStart, 0, outW - rightStart, outH);
    ctx.clip();
    ctx.translate(rightStart, 0);
    drawTransformedImage(ctx, p.imgB, txB, tyB, sB, p.nwB, p.nhB, p.rotation, p.flipX, dpr);
    ctx.restore();

    drawAnnotationsOnCanvas(ctx, p.annotationsA, 0, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
    drawAnnotationsOnCanvas(
      ctx,
      p.annotationsB,
      rightStart / dpr,
      txB,
      tyB,
      sB,
      p.nwB,
      p.nhB,
      p.rotation,
      p.flipX,
      dpr,
    );
  } else if (p.mode === "split" && p.imgB) {
    // Base A
    drawTransformedImage(ctx, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
    // Right clipped B
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitLineX, 0, outW - splitLineX, outH);
    ctx.clip();
    drawTransformedImage(ctx, p.imgB, txB, tyB, sB, p.nwB, p.nhB, p.rotation, p.flipX, dpr);
    ctx.restore();
    // Crisp split curtain line
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.fillRect(Math.max(0, splitLineX - 1), 0, 2, outH);
    drawAnnotationsOnCanvas(ctx, p.annotationsA, 0, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
  } else if (p.mode === "overlay" && p.imgB) {
    if (p.overlayStyle === "anaglyph") {
      // Exact Red/Cyan Anaglyph matching CSS SVG color matrices
      const cA = document.createElement("canvas");
      cA.width = outW;
      cA.height = outH;
      const ctxA = cA.getContext("2d", { willReadFrequently: true })!;
      ctxA.fillStyle = p.bgColor;
      ctxA.fillRect(0, 0, outW, outH);
      drawTransformedImage(ctxA, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
      applyChannelScale(cA, 1.0, 0.25, 0.25);

      const cB = document.createElement("canvas");
      cB.width = outW;
      cB.height = outH;
      const ctxB = cB.getContext("2d", { willReadFrequently: true })!;
      ctxB.fillStyle = p.bgColor;
      ctxB.fillRect(0, 0, outW, outH);
      drawTransformedImage(ctxB, p.imgB, txB, tyB, sB, p.nwB, p.nhB, p.rotation, p.flipX, dpr);
      applyChannelScale(cB, 0.2, 1.0, 1.0);

      ctx.drawImage(cA, 0, 0);
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = p.overlayOpacity;
      ctx.drawImage(cB, 0, 0);
      ctx.restore();
    } else {
      drawTransformedImage(ctx, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
      ctx.save();
      if (p.overlayStyle === "screen") ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = p.overlayOpacity;
      drawTransformedImage(ctx, p.imgB, txB, tyB, sB, p.nwB, p.nhB, p.rotation, p.flipX, dpr);
      ctx.restore();
    }
    drawAnnotationsOnCanvas(ctx, p.annotationsA, 0, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
  } else if (p.mode === "diff" && p.imgB) {
    drawTransformedImage(ctx, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
    ctx.save();
    ctx.globalCompositeOperation = "difference";
    drawTransformedImage(ctx, p.imgB, txB, tyB, sB, p.nwB, p.nhB, p.rotation, p.flipX, dpr);
    ctx.restore();
    if (p.diffGain > 1) {
      applyChannelScale(canvas, p.diffGain, p.diffGain, p.diffGain);
    }
    drawAnnotationsOnCanvas(ctx, p.annotationsA, 0, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
  } else {
    drawTransformedImage(ctx, p.imgA, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
    drawAnnotationsOnCanvas(ctx, p.annotationsA, 0, txA, tyA, sA, p.nwA, p.nhA, p.rotation, p.flipX, dpr);
  }

  const blob = await canvasToBlob(canvas);
  await writePngBlobToClipboard(app, blob);
}
