import {
  LiteMcpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "./mcp-bridge";

type FileDescriptor = {
  name: string;
  resourceUri: string;
};

type ResourceItem = {
  blob?: string;
  text?: string;
  mimeType?: string;
};

type ResourceResponse = {
  contents?: ResourceItem[];
};

type Uint8ArrayWithBase64 = Uint8ArrayConstructor & {
  fromBase64?: (base64: string) => Uint8Array;
};

type BgMode = "checker" | "dark" | "light";

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
const LOADING_INDICATOR_DELAY_MS = 180;

const BG_MODES: BgMode[] = ["checker", "dark", "light"];
const BG_LABELS: Record<BgMode, string> = {
  checker: "Checker",
  dark: "Dark",
  light: "Light",
};

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

const elViewport = document.getElementById("viewport") as HTMLDivElement;
const elStage = document.getElementById("stage") as HTMLDivElement;
let elImage = document.getElementById("image") as HTMLImageElement;
const elFileName = document.getElementById("file-name") as HTMLSpanElement;
const elFileInfo = document.getElementById("file-info") as HTMLSpanElement;
const elLoadingIndicator = document.getElementById("loading-indicator") as HTMLSpanElement;
const elZoomLevel = document.getElementById("btn-zoom-level") as HTMLButtonElement;
const elBtnZoomOut = document.getElementById("btn-zoom-out") as HTMLButtonElement;
const elBtnZoomIn = document.getElementById("btn-zoom-in") as HTMLButtonElement;
const elBtnFit = document.getElementById("btn-fit") as HTMLButtonElement;
const elBtnActual = document.getElementById("btn-actual") as HTMLButtonElement;
const elBtnRotate = document.getElementById("btn-rotate") as HTMLButtonElement;
const elBtnFlip = document.getElementById("btn-flip") as HTMLButtonElement;
const elBtnPixel = document.getElementById("btn-pixel") as HTMLButtonElement;
const elBtnBg = document.getElementById("btn-bg") as HTMLButtonElement;
const elBtnReset = document.getElementById("btn-reset") as HTMLButtonElement;
const elOverlay = document.getElementById("status-overlay") as HTMLDivElement;
const elSpinner = document.getElementById("status-spinner") as HTMLDivElement;
const elStatusText = document.getElementById("status-text") as HTMLDivElement;
const elStatusSub = document.getElementById("status-sub") as HTMLDivElement;
const elHud = document.getElementById("hud") as HTMLDivElement;

const bootTime = performance.now();

const state = {
  scale: 1,
  tx: 0,
  ty: 0,
  rotation: 0,
  flipX: false,
  pixelMode: "auto" as "auto" | "on" | "off",
  bgIndex: 0,
  naturalWidth: 0,
  naturalHeight: 0,
  byteLength: 0,
  isFit: true,
  hasImage: false,
  requestedUri: "",
  objectUrl: "",
  loadSeq: 0,
  dragging: false,
  dragStartX: 0,
  dragStartY: 0,
  dragOriginTx: 0,
  dragOriginTy: 0,
  hudTimer: 0,
  loadingTimer: 0,
  rafId: 0,
  pendingFile: null as FileDescriptor | null,
  connected: false,
  viewportWidth: 0,
  viewportHeight: 0,
  viewportLeft: 0,
  viewportTop: 0,
  lastLoadInfo: "",
};

const uiCache = {
  zoomText: "",
  fitActive: false,
  actualActive: false,
  flipActive: false,
  pixelMode: "",
  pixelated: false,
};

const diag = {
  phase: "boot",
  events: [] as string[],
  lastError: "",
};

function updateViewportMetrics() {
  const rect = elViewport.getBoundingClientRect();
  state.viewportWidth = rect.width || elViewport.clientWidth;
  state.viewportHeight = rect.height || elViewport.clientHeight;
  state.viewportLeft = rect.left;
  state.viewportTop = rect.top;
}

function inferMimeType(fileName: string, fallback?: string): string {
  const lower = fileName.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lower.slice(dot);
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  if (fallback && fallback !== "application/octet-stream") return fallback;
  return "image/png";
}

function formatBytes(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function base64ByteLength(b64: string): number {
  const len = b64.length;
  if (!len) return 0;
  let padding = 0;
  if (b64.charCodeAt(len - 1) === 61) padding++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) padding++;
  return Math.floor((len * 3) / 4) - padding;
}

function createImageSource(
  item: ResourceItem,
  mime: string,
): { url: string; isBlobUrl: boolean; byteLength: number } {
  if (typeof item.blob === "string") {
    const fromBase64 = (Uint8Array as Uint8ArrayWithBase64).fromBase64;
    if (typeof fromBase64 === "function") {
      try {
        const bytes = fromBase64(item.blob);
        const blob = new Blob([bytes], { type: mime });
        return {
          url: URL.createObjectURL(blob),
          isBlobUrl: true,
          byteLength: bytes.byteLength,
        };
      } catch {
        // Fall through to data URL
      }
    }
    return {
      url: `data:${mime};base64,${item.blob}`,
      isBlobUrl: false,
      byteLength: base64ByteLength(item.blob),
    };
  }

  if (typeof item.text === "string") {
    const blob = new Blob([item.text], { type: mime });
    return {
      url: URL.createObjectURL(blob),
      isBlobUrl: true,
      byteLength: blob.size,
    };
  }

  throw new Error("Unsupported resource payload format.");
}

function loadAndDecodeImage(
  src: string,
  alt: string,
  mime: string,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.className = "viewer-image";
    img.alt = alt;
    img.draggable = false;
    img.decoding = "async";

    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      resolve(img);
    };
    const finishErr = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Browser failed to decode this image."));
    };

    img.onerror = finishErr;
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(finishOk, () => {
          if (img.naturalWidth > 0 || img.width > 0 || mime === "image/svg+xml") {
            finishOk();
          } else {
            finishErr();
          }
        });
      } else {
        finishOk();
      }
    };

    img.src = src;
  });
}

