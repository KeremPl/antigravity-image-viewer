import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type FileDescriptor = {
  name: string;
  resourceUri: string;
};

type BgMode = "checker" | "dark" | "light";

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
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
const elImage = document.getElementById("image") as HTMLImageElement;
const elFileName = document.getElementById("file-name") as HTMLSpanElement;
const elFileInfo = document.getElementById("file-info") as HTMLSpanElement;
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
  loadedUri: "" as string,
  objectUrl: "" as string,
  dragging: false,
  dragStartX: 0,
  dragStartY: 0,
  dragOriginTx: 0,
  dragOriginTy: 0,
  hudTimer: 0 as number,
  pendingFile: null as FileDescriptor | null,
  connected: false,
};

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

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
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

function updatePixelRendering() {
  const shouldPixelate =
    state.pixelMode === "on" ||
    (state.pixelMode === "auto" && state.scale >= 4);
  elImage.classList.toggle("pixelated", shouldPixelate);
  elBtnPixel.classList.toggle("active", state.pixelMode === "on");
  elBtnPixel.title =
    state.pixelMode === "auto"
      ? "Crisp pixels: Auto (>=400%) — Click or press P"
      : state.pixelMode === "on"
        ? "Crisp pixels: Forced ON — Click or press P"
        : "Crisp pixels: Smooth — Click or press P";
}

function applyTransform() {
  const nw = state.naturalWidth;
  const nh = state.naturalHeight;
  if (!nw || !nh) return;

  // Translate to stage anchor, scale, then rotate/flip around image center
  const cx = nw / 2;
  const cy = nh / 2;
  const sx = state.flipX ? -1 : 1;

  elStage.style.transform =
    `translate(${state.tx}px, ${state.ty}px) ` +
    `scale(${state.scale}) ` +
    `translate(${cx}px, ${cy}px) ` +
    `rotate(${state.rotation}deg) ` +
    `scaleX(${sx}) ` +
    `translate(${-cx}px, ${-cy}px)`;

  const pct = Math.round(state.scale * 100);
  elZoomLevel.textContent = `${pct}%`;
  elBtnFit.classList.toggle("active", state.isFit);
  elBtnActual.classList.toggle("active", !state.isFit && Math.abs(state.scale - 1) < 0.005);
  elBtnFlip.classList.toggle("active", state.flipX);
  updatePixelRendering();
}

function centerAtScale(scale: number, markFit = false) {
  const vw = elViewport.clientWidth;
  const vh = elViewport.clientHeight;
  if (!vw || !vh || !state.naturalWidth || !state.naturalHeight) return;

  state.scale = clampScale(scale);
  state.tx = (vw - state.naturalWidth * state.scale) / 2;
  state.ty = (vh - state.naturalHeight * state.scale) / 2;
  state.isFit = markFit;
  applyTransform();
}

function fitToViewport(announce = false) {
  const vw = elViewport.clientWidth;
  const vh = elViewport.clientHeight;
  const { w, h } = getEffectiveDimensions();
  if (!vw || !vh || !w || !h) return;

  const pad = 24;
  const availW = Math.max(32, vw - pad * 2);
  const availH = Math.max(32, vh - pad * 2);
  const fitScale = Math.min(availW / w, availH / h, 1);

  centerAtScale(fitScale, true);
  if (announce) showHud(`Fit (${Math.round(state.scale * 100)}%)`);
}

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function zoomAtPoint(nextScale: number, clientX: number, clientY: number, announce = true) {
  const rect = elViewport.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;

  const clamped = clampScale(nextScale);
  const ratio = clamped / state.scale;
  if (Math.abs(ratio - 1) < 1e-6) return;

  state.tx = px - (px - state.tx) * ratio;
  state.ty = py - (py - state.ty) * ratio;
  state.scale = clamped;
  state.isFit = false;
  applyTransform();

  if (announce) showHud(`${Math.round(state.scale * 100)}%`);
}

