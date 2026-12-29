import {
  LiteMcpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "../ui/mcp-bridge";
import {
  copyCompositeViewToClipboard,
  copySingleImageToClipboard,
  copyTextToClipboard,
} from "./exporter";
import {
  clearSamplerCache,
  describeColorCast,
  imageToScreen,
  sampleImagePixel,
  screenToImage,
  type TransformParams,
} from "./pixel-sampler";
import {
  buildReviewPayload,
  countReviews,
  isReviewEmpty,
  itemKey,
  itemLabel,
} from "./review";
import type {
  Annotation,
  BgMode,
  FocusRegion,
  GalleryItem,
  GalleryPayload,
  GridLayout,
  HistoryEntry,
  MarkTool,
  OverlayStyle,
  PairSlide,
  QuickPlace,
  ReviewEntry,
  ReviewStatus,
  ScopeSummary,
  SubdirEntry,
  ToolInputArgs,
  ViewMode,
} from "./types";

type IzvWindow = Window & {
  __izvApp?: LiteMcpApp;
  __izvConnected?: boolean;
  __izvCleanup?: () => void;
  __izvHotPayload?: GalleryPayload;
  __izvHotNotice?: string;
};
const izvWin = window as IzvWindow;

let activeServerSessionId =
  document.querySelector('meta[name="izv-session"]')?.getAttribute("content") || "";
const CURRENT_UI_HASH =
  document.querySelector('meta[name="izv-ui-hash"]')?.getAttribute("content") || "";
const INITIAL_WS_URL =
  document.querySelector('meta[name="izv-ws-url"]')?.getAttribute("content") || "";
const INITIAL_EVENTS_URL =
  document.querySelector('meta[name="izv-events-url"]')?.getAttribute("content") || "";
const uiAbort = new AbortController();
let hotSwapping = false;

type DecodedEntry = {
  key: string;
  url: string;
  isBlobUrl: boolean;
  img: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  size: number;
};

type GridCellState = {
  index: number;
  viewport: HTMLDivElement;
  stage: HTMLDivElement;
  img: HTMLImageElement;
  nw: number;
  nh: number;
};

const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
// Keep active decoded bitmap cache tight so 15–20 parallel sessions stay light on RAM
const MAX_DECODED_CACHE = 16;
const BG_MODES: BgMode[] = ["checker", "dark", "light"];
const BG_LABELS: Record<BgMode, string> = {
  checker: "Checker",
  dark: "Dark",
  light: "Light",
};

// DOM References — Header & Path
const elBtnHistPrev = document.getElementById("btn-hist-prev") as HTMLButtonElement;
const elBtnHistNext = document.getElementById("btn-hist-next") as HTMLButtonElement;
const elBtnTitle = document.getElementById("btn-title") as HTMLButtonElement;
const elHeaderTitle = document.getElementById("header-title") as HTMLSpanElement;
const elHeaderCount = document.getElementById("header-count") as HTMLSpanElement;
const elBreadcrumbBar = document.getElementById("breadcrumb-bar") as HTMLDivElement;
const elBtnTogglePath = document.getElementById("btn-toggle-path") as HTMLButtonElement;
const elBtnRefresh = document.getElementById("btn-refresh") as HTMLButtonElement;
const elBtnSubfolders = document.getElementById("btn-subfolders") as HTMLButtonElement;
const elAgentCtaGroup = document.getElementById("agent-cta-group") as HTMLDivElement;
const elBtnAttachCtx = document.getElementById("btn-attach-ctx") as HTMLButtonElement;
const elAttachCtxLabel = document.getElementById("attach-ctx-label") as HTMLSpanElement;
const elBtnSendMsg = document.getElementById("btn-send-msg") as HTMLButtonElement;

const elPathBar = document.getElementById("path-bar") as HTMLDivElement;
const elBtnUp = document.getElementById("btn-up") as HTMLButtonElement;
const elPathForm = document.getElementById("path-form") as HTMLFormElement;
const elPathInput = document.getElementById("path-input") as HTMLInputElement;
const elSubdirBar = document.getElementById("subdir-bar") as HTMLDivElement;

// DOM References — Primary Toolbar
const elBtnPrev = document.getElementById("btn-prev") as HTMLButtonElement;
const elNavCounter = document.getElementById("nav-counter") as HTMLSpanElement;
const elBtnNext = document.getElementById("btn-next") as HTMLButtonElement;

const elBtnModeSingle = document.getElementById("btn-mode-single") as HTMLButtonElement;
const elBtnModeAb = document.getElementById("btn-mode-ab") as HTMLButtonElement;
const elBtnModeSide = document.getElementById("btn-mode-side") as HTMLButtonElement;
const elBtnModeSplit = document.getElementById("btn-mode-split") as HTMLButtonElement;
const elBtnModeOverlay = document.getElementById("btn-mode-overlay") as HTMLButtonElement;
const elBtnModeDiff = document.getElementById("btn-mode-diff") as HTMLButtonElement;
const elBtnModeGrid = document.getElementById("btn-mode-grid") as HTMLButtonElement;

const elBtnZoomOut = document.getElementById("btn-zoom-out") as HTMLButtonElement;
const elZoomLevel = document.getElementById("btn-zoom-level") as HTMLButtonElement;
const elBtnZoomIn = document.getElementById("btn-zoom-in") as HTMLButtonElement;
const elBtnFit = document.getElementById("btn-fit") as HTMLButtonElement;
const elBtnActual = document.getElementById("btn-actual") as HTMLButtonElement;
const elBtnMark = document.getElementById("btn-mark") as HTMLButtonElement;
const elBtnLoupe = document.getElementById("btn-loupe") as HTMLButtonElement;
const elBtnCopyView = document.getElementById("btn-copy-view") as HTMLButtonElement;
const elBtnMore = document.getElementById("btn-more") as HTMLButtonElement;

// DOM References — Popovers
const elMoreMenu = document.getElementById("more-menu") as HTMLDivElement;
const elMenuCopyView = document.getElementById("menu-copy-view") as HTMLButtonElement;
const elMenuCopyA = document.getElementById("menu-copy-a") as HTMLButtonElement;
const elMenuCopyB = document.getElementById("menu-copy-b") as HTMLButtonElement;
const elMenuCopyPath = document.getElementById("menu-copy-path") as HTMLButtonElement;
const elMenuPinA = document.getElementById("menu-pin-a") as HTMLButtonElement;
const elMenuPair = document.getElementById("menu-pair") as HTMLButtonElement;
const elMenuSwap = document.getElementById("menu-swap") as HTMLButtonElement;
const elMenuLock = document.getElementById("menu-lock") as HTMLButtonElement;
const elMenuRotate = document.getElementById("menu-rotate") as HTMLButtonElement;
const elMenuFlip = document.getElementById("menu-flip") as HTMLButtonElement;
const elMenuPixel = document.getElementById("menu-pixel") as HTMLButtonElement;
const elMenuPixelLabel = document.getElementById("menu-pixel-label") as HTMLSpanElement;
const elMenuBg = document.getElementById("menu-bg") as HTMLButtonElement;
const elMenuBgLabel = document.getElementById("menu-bg-label") as HTMLSpanElement;
const elMenuFilmstrip = document.getElementById("menu-filmstrip") as HTMLButtonElement;
const elMenuShortcuts = document.getElementById("menu-shortcuts") as HTMLButtonElement;
const elHistoryMenu = document.getElementById("history-menu") as HTMLDivElement;

// DOM References — Workspace & Overlays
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
const elAnnotLayerA = document.getElementById("annot-layer-a") as HTMLDivElement;
const elAnnotLayerB = document.getElementById("annot-layer-b") as HTMLDivElement;
const elBadgeA = document.getElementById("badge-a") as HTMLDivElement;
const elBadgeB = document.getElementById("badge-b") as HTMLDivElement;
const elBadgeSplitB = document.getElementById("badge-split-b") as HTMLDivElement;
const elGridView = document.getElementById("grid-view") as HTMLDivElement;
const elModeControls = document.getElementById("mode-controls") as HTMLDivElement;

const elDiffSlopeR = document.getElementById("diff-slope-r") as SVGElement | null;
const elDiffSlopeG = document.getElementById("diff-slope-g") as SVGElement | null;
const elDiffSlopeB = document.getElementById("diff-slope-b") as SVGElement | null;

// Review & Note Popover
const elReviewBar = document.getElementById("review-bar") as HTMLDivElement;
const elReviewTarget = document.getElementById("review-target") as HTMLSpanElement;
const elBtnRevApprove = document.getElementById("btn-rev-approve") as HTMLButtonElement;
const elBtnRevRevise = document.getElementById("btn-rev-revise") as HTMLButtonElement;
const elBtnRevReject = document.getElementById("btn-rev-reject") as HTMLButtonElement;
const elBtnRevNote = document.getElementById("btn-rev-note") as HTMLButtonElement;

const elNotePopover = document.getElementById("note-popover") as HTMLDivElement;
const elNotePopoverTitle = document.getElementById("note-popover-title") as HTMLDivElement;
const elNoteInput = document.getElementById("note-input") as HTMLInputElement;
const elBtnNoteDelete = document.getElementById("btn-note-delete") as HTMLButtonElement;
const elBtnNoteCancel = document.getElementById("btn-note-cancel") as HTMLButtonElement;
const elBtnNoteSave = document.getElementById("btn-note-save") as HTMLButtonElement;

const elLoupeHud = document.getElementById("loupe-hud") as HTMLDivElement;
const elEmptyOverlay = document.getElementById("empty-overlay") as HTMLDivElement;
const elEmptySub = document.getElementById("empty-sub") as HTMLDivElement;
const elQuickPlaces = document.getElementById("quick-places") as HTMLDivElement;
const elDropOverlay = document.getElementById("drop-overlay") as HTMLDivElement;
const elShortcutsModal = document.getElementById("shortcuts-modal") as HTMLDivElement;
const elBtnCloseShortcuts = document.getElementById("btn-close-shortcuts") as HTMLButtonElement;
const elHud = document.getElementById("hud") as HTMLDivElement;

// Filmstrip
const elFilmstrip = document.getElementById("filmstrip") as HTMLElement;
const elMetaActive = document.getElementById("meta-active") as HTMLSpanElement;
const elMetaAgentNote = document.getElementById("meta-agent-note") as HTMLSpanElement;
const elReviewFilters = document.getElementById("review-filters") as HTMLDivElement;
const elMetaHint = document.getElementById("meta-hint") as HTMLSpanElement;
const elThumbList = document.getElementById("thumb-list") as HTMLDivElement;

const state = {
  title: "Image Gallery",
  isCustomSet: false,
  isPairDeck: false,
  pairSlides: [] as PairSlide[],
  pairSwapped: false,
  /** In mixed sets with per-item `compareWith`, tracks the user's filmstrip cursor */
  autoPairCursor: -1,
  /** Remembers last compare mode when stepping across a `preferredMode: "single"` item */
  lastCompareMode: "split" as "split" | "side" | "overlay" | "diff",
  showPathBar: false,
  directory: "",
  parentDir: "",
  subdirs: [] as SubdirEntry[],
  showSubdirs: false,
  items: [] as GalleryItem[],
  activeIndex: -1,
  compareIndex: -1,
  abShowingB: false,
  mode: "single" as ViewMode,
  pinA: false,
  pairMode: false,
  overlayOpacity: 0.5,
  overlayStyle: "alpha" as OverlayStyle,
  diffGain: 3,
  gridLayout: "auto" as GridLayout,
  gridSync: true,
  gridCells: [] as GridCellState[],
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
  scaleB: 1,
  txB: 0,
  tyB: 0,
  // Modes & tools
  markMode: false,
  markTool: "pin" as MarkTool,
  loupeMode: false,
  filterMode: "all" as "all" | "approved" | "revise" | "rejected" | "marked",
  // Pointer interaction
  draggingPane: null as HTMLElement | null,
  dragStartX: 0,
  dragStartY: 0,
  dragOriginTx: 0,
  dragOriginTy: 0,
  draggingSplit: false,
  drawingBox: null as {
    pane: HTMLElement;
    itemIdx: number;
    startNx: number;
    startNy: number;
    curNx: number;
    curNy: number;
    draftEl: HTMLDivElement;
  } | null,
  // Note editor state
  noteEditor: null as
    | { kind: "image"; itemIdx: number }
    | { kind: "annotation"; itemIdx: number; annId: string }
    | null,
  // Session scope & live auto-refresh
  scopeId: "",
  scopePinned: false,
  revision: 0,
  lastPayloadSig: "",
  needsFitOnShow: false,
  renderBroken: false,
  wsUrl: INITIAL_WS_URL,
  eventsUrl: INITIAL_EVENTS_URL,
  availableScopes: [] as ScopeSummary[],
  totalScopesCount: 0,
  scopeSearchQuery: "",
  scopeSearchResults: null as ScopeSummary[] | null,
  scopeSearchTotal: 0,
  scopeSearchHasMore: false,
  scopeSearchLimit: 25,
  lastQuickPlaces: [] as QuickPlace[],
  // History
  historyIndex: -1,
  historyCount: 0,
  historyList: [] as HistoryEntry[],
  // Pending focus region
  pendingFocusRegion: null as FocusRegion | null,
  // Capabilities
  canUpdateContext: false,
  canSendMessage: false,
  // Bookkeeping
  rafId: 0,
  hudTimer: 0,
  renderSeq: 0,
  connected: false,
  pendingPayload: null as GalleryPayload | null,
};

const decodedCache = new Map<string, DecodedEntry>();
const inFlightDecode = new Map<string, Promise<DecodedEntry>>();
const fallbackUrlMap = new Map<string, string>();
const dimsMap = new Map<string, { w: number; h: number }>();
const reviews = new Map<string, ReviewEntry>();
let dropCounter = 1;
let annotCounter = 1;

const app: LiteMcpApp =
  izvWin.__izvApp ||
  (izvWin.__izvApp = new LiteMcpApp({ name: "image-gallery-compare", version: "2.1.0" }));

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
  }, 1300);
}

function closePopovers() {
  elMoreMenu.classList.add("hidden");
  elHistoryMenu.classList.add("hidden");
}

function isCompareMode(m: ViewMode = state.mode): boolean {
  return m === "side" || m === "split" || m === "overlay" || m === "diff";
}

function hasAnyAutoPairItems(): boolean {
  return state.items.some(
    (it) => typeof it.compareWithIndex === "number" || Boolean(it.pairedRef),
  );
}

/**
 * Resolves the active Reference A and Candidate B items cleanly across:
 * 1. Explicit Pair Decks (`pairs: [{ a, b, ... }]`)
 * 2. Mixed sets with per-item external `pairedRef` or `compareWithIndex`
 * 3. Standard flat lists (`activeIndex` / `compareIndex`)
 */
function resolveActivePair(): {
  itemA?: GalleryItem;
  itemB?: GalleryItem;
  reviewIdx: number;
  slide?: PairSlide;
} {
  if (state.isPairDeck && state.pairSlides.length > 0) {
    const idx = Math.max(0, Math.min(state.activeIndex, state.pairSlides.length - 1));
    const slide = state.pairSlides[idx];
    if (!slide.a) {
      return { itemA: slide.b, itemB: undefined, reviewIdx: idx, slide };
    }
    const itemA = state.pairSwapped ? slide.b : slide.a;
    const itemB = state.pairSwapped ? slide.a : slide.b;
    return { itemA, itemB, reviewIdx: idx, slide };
  }

  if (state.items.length === 0 || state.activeIndex < 0) {
    return { reviewIdx: -1 };
  }

  // Check if active item has an external `pairedRef` (ref not in filmstrip)
  const activeItem = state.items[state.activeIndex];
  if (activeItem?.pairedRef) {
    const itemA = state.pairSwapped ? activeItem : activeItem.pairedRef;
    const itemB = state.pairSwapped ? activeItem.pairedRef : activeItem;
    return { itemA, itemB, reviewIdx: state.activeIndex };
  }

  const itemA = activeItem;
  const itemB =
    state.compareIndex >= 0 && state.compareIndex < state.items.length
      ? state.items[state.compareIndex]
      : undefined;

  let reviewIdx = state.activeIndex;
  if (state.mode === "single" && state.abShowingB && state.compareIndex >= 0) {
    reviewIdx = state.compareIndex;
  } else if (state.autoPairCursor >= 0 && state.autoPairCursor < state.items.length) {
    reviewIdx = state.autoPairCursor;
  } else if (state.pinA && isCompareMode() && state.compareIndex >= 0) {
    reviewIdx = state.compareIndex;
  }

  return { itemA, itemB, reviewIdx };
}

function getReviewTargetIndex(): number {
  return resolveActivePair().reviewIdx;
}

function hasActiveComparePair(): boolean {
  const { itemA, itemB } = resolveActivePair();
  return Boolean(itemA && itemB);
}

function cacheKeyFor(item: GalleryItem): string {
  return item.url || item.id;
}

function collectCurrentSetKeys(): Set<string> {
  const keys = new Set<string>();
  for (const it of state.items) {
    keys.add(cacheKeyFor(it));
    if (it.pairedRef) keys.add(cacheKeyFor(it.pairedRef));
  }
  for (const sl of state.pairSlides) {
    if (sl.a) keys.add(cacheKeyFor(sl.a));
    keys.add(cacheKeyFor(sl.b));
  }
  return keys;
}

function collectActiveDomUrls(): Set<string> {
  const urls = new Set<string>();
  const add = (el?: HTMLImageElement | null) => {
    const s = el?.getAttribute("src") || el?.src || "";
    if (s) urls.add(s);
  };
  add(elImgA);
  add(elImgB);
  add(elImgSplit);
  for (const cell of state.gridCells) add(cell.img);
  return urls;
}

function isUrlReferencedInCurrentSet(url: string): boolean {
  if (!url) return false;
  for (const v of fallbackUrlMap.values()) {
    if (v === url) return true;
  }
  for (const it of state.items) {
    if (it.url === url || it.pairedRef?.url === url) return true;
  }
  for (const sl of state.pairSlides) {
    if (sl.a?.url === url || sl.b.url === url) return true;
  }
  return false;
}

function releaseDecodedEntry(entry?: DecodedEntry, activeDomUrls?: Set<string>) {
  if (!entry) return;
  const domUrls = activeDomUrls || collectActiveDomUrls();
  if (entry.isBlobUrl && !domUrls.has(entry.url) && !isUrlReferencedInCurrentSet(entry.url)) {
    URL.revokeObjectURL(entry.url);
  }
  // Drop decoded RGBA bitmap backing store only when safely detached from live DOM
  if (!entry.img.isConnected && !domUrls.has(entry.url)) {
    entry.img.src = "";
  }
}

function pruneDecodedCacheToCurrentSet() {
  const valid = collectCurrentSetKeys();
  const domUrls = collectActiveDomUrls();
  for (const [k, entry] of [...decodedCache.entries()]) {
    if (!valid.has(k)) {
      decodedCache.delete(k);
      releaseDecodedEntry(entry, domUrls);
    }
  }
  for (const [fbKey, blobUrl] of [...fallbackUrlMap.entries()]) {
    if (!valid.has(fbKey) && !domUrls.has(blobUrl)) {
      fallbackUrlMap.delete(fbKey);
      URL.revokeObjectURL(blobUrl);
    }
  }
}

function trimMemoryForBackground() {
  clearSamplerCache();
  const domUrls = collectActiveDomUrls();
  const { itemA, itemB } = resolveActivePair();
  const keepA = itemA ? cacheKeyFor(itemA) : "";
  const keepB = itemB ? cacheKeyFor(itemB) : "";
  const keepGrid = new Set(
    state.mode === "grid"
      ? state.gridCells.map((c) => state.items[c.index]).filter(Boolean).map(cacheKeyFor)
      : [],
  );
  for (const [k, entry] of [...decodedCache.entries()]) {
    if (k === keepA || k === keepB || keepGrid.has(k) || domUrls.has(entry.url)) continue;
    decodedCache.delete(k);
    releaseDecodedEntry(entry, domUrls);
  }
}

function putDecodedCache(entry: DecodedEntry) {
  if (decodedCache.has(entry.key)) {
    decodedCache.delete(entry.key);
  }
  decodedCache.set(entry.key, entry);

  while (decodedCache.size > MAX_DECODED_CACHE) {
    const oldestKey = decodedCache.keys().next().value;
    if (!oldestKey) break;
    const { itemA, itemB } = resolveActivePair();
    if (
      (itemA && cacheKeyFor(itemA) === oldestKey) ||
      (itemB && cacheKeyFor(itemB) === oldestKey)
    ) {
      const keep = decodedCache.get(oldestKey)!;
      decodedCache.delete(oldestKey);
      decodedCache.set(oldestKey, keep);
      break;
    }
    const evicted = decodedCache.get(oldestKey);
    decodedCache.delete(oldestKey);
    releaseDecodedEntry(evicted);
  }
}