function setLoadingIndicator(active: boolean) {
  window.clearTimeout(state.loadingTimer);
  state.loadingTimer = 0;
  if (!active) {
    elLoadingIndicator.classList.add("hidden");
    return;
  }
  state.loadingTimer = window.setTimeout(() => {
    elLoadingIndicator.classList.remove("hidden");
  }, LOADING_INDICATOR_DELAY_MS);
}

function showStatus(text: string, sub = "", isError = false, loading = false) {
  elOverlay.classList.remove("hidden");
  elStatusText.textContent = text;
  elStatusText.classList.toggle("error", isError);
  elStatusSub.textContent = sub;
  elSpinner.classList.toggle("hidden", !loading);
}

function hideStatus() {
  elOverlay.classList.add("hidden");
}

function showHud(message: string) {
  elHud.textContent = message;
  elHud.classList.add("visible");
  window.clearTimeout(state.hudTimer);
  state.hudTimer = window.setTimeout(() => {
    elHud.classList.remove("visible");
  }, 1100);
}

function getEffectiveDimensions(): { w: number; h: number } {
  const rot = ((state.rotation % 360) + 360) % 360;
  if (rot === 90 || rot === 270) {
    return { w: state.naturalHeight, h: state.naturalWidth };
  }
  return { w: state.naturalWidth, h: state.naturalHeight };
}

function updatePixelRendering(force = false) {
  const shouldPixelate =
    state.pixelMode === "on" ||
    (state.pixelMode === "auto" && state.scale >= 4);

  if (force || shouldPixelate !== uiCache.pixelated) {
    uiCache.pixelated = shouldPixelate;
    elImage.classList.toggle("pixelated", shouldPixelate);
  }

  if (force || state.pixelMode !== uiCache.pixelMode) {
    uiCache.pixelMode = state.pixelMode;
    elBtnPixel.classList.toggle("active", state.pixelMode === "on");
    elBtnPixel.title =
      state.pixelMode === "auto"
        ? "Crisp pixels: Auto (>=400%) — Click or press P"
        : state.pixelMode === "on"
          ? "Crisp pixels: Forced ON — Click or press P"
          : "Crisp pixels: Smooth — Click or press P";
  }
}