function zoomByFactor(factor: number, clientX?: number, clientY?: number) {
  const rect = elViewport.getBoundingClientRect();
  const x = clientX ?? rect.left + rect.width / 2;
  const y = clientY ?? rect.top + rect.height / 2;
  zoomAtPoint(state.scale * factor, x, y);
}

function rotateBy(deltaDeg: number) {
  state.rotation = (state.rotation + deltaDeg + 360) % 360;
  if (state.isFit) {
    fitToViewport(false);
  } else {
    applyTransform();
  }
  showHud(`Rotate ${state.rotation}°`);
}

function toggleFlip() {
  state.flipX = !state.flipX;
  applyTransform();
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
  updatePixelRendering();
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
}

const diag = {
  phase: "boot",
  events: [] as string[],
  lastError: "",
};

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

window.addEventListener("error", (ev) => {
  diag.lastError = ev.message || String(ev.error || "Unknown script error");
  showStatus("Viewer script error", diag.lastError, true, false);
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev.reason;
  diag.lastError = reason instanceof Error ? reason.message : String(reason);
  showStatus("Viewer promise error", diag.lastError, true, false);
});

// Observe raw host messages in case a notification bypasses or fails SDK parsing
window.addEventListener("message", (ev) => {
  const data = ev.data;
  if (!data || typeof data !== "object") return;
  const method = typeof (data as Record<string, unknown>).method === "string"
    ? String((data as Record<string, unknown>).method)
    : typeof (data as Record<string, unknown>).id !== "undefined"
      ? `resp#${String((data as Record<string, unknown>).id)}`
      : "msg";
  if (diag.events.length < 20) {
    diag.events.push(method);
  }
  const found = findFileDeep((data as Record<string, unknown>).params ?? (data as Record<string, unknown>).result);
  if (found && !state.loadedUri) {
    void loadImageFile(found);
  }
});

