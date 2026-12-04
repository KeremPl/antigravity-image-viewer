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

type CachedImage = {
  id: string;
  resourceUri: string;
  name: string;
  url: string;
  isBlobUrl: boolean;
  byteLength: number;
  naturalWidth: number;
  naturalHeight: number;
  img: HTMLImageElement;
  fingerprint: string;
  lastUsedAt: number;
};

type Uint8ArrayWithBase64 = Uint8ArrayConstructor & {
  fromBase64?: (base64: string) => Uint8Array;
};

type BgMode = "checker" | "dark" | "light";

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
const MAX_CACHE_ENTRIES = 24;
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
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
const elTabStrip = document.getElementById("tab-strip") as HTMLDivElement;
const elTabList = document.getElementById("tab-list") as HTMLDivElement;
const elBtnAb = document.getElementById("btn-ab") as HTMLButtonElement;
const elBtnLock = document.getElementById("btn-lock") as HTMLButtonElement;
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
  lockView: false,
  pixelMode: "auto" as "auto" | "on" | "off",
  bgIndex: 0,
  naturalWidth: 0,
  naturalHeight: 0,
  byteLength: 0,
  isFit: true,
  hasImage: false,
  activeId: "",
  previousId: "",
  requestedUri: "",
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

const sessionTabs: CachedImage[] = [];
const uriToEntry = new Map<string, CachedImage>();
const inFlightReads = new Map<string, Promise<ResourceResponse>>();
let cacheTotalBytes = 0;
let nextEntryId = 1;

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

function computePayloadFingerprint(item: ResourceItem): string {
  const raw =
    typeof item.blob === "string"
      ? item.blob
      : typeof item.text === "string"
        ? item.text
        : "";
  const len = raw.length;
  if (len <= 192) return `${len}:${raw}`;
  const mid = len >> 1;
  return `${len}:${raw.slice(0, 64)}:${raw.slice(mid - 32, mid + 32)}:${raw.slice(len - 64)}`;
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
        // Fall through to native data: URL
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

function releaseEntry(entry: CachedImage) {
  cacheTotalBytes = Math.max(0, cacheTotalBytes - entry.byteLength);
  for (const [uri, mapped] of uriToEntry) {
    if (mapped === entry) {
      uriToEntry.delete(uri);
    }
  }
  if (entry.isBlobUrl && elImage !== entry.img) {
    URL.revokeObjectURL(entry.url);
  }
}

function enforceCacheLimit() {
  while (
    sessionTabs.length > MAX_CACHE_ENTRIES ||
    (cacheTotalBytes > MAX_CACHE_BYTES && sessionTabs.length > 2)
  ) {
    // Evict least-recently-used tab that is not currently active or previous A/B target
    let victimIdx = -1;
    let oldestTime = Infinity;
    for (let i = 0; i < sessionTabs.length; i++) {
      const tab = sessionTabs[i];
      if (tab.id === state.activeId || tab.id === state.previousId) continue;
      if (tab.lastUsedAt < oldestTime) {
        oldestTime = tab.lastUsedAt;
        victimIdx = i;
      }
    }
    if (victimIdx < 0) break;
    const [victim] = sessionTabs.splice(victimIdx, 1);
    releaseEntry(victim);
  }
}

function upsertSessionEntry(entry: CachedImage): CachedImage {
  // Reuse existing tab if same filename + content fingerprint (handles new UUID on reopen)
  const existing = sessionTabs.find(
    (t) => t.name === entry.name && t.fingerprint === entry.fingerprint,
  );
  if (existing) {
    if (entry.isBlobUrl && entry.url !== existing.url) {
      URL.revokeObjectURL(entry.url);
    }
    existing.resourceUri = entry.resourceUri;
    existing.lastUsedAt = Date.now();
    uriToEntry.set(entry.resourceUri, existing);
    return existing;
  }

  sessionTabs.push(entry);
  uriToEntry.set(entry.resourceUri, entry);
  cacheTotalBytes += entry.byteLength;
  enforceCacheLimit();
  return entry;
}

function renderTabStrip() {
  const show = sessionTabs.length >= 2;
  const wasHidden = elTabStrip.classList.contains("hidden");
  elTabStrip.classList.toggle("hidden", !show);

  if (show) {
    elTabList.textContent = "";
    for (const tab of sessionTabs) {
      const btn = document.createElement("div");
      btn.className = "tab-item" + (tab.id === state.activeId ? " active" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(tab.id === state.activeId));
      btn.title = `${tab.name} (${tab.naturalWidth} × ${tab.naturalHeight})`;

      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = tab.name;

      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.textContent = "×";
      close.title = `Close ${tab.name}`;
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        closeSessionTab(tab.id);
      });

      btn.addEventListener("click", () => {
        if (tab.id !== state.activeId) {
          switchToEntry(tab, 0, "instant");
        }
      });

      btn.appendChild(label);
      btn.appendChild(close);
      elTabList.appendChild(btn);

      if (tab.id === state.activeId) {
        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }

    elBtnLock.classList.toggle("active", state.lockView);
  }

  if (wasHidden !== !show) {
    updateViewportMetrics();
    if (state.isFit && state.naturalWidth) {
      fitToViewport(false);
    }
  }
}

