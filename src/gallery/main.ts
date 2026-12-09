import {
  LiteMcpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "../ui/mcp-bridge";

type GalleryItem = {
  id: string;
  name: string;
  path?: string;
  url: string;
  size?: number;
  isLocalDrop?: boolean;
};

type SubdirEntry = {
  name: string;
  path: string;
};

type QuickPlace = {
  label: string;
  path: string;
  recent?: boolean;
};

type GalleryPayload = {
  ok?: boolean;
  error?: string;
  sessionId?: string;
  isCustomSet?: boolean;
  directory?: string;
  parentDir?: string;
  subdirs?: SubdirEntry[];
  items?: GalleryItem[];
  activeIndex?: number;
  compareIndex?: number;
  mode?: "single" | "side" | "split";
  quickPlaces?: QuickPlace[];
};

type ToolInputArgs = {
  path?: string;
  paths?: string[];
  activeIndex?: number;
  compareIndex?: number;
  mode?: "single" | "side" | "split";
};

const CURRENT_SESSION_ID =
  document.querySelector('meta[name="izv-session"]')?.getAttribute("content") || "";

type DecodedEntry = {
  key: string;
  url: string;
  isBlobUrl: boolean;
  img: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  size: number;
};

type ViewMode = "single" | "side" | "split";
type BgMode = "checker" | "dark" | "light";

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
const MAX_DECODED_CACHE = 48;
const BG_MODES: BgMode[] = ["checker", "dark", "light"];
const BG_LABELS: Record<BgMode, string> = {
  checker: "Checker",
  dark: "Dark",
  light: "Light",
};

const elBtnUp = document.getElementById("btn-up") as HTMLButtonElement;
const elPathForm = document.getElementById("path-form") as HTMLFormElement;
const elPathInput = document.getElementById("path-input") as HTMLInputElement;
const elBtnRefresh = document.getElementById("btn-refresh") as HTMLButtonElement;
const elBtnSubfolders = document.getElementById("btn-subfolders") as HTMLButtonElement;
const elSubdirBar = document.getElementById("subdir-bar") as HTMLDivElement;

const elBtnPrev = document.getElementById("btn-prev") as HTMLButtonElement;
const elNavCounter = document.getElementById("nav-counter") as HTMLSpanElement;
const elBtnNext = document.getElementById("btn-next") as HTMLButtonElement;

const elBtnModeSingle = document.getElementById("btn-mode-single") as HTMLButtonElement;
const elBtnModeAb = document.getElementById("btn-mode-ab") as HTMLButtonElement;
const elBtnModeSide = document.getElementById("btn-mode-side") as HTMLButtonElement;
const elBtnModeSplit = document.getElementById("btn-mode-split") as HTMLButtonElement;

const elBtnZoomOut = document.getElementById("btn-zoom-out") as HTMLButtonElement;
const elZoomLevel = document.getElementById("btn-zoom-level") as HTMLButtonElement;
const elBtnZoomIn = document.getElementById("btn-zoom-in") as HTMLButtonElement;
const elBtnFit = document.getElementById("btn-fit") as HTMLButtonElement;
const elBtnActual = document.getElementById("btn-actual") as HTMLButtonElement;
const elBtnLock = document.getElementById("btn-lock") as HTMLButtonElement;
const elBtnRotate = document.getElementById("btn-rotate") as HTMLButtonElement;
const elBtnFlip = document.getElementById("btn-flip") as HTMLButtonElement;
const elBtnPixel = document.getElementById("btn-pixel") as HTMLButtonElement;
const elBtnBg = document.getElementById("btn-bg") as HTMLButtonElement;
const elBtnFilmstrip = document.getElementById("btn-filmstrip") as HTMLButtonElement;

const elWorkspace = document.getElementById("workspace") as HTMLDivElement;
const elPaneA = document.getElementById("pane-a") as HTMLDivElement;
const elPaneB = document.getElementById("pane-b") as HTMLDivElement;
const elStageA = document.getElementById("stage-a") as HTMLDivElement;
const elStageB = document.getElementById("stage-b") as HTMLDivElement;
const elStageSplit = document.getElementById("stage-split") as HTMLDivElement;
let elImgA = document.getElementById("img-a") as HTMLImageElement;
let elImgB = document.getElementById("img-b") as HTMLImageElement;
let elImgSplit = document.getElementById("img-split") as HTMLImageElement;
const elSplitLayer = document.getElementById("split-layer") as HTMLDivElement;
const elSplitDivider = document.getElementById("split-divider") as HTMLDivElement;
const elBadgeA = document.getElementById("badge-a") as HTMLDivElement;
const elBadgeB = document.getElementById("badge-b") as HTMLDivElement;
const elBadgeSplitB = document.getElementById("badge-split-b") as HTMLDivElement;

const elEmptyOverlay = document.getElementById("empty-overlay") as HTMLDivElement;
const elEmptySub = document.getElementById("empty-sub") as HTMLDivElement;
const elQuickPlaces = document.getElementById("quick-places") as HTMLDivElement;
const elDropOverlay = document.getElementById("drop-overlay") as HTMLDivElement;
const elHud = document.getElementById("hud") as HTMLDivElement;

const elFilmstrip = document.getElementById("filmstrip") as HTMLElement;
const elMetaActive = document.getElementById("meta-active") as HTMLSpanElement;
const elThumbList = document.getElementById("thumb-list") as HTMLDivElement;

const state = {
  directory: "",
  parentDir: "",
  subdirs: [] as SubdirEntry[],
  showSubdirs: false,
  items: [] as GalleryItem[],
  activeIndex: -1,
  compareIndex: -1,
  abShowingB: false,
  mode: "single" as ViewMode,
  showFilmstrip: true,
  lockView: false,
  splitRatio: 0.5,
  scale: 1,
  tx: 0,
  ty: 0,
  rotation: 0,
  flipX: false,
  pixelMode: "auto" as "auto" | "on" | "off",
  bgIndex: 0,
  isFit: true,
  nwA: 0,
  nhA: 0,
  nwB: 0,
  nhB: 0,
  draggingPane: null as HTMLElement | null,
  dragStartX: 0,
  dragStartY: 0,
  dragOriginTx: 0,
  dragOriginTy: 0,
  draggingSplit: false,
  rafId: 0,
  hudTimer: 0,
  renderSeq: 0,
  connected: false,
  pendingPayload: null as GalleryPayload | null,
};

const decodedCache = new Map<string, DecodedEntry>();
const inFlightDecode = new Map<string, Promise<DecodedEntry>>();
const fallbackUrlMap = new Map<string, string>();
let dropCounter = 1;

const app = new LiteMcpApp({ name: "image-gallery-compare", version: "1.2.0" });

function formatBytes(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showHud(message: string) {
  elHud.textContent = message;
  elHud.classList.add("visible");
  window.clearTimeout(state.hudTimer);
  state.hudTimer = window.setTimeout(() => {
    elHud.classList.remove("visible");
  }, 1100);
}

function cacheKeyFor(item: GalleryItem): string {
  return item.url || item.id;
}

function putDecodedCache(entry: DecodedEntry) {
  if (decodedCache.has(entry.key)) {
    decodedCache.delete(entry.key);
  }
  decodedCache.set(entry.key, entry);

  while (decodedCache.size > MAX_DECODED_CACHE) {
    const oldestKey = decodedCache.keys().next().value;
    if (!oldestKey) break;
    const activeItem = state.items[state.activeIndex];
    const compareItem = state.items[state.compareIndex];
    if (
      (activeItem && cacheKeyFor(activeItem) === oldestKey) ||
      (compareItem && cacheKeyFor(compareItem) === oldestKey)
    ) {
      const keep = decodedCache.get(oldestKey)!;
      decodedCache.delete(oldestKey);
      decodedCache.set(oldestKey, keep);
      break;
    }
    const evicted = decodedCache.get(oldestKey);
    decodedCache.delete(oldestKey);
    if (evicted?.isBlobUrl && !state.items.some((it) => it.url === evicted.url)) {
      URL.revokeObjectURL(evicted.url);
    }
  }
}

function decodeImageUrl(src: string, alt: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.className = "viewer-image";
    img.alt = alt;
    img.draggable = false;
    img.decoding = "async";

    let done = false;
    const ok = () => {
      if (done) return;
      done = true;
      resolve(img);
    };
    const fail = () => {
      if (done) return;
      done = true;
      reject(new Error(`Failed to load ${alt}`));
    };

    img.onerror = fail;
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(ok, () => {
          if (img.naturalWidth > 0 || img.width > 0) ok();
          else fail();
        });
      } else {
        ok();
      }
    };
    img.src = src;
  });
}