function rawReadResource(uri: string): Promise<{ contents?: Array<{ blob?: string; text?: string; mimeType?: string }> }> {
  return new Promise((resolveReq, rejectReq) => {
    const reqId = `izv-read-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onResp);
      rejectReq(new Error("Timed out waiting for resources/read response."));
    }, 15000);

    function onResp(ev: MessageEvent) {
      const d = ev.data;
      if (!d || typeof d !== "object" || d.id !== reqId) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onResp);
      if (d.error) {
        rejectReq(new Error(d.error.message || JSON.stringify(d.error)));
      } else {
        resolveReq(d.result || {});
      }
    }

    window.addEventListener("message", onResp);
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        id: reqId,
        method: "resources/read",
        params: { uri },
      },
      "*",
    );
  });
}

const app = new App(
  { name: "image-zoom-viewer", version: "1.0.0" },
  {},
  { autoResize: false },
);

async function loadImageFile(file: FileDescriptor) {
  if (!state.connected) {
    state.pendingFile = file;
    diag.phase = `queued:${file.name}`;
    showStatus(`Waiting for host handshake (${file.name})…`, "", false, true);
    return;
  }
  if (state.loadedUri === file.resourceUri) return;
  state.loadedUri = file.resourceUri;
  state.pendingFile = null;
  diag.phase = `reading:${file.name}`;

  elFileName.textContent = file.name;
  elFileName.title = file.name;
  elFileInfo.textContent = "";
  showStatus(`Loading ${file.name}…`, "", false, true);

  try {
    let res: { contents?: Array<{ blob?: string; text?: string; mimeType?: string }> };
    try {
      res = (await app.readServerResource({ uri: file.resourceUri })) as typeof res;
    } catch (sdkErr) {
      diag.lastError = `sdk-read: ${sdkErr instanceof Error ? sdkErr.message : String(sdkErr)}`;
      res = await rawReadResource(file.resourceUri);
    }

    const item = res?.contents?.[0];
    if (!item) {
      throw new Error("Host returned empty resource content.");
    }

    diag.phase = `decoding:${file.name}`;
    const mime = inferMimeType(file.name, item.mimeType);
    let blob: Blob;

    if ("blob" in item && typeof item.blob === "string") {
      const bytes = decodeBase64ToBytes(item.blob);
      state.byteLength = bytes.byteLength;
      blob = new Blob([bytes], { type: mime });
    } else if ("text" in item && typeof item.text === "string") {
      const encoded = new TextEncoder().encode(item.text);
      state.byteLength = encoded.byteLength;
      blob = new Blob([encoded], { type: mime });
    } else {
      throw new Error("Unsupported resource payload format.");
    }

    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
    }
    state.objectUrl = URL.createObjectURL(blob);

    await new Promise<void>((resolveLoad, rejectLoad) => {
      elImage.onload = () => resolveLoad();
      elImage.onerror = () =>
        rejectLoad(new Error("Browser failed to decode this image."));
      elImage.alt = file.name;
      elImage.src = state.objectUrl;
    });

    state.naturalWidth = elImage.naturalWidth || elImage.width || 512;
    state.naturalHeight = elImage.naturalHeight || elImage.height || 512;
    state.rotation = 0;
    state.flipX = false;
    diag.phase = "ready";

    updateMetaBar(file.name);
    hideStatus();
    fitToViewport(false);
    elViewport.focus({ preventScroll: true });
  } catch (err) {
    state.loadedUri = "";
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

// Register handlers BEFORE connect()
app.ontoolinput = (params) => {
  diag.events.push("sdk:toolinput");
  const file = findFileDeep(params);
  if (file) {
    void loadImageFile(file);
  }
};

app.ontoolresult = (result) => {
  diag.events.push("sdk:toolresult");
  const file = findFileDeep(result);
  if (file) {
    void loadImageFile(file);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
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

    // Normalize wheel & trackpad pinch smoothly
    const delta = -e.deltaY;
    const speed = e.ctrlKey ? 0.01 : 0.0018;
    const factor = Math.exp(delta * speed);
    zoomAtPoint(state.scale * factor, e.clientX, e.clientY);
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
  applyTransform();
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
    zoomAtPoint(target, e.clientX, e.clientY, true);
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
elBtnZoomLevel.addEventListener("click", () => {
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
    const step = e.shiftKey ? 120 : 40;
    if (key === "ArrowLeft") state.tx += step;
    if (key === "ArrowRight") state.tx -= step;
    if (key === "ArrowUp") state.ty += step;
    if (key === "ArrowDown") state.ty -= step;
    state.isFit = false;
    applyTransform();
  }
});

// Re-fit smoothly on side-panel resize when in Fit mode
const resizeObserver = new ResizeObserver(() => {
  if (state.isFit && state.naturalWidth) {
    fitToViewport(false);
  }
});
resizeObserver.observe(elViewport);

// Connect to Antigravity host
async function init() {
  diag.phase = "connecting";
  showStatus("Connecting to Antigravity…", "", false, true);

  window.setTimeout(() => {
    if (diag.phase !== "ready" && !elOverlay.classList.contains("hidden")) {
      const ctxKeys = Object.keys((app.getHostContext() as Record<string, unknown>) || {});
      elStatusSub.textContent =
        `phase=${diag.phase} | connected=${state.connected} | events=[${diag.events.join(", ")}] | ctx=[${ctxKeys.join(", ")}]` +
        (diag.lastError ? ` | err=${diag.lastError}` : "");
    }
  }, 2200);

  try {
    await app.connect();
    state.connected = true;
    diag.phase = "connected";
    showStatus("Waiting for file…", "", false, true);

    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }

    const ctxFile = findFileDeep(ctx);
    if (state.pendingFile) {
      void loadImageFile(state.pendingFile);
    } else if (ctxFile) {
      void loadImageFile(ctxFile);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    diag.lastError = msg;
    showStatus("Connection failed", msg, true, false);
  }
}

void init();