function decodeImageUrl(
  src: string,
  alt: string,
  useCrossOrigin = true,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.className = "viewer-image";
    img.alt = alt;
    img.draggable = false;
    img.decoding = "async";
    if (useCrossOrigin && src.startsWith("http")) {
      img.crossOrigin = "anonymous";
    }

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
  const fbKey = item.url || item.path || item.id;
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
    const fbKey = item.url || item.path || item.id;
    let url = fallbackUrlMap.get(fbKey) || item.url;
    let isBlobUrl = Boolean(item.isLocalDrop || fallbackUrlMap.has(fbKey));
    let img: HTMLImageElement;

    try {
      img = await decodeImageUrl(url, item.name, true);
    } catch {
      if (item.isLocalDrop) throw new Error(`Could not decode ${item.name}`);
      url = await fetchFallbackBlobUrl(item);
      isBlobUrl = true;
      img = await decodeImageUrl(url, item.name, false);
    }

    const nw = img.naturalWidth || img.width || 512;
    const nh = img.naturalHeight || img.height || 512;
    dimsMap.set(itemKey(item), { w: nw, h: nh });

    const entry: DecodedEntry = {
      key,
      url,
      isBlobUrl,
      img,
      naturalWidth: nw,
      naturalHeight: nh,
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
  if (document.hidden) return;
  if (state.isPairDeck) {
    const n = state.pairSlides.length;
    if (n <= 1 || state.activeIndex < 0) return;
    for (const d of [1, -1]) {
      const idx = ((state.activeIndex + d) % n + n) % n;
      const sl = state.pairSlides[idx];
      if (!sl) continue;
      if (sl.a && !decodedCache.has(cacheKeyFor(sl.a))) void ensureDecoded(sl.a).catch(() => {});
      if (!decodedCache.has(cacheKeyFor(sl.b))) void ensureDecoded(sl.b).catch(() => {});
    }
    return;
  }

  const n = state.items.length;
  if (n <= 1) return;
  const pivot =
    state.autoPairCursor >= 0
      ? state.autoPairCursor
      : state.pinA && state.compareIndex >= 0
        ? state.compareIndex
        : state.activeIndex;
  if (pivot < 0) return;

  const offsets = [1, -1, 2];
  for (const d of offsets) {
    const idx = ((pivot + d) % n + n) % n;
    const item = state.items[idx];
    if (!item) continue;
    if (!decodedCache.has(cacheKeyFor(item))) void ensureDecoded(item).catch(() => {});
    if (item.pairedRef && !decodedCache.has(cacheKeyFor(item.pairedRef))) {
      void ensureDecoded(item.pairedRef).catch(() => {});
    }
    if (typeof item.compareWithIndex === "number") {
      const ref = state.items[item.compareWithIndex];
      if (ref && !decodedCache.has(cacheKeyFor(ref))) void ensureDecoded(ref).catch(() => {});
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
  const pixA =
    state.pixelMode === "on" || (state.pixelMode === "auto" && state.scale >= 4);
  const pixB =
    state.pixelMode === "on" || (state.pixelMode === "auto" && state.scaleB >= 4);
  elImgA.classList.toggle("pixelated", pixA);
  elImgB.classList.toggle("pixelated", pixB);
  elImgSplit.classList.toggle("pixelated", pixB);
  for (const cell of state.gridCells) {
    const cellScale =
      state.scale * Math.min(state.nwA / (cell.nw || 1), state.nhA / (cell.nh || 1));
    const pixCell =
      state.pixelMode === "on" || (state.pixelMode === "auto" && cellScale >= 4);
    cell.img.classList.toggle("pixelated", pixCell);
  }
  elMenuPixelLabel.textContent =
    state.pixelMode === "auto"
      ? "Pixels: Auto (>=400%)"
      : state.pixelMode === "on"
        ? "Pixels: Crisp"
        : "Pixels: Smooth";
}

function getTransformA(): TransformParams {
  return {
    tx: state.tx,
    ty: state.ty,
    scale: state.scale,
    nw: state.nwA,
    nh: state.nhA,
    rotation: state.rotation,
    flipX: state.flipX,
  };
}

function getTransformB(): TransformParams {
  return {
    tx: state.txB,
    ty: state.tyB,
    scale: state.scaleB,
    nw: state.nwB,
    nh: state.nhB,
    rotation: state.rotation,
    flipX: state.flipX,
  };
}

function renderAnnotationOverlayForPane(
  layer: HTMLDivElement,
  itemIdx: number,
  t: TransformParams,
) {
  const draft = state.drawingBox?.draftEl;
  const keepDraft = draft && draft.parentElement === layer ? draft : null;
  layer.textContent = "";
  if (keepDraft) layer.appendChild(keepDraft);

  if (itemIdx < 0 || itemIdx >= state.items.length || !t.nw || !t.nh) return;
  const item = state.items[itemIdx];
  const rev = reviews.get(itemKey(item));
  const anns = rev?.annotations;
  if (!anns || !anns.length) return;

  anns.forEach((ann, idx) => {
    if (ann.kind === "box" && ann.w && ann.h) {
      const p1 = imageToScreen(ann.x, ann.y, t);
      const p2 = imageToScreen(ann.x + ann.w, ann.y + ann.h, t);
      const left = Math.min(p1.px, p2.px);
      const top = Math.min(p1.py, p2.py);
      const width = Math.max(8, Math.abs(p2.px - p1.px));
      const height = Math.max(8, Math.abs(p2.py - p1.py));

      const box = document.createElement("div");
      box.className = "annot-box";
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      box.title = ann.note ? `#${idx + 1}: ${ann.note}` : `Box #${idx + 1} (click to edit)`;

      const tag = document.createElement("span");
      tag.className = "annot-box-tag";
      tag.textContent = ann.note ? `#${idx + 1} ${ann.note}` : `#${idx + 1}`;
      box.appendChild(tag);

      box.addEventListener("pointerdown", (e) => e.stopPropagation());
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        openNoteEditor({ kind: "annotation", itemIdx, annId: ann.id });
      });
      layer.appendChild(box);
    } else {
      const p = imageToScreen(ann.x, ann.y, t);
      const pin = document.createElement("div");
      pin.className = "annot-pin";
      pin.style.left = `${p.px}px`;
      pin.style.top = `${p.py}px`;
      pin.textContent = String(idx + 1);
      pin.title = ann.note ? `#${idx + 1}: ${ann.note}` : `Pin #${idx + 1} (click to edit)`;

      if (ann.note) {
        const lbl = document.createElement("span");
        lbl.className = "annot-pin-label";
        lbl.textContent = ann.note;
        pin.appendChild(lbl);
      }

      pin.addEventListener("pointerdown", (e) => e.stopPropagation());
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        openNoteEditor({ kind: "annotation", itemIdx, annId: ann.id });
      });
      layer.appendChild(pin);
    }
  });
}

function renderAllAnnotations() {
  if (state.mode === "grid") return;
  const { reviewIdx } = resolveActivePair();
  const isSplitLike =
    state.mode === "split" || state.mode === "overlay" || state.mode === "diff";

  if (state.isPairDeck) {
    // Pair Deck: review/annotations target B (the candidate)
    if (state.mode === "side") {
      elAnnotLayerA.textContent = "";
      renderAnnotationOverlayForPane(elAnnotLayerB, reviewIdx, getTransformB());
    } else {
      const tf = isSplitLike && state.nwB && state.nhB ? getTransformB() : getTransformA();
      renderAnnotationOverlayForPane(elAnnotLayerA, reviewIdx, tf);
      elAnnotLayerB.textContent = "";
    }
    return;
  }

  const idxA =
    state.mode === "single" && state.abShowingB && state.compareIndex >= 0
      ? state.compareIndex
      : state.activeIndex;
  const overlayIdxA =
    isSplitLike && reviewIdx >= 0 && (state.pinA || state.autoPairCursor >= 0)
      ? reviewIdx
      : idxA;
  const transformForPaneA =
    overlayIdxA === state.compareIndex && state.nwB && state.nhB
      ? getTransformB()
      : getTransformA();

  renderAnnotationOverlayForPane(elAnnotLayerA, overlayIdxA, transformForPaneA);
  if (state.mode === "side" && state.compareIndex >= 0) {
    renderAnnotationOverlayForPane(elAnnotLayerB, state.compareIndex, getTransformB());
  } else {
    elAnnotLayerB.textContent = "";
  }
}

function clampPanToViewport(
  tx: number,
  ty: number,
  scale: number,
  nw: number,
  nh: number,
  vw: number,
  vh: number,
): { tx: number; ty: number; canPan: boolean } {
  if (!vw || !vh || !nw || !nh) return { tx, ty, canPan: false };
  const { w: effW, h: effH } = getEffectiveDims(nw, nh);
  const visW = effW * scale;
  const visH = effH * scale;
  const halfNw = (nw * scale) / 2;
  const halfNh = (nh * scale) / 2;

  let centerX = tx + halfNw;
  let centerY = ty + halfNh;
  let canPanX = false;
  let canPanY = false;

  if (visW <= vw + 0.5) {
    centerX = vw / 2;
  } else {
    canPanX = true;
    const minCx = vw - visW / 2;
    const maxCx = visW / 2;
    centerX = Math.max(minCx, Math.min(maxCx, centerX));
  }

  if (visH <= vh + 0.5) {
    centerY = vh / 2;
  } else {
    canPanY = true;
    const minCy = vh - visH / 2;
    const maxCy = visH / 2;
    centerY = Math.max(minCy, Math.min(maxCy, centerY));
  }

  return {
    tx: centerX - halfNw,
    ty: centerY - halfNh,
    canPan: canPanX || canPanY,
  };
}

function canPanPane(pane: HTMLElement): boolean {
  if (state.mode === "grid") {
    const ref = state.gridCells[0];
    if (!ref) return false;
    const { w: effW, h: effH } = getEffectiveDims(ref.nw, ref.nh);
    return (
      effW * state.scale > (ref.viewport.clientWidth || 0) + 1 ||
      effH * state.scale > (ref.viewport.clientHeight || 0) + 1
    );
  }
  if (!state.nwA || !state.nhA) return false;
  const vw = pane.clientWidth || elPaneA.clientWidth;
  const vh = pane.clientHeight || elPaneA.clientHeight;
  const { w: effW, h: effH } = getEffectiveDims(state.nwA, state.nhA);
  return effW * state.scale > vw + 1 || effH * state.scale > vh + 1;
}

function applyTransformsNow() {
  if (state.rafId) {
    window.cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }

  if (state.mode === "grid") {
    applyGridTransforms();
    elZoomLevel.textContent = `${Math.round(state.scale * 100)}%`;
    elBtnFit.classList.toggle("active", state.isFit);
    elBtnActual.classList.toggle("active", !state.isFit && Math.abs(state.scale - 1) < 0.005);
    updatePixelClasses();
    return;
  }

  if (!state.nwA || !state.nhA) return;

  const paneW = elPaneA.clientWidth || 1;
  const paneH = elPaneA.clientHeight || 1;
  const clamped = clampPanToViewport(
    state.tx,
    state.ty,
    state.scale,
    state.nwA,
    state.nhA,
    paneW,
    paneH,
  );
  state.tx = clamped.tx;
  state.ty = clamped.ty;
  elPaneA.classList.toggle("can-pan", clamped.canPan);
  elPaneB.classList.toggle("can-pan", clamped.canPan);

  elStageA.style.transform = buildTransformString(
    state.tx,
    state.ty,
    state.scale,
    state.nwA,
    state.nhA,
  );

  if (isCompareMode() && state.nwB && state.nhB) {
    // Aspect-ratio safe rigid center-locked sync (zero parallax slip when panning/zooming mismatched ARs!)
    const ratio = Math.min(state.nwA / state.nwB, state.nhA / state.nhB);
    const scaleB = state.scale * ratio;
    const paneW = elPaneA.clientWidth || 1;
    const paneH = elPaneA.clientHeight || 1;
    const visWA = state.nwA * state.scale;
    const visHA = state.nhA * state.scale;
    const visWB = state.nwB * scaleB;
    const visHB = state.nhB * scaleB;
    const offX = state.tx + visWA / 2 - paneW / 2;
    const offY = state.ty + visHA / 2 - paneH / 2;

    const targetPane = state.mode === "side" ? elPaneB : elPaneA;
    const tw = targetPane.clientWidth || paneW;
    const th = targetPane.clientHeight || paneH;
    const txB = tw / 2 + offX - visWB / 2;
    const tyB = th / 2 + offY - visHB / 2;

    state.scaleB = scaleB;
    state.txB = txB;
    state.tyB = tyB;

    const tfB = buildTransformString(txB, tyB, scaleB, state.nwB, state.nhB);
    if (state.mode === "side") {
      elStageB.style.transform = tfB;
    } else {
      elStageSplit.style.transform = tfB;
    }
  } else {
    state.scaleB = state.scale;
    state.txB = state.tx;
    state.tyB = state.ty;
  }

  elZoomLevel.textContent = `${Math.round(state.scale * 100)}%`;
  elBtnFit.classList.toggle("active", state.isFit);
  elBtnActual.classList.toggle("active", !state.isFit && Math.abs(state.scale - 1) < 0.005);
  updatePixelClasses();
  renderAllAnnotations();
}

function applyGridTransforms() {
  if (!state.gridCells.length) return;
  const ref = state.gridCells[0];
  const refW = ref.viewport.clientWidth || 1;
  const refH = ref.viewport.clientHeight || 1;
  const refNw = ref.nw || 1;
  const refNh = ref.nh || 1;

  if (!state.isFit) {
    const cRef = clampPanToViewport(state.tx, state.ty, state.scale, refNw, refNh, refW, refH);
    state.tx = cRef.tx;
    state.ty = cRef.ty;
  }

  const offX = state.tx + (refNw * state.scale) / 2 - refW / 2;
  const offY = state.ty + (refNh * state.scale) / 2 - refH / 2;

  for (const cell of state.gridCells) {
    const cw = cell.viewport.clientWidth || refW;
    const ch = cell.viewport.clientHeight || refH;
    if (state.isFit) {
      const { w, h } = getEffectiveDims(cell.nw, cell.nh);
      const s = clampScale(Math.min(cw / (w || 1), ch / (h || 1)));
      const tx = (cw - cell.nw * s) / 2;
      const ty = (ch - cell.nh * s) / 2;
      cell.viewport.classList.remove("can-pan");
      cell.stage.style.transform = buildTransformString(tx, ty, s, cell.nw, cell.nh);
      if (cell === ref) {
        state.scale = s;
        state.tx = tx;
        state.ty = ty;
      }
    } else {
      const ratio = Math.min(refNw / (cell.nw || 1), refNh / (cell.nh || 1));
      const s = state.scale * ratio;
      const cCell = clampPanToViewport(
        cw / 2 + offX - (cell.nw * s) / 2,
        ch / 2 + offY - (cell.nh * s) / 2,
        s,
        cell.nw,
        cell.nh,
        cw,
        ch,
      );
      cell.viewport.classList.toggle("can-pan", cCell.canPan);
      cell.stage.style.transform = buildTransformString(cCell.tx, cCell.ty, s, cell.nw, cell.nh);
    }
  }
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
  if (state.mode === "grid") {
    const ref = state.gridCells[0];
    if (!ref) return;
    const vw = ref.viewport.clientWidth;
    const vh = ref.viewport.clientHeight;
    if (!vw || !vh || !ref.nw || !ref.nh) return;
    state.scale = clampScale(scale);
    state.tx = (vw - ref.nw * state.scale) / 2;
    state.ty = (vh - ref.nh * state.scale) / 2;
    state.isFit = markFit;
    applyTransformsNow();
    return;
  }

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
  if (state.mode === "grid") {
    const ref = state.gridCells[0];
    if (!ref || !ref.viewport.clientWidth || !ref.viewport.clientHeight) {
      state.isFit = true;
      state.needsFitOnShow = true;
      return;
    }
    state.isFit = true;
    state.needsFitOnShow = false;
    applyTransformsNow();
    if (announce) showHud(`Grid Fit (${Math.round(state.scale * 100)}%)`);
    return;
  }
  const vw = elPaneA.clientWidth;
  const vh = elPaneA.clientHeight;
  const { w, h } = getEffectiveDims(state.nwA, state.nhA);
  if (!vw || !vh || !w || !h) {
    state.isFit = true;
    state.needsFitOnShow = true;
    return;
  }
  state.needsFitOnShow = false;
  const fitScale = Math.min(vw / w, vh / h);
  centerAtScale(fitScale, true);
  if (announce) showHud(`Fit (${Math.round(state.scale * 100)}%)`);
}

function zoomToFocusRegion(region: FocusRegion): boolean {
  const vw = elPaneA.clientWidth;
  const vh = elPaneA.clientHeight;
  if (!vw || !vh || !state.nwA || !state.nhA) {
    state.pendingFocusRegion = region;
    state.needsFitOnShow = true;
    return false;
  }
  const rw = region.w * state.nwA;
  const rh = region.h * state.nhA;
  if (rw <= 0 || rh <= 0) return false;
  const targetScale = clampScale(Math.min((vw * 0.86) / rw, (vh * 0.86) / rh));
  const cx = (region.x + region.w / 2) * state.nwA;
  const cy = (region.y + region.h / 2) * state.nhA;
  state.scale = targetScale;
  state.tx = vw / 2 - cx * targetScale;
  state.ty = vh / 2 - cy * targetScale;
  state.isFit = false;
  state.needsFitOnShow = false;
  applyTransformsNow();
  return true;
}

function getVisibleNormalizedRoi(): FocusRegion | null {
  if (state.isFit || state.mode === "grid" || !state.nwA || !state.nhA) return null;
  const vw = elPaneA.clientWidth;
  const vh = elPaneA.clientHeight;
  if (!vw || !vh) return null;
  const t = getTransformA();
  const tl = screenToImage(0, 0, t);
  const br = screenToImage(vw, vh, t);
  const x1 = Math.max(0, Math.min(1, Math.min(tl.nx, br.nx)));
  const y1 = Math.max(0, Math.min(1, Math.min(tl.ny, br.ny)));
  const x2 = Math.max(0, Math.min(1, Math.max(tl.nx, br.nx)));
  const y2 = Math.max(0, Math.min(1, Math.max(tl.ny, br.ny)));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w <= 0.01 || h <= 0.01 || (w > 0.96 && h > 0.96)) return null;
  return { x: x1, y: y1, w, h };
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
  const target =
    state.mode === "grid" && state.gridCells[0] ? state.gridCells[0].viewport : elPaneA;
  const rect = target.getBoundingClientRect();
  zoomAtClientPoint(
    state.scale * factor,
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
    target,
    true,
    true,
  );
}

function updateSplitVisual() {
  if (state.mode === "split") {
    const pct = Math.max(2, Math.min(98, state.splitRatio * 100));
    elSplitLayer.style.clipPath = `inset(0 0 0 ${pct}%)`;
    elSplitLayer.style.opacity = "1";
    elSplitDivider.style.left = `${pct}%`;
  } else if (state.mode === "overlay") {
    elSplitLayer.style.clipPath = "none";
    elSplitLayer.style.opacity = String(state.overlayOpacity);
  } else if (state.mode === "diff") {
    elSplitLayer.style.clipPath = "none";
    elSplitLayer.style.opacity = "1";
  }
}

function updateDiffFilter() {
  const slope = String(state.diffGain);
  elDiffSlopeR?.setAttribute("slope", slope);
  elDiffSlopeG?.setAttribute("slope", slope);
  elDiffSlopeB?.setAttribute("slope", slope);
}