function clampPanToViewport(): boolean {
  const vw = state.viewportWidth || elViewport.clientWidth;
  const vh = state.viewportHeight || elViewport.clientHeight;
  const nw = state.naturalWidth;
  const nh = state.naturalHeight;
  if (!vw || !vh || !nw || !nh) return false;

  const { w: effW, h: effH } = getEffectiveDimensions();
  const visW = effW * state.scale;
  const visH = effH * state.scale;
  const halfNw = (nw * state.scale) / 2;
  const halfNh = (nh * state.scale) / 2;

  let centerX = state.tx + halfNw;
  let centerY = state.ty + halfNh;
  let canPanX = false;
  let canPanY = false;

  if (visW <= vw + 0.5) {
    centerX = vw / 2;
  } else {
    canPanX = true;
    centerX = Math.max(vw - visW / 2, Math.min(visW / 2, centerX));
  }

  if (visH <= vh + 0.5) {
    centerY = vh / 2;
  } else {
    canPanY = true;
    centerY = Math.max(vh - visH / 2, Math.min(visH / 2, centerY));
  }

  state.tx = centerX - halfNw;
  state.ty = centerY - halfNh;
  const canPan = canPanX || canPanY;
  elViewport.classList.toggle("can-pan", canPan);
  return canPan;
}

function applyTransformNow() {
  if (state.rafId) {
    window.cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }

  const nw = state.naturalWidth;
  const nh = state.naturalHeight;
  if (!nw || !nh) return;

  clampPanToViewport();

  if (state.rotation === 0 && !state.flipX) {
    elStage.style.transform = `translate3d(${state.tx}px, ${state.ty}px, 0) scale(${state.scale})`;
  } else {
    const cx = nw / 2;
    const cy = nh / 2;
    const sx = state.flipX ? -1 : 1;
    elStage.style.transform =
      `translate3d(${state.tx}px, ${state.ty}px, 0) ` +
      `scale(${state.scale}) ` +
      `translate(${cx}px, ${cy}px) ` +
      `rotate(${state.rotation}deg) ` +
      `scaleX(${sx}) ` +
      `translate(${-cx}px, ${-cy}px)`;
  }

  const zoomText = `${Math.round(state.scale * 100)}%`;
  if (zoomText !== uiCache.zoomText) {
    uiCache.zoomText = zoomText;
    elZoomLevel.textContent = zoomText;
  }

  if (state.isFit !== uiCache.fitActive) {
    uiCache.fitActive = state.isFit;
    elBtnFit.classList.toggle("active", state.isFit);
  }

  const actualActive = !state.isFit && Math.abs(state.scale - 1) < 0.005;
  if (actualActive !== uiCache.actualActive) {
    uiCache.actualActive = actualActive;
    elBtnActual.classList.toggle("active", actualActive);
  }

  if (state.flipX !== uiCache.flipActive) {
    uiCache.flipActive = state.flipX;
    elBtnFlip.classList.toggle("active", state.flipX);
  }

  updatePixelRendering(false);
}

function scheduleTransform() {
  if (state.rafId) return;
  state.rafId = window.requestAnimationFrame(() => {
    state.rafId = 0;
    applyTransformNow();
  });
}

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function centerAtScale(scale: number, markFit = false) {
  if (!state.viewportWidth || !state.viewportHeight) {
    updateViewportMetrics();
  }
  const vw = state.viewportWidth;
  const vh = state.viewportHeight;
  if (!vw || !vh || !state.naturalWidth || !state.naturalHeight) return;

  state.scale = clampScale(scale);
  state.tx = (vw - state.naturalWidth * state.scale) / 2;
  state.ty = (vh - state.naturalHeight * state.scale) / 2;
  state.isFit = markFit;
  applyTransformNow();
}

function fitToViewport(announce = false) {
  if (!state.viewportWidth || !state.viewportHeight) {
    updateViewportMetrics();
  }
  const vw = state.viewportWidth;
  const vh = state.viewportHeight;
  const { w, h } = getEffectiveDimensions();
  if (!vw || !vh || !w || !h) return;

  const fitScale = Math.min(vw / w, vh / h);
  centerAtScale(fitScale, true);
  if (announce) showHud(`Fit (${Math.round(state.scale * 100)}%)`);
}

