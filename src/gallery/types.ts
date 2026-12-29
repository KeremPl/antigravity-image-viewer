export type ViewMode = "single" | "side" | "split" | "overlay" | "diff" | "grid";
export type BgMode = "checker" | "dark" | "light";
export type OverlayStyle = "alpha" | "anaglyph" | "screen";
export type GridLayout = "auto" | "2x2" | "4up" | "3x3";
export type ReviewStatus = "approved" | "revise" | "rejected";
export type MarkTool = "pin" | "box";

export type FocusRegion = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type GalleryItem = {
  id: string;
  name: string;
  displayName?: string;
  label?: string;
  group?: string;
  note?: string;
  path?: string;
  url: string;
  size?: number;
  width?: number;
  height?: number;
  isLocalDrop?: boolean;
  /** Auto-pairing metadata resolved by server */
  compareWithIndex?: number;
  pairedRef?: GalleryItem;
  preferredMode?: Exclude<ViewMode, "grid">;
  overlayStyle?: OverlayStyle;
  overlayOpacity?: number;
  focusRegion?: FocusRegion;
};

export type PairSlide = {
  index: number;
  label: string;
  group?: string;
  note?: string;
  mode?: "single" | "split" | "side" | "overlay" | "diff";
  overlayStyle?: OverlayStyle;
  overlayOpacity?: number;
  focusRegion?: FocusRegion;
  /** Present on paired slides; omitted on standalone slides inside a hybrid deck */
  a?: GalleryItem;
  b: GalleryItem;
};

export type SubdirEntry = {
  name: string;
  path: string;
};

export type QuickPlace = {
  label: string;
  path: string;
  recent?: boolean;
};

export type HistoryEntry = {
  index: number;
  id: string;
  title: string;
  count: number;
  mode: ViewMode;
};

export type ScopeSummary = {
  scopeId: string;
  shortId: string;
  title: string;
  count: number;
  mode: ViewMode;
  updatedAt: number;
  historyCount: number;
  isCurrent?: boolean;
};

export type Annotation = {
  id: string;
  kind: MarkTool;
  /** Normalized 0..1 coordinates in the image's natural coordinate space */
  x: number;
  y: number;
  w?: number;
  h?: number;
  note?: string;
};

export type ReviewEntry = {
  status?: ReviewStatus;
  note?: string;
  annotations?: Annotation[];
};

export type GalleryPayload = {
  ok?: boolean;
  error?: string;
  unchanged?: boolean;
  sessionId?: string;
  uiHash?: string;
  scopeId?: string;
  scopePinned?: boolean;
  isEmptyLauncher?: boolean;
  signature?: string;
  revision?: number;
  wsUrl?: string;
  eventsUrl?: string;
  availableScopes?: ScopeSummary[];
  totalScopesCount?: number;
  title?: string;
  isCustomSet?: boolean;
  isPairDeck?: boolean;
  directory?: string;
  parentDir?: string;
  subdirs?: SubdirEntry[];
  items?: GalleryItem[];
  pairSlides?: PairSlide[];
  skipped?: string[];
  activeIndex?: number;
  compareIndex?: number;
  mode?: ViewMode;
  overlayStyle?: OverlayStyle;
  overlayOpacity?: number;
  diffGain?: number;
  pinA?: boolean;
  pairMode?: boolean;
  focusRegion?: FocusRegion;
  reviews?: Record<string, ReviewEntry>;
  quickPlaces?: QuickPlace[];
  historyIndex?: number;
  historyCount?: number;
  historyList?: HistoryEntry[];
};

export type ToolInputArgs = {
  conversationId?: string;
  scope?: string;
  title?: string;
  path?: string;
  paths?: string[];
  labels?: string[];
  items?: Array<{
    path: string;
    label?: string;
    group?: string;
    note?: string;
    compareWith?: number | string;
    compareLabel?: string;
    preferredMode?: Exclude<ViewMode, "grid">;
    overlayStyle?: OverlayStyle;
    overlayOpacity?: number;
    focusRegion?: FocusRegion;
  }>;
  pairs?: Array<{
    a: string;
    b: string;
    label?: string;
    labelA?: string;
    labelB?: string;
    group?: string;
    note?: string;
    mode?: "split" | "side" | "overlay" | "diff";
    overlayStyle?: OverlayStyle;
    overlayOpacity?: number;
    focusRegion?: FocusRegion;
  }>;
  activeIndex?: number;
  compareIndex?: number;
  mode?: ViewMode;
  overlayStyle?: OverlayStyle;
  overlayOpacity?: number;
  diffGain?: number;
  pinA?: boolean;
  pairMode?: boolean;
  append?: boolean;
  focusRegion?: FocusRegion;
};