function renderModeControlsBar() {
  const showOverlay = state.mode === "overlay";
  const showDiff = state.mode === "diff";
  const showGrid = state.mode === "grid";
  const showMark = state.markMode && state.mode !== "grid";

  if (!showOverlay && !showDiff && !showGrid && !showMark) {
    elModeControls.classList.add("hidden");
    elModeControls.textContent = "";
    return;
  }

  elModeControls.classList.remove("hidden");
  elModeControls.textContent = "";

  if (showOverlay) {
    const lbl = document.createElement("span");
    lbl.textContent = `Opacity ${Math.round(state.overlayOpacity * 100)}%`;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = String(Math.round(state.overlayOpacity * 100));
    slider.addEventListener("input", () => {
      state.overlayOpacity = Number(slider.value) / 100;
      lbl.textContent = `Opacity ${slider.value}%`;
      updateSplitVisual();
    });

    elModeControls.append(lbl, slider);
    const styles: Array<{ id: OverlayStyle; label: string }> = [
      { id: "alpha", label: "Alpha" },
      { id: "anaglyph", label: "X-Ray R/C" },
      { id: "screen", label: "Screen" },
    ];
    for (const st of styles) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `mc-pill${state.overlayStyle === st.id ? " active" : ""}`;
      b.textContent = st.label;
      b.addEventListener("click", () => {
        state.overlayStyle = st.id;
        updateModeChrome();
      });
      elModeControls.appendChild(b);
    }
  } else if (showDiff) {
    const lbl = document.createElement("span");
    lbl.textContent = `Diff Gain ${state.diffGain}×`;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "1";
    slider.max = "8";
    slider.step = "0.5";
    slider.value = String(state.diffGain);
    slider.addEventListener("input", () => {
      state.diffGain = Number(slider.value);
      lbl.textContent = `Diff Gain ${state.diffGain}×`;
      updateDiffFilter();
      updateModeChrome();
    });
    elModeControls.append(lbl, slider);
  } else if (showGrid) {
    const layouts: Array<{ id: GridLayout; label: string }> = [
      { id: "auto", label: "Auto" },
      { id: "2x2", label: "2×2" },
      { id: "4up", label: "4-Up" },
      { id: "3x3", label: "3×3" },
    ];
    for (const lay of layouts) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `mc-pill${state.gridLayout === lay.id ? " active" : ""}`;
      b.textContent = lay.label;
      b.addEventListener("click", () => {
        state.gridLayout = lay.id;
        void renderGridView();
      });
      elModeControls.appendChild(b);
    }
  } else if (showMark) {
    const lbl = document.createElement("span");
    lbl.textContent = "Mark:";
    const btnPin = document.createElement("button");
    btnPin.type = "button";
    btnPin.className = `mc-pill${state.markTool === "pin" ? " active" : ""}`;
    btnPin.textContent = "📍 Pin";
    btnPin.addEventListener("click", () => {
      state.markTool = "pin";
      renderModeControlsBar();
    });

    const btnBox = document.createElement("button");
    btnBox.type = "button";
    btnBox.className = `mc-pill${state.markTool === "box" ? " active" : ""}`;
    btnBox.textContent = "▭ Box";
    btnBox.addEventListener("click", () => {
      state.markTool = "box";
      renderModeControlsBar();
    });

    const btnClear = document.createElement("button");
    btnClear.type = "button";
    btnClear.className = "mc-pill";
    btnClear.textContent = "Clear Marks";
    btnClear.addEventListener("click", () => {
      const targetIdx = getReviewTargetIndex();
      if (targetIdx < 0) return;
      const item = state.items[targetIdx];
      const k = itemKey(item);
      const rev = reviews.get(k);
      if (rev?.annotations?.length) {
        rev.annotations = [];
        if (isReviewEmpty(rev)) reviews.delete(k);
        else reviews.set(k, rev);
        syncReviewItem(item);
        renderAllAnnotations();
        updateReviewUi();
        showHud("Cleared marks on image");
      }
    });

    elModeControls.append(lbl, btnPin, btnBox, btnClear);
  }
}

function updateModeChrome() {
  document.body.dataset.mode = state.mode;
  document.body.classList.toggle("is-marking", state.markMode && state.mode !== "grid");
  document.body.classList.toggle("is-loupe", state.loupeMode && !state.markMode);

  const hasItems = state.items.length > 0;
  const hasCompare = hasActiveComparePair();
  const isGrid = state.mode === "grid";
  const usesOverlayLayer =
    (state.mode === "split" || state.mode === "overlay" || state.mode === "diff") && hasCompare;

  elPaneA.classList.toggle("hidden", isGrid);
  elPaneB.classList.toggle("hidden", state.mode !== "side");
  elGridView.classList.toggle("hidden", !isGrid || !hasItems);

  elSplitLayer.classList.toggle("hidden", !usesOverlayLayer);
  elSplitLayer.classList.toggle("mode-diff", state.mode === "diff");
  elSplitLayer.classList.toggle(
    "mode-overlay-screen",
    state.mode === "overlay" && state.overlayStyle === "screen",
  );
  elPaneA.classList.toggle(
    "anaglyph-active",
    state.mode === "overlay" && state.overlayStyle === "anaglyph" && hasCompare,
  );
  elPaneA.classList.toggle(
    "diff-boost-active",
    state.mode === "diff" && state.diffGain > 1 && hasCompare,
  );
  elSplitDivider.classList.toggle("hidden", state.mode !== "split" || !hasCompare);

  elBtnModeSingle.classList.toggle("active", state.mode === "single" && !state.abShowingB);
  elBtnModeAb.classList.toggle("active", state.mode === "single" && state.abShowingB);
  elBtnModeSide.classList.toggle("active", state.mode === "side");
  elBtnModeSplit.classList.toggle("active", state.mode === "split");
  elBtnModeOverlay.classList.toggle("active", state.mode === "overlay");
  elBtnModeDiff.classList.toggle("active", state.mode === "diff");
  elBtnModeGrid.classList.toggle("active", state.mode === "grid");

  elBtnMark.classList.toggle("active", state.markMode);
  elBtnLoupe.classList.toggle("active", state.loupeMode);
  elLoupeHud.classList.toggle("hidden", !state.loupeMode || !hasItems || isGrid);

  elMenuPinA.classList.toggle("is-on", state.pinA);
  elMenuPair.classList.toggle("is-on", state.pairMode || state.isPairDeck);
  elMenuLock.classList.toggle("is-on", state.lockView);
  elMenuFlip.classList.toggle("is-on", state.flipX);
  elMenuFilmstrip.classList.toggle("is-on", state.showFilmstrip);
  elMenuBgLabel.textContent = `Background: ${BG_LABELS[BG_MODES[state.bgIndex]]}`;

  elPathBar.classList.toggle("hidden", !state.showPathBar);
  elBtnTogglePath.classList.toggle("active", state.showPathBar);

  elEmptyOverlay.classList.toggle("hidden", hasItems);
  elFilmstrip.classList.toggle("hidden", !hasItems || !state.showFilmstrip);
  elReviewBar.classList.toggle("hidden", !hasItems || isGrid);

  if (usesOverlayLayer) {
    updateSplitVisual();
    if (state.mode === "diff") updateDiffFilter();
  }
  renderModeControlsBar();
}

function renderInteractiveBadge(
  badgeEl: HTMLDivElement,
  tag: "A" | "B",
  item: GalleryItem,
  nw: number,
  nh: number,
  extraDimNote = "",
) {
  badgeEl.textContent = "";
  const tagEl = document.createElement("span");
  tagEl.className = "badge-tag";
  tagEl.textContent = tag;

  if (tag === "A" && isCompareMode() && !state.isPairDeck) {
    const pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.className = `badge-action${state.pinA ? " is-pinned" : ""}`;
    pinBtn.textContent = "📌";
    pinBtn.title = state.pinA
      ? "A is Pinned (←/→ cycles B) — Click or press K to unpin"
      : "Pin A so ←/→ cycles B through candidates (K)";
    pinBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    pinBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePinA();
    });
    badgeEl.appendChild(pinBtn);
  }

  const nameEl = document.createElement("span");
  nameEl.className = "badge-name";
  nameEl.textContent = itemLabel(item);
  nameEl.title = `Double-click to copy full path\n${item.path || item.name}`;
  nameEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  nameEl.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    void copyItemFullPath(item);
  });

  const dimEl = document.createElement("span");
  dimEl.className = "badge-dim";
  dimEl.textContent = nw && nh ? `${nw}×${nh}${extraDimNote}` : "";

  const copyImgBtn = document.createElement("button");
  copyImgBtn.type = "button";
  copyImgBtn.className = "badge-action";
  copyImgBtn.innerHTML =
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11"/></svg>';
  copyImgBtn.title = `Copy raw Image ${tag} (Shift+Click = Copy full path)`;
  copyImgBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  copyImgBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.shiftKey) void copyItemFullPath(item);
    else void copyRawItemImage(item, tag);
  });

  badgeEl.append(tagEl, nameEl, dimEl, copyImgBtn);

  if (tag === "B" && isCompareMode()) {
    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.className = "badge-action";
    swapBtn.textContent = "⇄";
    swapBtn.title = "Swap A ↔ B (X)";
    swapBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    swapBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      swapAB();
    });
    badgeEl.appendChild(swapBtn);
  }
}

function updateBadgesAndMeta(
  itemA: GalleryItem | undefined,
  itemB: GalleryItem | undefined,
  loadMs: number,
  fromCache: boolean,
) {
  const count = state.isPairDeck ? state.pairSlides.length : state.items.length;
  if (state.isPairDeck) {
    elNavCounter.textContent =
      count > 0 ? `Pair ${state.activeIndex + 1}/${count}` : "0 / 0";
  } else if (state.pairMode && count >= 2) {
    const totalPairs = Math.ceil(count / 2);
    const curPair = Math.floor(Math.max(0, state.activeIndex) / 2) + 1;
    elNavCounter.textContent = `Pair ${curPair}/${totalPairs}`;
  } else if (state.autoPairCursor >= 0) {
    elNavCounter.textContent = `${state.autoPairCursor + 1} / ${count}`;
  } else if (state.pinA && isCompareMode() && count >= 2 && state.compareIndex >= 0) {
    elNavCounter.textContent = `B ${state.compareIndex + 1}/${count}`;
  } else {
    elNavCounter.textContent =
      count > 0 && state.activeIndex >= 0 ? `${state.activeIndex + 1} / ${count}` : "0 / 0";
  }
  elBtnPrev.disabled = count <= 1;
  elBtnNext.disabled = count <= 1;

  if (!itemA) {
    elBadgeA.classList.add("hidden");
    elBadgeB.classList.add("hidden");
    elBadgeSplitB.classList.add("hidden");
    elMetaActive.textContent = "";
    elMetaAgentNote.classList.add("hidden");
    return;
  }

  const { reviewIdx, slide } = resolveActivePair();
  const metaItem = (reviewIdx >= 0 ? state.items[reviewIdx] : undefined) || itemA;
  const metaDims = dimsMap.get(itemKey(metaItem));
  const w = metaDims?.w || metaItem.width || state.nwA;
  const h = metaDims?.h || metaItem.height || state.nhA;
  const timing = fromCache ? "0 ms" : `${Math.round(loadMs)} ms`;

  if (state.isPairDeck && slide) {
    if (slide.a) {
      elMetaActive.textContent = `Pair #${slide.index + 1} ${slide.label} · ${itemLabel(slide.a)} ↔ ${itemLabel(slide.b)} (${timing})`;
      elMetaActive.title = `Double-click to copy B path (Shift+2×Click = A path)\nA: ${slide.a.path || slide.a.name}\nB: ${slide.b.path || slide.b.name}`;
    } else {
      elMetaActive.textContent = `#${slide.index + 1} ${slide.label} · ${w}×${h}${
        slide.b.size ? ` · ${formatBytes(slide.b.size)}` : ""
      } (${timing})`;
      elMetaActive.title = `Double-click to copy full path\n${slide.b.path || slide.b.name}`;
    }
  } else {
    elMetaActive.textContent = `#${(reviewIdx >= 0 ? reviewIdx : state.activeIndex) + 1} ${itemLabel(metaItem)} · ${w}×${h}${
      metaItem.size ? ` · ${formatBytes(metaItem.size)}` : ""
    } (${timing})`;
    elMetaActive.title = `Double-click to copy full path\n${metaItem.path || metaItem.name}`;
  }

  const noteText = slide?.note || metaItem.note;
  if (noteText) {
    elMetaAgentNote.textContent = noteText;
    elMetaAgentNote.title = noteText;
    elMetaAgentNote.classList.remove("hidden");
  } else {
    elMetaAgentNote.classList.add("hidden");
  }

  elMetaHint.textContent = state.isPairDeck
    ? "Agent-Paired · ←→ next pair · C/O/D/S/Q switch view"
    : hasAnyAutoPairItems()
      ? "Auto-Paired · ←→ matches each item's reference"
      : state.pinA
        ? "A Pinned · Click / ←→ = B"
        : state.pairMode
          ? "Pair Mode · ←→ steps (A,B)"
          : "Click = A · Right/Shift+Click = B";

  let bScaleNote = "";
  if (itemB && state.nwA && state.nwB && (state.nwA !== state.nwB || state.nhA !== state.nhB)) {
    const ratio = Math.min(state.nwA / state.nwB, state.nhA / state.nhB);
    if (Math.abs(ratio - 1) > 0.05) {
      bScaleNote = ` (${ratio >= 1 ? `${ratio.toFixed(ratio % 1 === 0 ? 0 : 1)}×` : `${(1 / ratio).toFixed(1)}÷`})`;
    }
  }

  if (state.mode === "single") {
    const showBadge = state.abShowingB || count > 1 || state.isPairDeck;
    elBadgeA.classList.toggle("hidden", !showBadge);
    elBadgeA.classList.toggle("pane-badge-b", state.abShowingB);
    renderInteractiveBadge(elBadgeA, state.abShowingB ? "B" : "A", itemA, state.nwA, state.nhA);
    elBadgeB.classList.add("hidden");
    elBadgeSplitB.classList.add("hidden");
  } else if (state.mode === "side") {
    elBadgeA.classList.remove("hidden", "pane-badge-b");
    renderInteractiveBadge(elBadgeA, "A", itemA, state.nwA, state.nhA);
    if (itemB) {
      elBadgeB.classList.remove("hidden");
      renderInteractiveBadge(elBadgeB, "B", itemB, state.nwB, state.nhB, bScaleNote);
    } else {
      elBadgeB.classList.add("hidden");
    }
    elBadgeSplitB.classList.add("hidden");
  } else if (state.mode === "split" || state.mode === "overlay" || state.mode === "diff") {
    elBadgeA.classList.remove("hidden", "pane-badge-b");
    renderInteractiveBadge(elBadgeA, "A", itemA, state.nwA, state.nhA);
    elBadgeB.classList.add("hidden");
    if (itemB) {
      elBadgeSplitB.classList.remove("hidden");
      renderInteractiveBadge(elBadgeSplitB, "B", itemB, state.nwB, state.nhB, bScaleNote);
    } else {
      elBadgeSplitB.classList.add("hidden");
    }
  }
}