async function fetchFallbackBlobUrl(item: GalleryItem): Promise<string> {
  const fbKey = item.path || item.id;
  const existing = fallbackUrlMap.get(fbKey);
  if (existing) return existing;

  const res = await app.callServerTool<{
    structuredContent?: { base64?: string; mime?: string };
  }>(
    "gallery_read_image",
    {
      id: item.id,
      ...(item.path ? { path: item.path } : {}),
    },
    15000,
  );

  const sc = res?.structuredContent;
  if (!sc?.base64) {
    throw new Error(`Fallback read failed for ${item.name}`);
  }
  const mime = sc.mime || "image/png";
  const bin = atob(sc.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
  fallbackUrlMap.set(fbKey, blobUrl);
  return blobUrl;
}

function ensureDecoded(item: GalleryItem): Promise<DecodedEntry> {
  const key = cacheKeyFor(item);
  const hit = decodedCache.get(key);
  if (hit) {
    decodedCache.delete(key);
    decodedCache.set(key, hit);
    return Promise.resolve(hit);
  }

  const inflight = inFlightDecode.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    const fbKey = item.path || item.id;
    let url = fallbackUrlMap.get(fbKey) || item.url;
    let isBlobUrl = Boolean(item.isLocalDrop || fallbackUrlMap.has(fbKey));
    let img: HTMLImageElement;

    try {
      img = await decodeImageUrl(url, item.name);
    } catch {
      if (item.isLocalDrop) throw new Error(`Could not decode ${item.name}`);
      // Automatic fallback to MCP base64 tool if loopback HTTP is unavailable
      url = await fetchFallbackBlobUrl(item);
      isBlobUrl = true;
      img = await decodeImageUrl(url, item.name);
    }

    const entry: DecodedEntry = {
      key,
      url,
      isBlobUrl,
      img,
      naturalWidth: img.naturalWidth || img.width || 512,
      naturalHeight: img.naturalHeight || img.height || 512,
      size: item.size || 0,
    };
    putDecodedCache(entry);
    return entry;
  })().finally(() => {
    inFlightDecode.delete(key);
  });

  inFlightDecode.set(key, promise);
  return promise;
}

function prefetchNeighbors() {
  const n = state.items.length;
  if (n <= 1 || state.activeIndex < 0) return;

  const offsets = [1, -1, 2, -2, 3];
  for (const d of offsets) {
    const idx = ((state.activeIndex + d) % n + n) % n;
    const item = state.items[idx];
    if (item && !decodedCache.has(cacheKeyFor(item))) {
      void ensureDecoded(item).catch(() => {});
    }
  }
  if (state.compareIndex >= 0 && state.compareIndex < n) {
    const cmp = state.items[state.compareIndex];
    if (cmp && !decodedCache.has(cacheKeyFor(cmp))) {
      void ensureDecoded(cmp).catch(() => {});
    }
  }
}