function zoomAtPoint(
  nextScale: number,
  clientX: number,
  clientY: number,
  announce = true,
  immediate = false,
) {
  const px = clientX - state.viewportLeft;
  const py = clientY - state.viewportTop;

  const clamped = clampScale(nextScale);
  const ratio = clamped / state.scale;
  if (Math.abs(ratio - 1) < 1e-6) return;

  state.tx = px - (px - state.tx) * ratio;
  state.ty = py - (py - state.ty) * ratio;
  state.scale = clamped;
  state.isFit = false;
  if (immediate) {
    applyTransformNow();
  } else {
    scheduleTransform();
  }

  if (announce) showHud(`${Math.round(state.scale * 100)}%`);
}

function zoomByFactor(factor: number, clientX?: number, clientY?: number) {
  if (!state.viewportWidth || !state.viewportHeight) {
    updateViewportMetrics();
  }
  const x = clientX ?? state.viewportLeft + state.viewportWidth / 2;
  const y = clientY ?? state.viewportTop + state.viewportHeight / 2;
  zoomAtPoint(state.scale * factor, x, y, true, true);
}

function rotateBy(deltaDeg: number) {
  state.rotation = (state.rotation + deltaDeg + 360) % 360;
  if (state.isFit) {
    fitToViewport(false);
  } else {
    applyTransformNow();
  }
  showHud(`Rotate ${state.rotation}°`);
}

function toggleFlip() {
  state.flipX = !state.flipX;
  applyTransformNow();
  showHud(state.flipX ? "Flipped" : "Unflipped");
}

function cycleBackground() {
  state.bgIndex = (state.bgIndex + 1) % BG_MODES.length;
  const mode = BG_MODES[state.bgIndex];
  document.body.dataset.bg = mode;
  showHud(`Background: ${BG_LABELS[mode]}`);
}

function cyclePixelMode() {
  state.pixelMode =
    state.pixelMode === "auto"
      ? "on"
      : state.pixelMode === "on"
        ? "off"
        : "auto";
  updatePixelRendering(true);
  showHud(
    state.pixelMode === "auto"
      ? "Pixels: Auto"
      : state.pixelMode === "on"
        ? "Pixels: Crisp"
        : "Pixels: Smooth",
  );
}

function resetView() {
  state.rotation = 0;
  state.flipX = false;
  fitToViewport(false);
  showHud("Reset");
}

function updateMetaBar(name: string) {
  elFileName.textContent = name;
  elFileName.title = name;
  const parts: string[] = [];
  if (state.naturalWidth && state.naturalHeight) {
    parts.push(`${state.naturalWidth} × ${state.naturalHeight}`);
  }
  if (state.byteLength) {
    parts.push(formatBytes(state.byteLength));
  }
  elFileInfo.textContent = parts.join(" · ");
  elFileInfo.title = state.lastLoadInfo;
}