function updateHeaderAndBreadcrumbs() {
  elHeaderTitle.textContent = state.title || "Image Gallery";
  const count = state.isPairDeck ? state.pairSlides.length : state.items.length;
  elHeaderCount.textContent = state.isPairDeck ? `${count} pairs` : String(count);
  elHeaderCount.classList.toggle("hidden", count === 0);
  const sessNote =
    state.scopeId && state.scopeId !== "default" ? `Session #${state.scopeId.slice(0, 8)}` : "Default session";
  const totalSess = Math.max(state.totalScopesCount, state.availableScopes.length);
  elBtnTitle.title =
    totalSess > 1
      ? `${sessNote} · Click for history & ${totalSess} saved sessions`
      : `${sessNote} · Gallery set history`;

  elBtnHistPrev.disabled = state.historyIndex <= 0;
  elBtnHistNext.disabled = state.historyIndex < 0 || state.historyIndex >= state.historyCount - 1;

  if (!state.isCustomSet && state.directory) {
    elBtnTitle.classList.add("hidden");
    elBreadcrumbBar.classList.remove("hidden");
    elBreadcrumbBar.textContent = "";
    const parts = state.directory.split(/[\\/]+/).filter(Boolean);
    const tail = parts.slice(-3);
    const prefixDrop = parts.length - tail.length;

    if (prefixDrop > 0) {
      const dots = document.createElement("span");
      dots.className = "crumb-sep";
      dots.textContent = "… ›";
      elBreadcrumbBar.appendChild(dots);
    }

    tail.forEach((seg, idx) => {
      if (idx > 0) {
        const sepEl = document.createElement("span");
        sepEl.className = "crumb-sep";
        sepEl.textContent = "›";
        elBreadcrumbBar.appendChild(sepEl);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "crumb-btn";
      btn.textContent = seg;
      const fullIdx = prefixDrop + idx;
      const rebuilt = parts
        .slice(0, fullIdx + 1)
        .join(state.directory.includes("\\") ? "\\" : "/");
      const targetPath = state.directory.startsWith("/") ? `/${rebuilt}` : rebuilt;
      btn.title = targetPath;
      btn.addEventListener("click", () => {
        if (idx === tail.length - 1) {
          state.showPathBar = !state.showPathBar;
          updateModeChrome();
          if (state.showPathBar) elPathInput.focus();
        } else {
          void browsePath(targetPath);
        }
      });
      elBreadcrumbBar.appendChild(btn);
    });
  } else {
    elBtnTitle.classList.remove("hidden");
    elBreadcrumbBar.classList.add("hidden");
  }
}

function updateReviewUi() {
  const counts = countReviews(state.items, reviews);
  const { reviewIdx, slide } = resolveActivePair();
  const targetItem = reviewIdx >= 0 ? state.items[reviewIdx] : undefined;
  const rev = targetItem ? reviews.get(itemKey(targetItem)) : undefined;

  if (targetItem) {
    const labelStr = slide?.label || itemLabel(targetItem);
    const prefix = state.isPairDeck
      ? `P${reviewIdx + 1} · `
      : state.pinA && isCompareMode()
        ? "B · "
        : `#${reviewIdx + 1} `;
    elReviewTarget.textContent = `${prefix}${labelStr}`;
    elReviewTarget.title = labelStr;
  } else {
    elReviewTarget.textContent = "";
  }

  elBtnRevApprove.classList.toggle("active", rev?.status === "approved");
  elBtnRevRevise.classList.toggle("active", rev?.status === "revise");
  elBtnRevReject.classList.toggle("active", rev?.status === "rejected");
  elBtnRevNote.classList.toggle("has-note", Boolean(rev?.note?.trim()));

  const hasAnyCap = state.canUpdateContext || state.canSendMessage;
  elAgentCtaGroup.classList.toggle("hidden", !hasAnyCap || state.items.length === 0);
  elBtnAttachCtx.classList.toggle("hidden", !state.canUpdateContext);
  elBtnSendMsg.classList.toggle("hidden", !state.canSendMessage);

  if (counts.totalItems > 0) {
    const bits: string[] = [];
    if (counts.approved) bits.push(`${counts.approved}✓`);
    if (counts.revise) bits.push(`${counts.revise}✎`);
    if (counts.rejected) bits.push(`${counts.rejected}✕`);
    if (counts.pins) bits.push(`${counts.pins}📍`);
    elAttachCtxLabel.textContent = `Attach (${bits.join(" ") || counts.totalItems})`;
    elBtnAttachCtx.classList.add("has-reviews");
  } else {
    elAttachCtxLabel.textContent = "Attach View";
    elBtnAttachCtx.classList.remove("has-reviews");
  }

  elReviewFilters.classList.toggle("hidden", counts.totalItems === 0);
  updateThumbHighlights();
}

function syncReviewItem(item: GalleryItem) {
  if (!state.connected || !item.path) return;
  const k = itemKey(item);
  const entry = reviews.get(k);
  void app
    .callServerTool("gallery_sync_review", {
      reviews: { [item.path]: entry && !isReviewEmpty(entry) ? entry : null },
    })
    .catch(() => {});
}

function setReviewStatus(status: ReviewStatus) {
  const idx = getReviewTargetIndex();
  if (idx < 0 || idx >= state.items.length) return;
  const item = state.items[idx];
  const k = itemKey(item);
  const existing = reviews.get(k) || {};
  const nextStatus = existing.status === status ? undefined : status;
  const updated: ReviewEntry = { ...existing, status: nextStatus };
  if (isReviewEmpty(updated)) reviews.delete(k);
  else reviews.set(k, updated);

  syncReviewItem(item);
  updateReviewUi();
  showHud(
    nextStatus === "approved"
      ? `✓ Approved: ${itemLabel(item)}`
      : nextStatus === "revise"
        ? `✎ Marked Revise: ${itemLabel(item)}`
        : nextStatus === "rejected"
          ? `✕ Rejected: ${itemLabel(item)}`
          : `Cleared status: ${itemLabel(item)}`,
  );
}

function openNoteEditor(
  target: { kind: "image"; itemIdx: number } | { kind: "annotation"; itemIdx: number; annId: string },
) {
  const item = state.items[target.itemIdx];
  if (!item) return;
  state.noteEditor = target;
  const rev = reviews.get(itemKey(item));

  if (target.kind === "image") {
    elNotePopoverTitle.textContent = `Note for #${target.itemIdx + 1} ${itemLabel(item)}`;
    elNoteInput.value = rev?.note || "";
    elBtnNoteDelete.classList.toggle("hidden", !rev?.note);
  } else {
    const ann = rev?.annotations?.find((a) => a.id === target.annId);
    const aIdx = rev?.annotations?.findIndex((a) => a.id === target.annId) ?? -1;
    elNotePopoverTitle.textContent = `${ann?.kind === "box" ? "Box" : "Pin"} #${aIdx + 1} on ${itemLabel(item)}`;
    elNoteInput.value = ann?.note || "";
    elBtnNoteDelete.classList.remove("hidden");
  }

  elNotePopover.classList.remove("hidden");
  elNoteInput.focus();
  elNoteInput.select();
}

function closeNoteEditor() {
  state.noteEditor = null;
  elNotePopover.classList.add("hidden");
  elWorkspace.focus({ preventScroll: true });
}

function saveNoteEditor() {
  const ed = state.noteEditor;
  if (!ed) return;
  const item = state.items[ed.itemIdx];
  if (!item) {
    closeNoteEditor();
    return;
  }
  const k = itemKey(item);
  const rev = reviews.get(k) || {};
  const text = elNoteInput.value.trim();

  if (ed.kind === "image") {
    rev.note = text || undefined;
  } else {
    const list = rev.annotations || [];
    const found = list.find((a) => a.id === ed.annId);
    if (found) found.note = text || undefined;
    rev.annotations = list;
  }

  if (isReviewEmpty(rev)) reviews.delete(k);
  else reviews.set(k, rev);

  syncReviewItem(item);
  renderAllAnnotations();
  updateReviewUi();
  closeNoteEditor();
  showHud("Saved note");
}

function deleteNoteEditorTarget() {
  const ed = state.noteEditor;
  if (!ed) return;
  const item = state.items[ed.itemIdx];
  if (!item) {
    closeNoteEditor();
    return;
  }
  const k = itemKey(item);
  const rev = reviews.get(k);
  if (rev) {
    if (ed.kind === "image") {
      rev.note = undefined;
    } else if (rev.annotations) {
      rev.annotations = rev.annotations.filter((a) => a.id !== ed.annId);
    }
    if (isReviewEmpty(rev)) reviews.delete(k);
    else reviews.set(k, rev);
    syncReviewItem(item);
  }
  renderAllAnnotations();
  updateReviewUi();
  closeNoteEditor();
  showHud("Deleted");
}

function buildCurrentActiveContext() {
  const { itemA, itemB } = resolveActivePair();
  return {
    title: state.title,
    mode: state.mode,
    isPairDeck: state.isPairDeck,
    pairSlides: state.pairSlides,
    items: state.items,
    activeIndex: state.activeIndex,
    compareIndex: state.compareIndex,
    activeItemA: itemA,
    activeItemB: itemB,
    pinA: state.pinA,
    pairMode: state.pairMode,
    roi: getVisibleNormalizedRoi(),
    dimsMap,
  };
}

async function attachReviewToContext() {
  if (!state.canUpdateContext) return;
  const { pillLabel, text } = buildReviewPayload(buildCurrentActiveContext(), reviews);
  try {
    await app.updateModelContext([
      {
        type: "text",
        text,
        _meta: { "com.google.antigravity/ui": { label: pillLabel } },
      },
    ]);
    showHud(`Attached "${pillLabel}" to chat`);
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not attach context");
  }
}

async function sendReviewToChat() {
  if (!state.canSendMessage) return;
  const { text } = buildReviewPayload(buildCurrentActiveContext(), reviews);
  try {
    const res = await app.sendMessage(text);
    if (res?.isError) showHud("Host rejected message");
    else showHud("Sent review to chat");
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not send message");
  }
}

function itemMatchesFilter(item: GalleryItem): boolean {
  if (state.filterMode === "all") return true;
  const rev = reviews.get(itemKey(item));
  if (!rev) return false;
  if (state.filterMode === "approved") return rev.status === "approved";
  if (state.filterMode === "revise") return rev.status === "revise";
  if (state.filterMode === "rejected") return rev.status === "rejected";
  if (state.filterMode === "marked") return Boolean(rev.annotations?.length || rev.note?.trim());
  return true;
}

function updateThumbHighlights() {
  const cards = elThumbList.querySelectorAll<HTMLElement>(".thumb-item");
  cards.forEach((el) => {
    const i = Number(el.dataset.index);
    const item = state.items[i];
    if (!item) return;

    const visible = itemMatchesFilter(item);
    el.classList.toggle("hidden", !visible);

    if (state.isPairDeck) {
      const isCur = i === state.activeIndex;
      el.classList.toggle("is-pair-active", isCur);
      if (isCur && visible) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    } else {
      const isA = i === state.activeIndex;
      const isB = i === state.compareIndex;
      el.classList.toggle("is-a", isA);
      el.classList.toggle("is-b", isB);

      const tagA = el.querySelector(".thumb-tag-a") as HTMLElement | null;
      const tagB = el.querySelector(".thumb-tag-b") as HTMLElement | null;
      if (tagA) {
        tagA.classList.toggle("hidden", !isA);
        tagA.textContent = state.pinA ? "📌A" : "A";
      }
      if (tagB) tagB.classList.toggle("hidden", !isB);

      const focusThumb =
        state.autoPairCursor >= 0
          ? i === state.autoPairCursor
          : state.pinA && isCompareMode()
            ? isB
            : isA;
      if (focusThumb && visible) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }

    const stEl = el.querySelector(".thumb-status") as HTMLElement | null;
    if (stEl) {
      const rev = reviews.get(itemKey(item));
      stEl.className = "thumb-status";
      if (rev?.status === "approved") {
        stEl.classList.add("st-approved");
        stEl.textContent = "✓";
      } else if (rev?.status === "revise") {
        stEl.classList.add("st-revise");
        stEl.textContent = "✎";
      } else if (rev?.status === "rejected") {
        stEl.classList.add("st-rejected");
        stEl.textContent = "✕";
      } else if (rev?.annotations?.length) {
        stEl.classList.add("st-marked");
        stEl.textContent = `📍${rev.annotations.length}`;
      } else {
        stEl.classList.add("hidden");
        stEl.textContent = "";
      }
    }
  });
}

function attachThumbImgFallback(img: HTMLImageElement, item: GalleryItem) {
  const fbKey = item.url || item.path || item.id;
  img.src = fallbackUrlMap.get(fbKey) || item.url;
  img.onerror = () => {
    if (item.isLocalDrop || img.dataset.fbTried === "1") return;
    img.dataset.fbTried = "1";
    void fetchFallbackBlobUrl(item)
      .then((u) => {
        img.src = u;
      })
      .catch(() => {});
  };
}

function renderFilmstrip() {
  elThumbList.textContent = "";
  let lastGroup: string | undefined;

  if (state.isPairDeck && state.pairSlides.length > 0) {
    for (let i = 0; i < state.pairSlides.length; i++) {
      const slide = state.pairSlides[i];
      if (slide.group && slide.group !== lastGroup) {
        const sep = document.createElement("div");
        sep.className = "thumb-group-sep";
        const lbl = document.createElement("span");
        lbl.className = "thumb-group-label";
        lbl.textContent = slide.group;
        sep.appendChild(lbl);
        elThumbList.appendChild(sep);
        lastGroup = slide.group;
      }

      const card = document.createElement("div");
      card.className = slide.a ? "thumb-item is-pair-card" : "thumb-item";
      card.dataset.index = String(i);
      card.title = slide.a
        ? `Pair #${i + 1}: ${slide.label}\nA: ${itemLabel(slide.a)}\nB: ${itemLabel(slide.b)}${
            slide.note ? `\n${slide.note}` : ""
          }`
        : `#${i + 1}: ${slide.label}${slide.note ? `\n${slide.note}` : ""}`;

      const idxTag = document.createElement("span");
      idxTag.className = "thumb-idx";
      idxTag.textContent = `#${i + 1}`;

      const stTag = document.createElement("span");
      stTag.className = "thumb-status hidden";

      if (slide.a) {
        const splitWrap = document.createElement("div");
        splitWrap.className = "thumb-pair-split";

        const imgA = document.createElement("img");
        imgA.className = "thumb-pair-half thumb-pair-half-a";
        imgA.loading = "lazy";
        imgA.decoding = "async";
        imgA.alt = itemLabel(slide.a);
        attachThumbImgFallback(imgA, slide.a);

        const imgB = document.createElement("img");
        imgB.className = "thumb-pair-half";
        imgB.loading = "lazy";
        imgB.decoding = "async";
        imgB.alt = itemLabel(slide.b);
        attachThumbImgFallback(imgB, slide.b);

        const modeTag = document.createElement("span");
        modeTag.className = "thumb-pair-badge";
        modeTag.textContent =
          slide.mode === "overlay"
            ? "X-Ray"
            : slide.mode === "diff"
              ? "Diff"
              : slide.mode === "side"
                ? "Side"
                : "A↔B";

        splitWrap.append(imgA, imgB, idxTag, modeTag, stTag);
        card.appendChild(splitWrap);
      } else {
        const imgWrap = document.createElement("div");
        imgWrap.className = "thumb-img-wrap";
        const imgB = document.createElement("img");
        imgB.className = "thumb-img";
        imgB.loading = "lazy";
        imgB.decoding = "async";
        imgB.alt = slide.label;
        attachThumbImgFallback(imgB, slide.b);
        imgWrap.append(imgB, idxTag, stTag);
        card.appendChild(imgWrap);
      }

      const caption = document.createElement("div");
      caption.className = "thumb-caption";
      caption.textContent = slide.label;
      caption.title = `Double-click to copy path\n${slide.b.path || slide.b.name}`;
      caption.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        void copyItemFullPath(e.shiftKey && slide.a ? slide.a : slide.b);
      });

      card.addEventListener("click", () => selectPairSlide(i));
      card.appendChild(caption);
      elThumbList.appendChild(card);
    }
    updateThumbHighlights();
    return;
  }

  for (let i = 0; i < state.items.length; i++) {
    const item = state.items[i];
    if (item.group && item.group !== lastGroup) {
      const sep = document.createElement("div");
      sep.className = "thumb-group-sep";
      const lbl = document.createElement("span");
      lbl.className = "thumb-group-label";
      lbl.textContent = item.group;
      sep.appendChild(lbl);
      elThumbList.appendChild(sep);
      lastGroup = item.group;
    }

    const card = document.createElement("div");
    card.className = "thumb-item";
    card.dataset.index = String(i);
    const lblText = itemLabel(item);
    const pairedNote =
      typeof item.compareWithIndex === "number" && state.items[item.compareWithIndex]
        ? `\nAuto-paired with: ${itemLabel(state.items[item.compareWithIndex])}`
        : item.pairedRef
          ? `\nAuto-paired with: ${itemLabel(item.pairedRef)}`
          : "";
    card.title = `#${i + 1} ${lblText}${item.size ? ` (${formatBytes(item.size)})` : ""}${pairedNote}${
      item.note ? `\n${item.note}` : ""
    }`;

    const imgWrap = document.createElement("div");
    imgWrap.className = "thumb-img-wrap";

    const img = document.createElement("img");
    img.className = "thumb-img";
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = lblText;
    attachThumbImgFallback(img, item);

    const idxTag = document.createElement("span");
    idxTag.className = "thumb-idx";
    idxTag.textContent = `#${i + 1}`;

    const tagA = document.createElement("span");
    tagA.className = "thumb-tag thumb-tag-a hidden";
    tagA.textContent = "A";

    const tagB = document.createElement("span");
    tagB.className = "thumb-tag thumb-tag-b hidden";
    tagB.textContent = "B";

    const stTag = document.createElement("span");
    stTag.className = "thumb-status hidden";

    const setB = document.createElement("button");
    setB.type = "button";
    setB.className = "thumb-set-b";
    setB.textContent = "Set B";
    setB.title = "Assign as Compare B";
    setB.addEventListener("click", (e) => {
      e.stopPropagation();
      state.autoPairCursor = -1;
      assignCompareIndex(i);
    });

    const caption = document.createElement("div");
    caption.className = "thumb-caption";
    caption.textContent = lblText;
    caption.title = `Double-click to copy full path\n${item.path || item.name}`;
    caption.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      void copyItemFullPath(item);
    });

    card.addEventListener("click", (e) => {
      if (e.shiftKey) {
        state.autoPairCursor = -1;
        if (state.pinA) selectActiveIndex(i);
        else assignCompareIndex(i);
      } else if (state.pairMode) {
        selectPairContaining(i);
      } else if (typeof item.compareWithIndex === "number" || item.pairedRef || item.preferredMode) {
        selectAutoPairedItem(i);
      } else if (state.pinA && isCompareMode()) {
        if (i === state.activeIndex) {
          showHud("A is pinned (Shift+Click to move A, K to unpin)");
        } else {
          assignCompareIndex(i);
        }
      } else {
        state.autoPairCursor = -1;
        selectActiveIndex(i);
      }
    });

    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      state.autoPairCursor = -1;
      assignCompareIndex(i);
    });

    imgWrap.append(img, idxTag, tagA, tagB, stTag, setB);
    card.append(imgWrap, caption);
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
  if (places) state.lastQuickPlaces = places;
  const list = places || state.lastQuickPlaces;
  elQuickPlaces.textContent = "";

  // Show active parallel sessions as 1-click launcher chips when gallery is empty/unpinned
  if (state.availableScopes.length > 0) {
    for (const sc of state.availableScopes.slice(0, 8)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "quick-chip quick-chip-session";
      const age = formatRelativeAge(sc.updatedAt);
      const shortTitle = sc.title.length > 36 ? `${sc.title.slice(0, 35)}…` : sc.title;
      chip.textContent = `🖼 ${shortTitle} (${sc.count})${age ? ` · ${age}` : ""}`;
      chip.title = `Open Session #${sc.shortId} (${sc.scopeId})\n${sc.title} · ${sc.historyCount} set(s)`;
      chip.addEventListener("click", () => {
        void switchScope(sc.scopeId);
      });
      elQuickPlaces.appendChild(chip);
    }
  }

  if (!list || !list.length) return;
  for (const place of list) {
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

function formatRelativeAge(ts?: number): string {
  if (!ts) return "";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 15) return "now";
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

let scopeSearchTimer = 0;
let scopeSearchSeq = 0;

async function runScopeSearch(query: string, limit = 25) {
  if (!state.connected) return;
  const seq = ++scopeSearchSeq;
  try {
    const res = await app.callServerTool<{
      structuredContent?: {
        ok?: boolean;
        scopes?: ScopeSummary[];
        total?: number;
        hasMore?: boolean;
      };
    }>(
      "gallery_history",
      {
        action: "search_scopes",
        scope: state.scopeId || undefined,
        query,
        offset: 0,
        limit,
      },
      6000,
    );
    if (seq !== scopeSearchSeq) return;
    const sc = res?.structuredContent;
    if (!sc?.ok || !Array.isArray(sc.scopes)) return;
    state.scopeSearchResults = sc.scopes;
    state.scopeSearchTotal = typeof sc.total === "number" ? sc.total : sc.scopes.length;
    state.scopeSearchHasMore = Boolean(sc.hasMore);
    if (!query && typeof sc.total === "number") {
      state.totalScopesCount = sc.total;
    }
    if (!elHistoryMenu.classList.contains("hidden")) {
      renderHistoryMenu(true);
    }
  } catch {
    // Ignore transient errors
  }
}

function renderHistoryMenu(preserveSearchFocus = false) {
  const prevInput = preserveSearchFocus
    ? (elHistoryMenu.querySelector<HTMLInputElement>(".history-search-input") || null)
    : null;
  const hadFocus = Boolean(prevInput && document.activeElement === prevInput);
  const selStart = prevInput?.selectionStart ?? null;
  const selEnd = prevInput?.selectionEnd ?? null;

  elHistoryMenu.textContent = "";

  const totalCount = Math.max(state.totalScopesCount, state.availableScopes.length);
  const showSessions = totalCount > 1 || state.scopeSearchQuery.length > 0;
  if (showSessions) {
    const sessHeader = document.createElement("div");
    sessHeader.className = "menu-section";
    sessHeader.textContent = state.scopeSearchQuery
      ? `Matching Sessions (${state.scopeSearchTotal})`
      : `Sessions (${totalCount})`;
    elHistoryMenu.appendChild(sessHeader);

    if (totalCount > 5 || state.scopeSearchQuery) {
      const searchWrap = document.createElement("div");
      searchWrap.className = "history-search-wrap";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "history-search-input";
      input.placeholder = "Search sessions or paste session ID…";
      input.value = state.scopeSearchQuery;
      input.spellcheck = false;
      input.autocomplete = "off";
      input.addEventListener("click", (e) => e.stopPropagation());
      input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (state.scopeSearchQuery) {
            state.scopeSearchQuery = "";
            state.scopeSearchResults = null;
            state.scopeSearchLimit = 25;
            renderHistoryMenu(true);
          } else {
            closePopovers();
          }
        }
      });
      input.addEventListener("input", () => {
        state.scopeSearchQuery = input.value;
        state.scopeSearchLimit = 25;
        window.clearTimeout(scopeSearchTimer);
        if (!input.value.trim()) {
          state.scopeSearchResults = null;
          renderHistoryMenu(true);
          return;
        }
        scopeSearchTimer = window.setTimeout(() => {
          void runScopeSearch(state.scopeSearchQuery.trim(), state.scopeSearchLimit);
        }, 140);
      });
      searchWrap.appendChild(input);
      elHistoryMenu.appendChild(searchWrap);

      if (hadFocus) {
        input.focus();
        if (selStart !== null && selEnd !== null) {
          try { input.setSelectionRange(selStart, selEnd); } catch {}
        }
      }
    }

    const listToShow =
      state.scopeSearchResults !== null ? state.scopeSearchResults : state.availableScopes;

    if (listToShow.length === 0) {
      const empty = document.createElement("div");
      empty.className = "menu-item";
      empty.textContent = "No matching sessions";
      elHistoryMenu.appendChild(empty);
    } else {
      for (const sc of listToShow) {
        const btn = document.createElement("button");
        btn.type = "button";
        const isCur = sc.scopeId === state.scopeId;
        btn.className = `menu-item${isCur ? " is-on" : ""}`;
        btn.title = `Session ${sc.scopeId}\n${sc.title} (${sc.historyCount} set${sc.historyCount === 1 ? "" : "s"})`;
        const nameSpan = document.createElement("span");
        nameSpan.textContent = sc.title || "Image Gallery";
        nameSpan.style.overflow = "hidden";
        nameSpan.style.textOverflow = "ellipsis";
        const metaSpan = document.createElement("span");
        metaSpan.className = "history-item-meta";
        const age = formatRelativeAge(sc.updatedAt);
        metaSpan.textContent = `#${sc.shortId}${age ? ` · ${age}` : ""}`;
        btn.append(nameSpan, metaSpan);
        btn.addEventListener("click", () => {
          closePopovers();
          if (!isCur) void switchScope(sc.scopeId);
        });
        elHistoryMenu.appendChild(btn);
      }
    }

    const hasMore =
      state.scopeSearchResults !== null
        ? state.scopeSearchHasMore
        : totalCount > state.availableScopes.length;
    if (hasMore) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "menu-item history-more-btn";
      const shown = listToShow.length;
      const tot = state.scopeSearchResults !== null ? state.scopeSearchTotal : totalCount;
      moreBtn.textContent = `Show more sessions (${shown} / ${tot})…`;
      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.scopeSearchLimit = Math.min(100, shown + 30);
        void runScopeSearch(state.scopeSearchQuery.trim(), state.scopeSearchLimit);
      });
      elHistoryMenu.appendChild(moreBtn);
    }

    const div = document.createElement("div");
    div.className = "menu-divider";
    elHistoryMenu.appendChild(div);
  }

  const header = document.createElement("div");
  header.className = "menu-section";
  const scopeTag = state.scopeId && state.scopeId !== "default" ? ` · #${state.scopeId.slice(0, 8)}` : "";
  header.textContent = `Session History (${state.historyList.length})${scopeTag}`;
  elHistoryMenu.appendChild(header);

  if (!state.historyList.length) {
    const empty = document.createElement("div");
    empty.className = "menu-item";
    empty.textContent = "No previous sets yet";
    elHistoryMenu.appendChild(empty);
    return;
  }

  for (let i = state.historyList.length - 1; i >= 0; i--) {
    const h = state.historyList[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `menu-item${h.index === state.historyIndex ? " is-on" : ""}`;
    const nameSpan = document.createElement("span");
    nameSpan.textContent = h.title;
    nameSpan.style.overflow = "hidden";
    nameSpan.style.textOverflow = "ellipsis";
    const metaSpan = document.createElement("span");
    metaSpan.className = "history-item-meta";
    metaSpan.textContent = `${h.count} · ${h.mode}`;
    btn.append(nameSpan, metaSpan);
    btn.addEventListener("click", () => {
      closePopovers();
      void jumpToHistory(h.index);
    });
    elHistoryMenu.appendChild(btn);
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

async function renderGridView() {
  const seq = ++state.renderSeq;
  updateModeChrome();
  elGridView.textContent = "";
  state.gridCells = [];

  if (!state.items.length) return;

  let maxCells = 4;
  let cols = 2;
  if (state.gridLayout === "2x2") {
    maxCells = 4;
    cols = 2;
  } else if (state.gridLayout === "4up") {
    maxCells = 4;
    cols = Math.min(4, state.items.length);
  } else if (state.gridLayout === "3x3") {
    maxCells = 9;
    cols = 3;
  } else {
    const n = state.items.length;
    if (n <= 2) {
      maxCells = 2;
      cols = 2;
    } else if (n <= 4) {
      maxCells = 4;
      cols = 2;
    } else if (n <= 6) {
      maxCells = 6;
      cols = 3;
    } else {
      maxCells = 9;
      cols = 3;
    }
  }

  const startIdx = Math.max(
    0,
    Math.min(
      state.activeIndex >= 0 ? state.activeIndex : 0,
      Math.max(0, state.items.length - maxCells),
    ),
  );
  const indices: number[] = [];
  for (let i = startIdx; i < Math.min(state.items.length, startIdx + maxCells); i++) {
    indices.push(i);
  }

  const rows = Math.ceil(indices.length / cols);
  elGridView.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  elGridView.style.gridTemplateRows = `repeat(${rows}, 1fr)`;

  const decoded = await Promise.all(
    indices.map((idx) => ensureDecoded(state.items[idx]).catch(() => null)),
  );
  if (seq !== state.renderSeq) return;

  indices.forEach((itemIdx, pos) => {
    const item = state.items[itemIdx];
    const entry = decoded[pos];
    if (!entry) return;

    const cell = document.createElement("div");
    cell.className = `grid-cell${itemIdx === state.activeIndex ? " is-active" : ""}`;

    const viewport = document.createElement("div");
    viewport.className = "grid-cell-viewport";

    const stage = document.createElement("div");
    stage.className = "grid-cell-stage";

    const img = cloneImgNode(entry);
    stage.appendChild(img);
    viewport.appendChild(stage);

    const badgeRow = document.createElement("div");
    badgeRow.className = "grid-cell-badge";
    const pill = document.createElement("span");
    pill.className = "grid-cell-pill";
    const rev = reviews.get(itemKey(item));
    const stMark =
      rev?.status === "approved"
        ? "✓ "
        : rev?.status === "revise"
          ? "✎ "
          : rev?.status === "rejected"
            ? "✕ "
            : "";
    const cellLabel = state.isPairDeck ? state.pairSlides[itemIdx]?.label || itemLabel(item) : itemLabel(item);
    pill.textContent = `${stMark}#${itemIdx + 1} ${cellLabel}`;
    badgeRow.appendChild(pill);

    cell.append(viewport, badgeRow);
    elGridView.appendChild(cell);

    const cellState: GridCellState = {
      index: itemIdx,
      viewport,
      stage,
      img,
      nw: entry.naturalWidth,
      nh: entry.naturalHeight,
    };
    state.gridCells.push(cellState);

    if (pos === 0) {
      state.nwA = entry.naturalWidth;
      state.nhA = entry.naturalHeight;
    }

    viewport.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const delta = -e.deltaY;
        const speed = e.ctrlKey ? 0.01 : 0.0018;
        const factor = Math.exp(delta * speed);
        zoomAtClientPoint(state.scale * factor, e.clientX, e.clientY, viewport, true, false);
      },
      { passive: false },
    );

    viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      e.preventDefault();
      state.activeIndex = itemIdx;
      elGridView.querySelectorAll(".grid-cell").forEach((c, ci) => {
        c.classList.toggle("is-active", state.gridCells[ci]?.index === itemIdx);
      });
      updateReviewUi();
      if (!canPanPane(viewport)) return;
      state.draggingPane = viewport;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.dragOriginTx = state.tx;
      state.dragOriginTy = state.ty;
      viewport.classList.add("dragging");
      viewport.setPointerCapture(e.pointerId);
    });

    viewport.addEventListener("pointermove", (e) => {
      if (state.draggingPane !== viewport) return;
      state.tx = state.dragOriginTx + (e.clientX - state.dragStartX);
      state.ty = state.dragOriginTy + (e.clientY - state.dragStartY);
      state.isFit = false;
      scheduleTransforms();
    });

    const endDrag = (e: PointerEvent) => {
      if (state.draggingPane !== viewport) return;
      state.draggingPane = null;
      viewport.classList.remove("dragging");
      if (viewport.hasPointerCapture(e.pointerId)) {
        viewport.releasePointerCapture(e.pointerId);
      }
    };
    viewport.addEventListener("pointerup", endDrag);
    viewport.addEventListener("pointercancel", endDrag);

    viewport.addEventListener("dblclick", () => {
      if (state.isPairDeck) {
        selectPairSlide(itemIdx, state.lastCompareMode);
      } else {
        state.activeIndex = itemIdx;
        setMode("single");
      }
    });
  });

  state.isFit = true;
  applyTransformsNow();
  updateBadgesAndMeta(state.items[state.activeIndex], undefined, 0, true);
  updateReviewUi();
}