function getEffectiveDims(nw: number, nh: number): { w: number; h: number } {
  const rot = ((state.rotation % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? { w: nh, h: nw } : { w: nw, h: nh };
}

function buildTransformString(
  tx: number,
  ty: number,
  scale: number,
  nw: number,
  nh: number,
): string {
  if (state.rotation === 0 && !state.flipX) {
    return `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
  }
  const cx = nw / 2;
  const cy = nh / 2;
  const sx = state.flipX ? -1 : 1;
  return (
    `translate3d(${tx}px, ${ty}px, 0) ` +
    `scale(${scale}) ` +
    `translate(${cx}px, ${cy}px) ` +
    `rotate(${state.rotation}deg) ` +
    `scaleX(${sx}) ` +
    `translate(${-cx}px, ${-cy}px)`
  );
}

function updatePixelClasses() {
  const shouldPixelate =
    state.pixelMode === "on" ||
    (state.pixelMode === "auto" && state.scale >= 4);
  elImgA.classList.toggle("pixelated", shouldPixelate);
  elImgB.classList.toggle("pixelated", shouldPixelate);
  elImgSplit.classList.toggle("pixelated", shouldPixelate);
  elBtnPixel.classList.toggle("active", state.pixelMode === "on");
}

function applyTransformsNow() {
  if (state.rafId) {
    window.cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  if (!state.nwA || !state.nhA) return;

  elStageA.style.transform = buildTransformString(
    state.tx,
    state.ty,
    state.scale,
    state.nwA,
    state.nhA,
  );

  if ((state.mode === "side" || state.mode === "split") && state.nwB && state.nhB) {
    // Sync B to the exact same visual coverage / normalized center as A even if resolutions differ
    const scaleB = state.scale * (state.nwA / state.nwB);
    const paneW = elPaneA.clientWidth || 1;
    const paneH = elPaneA.clientHeight || 1;
    const cxRatio = (paneW / 2 - state.tx) / (state.nwA * state.scale);
    const cyRatio = (paneH / 2 - state.ty) / (state.nhA * state.scale);

    const targetPane = state.mode === "side" ? elPaneB : elPaneA;
    const tw = targetPane.clientWidth || paneW;
    const th = targetPane.clientHeight || paneH;
    const txB = tw / 2 - cxRatio * state.nwB * scaleB;
    const tyB = th / 2 - cyRatio * state.nhB * scaleB;

    const tfB = buildTransformString(txB, tyB, scaleB, state.nwB, state.nhB);
    if (state.mode === "side") {
      elStageB.style.transform = tfB;
    } else {
      elStageSplit.style.transform = tfB;
    }
  }

  elZoomLevel.textContent = `${Math.round(state.scale * 100)}%`;
  elBtnFit.classList.toggle("active", state.isFit);
  elBtnActual.classList.toggle("active", !state.isFit && Math.abs(state.scale - 1) < 0.005);
  elBtnFlip.classList.toggle("active", state.flipX);
  updatePixelClasses();
}

function scheduleTransforms() {
  if (state.rafId) return;
  state.rafId = window.requestAnimationFrame(() => {
    state.rafId = 0;
    applyTransformsNow();
  });
}

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function centerAtScale(scale: number, markFit = false) {
  const vw = elPaneA.clientWidth;
  const vh = elPaneA.clientHeight;
  if (!vw || !vh || !state.nwA || !state.nhA) return;
  state.scale = clampScale(scale);
  state.tx = (vw - state.nwA * state.scale) / 2;
  state.ty = (vh - state.nhA * state.scale) / 2;
  state.isFit = markFit;
  applyTransformsNow();
}

function fitToViewport(announce = false) {
  const vw = elPaneA.clientWidth;
  const vh = elPaneA.clientHeight;
  const { w, h } = getEffectiveDims(state.nwA, state.nhA);
  if (!vw || !vh || !w || !h) return;
  const fitScale = Math.min(vw / w, vh / h);
  centerAtScale(fitScale, true);
  if (announce) showHud(`Fit (${Math.round(state.scale * 100)}%)`);
}

function zoomAtClientPoint(
  nextScale: number,
  clientX: number,
  clientY: number,
  pane: HTMLElement,
  announce = true,
  immediate = false,
) {
  const rect = pane.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  const clamped = clampScale(nextScale);
  const ratio = clamped / state.scale;
  if (Math.abs(ratio - 1) < 1e-6) return;

  state.tx = px - (px - state.tx) * ratio;
  state.ty = py - (py - state.ty) * ratio;
  state.scale = clamped;
  state.isFit = false;
  if (immediate) applyTransformsNow();
  else scheduleTransforms();
  if (announce) showHud(`${Math.round(state.scale * 100)}%`);
}

function zoomByFactor(factor: number) {
  const rect = elPaneA.getBoundingClientRect();
  zoomAtClientPoint(
    state.scale * factor,
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
    elPaneA,
    true,
    true,
  );
}

function updateSplitVisual() {
  const pct = Math.max(2, Math.min(98, state.splitRatio * 100));
  elSplitLayer.style.clipPath = `inset(0 0 0 ${pct}%)`;
  elSplitDivider.style.left = `${pct}%`;
}

function updateModeChrome() {
  document.body.dataset.mode = state.mode;
  const hasItems = state.items.length > 0;
  const hasCompare = state.compareIndex >= 0 && state.compareIndex < state.items.length;

  elPaneB.classList.toggle("hidden", state.mode !== "side");
  elSplitLayer.classList.toggle("hidden", state.mode !== "split" || !hasCompare);
  elSplitDivider.classList.toggle("hidden", state.mode !== "split" || !hasCompare);

  elBtnModeSingle.classList.toggle("active", state.mode === "single" && !state.abShowingB);
  elBtnModeAb.classList.toggle("active", state.mode === "single" && state.abShowingB);
  elBtnModeSide.classList.toggle("active", state.mode === "side");
  elBtnModeSplit.classList.toggle("active", state.mode === "split");
  elBtnLock.classList.toggle("active", state.lockView);
  elBtnFilmstrip.classList.toggle("active", state.showFilmstrip);

  elEmptyOverlay.classList.toggle("hidden", hasItems);
  elFilmstrip.classList.toggle("hidden", !hasItems || !state.showFilmstrip);

  if (state.mode === "split") {
    updateSplitVisual();
  }
}

function updateBadgesAndMeta(
  itemA: GalleryItem | undefined,
  itemB: GalleryItem | undefined,
  loadMs: number,
  fromCache: boolean,
) {
  const count = state.items.length;
  elNavCounter.textContent =
    count > 0 && state.activeIndex >= 0 ? `${state.activeIndex + 1} / ${count}` : "0 / 0";
  elBtnPrev.disabled = count <= 1;
  elBtnNext.disabled = count <= 1;

  if (!itemA) {
    elBadgeA.classList.add("hidden");
    elBadgeB.classList.add("hidden");
    elBadgeSplitB.classList.add("hidden");
    elMetaActive.textContent = "";
    return;
  }

  const timing = fromCache ? "0 ms cache" : `${Math.round(loadMs)} ms`;
  elMetaActive.textContent = `${itemA.name} · ${state.nwA} × ${state.nhA}${
    itemA.size ? ` · ${formatBytes(itemA.size)}` : ""
  } (${timing})`;

  if (state.mode === "single") {
    const showBadge = state.abShowingB || state.items.length > 1;
    elBadgeA.classList.toggle("hidden", !showBadge);
    elBadgeA.textContent = state.abShowingB ? `B · ${itemA.name}` : `A · ${itemA.name}`;
    elBadgeA.classList.toggle("pane-badge-b", state.abShowingB);
    elBadgeB.classList.add("hidden");
    elBadgeSplitB.classList.add("hidden");
  } else if (state.mode === "side") {
    elBadgeA.classList.remove("hidden");
    elBadgeA.classList.remove("pane-badge-b");
    elBadgeA.textContent = `A · ${itemA.name}`;
    if (itemB) {
      elBadgeB.classList.remove("hidden");
      elBadgeB.textContent = `B · ${itemB.name}`;
    } else {
      elBadgeB.classList.add("hidden");
    }
    elBadgeSplitB.classList.add("hidden");
  } else {
    elBadgeA.classList.remove("hidden");
    elBadgeA.classList.remove("pane-badge-b");
    elBadgeA.textContent = `A · ${itemA.name}`;
    elBadgeB.classList.add("hidden");
    if (itemB) {
      elBadgeSplitB.classList.remove("hidden");
      elBadgeSplitB.textContent = `B · ${itemB.name}`;
    } else {
      elBadgeSplitB.classList.add("hidden");
    }
  }
}

function updateThumbHighlights() {
  const children = elThumbList.children;
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as HTMLElement;
    const isA = i === state.activeIndex;
    const isB = i === state.compareIndex;
    el.classList.toggle("is-a", isA);
    el.classList.toggle("is-b", isB);

    const tagA = el.querySelector(".thumb-tag-a") as HTMLElement | null;
    const tagB = el.querySelector(".thumb-tag-b") as HTMLElement | null;
    if (tagA) tagA.classList.toggle("hidden", !isA);
    if (tagB) tagB.classList.toggle("hidden", !isB);

    if (isA) {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}

function renderFilmstrip() {
  elThumbList.textContent = "";
  for (let i = 0; i < state.items.length; i++) {
    const item = state.items[i];
    const card = document.createElement("div");
    card.className = "thumb-item";
    card.title = `${item.name}${item.size ? ` (${formatBytes(item.size)})` : ""}`;

    const img = document.createElement("img");
    img.className = "thumb-img";
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = item.name;
    img.src = fallbackUrlMap.get(item.path || item.id) || item.url;
    img.onerror = () => {
      if (!item.isLocalDrop) {
        void fetchFallbackBlobUrl(item)
          .then((u) => {
            img.src = u;
          })
          .catch(() => {});
      }
    };

    const tagA = document.createElement("span");
    tagA.className = "thumb-tag thumb-tag-a hidden";
    tagA.textContent = "A";

    const tagB = document.createElement("span");
    tagB.className = "thumb-tag thumb-tag-b hidden";
    tagB.textContent = "B";

    const setB = document.createElement("button");
    setB.type = "button";
    setB.className = "thumb-set-b";
    setB.textContent = "Set B";
    setB.title = "Assign as Compare B";
    setB.addEventListener("click", (e) => {
      e.stopPropagation();
      assignCompareIndex(i);
    });

    card.addEventListener("click", (e) => {
      if (e.shiftKey) {
        assignCompareIndex(i);
      } else {
        selectActiveIndex(i);
      }
    });

    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      assignCompareIndex(i);
    });

    card.appendChild(img);
    card.appendChild(tagA);
    card.appendChild(tagB);
    card.appendChild(setB);
    elThumbList.appendChild(card);
  }
  updateThumbHighlights();
}

function renderSubdirs() {
  const hasSubs = state.subdirs.length > 0;
  elBtnSubfolders.classList.toggle("hidden", !hasSubs);
  elBtnSubfolders.textContent = hasSubs ? `Folders (${state.subdirs.length})` : "Folders";
  elSubdirBar.classList.toggle("hidden", !hasSubs || !state.showSubdirs);
  elSubdirBar.textContent = "";

  if (!hasSubs) return;
  for (const sub of state.subdirs) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "subdir-chip";
    chip.textContent = `📁 ${sub.name}`;
    chip.title = sub.path;
    chip.addEventListener("click", () => {
      void browsePath(sub.path);
    });
    elSubdirBar.appendChild(chip);
  }
}

function renderQuickPlaces(places?: QuickPlace[]) {
  elQuickPlaces.textContent = "";
  if (!places || !places.length) return;
  for (const place of places) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "quick-chip";
    chip.textContent = place.recent ? `🕘 ${place.label}` : `📁 ${place.label}`;
    chip.title = place.path;
    chip.addEventListener("click", () => {
      void browsePath(place.path);
    });
    elQuickPlaces.appendChild(chip);
  }
}

function cloneImgNode(entry: DecodedEntry): HTMLImageElement {
  const clone = document.createElement("img");
  clone.className = "viewer-image";
  clone.src = entry.url;
  clone.alt = entry.img.alt;
  clone.draggable = false;
  return clone;
}

async function renderCurrentView(preserveTransformIfLocked = true) {
  updateModeChrome();
  if (state.items.length === 0 || state.activeIndex < 0) {
    updateBadgesAndMeta(undefined, undefined, 0, true);
    return;
  }

  const seq = ++state.renderSeq;
  const displayIndexA =
    state.mode === "single" && state.abShowingB && state.compareIndex >= 0
      ? state.compareIndex
      : state.activeIndex;
  const itemA = state.items[displayIndexA];
  const itemB =
    state.mode !== "single" && state.compareIndex >= 0
      ? state.items[state.compareIndex]
      : undefined;

  if (!itemA) return;

  const t0 = performance.now();
  const wasCachedA = decodedCache.has(cacheKeyFor(itemA));
  const prevNw = state.nwA;
  const prevNh = state.nhA;
  const shouldKeepTransform =
    preserveTransformIfLocked &&
    (state.lockView || state.mode !== "single" || state.abShowingB) &&
    prevNw > 0 &&
    !state.isFit;

  try {
    const [entryA, entryB] = await Promise.all([
      ensureDecoded(itemA),
      itemB ? ensureDecoded(itemB) : Promise.resolve(null),
    ]);
    if (seq !== state.renderSeq) return;

    state.nwA = entryA.naturalWidth;
    state.nhA = entryA.naturalHeight;

    // Swap pre-decoded img directly into Stage A (0ms paint!)
    const nodeA = elImgA === entryA.img ? entryA.img : entryA.img;
    if (nodeA.parentElement && nodeA.parentElement !== elStageA) {
      elStageA.replaceChild(cloneImgNode(entryA), elImgA);
      elImgA = elStageA.firstElementChild as HTMLImageElement;
    } else if (elImgA !== nodeA) {
      elStageA.replaceChild(nodeA, elImgA);
      elImgA = nodeA;
    }
    elImgA.classList.remove("is-empty");

    if (entryB && state.mode === "side") {
      state.nwB = entryB.naturalWidth;
      state.nhB = entryB.naturalHeight;
      const nodeB =
        entryB.img.parentElement && entryB.img.parentElement !== elStageB
          ? cloneImgNode(entryB)
          : entryB.img;
      if (elImgB !== nodeB) {
        elStageB.replaceChild(nodeB, elImgB);
        elImgB = nodeB;
      }
      elImgB.classList.remove("is-empty");
    } else if (entryB && state.mode === "split") {
      state.nwB = entryB.naturalWidth;
      state.nhB = entryB.naturalHeight;
      const nodeS =
        entryB.img.parentElement && entryB.img.parentElement !== elStageSplit
          ? cloneImgNode(entryB)
          : entryB.img;
      if (elImgSplit !== nodeS) {
        elStageSplit.replaceChild(nodeS, elImgSplit);
        elImgSplit = nodeS;
      }
      elImgSplit.classList.remove("is-empty");
    } else {
      state.nwB = 0;
      state.nhB = 0;
    }

    if (shouldKeepTransform && prevNw && prevNh) {
      const vw = elPaneA.clientWidth || 1;
      const vh = elPaneA.clientHeight || 1;
      const cxRatio = (vw / 2 - state.tx) / (prevNw * state.scale);
      const cyRatio = (vh / 2 - state.ty) / (prevNh * state.scale);
      state.tx = vw / 2 - cxRatio * state.nwA * state.scale;
      state.ty = vh / 2 - cyRatio * state.nhA * state.scale;
      applyTransformsNow();
    } else {
      fitToViewport(false);
    }

    updateBadgesAndMeta(itemA, itemB, performance.now() - t0, wasCachedA);
    updateThumbHighlights();
    prefetchNeighbors();
  } catch (err) {
    if (seq !== state.renderSeq) return;
    showHud(err instanceof Error ? err.message : "Could not load image");
  }
}

function selectActiveIndex(index: number) {
  if (index < 0 || index >= state.items.length) return;
  if (state.activeIndex === index && !state.abShowingB) return;
  if (state.activeIndex >= 0 && state.activeIndex !== index && state.compareIndex < 0) {
    state.compareIndex = state.activeIndex;
  }
  state.activeIndex = index;
  state.abShowingB = false;
  void renderCurrentView(true);
}

function assignCompareIndex(index: number) {
  if (index < 0 || index >= state.items.length) return;
  state.compareIndex = index;
  updateThumbHighlights();
  showHud(`Compare B: ${state.items[index].name}`);
  if (state.mode !== "single" || state.abShowingB) {
    void renderCurrentView(true);
  }
}

function stepActive(delta: number) {
  const n = state.items.length;
  if (n <= 1) return;
  const next = (((state.activeIndex < 0 ? 0 : state.activeIndex) + delta) % n + n) % n;
  selectActiveIndex(next);
}

function ensureComparePair(): boolean {
  if (state.items.length < 2) {
    showHud("Need at least 2 images to compare");
    return false;
  }
  if (
    state.compareIndex < 0 ||
    state.compareIndex >= state.items.length ||
    state.compareIndex === state.activeIndex
  ) {
    state.compareIndex = (state.activeIndex + 1) % state.items.length;
  }
  return true;
}

function setMode(nextMode: ViewMode) {
  if (nextMode !== "single" && !ensureComparePair()) return;
  state.mode = nextMode;
  state.abShowingB = false;
  void renderCurrentView(true);
  showHud(
    nextMode === "single"
      ? "Single View"
      : nextMode === "side"
        ? "Side-by-Side (Synced)"
        : "Split Slider (Synced)",
  );
}

function toggleAbBlink() {
  if (!ensureComparePair()) return;
  if (state.mode !== "single") {
    state.mode = "single";
    state.abShowingB = true;
  } else {
    state.abShowingB = !state.abShowingB;
  }
  void renderCurrentView(true);
  const shown = state.abShowingB
    ? state.items[state.compareIndex]
    : state.items[state.activeIndex];
  showHud(`${state.abShowingB ? "B" : "A"} · ${shown?.name || ""}`);
}

async function rehydrateStalePayload(payload: GalleryPayload): Promise<boolean> {
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const savedPaths = rawItems
    .map((it) => it.path)
    .filter((p): p is string => typeof p === "string" && p.length > 0);

  const browseArgs: ToolInputArgs = {};
  if (payload.isCustomSet && savedPaths.length > 0) {
    browseArgs.paths = savedPaths;
  } else if (payload.directory) {
    browseArgs.path = payload.directory;
  } else if (savedPaths.length > 0) {
    browseArgs.paths = savedPaths;
  } else {
    return false;
  }

  if (typeof payload.activeIndex === "number" && payload.activeIndex >= 0) {
    browseArgs.activeIndex = payload.activeIndex;
  }
  if (typeof payload.compareIndex === "number" && payload.compareIndex >= 0) {
    browseArgs.compareIndex = payload.compareIndex;
  }
  if (payload.mode) {
    browseArgs.mode = payload.mode;
  }

  try {
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_browse",
      browseArgs as Record<string, unknown>,
      10000,
    );
    if (res?.structuredContent) {
      applyGalleryPayload(res.structuredContent, false);
      return true;
    }
  } catch {
    // Fall back to rendering the saved payload (which still has path-based fallback reads)
  }
  return false;
}

function applyGalleryPayload(payload: GalleryPayload, allowRehydrate = true) {
  // After an Antigravity restart, replayed trajectory payloads carry old ephemeral ports/tokens.
  // Re-hydrate transparently via the live server so binary streaming & thumbnails work at 0ms again.
  const hasSavedItems =
    Boolean(payload.directory) ||
    (Array.isArray(payload.items) && payload.items.some((it) => Boolean(it.path)));
  if (
    allowRehydrate &&
    state.connected &&
    CURRENT_SESSION_ID &&
    payload.sessionId !== CURRENT_SESSION_ID &&
    hasSavedItems
  ) {
    void rehydrateStalePayload(payload).then((ok) => {
      if (!ok) applyGalleryPayload(payload, false);
    });
    return;
  }

  state.directory = payload.directory || "";
  state.parentDir = payload.parentDir || "";
  state.subdirs = Array.isArray(payload.subdirs) ? payload.subdirs : [];
  state.items = Array.isArray(payload.items) ? payload.items : [];
  state.activeIndex =
    typeof payload.activeIndex === "number" && payload.activeIndex >= 0
      ? Math.min(payload.activeIndex, state.items.length - 1)
      : state.items.length > 0
        ? 0
        : -1;
  state.compareIndex =
    typeof payload.compareIndex === "number" &&
    payload.compareIndex >= 0 &&
    payload.compareIndex < state.items.length
      ? payload.compareIndex
      : state.items.length > 1
        ? state.activeIndex === 0
          ? 1
          : 0
        : -1;
  state.abShowingB = false;
  state.mode = payload.mode || "single";
  state.rotation = 0;
  state.flipX = false;

  if (state.directory) {
    elPathInput.value = state.directory;
  }
  elBtnUp.disabled = !state.parentDir;
  renderSubdirs();
  renderQuickPlaces(payload.quickPlaces);

  if (payload.ok === false && payload.error) {
    elEmptySub.textContent = payload.error;
    elEmptySub.classList.add("error");
  } else if (state.items.length === 0 && state.directory) {
    elEmptySub.textContent =
      state.subdirs.length > 0
        ? `No images directly in "${state.directory}". Choose a subfolder above or drop images here.`
        : `No supported images found in "${state.directory}".`;
    elEmptySub.classList.remove("error");
    if (state.subdirs.length > 0) {
      state.showSubdirs = true;
      renderSubdirs();
    }
  } else {
    elEmptySub.textContent =
      "Paste a folder or image path above, ask the agent to open images here, or drag & drop files onto this panel.";
    elEmptySub.classList.remove("error");
  }

  renderFilmstrip();
  void renderCurrentView(false);
}

async function browsePath(targetPath: string) {
  if (!state.connected) return;
  try {
    showHud("Loading folder…");
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_browse",
      { path: targetPath },
      10000,
    );
    if (res?.structuredContent) {
      applyGalleryPayload(res.structuredContent, false);
    }
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not browse path");
  }
}

function addDroppedFiles(files: FileList | File[]) {
  const imageFiles = Array.from(files).filter((f) =>
    f.type.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(f.name),
  );
  if (!imageFiles.length) return;

  const newItems: GalleryItem[] = imageFiles.map((f) => ({
    id: `drop-${dropCounter++}`,
    name: f.name || `dropped-${dropCounter}.png`,
    url: URL.createObjectURL(f),
    size: f.size,
    isLocalDrop: true,
  }));

  const prevLen = state.items.length;
  state.items = [...state.items, ...newItems];
  state.activeIndex = prevLen;
  if (state.items.length >= 2 && state.compareIndex < 0) {
    state.compareIndex = prevLen > 0 ? prevLen - 1 : 1;
  }
  state.abShowingB = false;
  renderFilmstrip();
  void renderCurrentView(false);
  showHud(`Added ${newItems.length} image(s)`);
}

// Path bar events
elPathForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const val = elPathInput.value.trim();
  if (val) {
    void browsePath(val);
    elWorkspace.focus({ preventScroll: true });
  }
});

elBtnUp.addEventListener("click", () => {
  if (state.parentDir) void browsePath(state.parentDir);
});

elBtnRefresh.addEventListener("click", () => {
  if (state.directory) void browsePath(state.directory);
});

elBtnSubfolders.addEventListener("click", () => {
  state.showSubdirs = !state.showSubdirs;
  renderSubdirs();
});

// Mode & toolbar controls
elBtnPrev.addEventListener("click", () => stepActive(-1));
elBtnNext.addEventListener("click", () => stepActive(1));
elBtnModeSingle.addEventListener("click", () => setMode("single"));
elBtnModeAb.addEventListener("click", () => toggleAbBlink());
elBtnModeSide.addEventListener("click", () => setMode("side"));
elBtnModeSplit.addEventListener("click", () => setMode("split"));

elBtnZoomOut.addEventListener("click", () => zoomByFactor(0.8));
elBtnZoomIn.addEventListener("click", () => zoomByFactor(1.25));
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
elBtnLock.addEventListener("click", () => {
  state.lockView = !state.lockView;
  elBtnLock.classList.toggle("active", state.lockView);
  showHud(state.lockView ? "Zoom Locked" : "Zoom Unlocked");
});
elBtnRotate.addEventListener("click", () => {
  state.rotation = (state.rotation + 90) % 360;
  if (state.isFit) fitToViewport(false);
  else applyTransformsNow();
  showHud(`Rotate ${state.rotation}°`);
});
elBtnFlip.addEventListener("click", () => {
  state.flipX = !state.flipX;
  applyTransformsNow();
  showHud(state.flipX ? "Flipped" : "Unflipped");
});
elBtnPixel.addEventListener("click", () => {
  state.pixelMode =
    state.pixelMode === "auto" ? "on" : state.pixelMode === "on" ? "off" : "auto";
  updatePixelClasses();
  showHud(
    state.pixelMode === "auto"
      ? "Pixels: Auto"
      : state.pixelMode === "on"
        ? "Pixels: Crisp"
        : "Pixels: Smooth",
  );
});
elBtnBg.addEventListener("click", () => {
  state.bgIndex = (state.bgIndex + 1) % BG_MODES.length;
  const mode = BG_MODES[state.bgIndex];
  document.body.dataset.bg = mode;
  showHud(`Background: ${BG_LABELS[mode]}`);
});
elBtnFilmstrip.addEventListener("click", () => {
  state.showFilmstrip = !state.showFilmstrip;
  updateModeChrome();
  if (state.isFit) fitToViewport(false);
});

// Pan & Zoom on both Pane A and Pane B
function bindPaneInteractions(pane: HTMLElement) {
  pane.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (!state.nwA) return;
      const delta = -e.deltaY;
      const speed = e.ctrlKey ? 0.01 : 0.0018;
      const factor = Math.exp(delta * speed);
      zoomAtClientPoint(state.scale * factor, e.clientX, e.clientY, pane, true, false);
    },
    { passive: false },
  );

  pane.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (!state.nwA) return;
    if ((e.target as HTMLElement)?.closest("#split-divider")) return;
    e.preventDefault();
    elWorkspace.focus({ preventScroll: true });
    state.draggingPane = pane;
    state.dragStartX = e.clientX;
    state.dragStartY = e.clientY;
    state.dragOriginTx = state.tx;
    state.dragOriginTy = state.ty;
    pane.classList.add("dragging");
    pane.setPointerCapture(e.pointerId);
  });

  pane.addEventListener("pointermove", (e) => {
    if (state.draggingPane !== pane) return;
    state.tx = state.dragOriginTx + (e.clientX - state.dragStartX);
    state.ty = state.dragOriginTy + (e.clientY - state.dragStartY);
    state.isFit = false;
    scheduleTransforms();
  });

  const endPaneDrag = (e: PointerEvent) => {
    if (state.draggingPane !== pane) return;
    state.draggingPane = null;
    pane.classList.remove("dragging");
    if (pane.hasPointerCapture(e.pointerId)) {
      pane.releasePointerCapture(e.pointerId);
    }
  };
  pane.addEventListener("pointerup", endPaneDrag);
  pane.addEventListener("pointercancel", endPaneDrag);

  pane.addEventListener("dblclick", (e) => {
    if (!state.nwA) return;
    if ((e.target as HTMLElement)?.closest("#split-divider")) return;
    if (state.isFit) {
      const target = Math.abs(state.scale - 1) < 0.08 ? 2 : 1;
      zoomAtClientPoint(target, e.clientX, e.clientY, pane, true, true);
    } else {
      fitToViewport(true);
    }
  });
}

bindPaneInteractions(elPaneA);
bindPaneInteractions(elPaneB);

// Split Slider dragging
elSplitDivider.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  e.stopPropagation();
  state.draggingSplit = true;
  elSplitDivider.setPointerCapture(e.pointerId);
});

elSplitDivider.addEventListener("pointermove", (e) => {
  if (!state.draggingSplit) return;
  const rect = elPaneA.getBoundingClientRect();
  if (rect.width <= 0) return;
  state.splitRatio = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
  updateSplitVisual();
});

const endSplitDrag = (e: PointerEvent) => {
  if (!state.draggingSplit) return;
  state.draggingSplit = false;
  if (elSplitDivider.hasPointerCapture(e.pointerId)) {
    elSplitDivider.releasePointerCapture(e.pointerId);
  }
};
elSplitDivider.addEventListener("pointerup", endSplitDrag);
elSplitDivider.addEventListener("pointercancel", endSplitDrag);

// Drag & Drop + Paste images anywhere on the gallery
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
    dragDepth++;
    elDropOverlay.classList.remove("hidden");
  }
});
window.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
  }
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    elDropOverlay.classList.add("hidden");
  }
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  elDropOverlay.classList.add("hidden");
  if (e.dataTransfer?.files?.length) {
    addDroppedFiles(e.dataTransfer.files);
  }
});

window.addEventListener("paste", (e) => {
  if (document.activeElement === elPathInput) return;
  const files = e.clipboardData?.files;
  if (files && files.length > 0) {
    e.preventDefault();
    addDroppedFiles(files);
  }
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (document.activeElement === elPathInput) return;
  if (e.metaKey || e.altKey) return;

  const key = e.key;
  if (key === "Backspace" && state.parentDir) {
    e.preventDefault();
    void browsePath(state.parentDir);
  } else if (key === "[" || key === "PageUp") {
    e.preventDefault();
    stepActive(-1);
  } else if (key === "]" || key === "PageDown") {
    e.preventDefault();
    stepActive(1);
  } else if (key === "q" || key === "Q") {
    e.preventDefault();
    toggleAbBlink();
  } else if (key === "s" || key === "S") {
    e.preventDefault();
    setMode(state.mode === "side" ? "single" : "side");
  } else if (key === "c" || key === "C") {
    e.preventDefault();
    setMode(state.mode === "split" ? "single" : "split");
  } else if (key === "Escape" && state.mode !== "single") {
    e.preventDefault();
    setMode("single");
  } else if (key === "l" || key === "L") {
    e.preventDefault();
    elBtnLock.click();
  } else if (key === "t" || key === "T") {
    e.preventDefault();
    elBtnFilmstrip.click();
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
    state.rotation = (state.rotation + (e.shiftKey ? 270 : 90)) % 360;
    if (state.isFit) fitToViewport(false);
    else applyTransformsNow();
    showHud(`Rotate ${state.rotation}°`);
  } else if (key === "h" || key === "H") {
    e.preventDefault();
    elBtnFlip.click();
  } else if (key === "b" || key === "B") {
    e.preventDefault();
    elBtnBg.click();
  } else if (key === "p" || key === "P") {
    e.preventDefault();
    elBtnPixel.click();
  } else if (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown"
  ) {
    e.preventDefault();
    if (state.isFit && (key === "ArrowLeft" || key === "ArrowRight")) {
      stepActive(key === "ArrowLeft" ? -1 : 1);
      return;
    }
    const step = e.shiftKey ? 120 : 40;
    if (key === "ArrowLeft") state.tx += step;
    if (key === "ArrowRight") state.tx -= step;
    if (key === "ArrowUp") state.ty += step;
    if (key === "ArrowDown") state.ty -= step;
    state.isFit = false;
    applyTransformsNow();
  }
});

// Keep layout crisp on side-panel resize
const ro = new ResizeObserver(() => {
  if (state.nwA) {
    if (state.isFit) fitToViewport(false);
    else applyTransformsNow();
  }
});
ro.observe(elPaneA);
ro.observe(elPaneB);

// MCP Host Bridge
let pendingInputArgs: ToolInputArgs | null = null;
let inputFallbackTimer = 0;
let receivedToolResult = false;

function scheduleInputFallback(args: ToolInputArgs) {
  pendingInputArgs = args;
  window.clearTimeout(inputFallbackTimer);
  if (!state.connected) return;
  inputFallbackTimer = window.setTimeout(() => {
    if (receivedToolResult || !pendingInputArgs) return;
    const toLoad = pendingInputArgs;
    pendingInputArgs = null;
    if (toLoad.path || (Array.isArray(toLoad.paths) && toLoad.paths.length > 0)) {
      void app
        .callServerTool<{ structuredContent?: GalleryPayload }>(
          "gallery_browse",
          toLoad as Record<string, unknown>,
          10000,
        )
        .then((res) => {
          if (!receivedToolResult && res?.structuredContent) {
            applyGalleryPayload(res.structuredContent, false);
          }
        })
        .catch(() => {});
    }
  }, 150);
}

app.ontoolinput = (params) => {
  const rec = params as { arguments?: ToolInputArgs } | undefined;
  const args = rec?.arguments;
  if (args && typeof args === "object") {
    receivedToolResult = false;
    scheduleInputFallback(args);
  }
};

app.ontoolresult = (result) => {
  const rec = result as { structuredContent?: GalleryPayload } | undefined;
  const payload = rec?.structuredContent;
  if (!payload) return;
  receivedToolResult = true;
  pendingInputArgs = null;
  window.clearTimeout(inputFallbackTimer);
  if (!state.connected) {
    state.pendingPayload = payload;
  } else {
    applyGalleryPayload(payload, true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  try {
    await app.connect();
    state.connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    if (state.pendingPayload) {
      const p = state.pendingPayload;
      state.pendingPayload = null;
      applyGalleryPayload(p, true);
    } else if (pendingInputArgs && !receivedToolResult) {
      scheduleInputFallback(pendingInputArgs);
    }
  } catch (err) {
    elEmptySub.textContent = err instanceof Error ? err.message : "Failed to connect to host.";
    elEmptySub.classList.add("error");
  }
}

void init();