function closeSessionTab(id: string) {
  const idx = sessionTabs.findIndex((t) => t.id === id);
  if (idx < 0 || sessionTabs.length <= 1) return;

  const [removed] = sessionTabs.splice(idx, 1);
  if (state.previousId === id) {
    state.previousId = "";
  }

  if (state.activeId === id) {
    const next = sessionTabs[Math.min(idx, sessionTabs.length - 1)];
    switchToEntry(next, 0, "instant");
  } else {
    renderTabStrip();
  }
  releaseEntry(removed);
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

function applyTransformNow() {
  if (state.rafId) {
    window.cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }

  const nw = state.naturalWidth;
  const nh = state.naturalHeight;
  if (!nw || !nh) return;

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

function toggleLockView() {
  state.lockView = !state.lockView;
  elBtnLock.classList.toggle("active", state.lockView);
  showHud(state.lockView ? "View Locked" : "View Unlocked");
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

function switchToEntry(entry: CachedImage, loadMs: number, modeLabel: string) {
  const prevNw = state.naturalWidth;
  const prevNh = state.naturalHeight;
  const keepTransform = state.lockView && state.hasImage && !state.isFit;

  if (state.activeId && state.activeId !== entry.id) {
    state.previousId = state.activeId;
  }
  state.activeId = entry.id;
  entry.lastUsedAt = Date.now();

  state.naturalWidth = entry.naturalWidth;
  state.naturalHeight = entry.naturalHeight;
  state.byteLength = entry.byteLength;
  state.hasImage = true;
  state.lastLoadInfo = `${Math.round(loadMs)} ms · ${modeLabel} (boot ${Math.round(performance.now() - bootTime)} ms)`;

  if (elImage !== entry.img) {
    elStage.replaceChild(entry.img, elImage);
    elImage = entry.img;
  }
  elImage.classList.remove("is-empty");

  renderTabStrip();

  if (keepTransform && prevNw && prevNh) {
    // Preserve normalized viewport center across images of same or different size
    const vw = state.viewportWidth || elViewport.clientWidth;
    const vh = state.viewportHeight || elViewport.clientHeight;
    const centerRatioX = (vw / 2 - state.tx) / (prevNw * state.scale);
    const centerRatioY = (vh / 2 - state.ty) / (prevNh * state.scale);
    state.tx = vw / 2 - centerRatioX * entry.naturalWidth * state.scale;
    state.ty = vh / 2 - centerRatioY * entry.naturalHeight * state.scale;
    applyTransformNow();
  } else {
    state.rotation = 0;
    state.flipX = false;
    fitToViewport(false);
  }

  updatePixelRendering(true);
  updateMetaBar(entry.name);
  hideStatus();
  setLoadingIndicator(false);
}

function switchRelativeTab(delta: number) {
  const count = sessionTabs.length;
  if (count < 2) return;
  const curIdx = sessionTabs.findIndex((t) => t.id === state.activeId);
  const nextIdx = (((curIdx < 0 ? 0 : curIdx) + delta) % count + count) % count;
  const target = sessionTabs[nextIdx];
  if (target && target.id !== state.activeId) {
    switchToEntry(target, 0, "instant");
    showHud(`${nextIdx + 1}/${count} · ${target.name}`);
  }
}

function toggleAbImage() {
  if (sessionTabs.length < 2) return;
  let target = sessionTabs.find((t) => t.id === state.previousId);
  if (!target || target.id === state.activeId) {
    target = sessionTabs.find((t) => t.id !== state.activeId);
  }
  if (target) {
    switchToEntry(target, 0, "A/B");
    showHud(target.name);
  }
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

const app = new LiteMcpApp({ name: "image-zoom-viewer", version: "1.1.0" });

app.onevent = (method) => {
  if (diag.events.length < 20) {
    diag.events.push(method);
  }
};

function readResourceDeduped(uri: string): Promise<ResourceResponse> {
  const existing = inFlightReads.get(uri);
  if (existing) return existing;

  const promise = app
    .readServerResource<ResourceResponse>(uri)
    .finally(() => {
      inFlightReads.delete(uri);
    });

  inFlightReads.set(uri, promise);
  return promise;
}

async function loadFromHostResource(file: FileDescriptor) {
  if (!state.connected) {
    state.pendingFile = file;
    return;
  }

  const t0 = performance.now();
  const cached = uriToEntry.get(file.resourceUri);
  if (cached) {
    state.requestedUri = file.resourceUri;
    diag.phase = "ready";
    switchToEntry(cached, performance.now() - t0, "cache");
    return;
  }

  if (state.requestedUri === file.resourceUri) return;
  const mySeq = ++state.loadSeq;
  state.requestedUri = file.resourceUri;

  diag.phase = `reading:${file.name}`;
  elFileName.textContent = file.name;
  elFileName.title = file.name;
  setLoadingIndicator(true);

  try {
    const res = await readResourceDeduped(file.resourceUri);
    if (mySeq !== state.loadSeq) return;

    const item = res?.contents?.[0];
    if (!item) {
      throw new Error("Host returned empty resource content.");
    }

    diag.phase = `decoding:${file.name}`;
    const mime = inferMimeType(file.name, item.mimeType);
    const fingerprint = computePayloadFingerprint(item);

    // Fast-path: if identical content is already decoded in memory (new UUID for same image)
    const dup = sessionTabs.find(
      (t) => t.name === file.name && t.fingerprint === fingerprint,
    );
    if (dup) {
      dup.resourceUri = file.resourceUri;
      uriToEntry.set(file.resourceUri, dup);
      diag.phase = "ready";
      switchToEntry(dup, performance.now() - t0, "cache");
      return;
    }

    const source = createImageSource(item, mime);
    let decodedImg: HTMLImageElement;
    try {
      decodedImg = await loadAndDecodeImage(source.url, file.name, mime);
    } catch (decodeErr) {
      if (source.isBlobUrl) URL.revokeObjectURL(source.url);
      throw decodeErr;
    }

    const entry = upsertSessionEntry({
      id: `t${nextEntryId++}`,
      resourceUri: file.resourceUri,
      name: file.name,
      url: source.url,
      isBlobUrl: source.isBlobUrl,
      byteLength: source.byteLength,
      naturalWidth: decodedImg.naturalWidth || decodedImg.width || 512,
      naturalHeight: decodedImg.naturalHeight || decodedImg.height || 512,
      img: decodedImg,
      fingerprint,
      lastUsedAt: Date.now(),
    });

    if (mySeq !== state.loadSeq) return;
    diag.phase = "ready";
    switchToEntry(entry, performance.now() - t0, "rpc");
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

// Fire resources/read immediately on tool-input (0ms delay)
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

// Double-click toggles Fit <-> 100% (or 200% if already near 100%)
elViewport.addEventListener("dblclick", (e) => {
  if (!state.naturalWidth) return;
  if (state.isFit) {
    const target = Math.abs(state.scale - 1) < 0.08 ? 2 : 1;
    zoomAtPoint(target, e.clientX, e.clientY, true, true);
  } else {
    fitToViewport(true);
  }
});

// Toolbar & tab-strip buttons
elBtnAb.addEventListener("click", () => toggleAbImage());
elBtnLock.addEventListener("click", () => toggleLockView());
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
  if (key === "q" || key === "Q") {
    if (sessionTabs.length >= 2) {
      e.preventDefault();
      toggleAbImage();
    }
  } else if (key === "l" || key === "L") {
    e.preventDefault();
    toggleLockView();
  } else if (key === "[" || key === "PageUp") {
    if (sessionTabs.length >= 2) {
      e.preventDefault();
      switchRelativeTab(-1);
    }
  } else if (key === "]" || key === "PageDown") {
    if (sessionTabs.length >= 2) {
      e.preventDefault();
      switchRelativeTab(1);
    }
  } else if (key === "+" || key === "=") {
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
    if (
      state.isFit &&
      sessionTabs.length >= 2 &&
      (key === "ArrowLeft" || key === "ArrowRight")
    ) {
      switchRelativeTab(key === "ArrowLeft" ? -1 : 1);
      return;
    }
    const step = e.shiftKey ? 120 : 40;
    if (key === "ArrowLeft") state.tx += step;
    if (key === "ArrowRight") state.tx -= step;
    if (key === "ArrowUp") state.ty += step;
    if (key === "ArrowDown") state.ty -= step;
    state.isFit = false;
    applyTransformNow();
  }
});

// Keep viewport metrics cached and re-fit smoothly on resize when in Fit mode
const resizeObserver = new ResizeObserver(() => {
  updateViewportMetrics();
  if (state.isFit && state.naturalWidth) {
    fitToViewport(false);
  }
});
resizeObserver.observe(elViewport);
window.addEventListener("resize", updateViewportMetrics);
updateViewportMetrics();

// Connect to Antigravity host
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