async function renderCurrentView(preserveTransformIfLocked = true) {
  if (state.mode === "grid") {
    await renderGridView();
    return;
  }

  updateModeChrome();
  const { itemA: pairA, itemB: pairB } = resolveActivePair();
  if (!pairA) {
    updateBadgesAndMeta(undefined, undefined, 0, true);
    updateReviewUi();
    return;
  }

  const seq = ++state.renderSeq;
  const itemA =
    state.mode === "single" && state.abShowingB && pairB ? pairB : pairA;
  const itemB = isCompareMode() ? pairB : undefined;

  const t0 = performance.now();
  const wasCachedA = decodedCache.has(cacheKeyFor(itemA));
  const prevNw = state.nwA;
  const prevNh = state.nhA;
  const shouldKeepTransform =
    preserveTransformIfLocked &&
    !state.pendingFocusRegion &&
    (state.lockView || isCompareMode() || state.abShowingB) &&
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

    const nodeA =
      entryA.img.parentElement && entryA.img.parentElement !== elStageA
        ? cloneImgNode(entryA)
        : entryA.img;
    if (elImgA !== nodeA) {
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
    } else if (
      entryB &&
      (state.mode === "split" || state.mode === "overlay" || state.mode === "diff")
    ) {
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

    if (state.pendingFocusRegion) {
      const fr = state.pendingFocusRegion;
      if (zoomToFocusRegion(fr)) {
        state.pendingFocusRegion = null;
      }
    } else if (shouldKeepTransform && prevNw && prevNh && elPaneA.clientWidth > 0 && elPaneA.clientHeight > 0) {
      const vw = elPaneA.clientWidth;
      const vh = elPaneA.clientHeight;
      const offX = state.tx + (prevNw * state.scale) / 2 - vw / 2;
      const offY = state.ty + (prevNh * state.scale) / 2 - vh / 2;
      const scaleRatio = Math.min(prevNw / state.nwA, prevNh / state.nhA);
      state.scale = clampScale(state.scale * scaleRatio);
      state.tx = vw / 2 + offX - (state.nwA * state.scale) / 2;
      state.ty = vh / 2 + offY - (state.nhA * state.scale) / 2;
      applyTransformsNow();
    } else {
      fitToViewport(false);
    }

    state.renderBroken = false;
    updateBadgesAndMeta(itemA, itemB, performance.now() - t0, wasCachedA);
    updateReviewUi();
    prefetchNeighbors();
  } catch (err) {
    if (seq !== state.renderSeq) return;
    state.renderBroken = true;
    showHud(err instanceof Error ? err.message : "Could not load image — retrying…");
    // Self-heal if server restarted or image tokens went stale
    void syncLatestFromServer(true);
  }
}

function selectPairSlide(index: number, forcedMode?: ViewMode) {
  if (!state.isPairDeck || index < 0 || index >= state.pairSlides.length) return;
  const slide = state.pairSlides[index];
  state.activeIndex = index;
  state.abShowingB = false;

  if (!slide.a) {
    if (isCompareMode()) state.lastCompareMode = state.mode as typeof state.lastCompareMode;
    state.mode = forcedMode === "grid" ? "grid" : "single";
  } else if (forcedMode) {
    state.mode = forcedMode;
  } else if (slide.mode && slide.mode !== "single") {
    state.mode = slide.mode;
    state.lastCompareMode = slide.mode;
  } else if (state.mode === "grid" || state.mode === "single") {
    state.mode = state.lastCompareMode;
  }

  if (slide.overlayStyle) state.overlayStyle = slide.overlayStyle;
  if (slide.overlayOpacity !== undefined) state.overlayOpacity = slide.overlayOpacity;
  if (slide.focusRegion && !state.lockView) {
    state.pendingFocusRegion = slide.focusRegion;
  }

  void renderCurrentView(!slide.focusRegion);
}

function selectAutoPairedItem(index: number) {
  if (index < 0 || index >= state.items.length) return;
  const item = state.items[index];
  state.autoPairCursor = index;
  state.abShowingB = false;
  state.pairSwapped = false;

  if (item.preferredMode === "single") {
    if (isCompareMode()) state.lastCompareMode = state.mode as typeof state.lastCompareMode;
    state.activeIndex = index;
    state.mode = "single";
  } else if (typeof item.compareWithIndex === "number") {
    state.activeIndex = item.compareWithIndex;
    state.compareIndex = index;
    const nextM = item.preferredMode || (isCompareMode() ? state.mode : state.lastCompareMode);
    state.mode = nextM;
    if (isCompareMode(nextM)) state.lastCompareMode = nextM as typeof state.lastCompareMode;
  } else if (item.pairedRef) {
    state.activeIndex = index;
    const nextM = item.preferredMode || (isCompareMode() ? state.mode : state.lastCompareMode);
    state.mode = nextM;
    if (isCompareMode(nextM)) state.lastCompareMode = nextM as typeof state.lastCompareMode;
  } else {
    state.activeIndex = index;
    if (item.preferredMode) state.mode = item.preferredMode;
  }

  if (item.overlayStyle) state.overlayStyle = item.overlayStyle;
  if (item.overlayOpacity !== undefined) state.overlayOpacity = item.overlayOpacity;
  if (item.focusRegion && !state.lockView) {
    state.pendingFocusRegion = item.focusRegion;
  }

  void renderCurrentView(!item.focusRegion);
}

function selectActiveIndex(index: number) {
  if (state.isPairDeck) {
    selectPairSlide(index);
    return;
  }
  if (index < 0 || index >= state.items.length) return;
  if (state.activeIndex === index && !state.abShowingB) return;

  if (isCompareMode() && index === state.compareIndex && state.items.length > 1) {
    state.compareIndex =
      state.activeIndex >= 0 && state.activeIndex !== index
        ? state.activeIndex
        : (index + 1) % state.items.length;
  } else if (state.activeIndex >= 0 && state.activeIndex !== index && state.compareIndex < 0) {
    state.compareIndex = state.activeIndex;
  }

  state.activeIndex = index;
  state.abShowingB = false;
  void renderCurrentView(true);
}

function assignCompareIndex(index: number) {
  if (state.isPairDeck) {
    selectPairSlide(index);
    return;
  }
  if (index < 0 || index >= state.items.length) return;
  if (index === state.activeIndex && state.items.length > 1) {
    showHud("B cannot equal A (use X to swap)");
    return;
  }
  state.compareIndex = index;
  updateThumbHighlights();
  showHud(`Compare B: ${itemLabel(state.items[index])}`);
  if (isCompareMode() || state.abShowingB) {
    void renderCurrentView(true);
  }
}

function selectPairContaining(index: number) {
  const n = state.items.length;
  if (n < 2) {
    selectActiveIndex(index);
    return;
  }
  const pairStart = Math.floor(index / 2) * 2;
  const a = Math.min(pairStart, n - 1);
  const b = a + 1 < n ? a + 1 : Math.max(0, a - 1);
  state.activeIndex = a;
  state.compareIndex = b;
  state.abShowingB = false;
  void renderCurrentView(true);
}

function stepActive(delta: number) {
  // 1. Agent-paired deck: step slide by slide
  if (state.isPairDeck) {
    const n = state.pairSlides.length;
    if (n <= 1) return;
    const next = (((state.activeIndex < 0 ? 0 : state.activeIndex) + delta) % n + n) % n;
    if (state.mode === "grid") {
      state.activeIndex = next;
      void renderGridView();
    } else {
      selectPairSlide(next);
    }
    return;
  }

  const n = state.items.length;
  if (n <= 1) return;

  // 2. Mixed set with per-item `compareWith` bindings: step cleanly across all filmstrip items
  if (hasAnyAutoPairItems() && !state.pinA && !state.pairMode && state.mode !== "grid") {
    const base = state.autoPairCursor >= 0 ? state.autoPairCursor : state.activeIndex;
    const next = ((base + delta) % n + n) % n;
    selectAutoPairedItem(next);
    return;
  }

  // 3. Flat Pair Step mode: (0,1) -> (2,3) -> (4,5)
  if (state.pairMode && n >= 2) {
    const pairCount = Math.ceil(n / 2);
    const curPair = Math.floor(Math.max(0, state.activeIndex) / 2);
    const nextPair = ((curPair + delta) % pairCount + pairCount) % pairCount;
    const a = nextPair * 2;
    const b = a + 1 < n ? a + 1 : Math.max(0, a - 1);
    state.activeIndex = a;
    state.compareIndex = b;
    state.abShowingB = false;
    void renderCurrentView(true);
    showHud(`Pair ${nextPair + 1}/${pairCount}`);
    return;
  }

  // 4. Pin-A mode: keep A locked, cycle B across all candidates
  if (state.pinA && (isCompareMode() || state.abShowingB)) {
    let nextB = state.compareIndex < 0 ? 0 : state.compareIndex;
    for (let tries = 0; tries < n; tries++) {
      nextB = ((nextB + delta) % n + n) % n;
      if (nextB !== state.activeIndex) break;
    }
    state.compareIndex = nextB;
    void renderCurrentView(true);
    return;
  }

  // 5. Grid mode
  if (state.mode === "grid") {
    const next = (((state.activeIndex < 0 ? 0 : state.activeIndex) + delta) % n + n) % n;
    state.activeIndex = next;
    void renderGridView();
    return;
  }

  // 6. Standard step (skipping compareIndex in compare modes)
  let next = state.activeIndex < 0 ? 0 : state.activeIndex;
  for (let tries = 0; tries < n; tries++) {
    next = ((next + delta) % n + n) % n;
    if (!isCompareMode() || next !== state.compareIndex) break;
  }
  selectActiveIndex(next);
}

function togglePinA() {
  if (state.isPairDeck) {
    showHud("Pair Deck already auto-pairs A & B per slide");
    return;
  }
  if (state.items.length < 2) {
    showHud("Need at least 2 images to pin A");
    return;
  }
  state.pinA = !state.pinA;
  if (state.pinA) {
    state.pairMode = false;
    state.autoPairCursor = -1;
  }
  updateModeChrome();
  updateReviewUi();
  void renderCurrentView(true);
  showHud(state.pinA ? "Pinned A — ←/→ now cycles B" : "Unpinned A");
}

function togglePairMode() {
  if (state.isPairDeck) {
    showHud("Already in Agent-Paired Deck mode");
    return;
  }
  if (state.items.length < 2) {
    showHud("Need at least 2 images for Pair Mode");
    return;
  }
  state.pairMode = !state.pairMode;
  if (state.pairMode) {
    state.pinA = false;
    state.autoPairCursor = -1;
    selectPairContaining(Math.max(0, state.activeIndex));
  }
  updateModeChrome();
  showHud(state.pairMode ? "Pair Step Mode ON (0,1 → 2,3)" : "Pair Step Mode OFF");
}

function swapAB() {
  if (!ensureComparePair()) return;
  if (state.isPairDeck || state.items[state.activeIndex]?.pairedRef) {
    state.pairSwapped = !state.pairSwapped;
  } else {
    const tmp = state.activeIndex;
    state.activeIndex = state.compareIndex;
    state.compareIndex = tmp;
  }
  state.abShowingB = false;
  void renderCurrentView(true);
  showHud("Swapped A ↔ B");
}

function ensureComparePair(): boolean {
  if (state.isPairDeck && state.pairSlides.length > 0) {
    const sl = state.pairSlides[Math.max(0, state.activeIndex)];
    if (!sl?.a) {
      showHud("Standalone slide — switch to a paired slide to compare");
      return false;
    }
    return true;
  }
  if (state.items[state.activeIndex]?.pairedRef) return true;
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
  if (isCompareMode(nextMode) && !ensureComparePair()) return;
  state.mode = nextMode;
  if (isCompareMode(nextMode)) {
    state.lastCompareMode = nextMode as typeof state.lastCompareMode;
  }
  state.abShowingB = false;
  void renderCurrentView(true);
  const modeNames: Record<ViewMode, string> = {
    single: "Single View",
    side: "Side-by-Side (Synced)",
    split: "Split Curtain (Synced)",
    overlay: "X-Ray / Opacity Overlay",
    diff: "Pixel Difference Heatmap",
    grid: "Synced Multi-Up Grid",
  };
  showHud(modeNames[nextMode]);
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
  const { itemA, itemB } = resolveActivePair();
  const shown = state.abShowingB ? itemB : itemA;
  showHud(`${state.abShowingB ? "B" : "A"} · ${shown ? itemLabel(shown) : ""}`);
}

function buildBrowseArgsFromCurrentState(recordHistory = false): Record<string, unknown> {
  const base: Record<string, unknown> = {
    scope: state.scopeId,
    title: state.title,
    activeIndex: Math.max(0, state.activeIndex),
    mode: state.mode,
    overlayStyle: state.overlayStyle,
    overlayOpacity: state.overlayOpacity,
    diffGain: state.diffGain,
    recordHistory,
  };
  if (state.isPairDeck && state.pairSlides.length > 0) {
    base.pairs = state.pairSlides
      .filter((s) => Boolean(s.a?.path && s.b?.path))
      .map((s) => ({
        a: s.a!.path!,
        b: s.b.path!,
        ...(s.label ? { label: s.label } : {}),
        ...(s.a?.label ? { labelA: s.a.label } : {}),
        ...(s.b.label ? { labelB: s.b.label } : {}),
        ...(s.group ? { group: s.group } : {}),
        ...(s.note ? { note: s.note } : {}),
        ...(s.mode && s.mode !== "single" ? { mode: s.mode } : {}),
        ...(s.overlayStyle ? { overlayStyle: s.overlayStyle } : {}),
        ...(s.overlayOpacity !== undefined ? { overlayOpacity: s.overlayOpacity } : {}),
        ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
      }));
    const extras = state.pairSlides.filter((s) => !s.a && Boolean(s.b?.path));
    if (extras.length > 0) {
      base.items = extras.map((s) => ({
        path: s.b.path!,
        ...(s.label ? { label: s.label } : {}),
        ...(s.group ? { group: s.group } : {}),
        ...(s.note ? { note: s.note } : {}),
        ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
      }));
    }
    return base;
  }
  if (state.isCustomSet) {
    base.items = state.items
      .filter((it) => Boolean(it.path))
      .map((it) => ({
        path: it.path!,
        ...(it.label ? { label: it.label } : {}),
        ...(it.group ? { group: it.group } : {}),
        ...(it.note ? { note: it.note } : {}),
        ...(typeof it.compareWithIndex === "number"
          ? { compareWith: it.compareWithIndex }
          : it.pairedRef?.path
            ? { compareWith: it.pairedRef.path, ...(it.pairedRef.label ? { compareLabel: it.pairedRef.label } : {}) }
            : {}),
        ...(it.preferredMode ? { preferredMode: it.preferredMode } : {}),
        ...(it.overlayStyle ? { overlayStyle: it.overlayStyle } : {}),
        ...(it.overlayOpacity !== undefined ? { overlayOpacity: it.overlayOpacity } : {}),
        ...(it.focusRegion ? { focusRegion: it.focusRegion } : {}),
      }));
    if (state.compareIndex >= 0) base.compareIndex = state.compareIndex;
    base.pinA = state.pinA;
    base.pairMode = state.pairMode;
    return base;
  }
  base.path = state.directory;
  return base;
}