function findFileDeep(obj: unknown, depth = 0): FileDescriptor | null {
  if (!obj || typeof obj !== "object" || depth > 5) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findFileDeep(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  const rec = obj as Record<string, unknown>;
  const uri =
    typeof rec.resourceUri === "string"
      ? rec.resourceUri
      : typeof rec.uri === "string" && rec.uri.startsWith("antigravity-file://")
        ? rec.uri
        : "";
  if (uri) {
    const inferredName =
      typeof rec.name === "string" && rec.name
        ? rec.name
        : decodeURIComponent(uri.split("/").pop() || "image");
    return { name: inferredName, resourceUri: uri };
  }

  for (const val of Object.values(rec)) {
    if (val && typeof val === "object") {
      const found = findFileDeep(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const app = new LiteMcpApp({ name: "image-zoom-viewer", version: "1.2.0" });

app.onevent = (method) => {
  if (diag.events.length < 20) {
    diag.events.push(method);
  }
};

async function loadFromHostResource(file: FileDescriptor) {
  if (!state.connected) {
    state.pendingFile = file;
    return;
  }
  if (state.requestedUri === file.resourceUri) return;

  const t0 = performance.now();
  const mySeq = ++state.loadSeq;
  state.requestedUri = file.resourceUri;
  diag.phase = `reading:${file.name}`;
  elFileName.textContent = file.name;
  elFileName.title = file.name;
  setLoadingIndicator(true);

  try {
    const res = await app.readServerResource<ResourceResponse>(file.resourceUri);
    if (mySeq !== state.loadSeq) return;

    const item = res?.contents?.[0];
    if (!item) {
      throw new Error("Host returned empty resource content.");
    }

    diag.phase = `decoding:${file.name}`;
    const mime = inferMimeType(file.name, item.mimeType);
    const source = createImageSource(item, mime);

    let decodedImg: HTMLImageElement;
    try {
      decodedImg = await loadAndDecodeImage(source.url, file.name, mime);
    } catch (decodeErr) {
      if (source.isBlobUrl) URL.revokeObjectURL(source.url);
      throw decodeErr;
    }

    if (mySeq !== state.loadSeq) {
      if (source.isBlobUrl) URL.revokeObjectURL(source.url);
      return;
    }

    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
    }
    state.objectUrl = source.isBlobUrl ? source.url : "";
    state.naturalWidth = decodedImg.naturalWidth || decodedImg.width || 512;
    state.naturalHeight = decodedImg.naturalHeight || decodedImg.height || 512;
    state.byteLength = source.byteLength;
    state.hasImage = true;
    state.rotation = 0;
    state.flipX = false;
    state.lastLoadInfo = `${Math.round(performance.now() - t0)} ms (boot ${Math.round(performance.now() - bootTime)} ms)`;
    diag.phase = "ready";

    elStage.replaceChild(decodedImg, elImage);
    elImage = decodedImg;
    elImage.classList.remove("is-empty");

    fitToViewport(false);
    updatePixelRendering(true);
    updateMetaBar(file.name);
    hideStatus();
    setLoadingIndicator(false);
  } catch (err) {
    if (mySeq !== state.loadSeq) return;
    state.requestedUri = "";
    setLoadingIndicator(false);
    const msg = err instanceof Error ? err.message : String(err);
    diag.lastError = msg;
    showStatus(
      "Could not load image",
      `${msg} (Note: Antigravity custom file viewers have a 10 MiB resource read limit.)`,
      true,
      false,
    );
  }
}

function handleIncomingPayload(payload: unknown) {
  const file = findFileDeep(payload);
  if (file) {
    void loadFromHostResource(file);
  }
}

window.addEventListener("error", (ev) => {
  diag.lastError = ev.message || String(ev.error || "Unknown script error");
  showStatus("Viewer script error", diag.lastError, true, false);
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev.reason;
  diag.lastError = reason instanceof Error ? reason.message : String(reason);
  showStatus("Viewer promise error", diag.lastError, true, false);
});

app.ontoolinput = handleIncomingPayload;
app.ontoolresult = handleIncomingPayload;
app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

// Wheel / pinch zoom centered on cursor
elViewport.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (!state.naturalWidth) return;

    const delta = -e.deltaY;
    const speed = e.ctrlKey ? 0.01 : 0.0018;
    const factor = Math.exp(delta * speed);
    zoomAtPoint(state.scale * factor, e.clientX, e.clientY, true, false);
  },
  { passive: false },
);

// Drag to pan
elViewport.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 && e.button !== 1) return;
  if (!state.naturalWidth) return;
  e.preventDefault();
  elViewport.focus({ preventScroll: true });
  if (!elViewport.classList.contains("can-pan")) return;
  state.dragging = true;
  state.dragStartX = e.clientX;
  state.dragStartY = e.clientY;
  state.dragOriginTx = state.tx;
  state.dragOriginTy = state.ty;
  elViewport.classList.add("dragging");
  elViewport.setPointerCapture(e.pointerId);
});

elViewport.addEventListener("pointermove", (e) => {
  if (!state.dragging) return;
  state.tx = state.dragOriginTx + (e.clientX - state.dragStartX);
  state.ty = state.dragOriginTy + (e.clientY - state.dragStartY);
  state.isFit = false;
  scheduleTransform();
});

function endDrag(e: PointerEvent) {
  if (!state.dragging) return;
  state.dragging = false;
  elViewport.classList.remove("dragging");
  if (elViewport.hasPointerCapture(e.pointerId)) {
    elViewport.releasePointerCapture(e.pointerId);
  }
}