async function rehydrateStalePayload(payload: GalleryPayload): Promise<boolean> {
  const targetScope = payload.scopeId || state.scopeId || "";

  // Step 1: If this payload belongs to a real session scope, check if the server already has
  // persisted or transcript-recovered state (including newer revisions & full history!)
  if (targetScope && targetScope !== "default") {
    try {
      const latestRes = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
        "gallery_get_latest",
        { scope: targetScope, sinceRevision: 0 },
        8000,
      );
      const lsc = latestRes?.structuredContent;
      if (lsc?.ok && !lsc.unchanged && ((lsc.pairSlides?.length || 0) > 0 || (lsc.items?.length || 0) > 0)) {
        applyGalleryPayload(lsc, false, false, true);
        return true;
      }
    } catch {
      // Fall through to rebuilding directly from saved payload specs
    }
  }

  // Step 2: Rebuild from the saved payload specs and record into server history so future returns stay instant!
  const browseArgs: Record<string, unknown> = {
    recordHistory: true,
    ...(targetScope ? { scope: targetScope } : {}),
  };
  if (payload.title) browseArgs.title = payload.title;

  if (payload.isPairDeck && Array.isArray(payload.pairSlides) && payload.pairSlides.length > 0) {
    browseArgs.pairs = payload.pairSlides
      .filter((s) => Boolean(s.a?.path && s.b?.path))
      .map((s) => ({
        a: s.a!.path!,
        b: s.b.path!,
        ...(s.label ? { label: s.label } : {}),
        ...(s.a?.label ? { labelA: s.a.label } : {}),
        ...(s.b.label ? { labelB: s.b.label } : {}),
        ...(s.group ? { group: s.group } : {}),
        ...(s.note ? { note: s.note } : {}),
        ...(s.mode && s.mode !== "single" ? { mode: s.mode } : {}),
        ...(s.overlayStyle ? { overlayStyle: s.overlayStyle } : {}),
        ...(s.overlayOpacity !== undefined ? { overlayOpacity: s.overlayOpacity } : {}),
        ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
      }));
    const extras = payload.pairSlides.filter((s) => !s.a && Boolean(s.b?.path));
    if (extras.length > 0) {
      browseArgs.items = extras.map((s) => ({
        path: s.b.path!,
        ...(s.label ? { label: s.label } : {}),
        ...(s.group ? { group: s.group } : {}),
        ...(s.note ? { note: s.note } : {}),
        ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
      }));
    }
  } else {
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const savedItems = rawItems
      .filter((it) => typeof it.path === "string" && it.path.length > 0)
      .map((it) => ({
        path: it.path!,
        ...(it.label ? { label: it.label } : {}),
        ...(it.group ? { group: it.group } : {}),
        ...(it.note ? { note: it.note } : {}),
        ...(typeof it.compareWithIndex === "number"
          ? { compareWith: it.compareWithIndex }
          : it.pairedRef?.path
            ? {
                compareWith: it.pairedRef.path,
                ...(it.pairedRef.label ? { compareLabel: it.pairedRef.label } : {}),
              }
            : {}),
        ...(it.preferredMode ? { preferredMode: it.preferredMode } : {}),
        ...(it.overlayStyle ? { overlayStyle: it.overlayStyle } : {}),
        ...(it.overlayOpacity !== undefined ? { overlayOpacity: it.overlayOpacity } : {}),
        ...(it.focusRegion ? { focusRegion: it.focusRegion } : {}),
      }));

    if (payload.isCustomSet && savedItems.length > 0) {
      browseArgs.items = savedItems;
    } else if (payload.directory) {
      browseArgs.path = payload.directory;
    } else if (savedItems.length > 0) {
      browseArgs.items = savedItems;
    } else {
      return false;
    }
  }

  if (typeof payload.activeIndex === "number" && payload.activeIndex >= 0) {
    browseArgs.activeIndex = payload.activeIndex;
  }
  if (typeof payload.compareIndex === "number" && payload.compareIndex >= 0) {
    browseArgs.compareIndex = payload.compareIndex;
  }
  if (payload.mode) browseArgs.mode = payload.mode;
  if (payload.overlayStyle) browseArgs.overlayStyle = payload.overlayStyle;
  if (typeof payload.overlayOpacity === "number") browseArgs.overlayOpacity = payload.overlayOpacity;
  if (typeof payload.diffGain === "number") browseArgs.diffGain = payload.diffGain;
  if (typeof payload.pinA === "boolean") browseArgs.pinA = payload.pinA;
  if (typeof payload.pairMode === "boolean") browseArgs.pairMode = payload.pairMode;
  if (payload.focusRegion) browseArgs.focusRegion = payload.focusRegion;

  try {
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_browse",
      browseArgs,
      10000,
    );
    const sc = res?.structuredContent;
    if (sc && ((sc.pairSlides?.length || 0) > 0 || (sc.items?.length || 0) > 0 || sc.directory)) {
      applyGalleryPayload(sc, false, false, true);
      return true;
    }
  } catch {
    // Fall back to rendering saved payload
  }
  return false;
}

async function hotSwapUi(payload: GalleryPayload): Promise<boolean> {
  if (hotSwapping || !state.connected) return false;
  hotSwapping = true;
  try {
    const res = await app.callServerTool<{
      structuredContent?: {
        ok?: boolean;
        sessionId?: string;
        uiHash?: string;
        wsUrl?: string;
        eventsUrl?: string;
        css?: string;
        bodyHtml?: string;
        js?: string;
      };
    }>("gallery_get_ui", {}, 10000);
    const sc = res?.structuredContent;
    if (!sc?.ok || !sc.bodyHtml || !sc.js || sc.uiHash === CURRENT_UI_HASH) {
      hotSwapping = false;
      return false;
    }

    const root = document.getElementById("app-root");
    const styleEl = document.getElementById("izv-style");
    if (!root || !styleEl) {
      hotSwapping = false;
      return false;
    }

    // Update meta tags so the newly booted bundle knows the current hash, session, and live endpoints
    const hashMeta = document.querySelector('meta[name="izv-ui-hash"]');
    if (hashMeta && sc.uiHash) hashMeta.setAttribute("content", sc.uiHash);
    const sessMeta = document.querySelector('meta[name="izv-session"]');
    if (sessMeta && sc.sessionId) sessMeta.setAttribute("content", sc.sessionId);
    if (sc.wsUrl) {
      let wsMeta = document.querySelector('meta[name="izv-ws-url"]');
      if (!wsMeta) {
        wsMeta = document.createElement("meta");
        wsMeta.setAttribute("name", "izv-ws-url");
        document.head.appendChild(wsMeta);
      }
      wsMeta.setAttribute("content", sc.wsUrl);
    }
    if (sc.eventsUrl) {
      let evMeta = document.querySelector('meta[name="izv-events-url"]');
      if (!evMeta) {
        evMeta = document.createElement("meta");
        evMeta.setAttribute("name", "izv-events-url");
        document.head.appendChild(evMeta);
      }
      evMeta.setAttribute("content", sc.eventsUrl);
    }

    izvWin.__izvHotPayload = payload;
    izvWin.__izvHotNotice = "UI auto-updated";

    // Tear down old global listeners, SSE stream, timers & observers cleanly
    izvWin.__izvCleanup?.();

    // Swap styles, DOM, and execute new bundle via inline <script> (allowed by CSP)
    styleEl.textContent = sc.css || "";
    root.innerHTML = sc.bodyHtml;
    const oldScript = document.getElementById("izv-script");
    if (oldScript) oldScript.remove();
    const nextScript = document.createElement("script");
    nextScript.id = "izv-script";
    nextScript.textContent = sc.js;
    document.body.appendChild(nextScript);
    return true;
  } catch {
    hotSwapping = false;
    return false;
  }
}

function applyGalleryPayload(
  payload: GalleryPayload,
  allowRehydrate = true,
  announceUpdate = false,
  forceApply = false,
) {
  const hadLoadedSet = state.items.length > 0 || state.pairSlides.length > 0;
  // Live UI Auto-Update: if dist/gallery.html was rebuilt, hot-swap the open tab automatically!
  if (
    state.connected &&
    CURRENT_UI_HASH &&
    payload.uiHash &&
    payload.uiHash !== CURRENT_UI_HASH &&
    !hotSwapping
  ) {
    void hotSwapUi(payload).then((swapped) => {
      if (!swapped) {
        applyGalleryPayload({ ...payload, uiHash: CURRENT_UI_HASH }, allowRehydrate, announceUpdate, forceApply);
      }
    });
    return;
  }

  const hasSavedItems =
    Boolean(payload.directory) ||
    (Array.isArray(payload.pairSlides) && payload.pairSlides.length > 0) ||
    (Array.isArray(payload.items) && payload.items.some((it) => Boolean(it.path)));

  // Never let a stray empty `{}` launcher overwrite a tab already pinned to a real session!
  if (
    payload.isEmptyLauncher &&
    state.scopePinned &&
    state.scopeId &&
    state.scopeId !== "default" &&
    hadLoadedSet
  ) {
    if (Array.isArray(payload.availableScopes)) state.availableScopes = payload.availableScopes;
  if (typeof payload.totalScopesCount === "number") state.totalScopesCount = payload.totalScopesCount;
    if (payload.wsUrl) state.wsUrl = payload.wsUrl;
    if (payload.eventsUrl) state.eventsUrl = payload.eventsUrl;
    ensureLiveSubscription();
    void syncLatestFromServer(true);
    return;
  }

  if (
    allowRehydrate &&
    state.connected &&
    activeServerSessionId &&
    payload.sessionId &&
    payload.sessionId !== activeServerSessionId &&
    hasSavedItems
  ) {
    void rehydrateStalePayload(payload).then((ok) => {
      if (!ok) applyGalleryPayload(payload, false, announceUpdate, forceApply);
    });
    return;
  }

  if (!allowRehydrate && payload.sessionId) {
    activeServerSessionId = payload.sessionId;
  }

  const incomingScope =
    payload.isEmptyLauncher
      ? ""
      : payload.scopeId !== undefined
        ? payload.scopeId
        : state.scopeId;
  const incomingRev = typeof payload.revision === "number" ? payload.revision : -1;
  const incomingSig = payload.signature || "";
  if (payload.wsUrl) state.wsUrl = payload.wsUrl;
  if (payload.eventsUrl) state.eventsUrl = payload.eventsUrl;
  if (Array.isArray(payload.availableScopes)) state.availableScopes = payload.availableScopes;
  if (typeof payload.totalScopesCount === "number") state.totalScopesCount = payload.totalScopesCount;

  // Deduplicate identical (sessionId, scope, revision, signature) when both host tool-result & WS deliver the same update
  if (
    !forceApply &&
    incomingScope &&
    incomingScope === state.scopeId &&
    incomingRev > 0 &&
    incomingRev === state.revision &&
    (!payload.sessionId || payload.sessionId === activeServerSessionId) &&
    (!incomingSig || incomingSig === state.lastPayloadSig) &&
    state.historyIndex === state.historyCount - 1 &&
    hadLoadedSet &&
    !state.renderBroken
  ) {
    if (typeof payload.scopePinned === "boolean" && payload.scopePinned) {
      state.scopePinned = true;
    }
    ensureLiveSubscription();
    return;
  }

  const scopeChanged = incomingScope !== state.scopeId;
  state.scopeId = incomingScope;
  if (incomingSig) state.lastPayloadSig = incomingSig;
  if (payload.isEmptyLauncher) {
    state.scopePinned = false;
  } else if (typeof payload.scopePinned === "boolean") {
    state.scopePinned = scopeChanged ? payload.scopePinned : (payload.scopePinned || state.scopePinned);
  }
  if (incomingRev >= 0) {
    state.revision = scopeChanged ? incomingRev : Math.max(state.revision, incomingRev);
  }
  if (!state.lockView) {
    state.isFit = true;
    state.needsFitOnShow = true;
  }

  closePopovers();
  closeNoteEditor();
  clearSamplerCache();

  state.title = payload.title || "Image Gallery";
  state.isCustomSet = Boolean(payload.isCustomSet);
  state.isPairDeck = Boolean(payload.isPairDeck && Array.isArray(payload.pairSlides) && payload.pairSlides.length > 0);
  state.pairSlides = state.isPairDeck ? payload.pairSlides! : [];
  state.pairSwapped = false;
  state.autoPairCursor = -1;
  state.directory = payload.directory || "";
  state.parentDir = payload.parentDir || "";
  state.subdirs = Array.isArray(payload.subdirs) ? payload.subdirs : [];
  state.items = Array.isArray(payload.items) ? payload.items : [];
  state.showPathBar = state.items.length === 0 && !state.isCustomSet;
  state.filterMode = "all";

  for (const it of state.items) {
    if (it.width && it.height) dimsMap.set(itemKey(it), { w: it.width, h: it.height });
    if (it.pairedRef?.width && it.pairedRef?.height) {
      dimsMap.set(itemKey(it.pairedRef), { w: it.pairedRef.width, h: it.pairedRef.height });
    }
  }
  for (const sl of state.pairSlides) {
    if (sl.a?.width && sl.a?.height) dimsMap.set(itemKey(sl.a), { w: sl.a.width, h: sl.a.height });
    if (sl.b.width && sl.b.height) dimsMap.set(itemKey(sl.b), { w: sl.b.width, h: sl.b.height });
  }

  if (payload.reviews && typeof payload.reviews === "object") {
    for (const [p, rev] of Object.entries(payload.reviews)) {
      if (rev && !isReviewEmpty(rev)) reviews.set(p, rev);
    }
  }

  const maxLen = state.isPairDeck ? state.pairSlides.length : state.items.length;
  state.activeIndex =
    typeof payload.activeIndex === "number" && payload.activeIndex >= 0
      ? Math.min(payload.activeIndex, Math.max(0, maxLen - 1))
      : maxLen > 0
        ? 0
        : -1;

  state.compareIndex = state.isPairDeck
    ? -1
    : typeof payload.compareIndex === "number" &&
        payload.compareIndex >= 0 &&
        payload.compareIndex < state.items.length &&
        payload.compareIndex !== state.activeIndex
      ? payload.compareIndex
      : state.items.length > 1
        ? state.activeIndex === 0
          ? 1
          : 0
        : -1;

  // Initialize cursor if mixed auto-pair set opened on a bound item
  if (!state.isPairDeck && hasAnyAutoPairItems()) {
    if (state.compareIndex >= 0 && typeof state.items[state.compareIndex]?.compareWithIndex === "number") {
      state.autoPairCursor = state.compareIndex;
    } else if (state.activeIndex >= 0) {
      state.autoPairCursor = state.activeIndex;
    }
  }

  state.abShowingB = false;
  state.mode = payload.mode || (state.isPairDeck ? "split" : "single");
  if (isCompareMode(state.mode)) {
    state.lastCompareMode = state.mode as typeof state.lastCompareMode;
  }

  state.overlayStyle =
    (state.isPairDeck && state.pairSlides[state.activeIndex]?.overlayStyle) ||
    payload.overlayStyle ||
    "alpha";
  state.overlayOpacity =
    (state.isPairDeck && state.pairSlides[state.activeIndex]?.overlayOpacity) ??
    payload.overlayOpacity ??
    0.5;
  state.diffGain = payload.diffGain ?? 3;
  state.pinA = Boolean(payload.pinA);
  state.pairMode = Boolean(payload.pairMode);

  const initialSlideRoi = state.isPairDeck
    ? state.pairSlides[state.activeIndex]?.focusRegion
    : state.items[state.autoPairCursor >= 0 ? state.autoPairCursor : state.activeIndex]?.focusRegion;
  state.pendingFocusRegion = initialSlideRoi || payload.focusRegion || null;

  state.rotation = 0;
  state.flipX = false;

  if (typeof payload.historyIndex === "number") state.historyIndex = payload.historyIndex;
  if (typeof payload.historyCount === "number") state.historyCount = payload.historyCount;
  if (Array.isArray(payload.historyList)) state.historyList = payload.historyList;

  if (state.directory) {
    elPathInput.value = state.directory;
  }
  elBtnUp.disabled = !state.parentDir;
  updateHeaderAndBreadcrumbs();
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
  } else if (state.items.length === 0 && state.availableScopes.length > 0) {
    elEmptySub.textContent =
      "Select an active session below, wait for this conversation's agent to open images, or drop files here.";
    elEmptySub.classList.remove("error");
  } else {
    elEmptySub.textContent =
      "Paste a folder or image path above, ask the agent to open images here, or drag & drop files onto this panel.";
    elEmptySub.classList.remove("error");
  }

  pruneDecodedCacheToCurrentSet();
  renderFilmstrip();
  void renderCurrentView(false);
  ensureLiveSubscription();
  if (announceUpdate && hadLoadedSet && maxLen > 0) {
    const unit = state.isPairDeck ? (maxLen === 1 ? "pair" : "pairs") : (maxLen === 1 ? "image" : "images");
    showHud(`Updated · ${state.title} (${maxLen} ${unit})`);
  }
}

async function browsePath(targetPath: string) {
  if (!state.connected) return;
  try {
    showHud("Loading folder…");
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_browse",
      { path: targetPath, ...(state.scopeId ? { scope: state.scopeId } : {}) },
      10000,
    );
    if (res?.structuredContent) {
      applyGalleryPayload(res.structuredContent, false, false, true);
    }
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not browse path");
  }
}

async function refreshCurrentSet() {
  if (!state.connected) return;
  // First check if the agent pushed a newer revision for this session
  const prevRev = state.revision;
  await syncLatestFromServer(true);
  if (state.revision > prevRev) return;

  if ((state.isCustomSet || state.isPairDeck) && state.items.some((it) => Boolean(it.path))) {
    try {
      showHud("Refreshing set…");
      const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
        "gallery_browse",
        buildBrowseArgsFromCurrentState(false),
        10000,
      );
      if (res?.structuredContent) {
        applyGalleryPayload(res.structuredContent, false, false, true);
        showHud("Refreshed from disk");
      }
    } catch (err) {
      showHud(err instanceof Error ? err.message : "Refresh failed");
    }
  } else if (state.directory) {
    await browsePath(state.directory);
  }
}

async function jumpToHistory(index: number) {
  if (!state.connected) return;
  if (index < 0 || index >= state.historyCount) return;
  try {
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_history",
      { action: "goto", index, scope: state.scopeId },
      10000,
    );
    if (res?.structuredContent) {
      applyGalleryPayload(res.structuredContent, false, false, true);
    }
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not load history set");
  }
}

async function switchScope(targetScope: string) {
  if (!state.connected || !targetScope) return;
  try {
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_history",
      { action: "switch_scope", scope: state.scopeId, targetScope },
      10000,
    );
    if (res?.structuredContent) {
      state.scopePinned = true;
      applyGalleryPayload(res.structuredContent, false, false, true);
      showHud(`Session · ${res.structuredContent.title || targetScope.slice(0, 8)}`);
    }
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not switch session");
  }
}

async function refreshHistoryAndScopes() {
  if (!state.connected) return;
  try {
    const res = await app.callServerTool<{
      structuredContent?: {
        ok?: boolean;
        historyIndex?: number;
        historyCount?: number;
        historyList?: HistoryEntry[];
        availableScopes?: ScopeSummary[];
        totalScopesCount?: number;
      };
    }>("gallery_history", { action: "list", scope: state.scopeId }, 4000);
    const sc = res?.structuredContent;
    if (!sc?.ok) return;
    if (typeof sc.historyIndex === "number") state.historyIndex = sc.historyIndex;
    if (typeof sc.historyCount === "number") state.historyCount = sc.historyCount;
    if (Array.isArray(sc.historyList)) state.historyList = sc.historyList;
    if (Array.isArray(sc.availableScopes)) state.availableScopes = sc.availableScopes;
    if (typeof sc.totalScopesCount === "number") state.totalScopesCount = sc.totalScopesCount;
    updateHeaderAndBreadcrumbs();
    if (!elHistoryMenu.classList.contains("hidden")) {
      renderHistoryMenu(true);
    }
  } catch {
    // Ignore transient errors
  }
}

function addDroppedFiles(files: FileList | File[]) {
  const imageFiles = Array.from(files).filter(
    (f) =>
      f.type.startsWith("image/") ||
      /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(f.name),
  );
  if (!imageFiles.length) return;

  const newItems: GalleryItem[] = imageFiles.map((f) => ({
    id: `drop-${dropCounter++}`,
    name: f.name || `dropped-${dropCounter}.png`,
    displayName: f.name || `dropped-${dropCounter}.png`,
    url: URL.createObjectURL(f),
    size: f.size,
    isLocalDrop: true,
  }));

  state.isPairDeck = false;
  state.pairSlides = [];
  const prevLen = state.items.length;
  state.items = [...state.items, ...newItems];
  state.isCustomSet = true;
  state.activeIndex = prevLen;
  if (state.items.length >= 2 && state.compareIndex < 0) {
    state.compareIndex = prevLen > 0 ? prevLen - 1 : 1;
  }
  state.abShowingB = false;
  updateHeaderAndBreadcrumbs();
  renderFilmstrip();
  void renderCurrentView(false);
  showHud(`Added ${newItems.length} image(s)`);
}

// Live Loupe / Eyedropper HUD Update
function updateLoupeAtPointer(clientX: number, clientY: number, pane: HTMLElement) {
  if (!state.loupeMode || !state.nwA || state.mode === "grid") return;
  const rect = pane.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;

  const isPaneB = pane === elPaneB;
  const ptA = screenToImage(px, py, getTransformA());
  const ptB = isCompareMode() && state.nwB && state.nhB ? screenToImage(px, py, getTransformB()) : null;
  const ptPrimary = isPaneB && ptB ? ptB : ptA;
  if (!ptPrimary.inside && !(ptB?.inside)) {
    elLoupeHud.textContent = "Hover over image for pixel RGB";
    return;
  }

  const { itemA: pairA, itemB: pairB } = resolveActivePair();
  const itemA = state.mode === "single" && state.abShowingB && pairB ? pairB : pairA;
  const itemB = isCompareMode() ? pairB : undefined;

  const imgForA = elImgA;
  const imgForB = state.mode === "side" ? elImgB : elImgSplit;

  const sampA = itemA && ptA.inside ? sampleImagePixel(cacheKeyFor(itemA), imgForA, ptA.ix, ptA.iy) : null;
  const sampB =
    itemB && ptB && ptB.inside ? sampleImagePixel(cacheKeyFor(itemB), imgForB, ptB.ix, ptB.iy) : null;

  elLoupeHud.textContent = "";
  const coordSpan = document.createElement("span");
  coordSpan.textContent = `(${Math.floor(ptPrimary.ix)}, ${Math.floor(ptPrimary.iy)})`;
  elLoupeHud.appendChild(coordSpan);

  if (sampA) {
    const aSpan = document.createElement("span");
    const sw = document.createElement("span");
    sw.className = "loupe-swatch";
    sw.style.backgroundColor = sampA.hex;
    aSpan.append(sw, `A ${sampA.hex} (${sampA.r},${sampA.g},${sampA.b})`);
    elLoupeHud.appendChild(aSpan);
  }

  if (sampB) {
    const bSpan = document.createElement("span");
    const sw = document.createElement("span");
    sw.className = "loupe-swatch";
    sw.style.backgroundColor = sampB.hex;
    bSpan.append(sw, `B ${sampB.hex}`);
    elLoupeHud.appendChild(bSpan);
    if (sampA) {
      const dSpan = document.createElement("span");
      dSpan.style.color = "var(--accent-b)";
      dSpan.textContent = describeColorCast(sampA, sampB);
      elLoupeHud.appendChild(dSpan);
    }
  }
}

async function copyItemFullPath(item?: GalleryItem) {
  if (!item) return;
  const full = item.path || item.name;
  try {
    await copyTextToClipboard(app, full);
    showHud(`Copied path: ${item.name}`);
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not copy path");
  }
}

async function copyRawItemImage(item?: GalleryItem, tag?: string) {
  if (!item) return;
  try {
    showHud(`Copying ${tag ? `Image ${tag}` : itemLabel(item)}…`);
    const entry = await ensureDecoded(item);
    await copySingleImageToClipboard(app, entry.img, item.path);
    showHud(`Copied ${tag ? `Image ${tag}: ` : ""}${itemLabel(item)}`);
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not copy image");
  }
}

async function copyActiveViewToClipboard() {
  if (!state.items.length) return;
  try {
    const bgMode = BG_MODES[state.bgIndex];
    const bgColor = bgMode === "light" ? "#f3f4f6" : bgMode === "dark" ? "#0d0e11" : "#1c1e24";

    if (state.mode === "grid" && state.gridCells.length > 0) {
      showHud("Copying Grid view…");
      const cols =
        state.gridLayout === "2x2"
          ? 2
          : state.gridLayout === "3x3"
            ? 3
            : state.gridLayout === "4up"
              ? Math.min(4, state.gridCells.length)
              : state.gridCells.length <= 4
                ? 2
                : 3;
      await copyCompositeViewToClipboard(app, {
        mode: "grid",
        imgA: state.gridCells[0].img,
        nwA: state.gridCells[0].nw,
        nhA: state.gridCells[0].nh,
        nwB: 0,
        nhB: 0,
        paneW: elGridView.clientWidth || 1024,
        paneH: elGridView.clientHeight || 1024,
        isFit: true,
        tx: 0,
        ty: 0,
        scale: 1,
        txB: 0,
        tyB: 0,
        scaleB: 1,
        rotation: 0,
        flipX: false,
        splitRatio: state.splitRatio,
        overlayStyle: state.overlayStyle,
        overlayOpacity: state.overlayOpacity,
        diffGain: state.diffGain,
        bgColor,
        gridCols: cols,
        gridCells: state.gridCells.map((c) => ({
          img: c.img,
          nw: c.nw,
          nh: c.nh,
          label: itemLabel(state.items[c.index]),
        })),
      });
      showHud("Copied Grid composite to clipboard");
      return;
    }

    const { itemA: pairA, itemB: pairB, reviewIdx } = resolveActivePair();
    if (!pairA) return;
    const shownA = state.mode === "single" && state.abShowingB && pairB ? pairB : pairA;
    const shownB = isCompareMode() ? pairB : undefined;

    // Fast path: unmodified Fit Single view without annotations -> copy raw image cleanly
    const annsTarget =
      reviewIdx >= 0 ? reviews.get(itemKey(state.items[reviewIdx]))?.annotations : undefined;
    if (
      state.mode === "single" &&
      state.isFit &&
      state.rotation === 0 &&
      !state.flipX &&
      (!annsTarget || annsTarget.length === 0)
    ) {
      await copyRawItemImage(shownA);
      return;
    }

    const modeName =
      state.mode === "split"
        ? "Split"
        : state.mode === "overlay"
          ? state.overlayStyle === "anaglyph"
            ? "X-Ray Anaglyph"
            : "X-Ray"
          : state.mode === "diff"
            ? "Diff"
            : state.mode === "side"
              ? "Side-by-Side"
              : "View";
    showHud(`Copying ${modeName} composite…`);

    const [entryA, entryB] = await Promise.all([
      ensureDecoded(shownA),
      shownB ? ensureDecoded(shownB) : Promise.resolve(null),
    ]);

    const annsA =
      state.mode === "side"
        ? state.isPairDeck
          ? undefined
          : reviews.get(itemKey(shownA))?.annotations
        : annsTarget;
    const annsB =
      state.mode === "side" && shownB
        ? reviews.get(itemKey(shownB))?.annotations
        : undefined;

    await copyCompositeViewToClipboard(app, {
      mode: state.mode,
      imgA: entryA.img,
      imgB: entryB?.img,
      nwA: entryA.naturalWidth,
      nhA: entryA.naturalHeight,
      nwB: entryB?.naturalWidth || 0,
      nhB: entryB?.naturalHeight || 0,
      paneW: elPaneA.clientWidth || 800,
      paneH: elPaneA.clientHeight || 800,
      isFit: state.isFit,
      tx: state.tx,
      ty: state.ty,
      scale: state.scale,
      txB: state.txB,
      tyB: state.tyB,
      scaleB: state.scaleB,
      rotation: state.rotation,
      flipX: state.flipX,
      splitRatio: state.splitRatio,
      overlayStyle: state.overlayStyle,
      overlayOpacity: state.overlayOpacity,
      diffGain: state.diffGain,
      bgColor,
      annotationsA: annsA,
      annotationsB: annsB,
    });
    showHud(`Copied ${modeName} composite to clipboard`);
  } catch (err) {
    showHud(err instanceof Error ? err.message : "Could not copy view");
  }
}

elMetaActive.addEventListener("dblclick", (e) => {
  e.stopPropagation();
  const { itemA, itemB, reviewIdx } = resolveActivePair();
  if (state.isPairDeck) {
    void copyItemFullPath(e.shiftKey ? itemA : itemB);
  } else {
    const target = (reviewIdx >= 0 ? state.items[reviewIdx] : undefined) || itemA;
    void copyItemFullPath(target);
  }
});

// Header & Path Bar Events
elBtnHistPrev.addEventListener("click", () => void jumpToHistory(state.historyIndex - 1));
elBtnHistNext.addEventListener("click", () => void jumpToHistory(state.historyIndex + 1));
elBtnTitle.addEventListener("click", (e) => {
  e.stopPropagation();
  elMoreMenu.classList.add("hidden");
  renderHistoryMenu();
  const willShow = elHistoryMenu.classList.contains("hidden");
  elHistoryMenu.classList.toggle("hidden");
  if (willShow) {
    void refreshHistoryAndScopes();
  }
});
elBtnTogglePath.addEventListener("click", () => {
  state.showPathBar = !state.showPathBar;
  updateModeChrome();
  if (state.showPathBar) {
    elPathInput.focus();
    elPathInput.select();
  }
  if (state.isFit) fitToViewport(false);
});
elBtnRefresh.addEventListener("click", () => void refreshCurrentSet());
elBtnSubfolders.addEventListener("click", () => {
  state.showSubdirs = !state.showSubdirs;
  renderSubdirs();
});
elBtnAttachCtx.addEventListener("click", () => void attachReviewToContext());
elBtnSendMsg.addEventListener("click", () => void sendReviewToChat());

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

// Primary Toolbar Events
elBtnPrev.addEventListener("click", () => stepActive(-1));
elBtnNext.addEventListener("click", () => stepActive(1));
elBtnModeSingle.addEventListener("click", () => setMode("single"));
elBtnModeAb.addEventListener("click", () => toggleAbBlink());
elBtnModeSide.addEventListener("click", () => setMode("side"));
elBtnModeSplit.addEventListener("click", () => setMode("split"));
elBtnModeOverlay.addEventListener("click", () => setMode("overlay"));
elBtnModeDiff.addEventListener("click", () => setMode("diff"));
elBtnModeGrid.addEventListener("click", () => setMode("grid"));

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

elBtnMark.addEventListener("click", () => {
  state.markMode = !state.markMode;
  if (state.markMode && state.mode === "grid") setMode("single");
  updateModeChrome();
  showHud(
    state.markMode
      ? `Mark Mode ON (${state.markTool === "pin" ? "Click to Pin" : "Drag to Box"})`
      : "Mark Mode OFF",
  );
});

elBtnLoupe.addEventListener("click", () => {
  state.loupeMode = !state.loupeMode;
  updateModeChrome();
  showHud(state.loupeMode ? "Pixel RGB Eyedropper ON" : "Eyedropper OFF");
});

elBtnCopyView.addEventListener("click", () => void copyActiveViewToClipboard());

elBtnMore.addEventListener("click", (e) => {
  e.stopPropagation();
  elHistoryMenu.classList.add("hidden");
  elMoreMenu.classList.toggle("hidden");
});

// More Menu Items
elMenuCopyView.addEventListener("click", () => {
  closePopovers();
  void copyActiveViewToClipboard();
});
elMenuCopyA.addEventListener("click", () => {
  closePopovers();
  const { itemA } = resolveActivePair();
  void copyRawItemImage(itemA, "A");
});
elMenuCopyB.addEventListener("click", () => {
  closePopovers();
  const { itemB } = resolveActivePair();
  if (!itemB) showHud("No Image B in current view");
  else void copyRawItemImage(itemB, "B");
});
elMenuCopyPath.addEventListener("click", () => {
  closePopovers();
  const { itemA, itemB, reviewIdx } = resolveActivePair();
  const target = state.isPairDeck ? itemB : (reviewIdx >= 0 ? state.items[reviewIdx] : itemA);
  void copyItemFullPath(target);
});
elMenuPinA.addEventListener("click", () => {
  closePopovers();
  togglePinA();
});
elMenuPair.addEventListener("click", () => {
  closePopovers();
  togglePairMode();
});
elMenuSwap.addEventListener("click", () => {
  closePopovers();
  swapAB();
});
elMenuLock.addEventListener("click", () => {
  closePopovers();
  state.lockView = !state.lockView;
  updateModeChrome();
  showHud(state.lockView ? "Zoom Locked" : "Zoom Unlocked");
});
elMenuRotate.addEventListener("click", () => {
  state.rotation = (state.rotation + 90) % 360;
  if (state.isFit) fitToViewport(false);
  else applyTransformsNow();
  showHud(`Rotate ${state.rotation}°`);
});
elMenuFlip.addEventListener("click", () => {
  state.flipX = !state.flipX;
  applyTransformsNow();
  updateModeChrome();
  showHud(state.flipX ? "Flipped" : "Unflipped");
});
elMenuPixel.addEventListener("click", () => {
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
elMenuBg.addEventListener("click", () => {
  state.bgIndex = (state.bgIndex + 1) % BG_MODES.length;
  const mode = BG_MODES[state.bgIndex];
  document.body.dataset.bg = mode;
  updateModeChrome();
  showHud(`Background: ${BG_LABELS[mode]}`);
});
elMenuFilmstrip.addEventListener("click", () => {
  closePopovers();
  state.showFilmstrip = !state.showFilmstrip;
  updateModeChrome();
  if (state.isFit) fitToViewport(false);
});
elMenuShortcuts.addEventListener("click", () => {
  closePopovers();
  elShortcutsModal.classList.remove("hidden");
});
elBtnCloseShortcuts.addEventListener("click", () => elShortcutsModal.classList.add("hidden"));
elShortcutsModal.addEventListener("click", (e) => {
  if (e.target === elShortcutsModal) elShortcutsModal.classList.add("hidden");
});

window.addEventListener(
  "click",
  (e) => {
    const target = e.target as Node;
    if (!elMoreMenu.contains(target) && !elBtnMore.contains(target)) {
      elMoreMenu.classList.add("hidden");
    }
    if (!elHistoryMenu.contains(target) && !elBtnTitle.contains(target)) {
      elHistoryMenu.classList.add("hidden");
    }
  },
  { signal: uiAbort.signal },
);

// Quick Review Bar & Note Popover
elBtnRevApprove.addEventListener("click", () => setReviewStatus("approved"));
elBtnRevRevise.addEventListener("click", () => setReviewStatus("revise"));
elBtnRevReject.addEventListener("click", () => setReviewStatus("rejected"));
elBtnRevNote.addEventListener("click", () => {
  const idx = getReviewTargetIndex();
  if (idx >= 0) openNoteEditor({ kind: "image", itemIdx: idx });
});
elBtnNoteSave.addEventListener("click", saveNoteEditor);
elBtnNoteCancel.addEventListener("click", closeNoteEditor);
elBtnNoteDelete.addEventListener("click", deleteNoteEditorTarget);
elNoteInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    saveNoteEditor();
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeNoteEditor();
  }
});

// Filmstrip Filter Chips + Mouse-Wheel Horizontal Scrolling
elReviewFilters.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".filter-chip");
  if (!btn) return;
  const f = btn.dataset.filter as typeof state.filterMode;
  if (!f) return;
  state.filterMode = f;
  elReviewFilters.querySelectorAll(".filter-chip").forEach((c) => {
    c.classList.toggle("active", c === btn);
  });
  updateThumbHighlights();
});

elThumbList.addEventListener(
  "wheel",
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      elThumbList.scrollLeft += e.deltaY;
    }
  },
  { passive: false },
);

// Pan, Zoom, Mark (Pin/Box), and Eyedropper on Pane A & Pane B
function getMarkTargetForPane(
  pane: HTMLElement,
): { itemIdx: number; t: TransformParams; layer: HTMLDivElement } {
  const { reviewIdx } = resolveActivePair();
  if (state.isPairDeck) {
    if (pane === elPaneB && state.mode === "side") {
      return { itemIdx: reviewIdx, t: getTransformB(), layer: elAnnotLayerB };
    }
    const t = isCompareMode() && state.nwB && state.nhB ? getTransformB() : getTransformA();
    return { itemIdx: reviewIdx, t, layer: elAnnotLayerA };
  }
  if (pane === elPaneB && state.mode === "side" && state.compareIndex >= 0) {
    return { itemIdx: state.compareIndex, t: getTransformB(), layer: elAnnotLayerB };
  }
  const idxA =
    state.mode === "single" && state.abShowingB && state.compareIndex >= 0
      ? state.compareIndex
      : (state.pinA || state.autoPairCursor >= 0) && isCompareMode() && reviewIdx >= 0
        ? reviewIdx
        : state.activeIndex;
  const t = idxA === state.compareIndex && state.nwB && state.nhB ? getTransformB() : getTransformA();
  return { itemIdx: idxA, t, layer: elAnnotLayerA };
}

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
    if ((e.target as HTMLElement)?.closest("#split-divider, .pane-badge, .annot-pin, .annot-box")) {
      return;
    }
    e.preventDefault();
    elWorkspace.focus({ preventScroll: true });

    if (state.markMode && e.button === 0) {
      const rect = pane.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const target = getMarkTargetForPane(pane);
      const pt = screenToImage(px, py, target.t);
      if (!pt.inside || target.itemIdx < 0) {
        showHud("Click inside the image to place mark");
        return;
      }

      if (state.markTool === "pin") {
        const item = state.items[target.itemIdx];
        const k = itemKey(item);
        const rev = reviews.get(k) || {};
        const ann: Annotation = {
          id: `ann-${annotCounter++}`,
          kind: "pin",
          x: pt.nx,
          y: pt.ny,
        };
        rev.annotations = [...(rev.annotations || []), ann];
        reviews.set(k, rev);
        syncReviewItem(item);
        renderAllAnnotations();
        updateReviewUi();
        openNoteEditor({ kind: "annotation", itemIdx: target.itemIdx, annId: ann.id });
        return;
      }

      const draftEl = document.createElement("div");
      draftEl.className = "annot-draft-box";
      target.layer.appendChild(draftEl);
      state.drawingBox = {
        pane,
        itemIdx: target.itemIdx,
        startNx: pt.nx,
        startNy: pt.ny,
        curNx: pt.nx,
        curNy: pt.ny,
        draftEl,
      };
      pane.setPointerCapture(e.pointerId);
      return;
    }

    if (!canPanPane(pane)) return;

    state.draggingPane = pane;
    state.dragStartX = e.clientX;
    state.dragStartY = e.clientY;
    state.dragOriginTx = state.tx;
    state.dragOriginTy = state.ty;
    pane.classList.add("dragging");
    pane.setPointerCapture(e.pointerId);
  });

  pane.addEventListener("pointermove", (e) => {
    if (state.drawingBox && state.drawingBox.pane === pane) {
      const rect = pane.getBoundingClientRect();
      const target = getMarkTargetForPane(pane);
      const pt = screenToImage(e.clientX - rect.left, e.clientY - rect.top, target.t);
      state.drawingBox.curNx = Math.max(0, Math.min(1, pt.nx));
      state.drawingBox.curNy = Math.max(0, Math.min(1, pt.ny));
      const p1 = imageToScreen(state.drawingBox.startNx, state.drawingBox.startNy, target.t);
      const p2 = imageToScreen(state.drawingBox.curNx, state.drawingBox.curNy, target.t);
      const d = state.drawingBox.draftEl;
      d.style.left = `${Math.min(p1.px, p2.px)}px`;
      d.style.top = `${Math.min(p1.py, p2.py)}px`;
      d.style.width = `${Math.abs(p2.px - p1.px)}px`;
      d.style.height = `${Math.abs(p2.py - p1.py)}px`;
      return;
    }

    if (state.draggingPane === pane) {
      state.tx = state.dragOriginTx + (e.clientX - state.dragStartX);
      state.ty = state.dragOriginTy + (e.clientY - state.dragStartY);
      state.isFit = false;
      scheduleTransforms();
      return;
    }

    if (state.loupeMode) {
      updateLoupeAtPointer(e.clientX, e.clientY, pane);
    }
  });

  const endPaneDrag = (e: PointerEvent) => {
    if (state.drawingBox && state.drawingBox.pane === pane) {
      const box = state.drawingBox;
      state.drawingBox = null;
      box.draftEl.remove();
      if (pane.hasPointerCapture(e.pointerId)) {
        pane.releasePointerCapture(e.pointerId);
      }
      const x = Math.min(box.startNx, box.curNx);
      const y = Math.min(box.startNy, box.curNy);
      const w = Math.abs(box.curNx - box.startNx);
      const h = Math.abs(box.curNy - box.startNy);
      if (w >= 0.008 && h >= 0.008) {
        const item = state.items[box.itemIdx];
        if (item) {
          const k = itemKey(item);
          const rev = reviews.get(k) || {};
          const ann: Annotation = {
            id: `ann-${annotCounter++}`,
            kind: "box",
            x,
            y,
            w,
            h,
          };
          rev.annotations = [...(rev.annotations || []), ann];
          reviews.set(k, rev);
          syncReviewItem(item);
          renderAllAnnotations();
          updateReviewUi();
          openNoteEditor({ kind: "annotation", itemIdx: box.itemIdx, annId: ann.id });
        }
      }
      return;
    }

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
    if (state.markMode || !state.nwA) return;
    if ((e.target as HTMLElement)?.closest("#split-divider, .pane-badge, .annot-pin, .annot-box")) {
      return;
    }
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

// Split Slider Dragging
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

// Drag & Drop + Paste
let dragDepth = 0;
window.addEventListener(
  "dragenter",
  (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      dragDepth++;
      elDropOverlay.classList.remove("hidden");
    }
  },
  { signal: uiAbort.signal },
);
window.addEventListener(
  "dragover",
  (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
    }
  },
  { signal: uiAbort.signal },
);
window.addEventListener(
  "dragleave",
  () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      elDropOverlay.classList.add("hidden");
    }
  },
  { signal: uiAbort.signal },
);
window.addEventListener(
  "drop",
  (e) => {
    e.preventDefault();
    dragDepth = 0;
    elDropOverlay.classList.add("hidden");
    if (e.dataTransfer?.files?.length) {
      addDroppedFiles(e.dataTransfer.files);
    }
  },
  { signal: uiAbort.signal },
);

window.addEventListener(
  "paste",
  (e) => {
    const activeTag = document.activeElement?.tagName;
  if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      addDroppedFiles(files);
    }
  },
  { signal: uiAbort.signal },
);