elViewport.addEventListener("pointerup", endDrag);
elViewport.addEventListener("pointercancel", endDrag);

elViewport.addEventListener("dblclick", (e) => {
  if (!state.naturalWidth) return;
  if (state.isFit) {
    const target = Math.abs(state.scale - 1) < 0.08 ? 2 : 1;
    zoomAtPoint(target, e.clientX, e.clientY, true, true);
  } else {
    fitToViewport(true);
  }
});

// Toolbar buttons
elBtnZoomIn.addEventListener("click", () => zoomByFactor(1.25));
elBtnZoomOut.addEventListener("click", () => zoomByFactor(0.8));
elBtnFit.addEventListener("click", () => fitToViewport(true));
elBtnActual.addEventListener("click", () => {
  centerAtScale(1, false);
  showHud("100% (1:1)");
});
elZoomLevel.addEventListener("click", () => {
  if (state.isFit) {
    centerAtScale(1, false);
    showHud("100% (1:1)");
  } else {
    fitToViewport(true);
  }
});
elBtnRotate.addEventListener("click", () => rotateBy(90));
elBtnFlip.addEventListener("click", () => toggleFlip());
elBtnPixel.addEventListener("click", () => cyclePixelMode());
elBtnBg.addEventListener("click", () => cycleBackground());
elBtnReset.addEventListener("click", () => resetView());

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (!state.naturalWidth) return;
  if (e.metaKey || e.altKey) return;

  const key = e.key;
  if (key === "+" || key === "=") {
    e.preventDefault();
    zoomByFactor(1.25);
  } else if (key === "-" || key === "_") {
    e.preventDefault();
    zoomByFactor(0.8);
  } else if (key === "0" || key === "f" || key === "F") {
    e.preventDefault();
    fitToViewport(true);
  } else if (key === "1") {
    e.preventDefault();
    centerAtScale(1, false);
    showHud("100% (1:1)");
  } else if (key === "r" || key === "R") {
    e.preventDefault();
    rotateBy(e.shiftKey ? -90 : 90);
  } else if (key === "h" || key === "H") {
    e.preventDefault();
    toggleFlip();
  } else if (key === "b" || key === "B") {
    e.preventDefault();
    cycleBackground();
  } else if (key === "p" || key === "P") {
    e.preventDefault();
    cyclePixelMode();
  } else if (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown"
  ) {
    e.preventDefault();
    if (!elViewport.classList.contains("can-pan")) return;
    const step = e.shiftKey ? 120 : 40;
    if (key === "ArrowLeft") state.tx += step;
    if (key === "ArrowRight") state.tx -= step;
    if (key === "ArrowUp") state.ty += step;
    if (key === "ArrowDown") state.ty -= step;
    state.isFit = false;
    applyTransformNow();
  }
});

const resizeObserver = new ResizeObserver(() => {
  updateViewportMetrics();
  if (state.isFit && state.naturalWidth) {
    fitToViewport(false);
  }
});
resizeObserver.observe(elViewport);
window.addEventListener("resize", updateViewportMetrics);
updateViewportMetrics();

async function init() {
  diag.phase = "connecting";

  window.setTimeout(() => {
    if (
      !state.hasImage &&
      diag.phase !== "ready" &&
      elOverlay.classList.contains("hidden")
    ) {
      const ctxKeys = Object.keys(
        (app.getHostContext() as Record<string, unknown>) || {},
      );
      showStatus(
        "Waiting for image…",
        `phase=${diag.phase} | connected=${state.connected} | events=[${diag.events.join(", ")}] | ctx=[${ctxKeys.join(", ")}]` +
          (diag.lastError ? ` | err=${diag.lastError}` : ""),
        false,
        true,
      );
    }
  }, 2500);

  try {
    await app.connect();
    state.connected = true;
    diag.phase = "connected";

    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }

    if (state.pendingFile) {
      const next = state.pendingFile;
      state.pendingFile = null;
      void loadFromHostResource(next);
    } else {
      const ctxFile = findFileDeep(ctx);
      if (ctxFile) {
        void loadFromHostResource(ctxFile);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    diag.lastError = msg;
    showStatus("Connection failed", msg, true, false);
  }
}

void init();