// Keyboard Shortcuts
window.addEventListener(
  "keydown",
  (e) => {
  const activeTag = document.activeElement?.tagName;
  if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;

  if ((e.ctrlKey || e.metaKey) && (e.key === "l" || e.key === "L")) {
    e.preventDefault();
    state.showPathBar = !state.showPathBar;
    updateModeChrome();
    if (state.showPathBar) {
      elPathInput.focus();
      elPathInput.select();
    }
    return;
  }

  if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
    e.preventDefault();
    if (e.shiftKey) {
      const { itemA, itemB, reviewIdx } = resolveActivePair();
      const target = state.isPairDeck ? itemB : (reviewIdx >= 0 ? state.items[reviewIdx] : itemA);
      void copyItemFullPath(target);
    } else {
      void copyActiveViewToClipboard();
    }
    return;
  }

  if (e.metaKey || e.altKey || e.ctrlKey) return;

  const key = e.key;
  if (key === "?") {
    e.preventDefault();
    elShortcutsModal.classList.toggle("hidden");
    return;
  }
  if (key === "Escape") {
    if (!elShortcutsModal.classList.contains("hidden")) {
      e.preventDefault();
      elShortcutsModal.classList.add("hidden");
      return;
    }
    if (state.markMode) {
      e.preventDefault();
      state.markMode = false;
      updateModeChrome();
      showHud("Mark Mode OFF");
      return;
    }
    if (state.mode !== "single") {
      e.preventDefault();
      setMode("single");
      return;
    }
  }

  if (key === "Backspace" && state.parentDir && !state.isCustomSet) {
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
  } else if (key === "o" || key === "O") {
    e.preventDefault();
    setMode(state.mode === "overlay" ? "single" : "overlay");
  } else if (key === "d" || key === "D") {
    e.preventDefault();
    setMode(state.mode === "diff" ? "single" : "diff");
  } else if (key === "g" || key === "G") {
    e.preventDefault();
    setMode(state.mode === "grid" ? "single" : "grid");
  } else if (key === "k" || key === "K") {
    e.preventDefault();
    togglePinA();
  } else if (key === "e" || key === "E") {
    e.preventDefault();
    togglePairMode();
  } else if (key === "x" || key === "X") {
    e.preventDefault();
    swapAB();
  } else if (key === "m" || key === "M") {
    e.preventDefault();
    elBtnMark.click();
  } else if (key === "i" || key === "I") {
    e.preventDefault();
    elBtnLoupe.click();
  } else if (key === "v" || key === "V") {
    e.preventDefault();
    setReviewStatus("approved");
  } else if (key === "n" || key === "N") {
    e.preventDefault();
    setReviewStatus("revise");
  } else if (key === "Delete") {
    e.preventDefault();
    setReviewStatus("rejected");
  } else if (key === "l" || key === "L") {
    e.preventDefault();
    elMenuLock.click();
  } else if (key === "t" || key === "T") {
    e.preventDefault();
    elMenuFilmstrip.click();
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
    elMenuFlip.click();
  } else if (key === "b" || key === "B") {
    e.preventDefault();
    elMenuBg.click();
  } else if (key === "p" || key === "P") {
    e.preventDefault();
    elMenuPixel.click();
  } else if (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown"
  ) {
    e.preventDefault();
    if (!e.shiftKey && (key === "ArrowLeft" || key === "ArrowRight")) {
      stepActive(key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!canPanPane(elPaneA)) return;
    const step = e.shiftKey ? 90 : 40;
    if (key === "ArrowLeft") state.tx += step;
    if (key === "ArrowRight") state.tx -= step;
    if (key === "ArrowUp") state.ty += step;
    if (key === "ArrowDown") state.ty -= step;
    state.isFit = false;
    applyTransformsNow();
  }
}, { signal: uiAbort.signal });

// Keep layout crisp on side-panel resize AND self-heal hidden->visible transitions
let lastPaneW = 0;
let lastPaneH = 0;

function healVisibleImagesAndFit() {
  if (document.hidden) return;
  const hasContent = state.isPairDeck ? state.pairSlides.length > 0 : state.items.length > 0;
  if (!hasContent) return;

  if (state.mode === "grid") {
    const anyBroken =
      state.renderBroken ||
      state.gridCells.length === 0 ||
      state.gridCells.some((c) => !c.img.getAttribute("src") || (c.img.complete && c.img.naturalWidth === 0));
    if (anyBroken) {
      void renderGridView();
      return;
    }
    if (state.needsFitOnShow || state.isFit) fitToViewport(false);
    else applyTransformsNow();
    return;
  }

  const { itemA, itemB } = resolveActivePair();
  const brokenA =
    Boolean(itemA) && (!elImgA.getAttribute("src") || (elImgA.complete && elImgA.naturalWidth === 0));
  const brokenB =
    Boolean(itemB && isCompareMode()) &&
    (state.mode === "side"
      ? !elImgB.getAttribute("src") || (elImgB.complete && elImgB.naturalWidth === 0)
      : !elImgSplit.getAttribute("src") || (elImgSplit.complete && elImgSplit.naturalWidth === 0));

  if (state.renderBroken || brokenA || brokenB || !state.nwA) {
    void renderCurrentView(false);
    return;
  }

  if (state.pendingFocusRegion) {
    const fr = state.pendingFocusRegion;
    if (zoomToFocusRegion(fr)) state.pendingFocusRegion = null;
  } else if (state.needsFitOnShow || state.isFit) {
    fitToViewport(false);
  } else {
    applyTransformsNow();
  }
}

const ro = new ResizeObserver(() => {
  const w = state.mode === "grid" ? elGridView.clientWidth : elPaneA.clientWidth;
  const h = state.mode === "grid" ? elGridView.clientHeight : elPaneA.clientHeight;
  const becameVisible = (lastPaneW === 0 || lastPaneH === 0) && w > 0 && h > 0;
  lastPaneW = w;
  lastPaneH = h;
  if (w === 0 || h === 0) return;

  if (becameVisible) {
    ensureLiveSubscription();
    void syncLatestFromServer(true);
    healVisibleImagesAndFit();
    return;
  }
  if (state.mode === "grid") {
    if (state.needsFitOnShow || state.isFit) fitToViewport(false);
    else applyTransformsNow();
  } else if (state.nwA) {
    if (state.pendingFocusRegion) {
      const fr = state.pendingFocusRegion;
      if (zoomToFocusRegion(fr)) state.pendingFocusRegion = null;
    } else if (state.needsFitOnShow || state.isFit) {
      fitToViewport(false);
    } else {
      applyTransformsNow();
    }
  }
});
ro.observe(elPaneA);
ro.observe(elPaneB);
ro.observe(elGridView);

// Live Session-Scoped Auto-Refresh Engine:
// 1. Primary: WebSocket (`ws://127.0.0.1:<port>/ws`) — bypasses Chromium's 6-connection HTTP/1.1 cap (supports 20–200+ parallel sessions at 0ms).
// 2. Secondary: SSE (`EventSource`) with 3s stall guard (never hangs in HTTP/1.1 queue).
// 3. Tertiary: Visibility/Focus sync + 1.5s lightweight MCP poll only when live socket is not open.
// Plus automatic background RAM trimming when tab/conversation is hidden.
let wsClient: WebSocket | null = null;
let wsConnectedScope = "";
let wsReconnectTimer = 0;
let wsBackoffMs = 1000;
let sseSource: EventSource | null = null;
let sseConnectedScope = "";
let sseStallTimer = 0;
let livePushOpen = false;
let fallbackPollTimer = 0;
let bgTrimTimer = 0;
let syncInFlight = false;
let syncQueued = false;
let lastSyncAt = 0;

function closeLivePush() {
  window.clearTimeout(wsReconnectTimer);
  wsReconnectTimer = 0;
  window.clearTimeout(sseStallTimer);
  sseStallTimer = 0;
  if (wsClient) {
    try {
      wsClient.onopen = null;
      wsClient.onmessage = null;
      wsClient.onerror = null;
      wsClient.onclose = null;
      wsClient.close();
    } catch {}
    wsClient = null;
  }
  wsConnectedScope = "";
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  sseConnectedScope = "";
  livePushOpen = false;
}

function clearFallbackPoll() {
  window.clearTimeout(fallbackPollTimer);
  fallbackPollTimer = 0;
}

function scheduleFallbackPoll() {
  clearFallbackPoll();
  if (!state.connected || hotSwapping || document.hidden) return;
  const delay = livePushOpen ? 20000 : 1500;
  fallbackPollTimer = window.setTimeout(() => {
    void syncLatestFromServer(false).finally(() => {
      scheduleFallbackPoll();
    });
  }, delay);
}

function handlePushPayload(rawData: string) {
  if (hotSwapping) return;
  try {
    const data = JSON.parse(rawData || "{}") as {
      sessionId?: string;
      scopeId?: string;
      revision?: number;
      uiHash?: string;
    };
    if (data.scopeId && data.scopeId !== state.scopeId) return;
    const serverRev = typeof data.revision === "number" ? data.revision : -1;
    const uiChanged = Boolean(data.uiHash && CURRENT_UI_HASH && data.uiHash !== CURRENT_UI_HASH);
    const restarted = Boolean(data.sessionId && activeServerSessionId && data.sessionId !== activeServerSessionId);
    if (serverRev > state.revision || uiChanged || restarted) {
      void syncLatestFromServer(true);
    }
  } catch {
    void syncLatestFromServer(true);
  }
}

function connectSseFallback(scope: string) {
  const baseUrl = state.eventsUrl || INITIAL_EVENTS_URL;
  if (!baseUrl || typeof EventSource !== "function" || document.hidden || hotSwapping) {
    scheduleFallbackPoll();
    return;
  }
  if (sseSource && sseConnectedScope === scope && sseSource.readyState !== EventSource.CLOSED) {
    scheduleFallbackPoll();
    return;
  }
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  window.clearTimeout(sseStallTimer);

  try {
    const sep = baseUrl.includes("?") ? "&" : "?";
    const es = new EventSource(`${baseUrl}${sep}scope=${encodeURIComponent(scope)}`);
    sseSource = es;
    sseConnectedScope = scope;

    // Close stalled SSE after 3s so it never piles up in Chromium's 6-socket HTTP/1.1 queue
    sseStallTimer = window.setTimeout(() => {
      if (sseSource === es && es.readyState !== EventSource.OPEN) {
        es.close();
        sseSource = null;
        sseConnectedScope = "";
        livePushOpen = false;
        scheduleFallbackPoll();
      }
    }, 3000);

    es.onopen = () => {
      if (sseSource !== es) return;
      window.clearTimeout(sseStallTimer);
      livePushOpen = true;
      scheduleFallbackPoll();
    };
    es.addEventListener("hello", (ev) => {
      if (sseSource === es) handlePushPayload((ev as MessageEvent).data);
    });
    es.addEventListener("update", (ev) => {
      if (sseSource === es) handlePushPayload((ev as MessageEvent).data);
    });
    es.onerror = () => {
      if (sseSource !== es) return;
      window.clearTimeout(sseStallTimer);
      es.close();
      sseSource = null;
      sseConnectedScope = "";
      livePushOpen = false;
      scheduleFallbackPoll();
    };
  } catch {
    livePushOpen = false;
    scheduleFallbackPoll();
  }
}

function ensureLiveSubscription() {
  if (!state.connected || hotSwapping) return;
  if (document.hidden) {
    closeLivePush();
    clearFallbackPoll();
    return;
  }

  const scope = state.scopeId;
  if (!scope) {
    // Unpinned empty launcher: do NOT subscribe to another session's scope; gently poll availableSessions list
    closeLivePush();
    scheduleFallbackPoll();
    return;
  }
  const wsBase = state.wsUrl || INITIAL_WS_URL;

  if (wsBase && typeof WebSocket === "function") {
    if (
      wsClient &&
      wsConnectedScope === scope &&
      (wsClient.readyState === WebSocket.OPEN || wsClient.readyState === WebSocket.CONNECTING)
    ) {
      scheduleFallbackPoll();
      return;
    }
    closeLivePush();
    try {
      const sep = wsBase.includes("?") ? "&" : "?";
      const ws = new WebSocket(`${wsBase}${sep}scope=${encodeURIComponent(scope)}`);
      wsClient = ws;
      wsConnectedScope = scope;
      livePushOpen = false;

      ws.onopen = () => {
        if (wsClient !== ws) return;
        livePushOpen = true;
        wsBackoffMs = 1000;
        scheduleFallbackPoll();
      };
      ws.onmessage = (ev) => {
        if (wsClient !== ws) return;
        if (typeof ev.data === "string") handlePushPayload(ev.data);
      };
      ws.onerror = () => {
        // onclose handles reconnect / fallback cleanly
      };
      ws.onclose = () => {
        if (wsClient !== ws) return;
        wsClient = null;
        wsConnectedScope = "";
        const wasOpen = livePushOpen;
        livePushOpen = false;
        scheduleFallbackPoll();
        if (document.hidden || hotSwapping) return;
        if (!wasOpen) {
          // Handshake rejected (e.g. server restarted with new token) or WS blocked -> sync immediately & try SSE
          void syncLatestFromServer(true);
          connectSseFallback(scope);
        } else {
          const wait = wsBackoffMs;
          wsBackoffMs = Math.min(8000, wsBackoffMs * 2);
          wsReconnectTimer = window.setTimeout(() => {
            if (!document.hidden && !hotSwapping) ensureLiveSubscription();
          }, wait);
        }
      };
      scheduleFallbackPoll();
      return;
    } catch {
      livePushOpen = false;
    }
  }

  connectSseFallback(scope);
}

async function syncLatestFromServer(force = false) {
  if (!state.connected || hotSwapping) return;
  const now = Date.now();
  if (!force && now - lastSyncAt < 350) return;
  if (syncInFlight) {
    if (force) syncQueued = true;
    return;
  }
  syncInFlight = true;
  lastSyncAt = now;
  const targetScope = state.scopeId || "";
  try {
    const res = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
      "gallery_get_latest",
      {
        ...(targetScope ? { scope: targetScope } : {}),
        sinceRevision: state.revision,
      },
      6000,
    );
    const sc = res?.structuredContent;
    if (!sc || !sc.ok) return;
    if (targetScope !== (state.scopeId || "")) return;

    const serverRestarted = Boolean(
      sc.sessionId && activeServerSessionId && sc.sessionId !== activeServerSessionId,
    );
    if (sc.sessionId) activeServerSessionId = sc.sessionId;
    if (sc.wsUrl) state.wsUrl = sc.wsUrl;
    if (sc.eventsUrl) state.eventsUrl = sc.eventsUrl;
    if (Array.isArray(sc.availableScopes)) {
      state.availableScopes = sc.availableScopes;
      if (state.items.length === 0) renderQuickPlaces();
    }
    if (typeof sc.totalScopesCount === "number") state.totalScopesCount = sc.totalScopesCount;

    // Server restarted while this iframe stayed open -> reconnect WS & refresh image URLs with fresh SERVER_TOKEN!
    if (serverRestarted && targetScope) {
      closeLivePush();
      const freshRes = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
        "gallery_get_latest",
        { scope: targetScope, sinceRevision: 0 },
        8000,
      );
      const fsc = freshRes?.structuredContent;
      if (fsc?.ok && !fsc.unchanged && ((fsc.pairSlides?.length || 0) > 0 || (fsc.items?.length || 0) > 0)) {
        applyGalleryPayload(fsc, false, false, true);
        return;
      }
      if (state.items.length > 0 || state.pairSlides.length > 0) {
        const reRes = await app.callServerTool<{ structuredContent?: GalleryPayload }>(
          "gallery_browse",
          buildBrowseArgsFromCurrentState(true),
          10000,
        );
        if (reRes?.structuredContent?.ok) {
          applyGalleryPayload(reRes.structuredContent, false, false, true);
          return;
        }
      }
      ensureLiveSubscription();
      return;
    }

    if (sc.unchanged) {
      if (sc.uiHash && CURRENT_UI_HASH && sc.uiHash !== CURRENT_UI_HASH && !hotSwapping) {
        void hotSwapUi({
          ...sc,
          title: state.title,
          isCustomSet: state.isCustomSet,
          isPairDeck: state.isPairDeck,
          directory: state.directory,
          parentDir: state.parentDir,
          subdirs: state.subdirs,
          items: state.items,
          pairSlides: state.pairSlides,
          activeIndex: state.activeIndex,
          compareIndex: state.compareIndex,
          mode: state.mode,
          overlayStyle: state.overlayStyle,
          overlayOpacity: state.overlayOpacity,
          diffGain: state.diffGain,
          pinA: state.pinA,
          pairMode: state.pairMode,
          historyIndex: state.historyIndex,
          historyCount: state.historyCount,
          historyList: state.historyList,
        });
      }
      return;
    }

    applyGalleryPayload(sc, false, true);
  } catch {
    // Keep current UI state on transient reconnect errors
  } finally {
    syncInFlight = false;
    if (syncQueued) {
      syncQueued = false;
      void syncLatestFromServer(true);
    }
  }
}

document.addEventListener(
  "visibilitychange",
  () => {
    if (document.hidden) {
      closeLivePush();
      clearFallbackPoll();
      // Release neighbor bitmaps & sampler canvases after 5s in background to keep parallel sessions RAM-light
      window.clearTimeout(bgTrimTimer);
  window.clearTimeout(scopeSearchTimer);
      bgTrimTimer = window.setTimeout(() => {
        if (document.hidden) trimMemoryForBackground();
      }, 5000);
    } else {
      window.clearTimeout(bgTrimTimer);
  window.clearTimeout(scopeSearchTimer);
      bgTrimTimer = 0;
      ensureLiveSubscription();
      void syncLatestFromServer(true);
      healVisibleImagesAndFit();
      prefetchNeighbors();
    }
  },
  { signal: uiAbort.signal },
);

window.addEventListener(
  "focus",
  () => {
    if (!document.hidden) {
      window.clearTimeout(bgTrimTimer);
  window.clearTimeout(scopeSearchTimer);
      bgTrimTimer = 0;
      ensureLiveSubscription();
      void syncLatestFromServer(true);
      healVisibleImagesAndFit();
    }
  },
  { signal: uiAbort.signal },
);

window.addEventListener(
  "pageshow",
  () => {
    if (!document.hidden) {
      ensureLiveSubscription();
      void syncLatestFromServer(true);
      healVisibleImagesAndFit();
    }
  },
  { signal: uiAbort.signal },
);

izvWin.__izvCleanup = () => {
  closeLivePush();
  clearFallbackPoll();
  window.clearTimeout(bgTrimTimer);
  window.clearTimeout(scopeSearchTimer);
  clearSamplerCache();
  uiAbort.abort();
  ro.disconnect();
  window.cancelAnimationFrame(state.rafId);
  window.clearTimeout(state.hudTimer);
  window.clearTimeout(inputFallbackTimer);
};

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
    if (
      toLoad.path ||
      (Array.isArray(toLoad.paths) && toLoad.paths.length > 0) ||
      (Array.isArray(toLoad.items) && toLoad.items.length > 0) ||
      (Array.isArray(toLoad.pairs) && toLoad.pairs.length > 0)
    ) {
      void app
        .callServerTool<{ structuredContent?: GalleryPayload }>(
          "gallery_browse",
          {
            ...toLoad,
            ...(toLoad.conversationId || toLoad.scope || state.scopeId
              ? { scope: toLoad.conversationId || toLoad.scope || state.scopeId }
              : {}),
            recordHistory: false,
          } as Record<string, unknown>,
          10000,
        )
        .then((res) => {
          if (!receivedToolResult && res?.structuredContent) {
            applyGalleryPayload(res.structuredContent, false);
          }
        })
        .catch(() => {});
    }
  }, 1200);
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
  if (hotSwapping) {
    izvWin.__izvHotPayload = payload;
    return;
  }
  if (!state.connected) {
    state.pendingPayload = payload;
  } else {
    applyGalleryPayload(payload, true, true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  try {
    if (!izvWin.__izvConnected) {
      await app.connect();
      izvWin.__izvConnected = true;
    }
    state.connected = true;
    state.canUpdateContext = app.hasCapability("updateModelContext");
    state.canSendMessage = app.hasCapability("message");

    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    if (izvWin.__izvHotPayload) {
      const hp = izvWin.__izvHotPayload;
      izvWin.__izvHotPayload = undefined;
      applyGalleryPayload(hp, true);
      if (izvWin.__izvHotNotice) {
        const msg = izvWin.__izvHotNotice;
        izvWin.__izvHotNotice = undefined;
        showHud(msg);
      }
    } else if (state.pendingPayload) {
      const p = state.pendingPayload;
      state.pendingPayload = null;
      applyGalleryPayload(p, true);
    } else if (pendingInputArgs && !receivedToolResult) {
      scheduleInputFallback(pendingInputArgs);
    } else {
      updateReviewUi();
      ensureLiveSubscription();
    }
  } catch (err) {
    elEmptySub.textContent = err instanceof Error ? err.message : "Failed to connect to host.";
    elEmptySub.classList.add("error");
  }
}

void init();
