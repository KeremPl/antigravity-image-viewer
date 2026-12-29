import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VIEWER_RESOURCE_URI = "ui://image-zoom-viewer/viewer.html";
const GALLERY_RESOURCE_URI = "ui://image-zoom-viewer/gallery.html";
const VIEWER_HTML_PATH =
  process.env.IMAGE_VIEWER_HTML || resolve(__dirname, "viewer.html");
const GALLERY_HTML_PATH =
  process.env.IMAGE_GALLERY_HTML || resolve(__dirname, "gallery.html");

const IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
];
const IMAGE_EXT_SET = new Set(IMAGE_EXTENSIONS);

const MIME_BY_EXT = {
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

const GALLERY_MODES = ["single", "side", "split", "overlay", "diff", "grid"];
const COMPARE_MODES = ["split", "side", "overlay", "diff"];
const ITEM_MODES = ["single", "side", "split", "overlay", "diff"];
const OVERLAY_STYLES = ["alpha", "anaglyph", "screen"];
const MAX_GALLERY_ITEMS = 600;
const MAX_FALLBACK_BYTES = 12 * 1024 * 1024;
const MAX_HISTORY_ENTRIES = 16;

const naturalSort = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

// Token-authenticated loopback HTTP servers:
// 1. `localOrigin`: zero-copy binary image streaming (`/img`)
// 2. `eventsOrigin` / `eventsWsOrigin`: dedicated WebSocket (`/ws`) + SSE (`/events`) push
//    server on a separate port. WebSocket avoids Chromium's 6-connection/origin HTTP/1.1 cap
//    so 20+ parallel sessions all get 0ms instant push with zero image-pool contention.
const SERVER_TOKEN = randomBytes(24).toString("hex");
const SESSION_ID = randomBytes(8).toString("hex");
const DEFAULT_SCOPE_ID = "default";
const MAX_MEMORY_SCOPES = 64;
const MAX_INDEX_SCOPES = 5000;
const MAX_AVAILABLE_SCOPES_IN_PAYLOAD = 20;
const MAX_IMAGE_IDS = 20000;
const MAX_REVIEWS = 8000;
const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SCOPE_FILE_RE = /^[a-zA-Z0-9._-]{1,80}$/;
const idToPath = new Map();
const pathToId = new Map();
const reviewsByPath = new Map();
const scopes = new Map(); // Bounded RAM LRU cache (MAX_MEMORY_SCOPES)
const scopeIndex = new Map(); // Lightweight metadata for up to MAX_INDEX_SCOPES (5000) sessions
const recoveredTranscriptScopes = new Set();
const sseClientsByScope = new Map(); // scopeId -> Set<{ res, heartbeat }>
const wsClientsByScope = new Map(); // scopeId -> Set<{ socket, heartbeat }>
let nextImageId = 1;
let nextHistoryId = 1;
let localOrigin = "";
let eventsOrigin = "";
let eventsWsOrigin = "";
let imgHttpServer = null;
let eventsHttpServer = null;

function resolveDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val && !val.includes("${PLUGIN_DATA}")) return resolve(val);
    }
  }
  if (process.env.IZV_DATA_DIR && process.env.IZV_DATA_DIR.trim()) {
    return resolve(process.env.IZV_DATA_DIR.trim());
  }
  return join(homedir(), ".gemini", "antigravity", "plugin_data", "image-zoom-viewer");
}

const DATA_DIR = resolveDataDir();
const SCOPES_DIR = join(DATA_DIR, "scopes");
const SCOPES_INDEX_PATH = join(DATA_DIR, "scopes-index.json");
const REVIEWS_FILE_PATH = join(DATA_DIR, "reviews.json");
const LEGACY_STATE_FILE_PATH = join(DATA_DIR, "gallery-state.json");
const BRAIN_DIR = join(homedir(), ".gemini", "antigravity", "brain");

const dirtyScopeShards = new Map(); // scopeId -> serialized shard snapshot
let indexDirty = false;
let reviewsDirty = false;
let persistTimer = null;
let persistInFlight = false;
let persistQueued = false;

function scopeShardPath(scopeId) {
  const safe = SAFE_SCOPE_FILE_RE.test(scopeId)
    ? scopeId
    : `h_${createHash("sha256").update(scopeId).digest("hex").slice(0, 32)}`;
  return join(SCOPES_DIR, `${safe}.json`);
}

function serializeScopeShard(b) {
  return {
    version: 2,
    id: b.id,
    historyStack: b.historyStack.slice(-MAX_HISTORY_ENTRIES),
    historyCursor: Math.min(b.historyCursor, b.historyStack.length - 1),
    recentDirs: b.recentDirs.slice(0, 8),
    revision: b.revision,
    updatedAt: b.updatedAt,
    latestTitle: b.latestTitle,
    latestCount: b.latestCount,
    latestMode: b.latestMode,
    latestSignature: b.latestSignature || "",
  };
}

function hydrateBucketFromData(scopeId, s) {
  const b = createScopeBucket(scopeId);
  b.historyStack = Array.isArray(s.historyStack) ? s.historyStack.slice(-MAX_HISTORY_ENTRIES) : [];
  b.historyCursor =
    typeof s.historyCursor === "number"
      ? Math.max(-1, Math.min(s.historyCursor, b.historyStack.length - 1))
      : b.historyStack.length - 1;
  b.recentDirs = Array.isArray(s.recentDirs) ? s.recentDirs.slice(0, 8) : [];
  b.revision = typeof s.revision === "number" && s.revision >= 0 ? s.revision : b.historyStack.length;
  b.updatedAt = typeof s.updatedAt === "number" ? s.updatedAt : Date.now();
  b.latestTitle = typeof s.latestTitle === "string" ? s.latestTitle : "Image Gallery";
  b.latestCount = typeof s.latestCount === "number" ? s.latestCount : 0;
  b.latestMode = typeof s.latestMode === "string" ? s.latestMode : "single";
  b.latestSignature = typeof s.latestSignature === "string" ? s.latestSignature : "";
  return b;
}

function updateScopeIndexFromBucket(b) {
  if (!b || !b.id) return;
  if (b.historyStack.length === 0 && b.recentDirs.length === 0) return;
  const snap =
    b.historyCursor >= 0 && b.historyCursor < b.historyStack.length
      ? b.historyStack[b.historyCursor]
      : b.historyStack[b.historyStack.length - 1];
  scopeIndex.set(b.id, {
    scopeId: b.id,
    shortId: shortScopeLabel(b.id),
    title: snap?.title || b.latestTitle || "Image Gallery",
    count: snap?.count ?? b.latestCount ?? 0,
    mode: snap?.mode || b.latestMode || "single",
    updatedAt: b.updatedAt,
    historyCount: b.historyStack.length,
  });
  indexDirty = true;

  // Enforce disk archive cap (5000 sessions)
  if (scopeIndex.size > MAX_INDEX_SCOPES) {
    let oldestId = "";
    let oldestTs = Infinity;
    for (const [id, entry] of scopeIndex.entries()) {
      if (id === b.id || id === DEFAULT_SCOPE_ID) continue;
      if (entry.updatedAt < oldestTs) {
        oldestTs = entry.updatedAt;
        oldestId = id;
      }
    }
    if (oldestId) {
      scopeIndex.delete(oldestId);
      dirtyScopeShards.delete(oldestId);
      void unlink(scopeShardPath(oldestId)).catch(() => {});
    }
  }
}

async function atomicWriteJson(filePath, obj) {
  const data = JSON.stringify(obj);
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data, "utf-8");
  await rename(tmp, filePath).catch(async () => {
    await writeFile(filePath, data, "utf-8");
    await unlink(tmp).catch(() => {});
  });
}

async function flushPersistedStateNow() {
  if (process.env.IZV_DISABLE_PERSIST === "1") return;
  if (persistInFlight) {
    persistQueued = true;
    return;
  }
  persistInFlight = true;
  persistQueued = false;
  try {
    const shardsToWrite = [...dirtyScopeShards.entries()];
    dirtyScopeShards.clear();
    const shouldWriteIndex = indexDirty;
    indexDirty = false;
    const shouldWriteReviews = reviewsDirty;
    reviewsDirty = false;

    if (shardsToWrite.length === 0 && !shouldWriteIndex && !shouldWriteReviews) return;
    await mkdir(SCOPES_DIR, { recursive: true });

    for (const [scopeId, shardObj] of shardsToWrite) {
      await atomicWriteJson(scopeShardPath(scopeId), shardObj).catch(() => {});
    }

    if (shouldWriteIndex) {
      const entries = [...scopeIndex.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      if (entries.length > MAX_INDEX_SCOPES) entries.length = MAX_INDEX_SCOPES;
      await atomicWriteJson(SCOPES_INDEX_PATH, {
        version: 2,
        savedAt: Date.now(),
        nextHistoryId,
        entries,
      });
    }

    if (shouldWriteReviews) {
      const outReviews = {};
      for (const [k, v] of reviewsByPath.entries()) {
        outReviews[k] = v;
      }
      await atomicWriteJson(REVIEWS_FILE_PATH, {
        version: 2,
        savedAt: Date.now(),
        reviews: outReviews,
      });
    }
  } catch {
    // Non-fatal: continue running in-memory if disk is read-only
  } finally {
    persistInFlight = false;
    if (persistQueued || dirtyScopeShards.size > 0 || indexDirty || reviewsDirty) {
      persistQueued = false;
      void flushPersistedStateNow();
    }
  }
}

function triggerDebouncedPersist() {
  if (process.env.IZV_DISABLE_PERSIST === "1") return;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushPersistedStateNow();
  }, 200);
  persistTimer.unref?.();
}

function schedulePersistScope(bucket) {
  if (!bucket || !bucket.id) return;
  updateScopeIndexFromBucket(bucket);
  if (process.env.IZV_DISABLE_PERSIST === "1") return;
  dirtyScopeShards.set(bucket.id, serializeScopeShard(bucket));
  triggerDebouncedPersist();
}

function schedulePersistReviews() {
  if (process.env.IZV_DISABLE_PERSIST === "1") return;
  reviewsDirty = true;
  triggerDebouncedPersist();
}

async function loadPersistedState() {
  if (process.env.IZV_DISABLE_PERSIST === "1") return;

  // 1. Load compact v2 index (5000 sessions = ~600 KB, <5ms, ZERO full-history RAM bloat!)
  try {
    const rawIdx = await readFile(SCOPES_INDEX_PATH, "utf-8");
    const parsed = JSON.parse(rawIdx);
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.nextHistoryId === "number" && parsed.nextHistoryId > nextHistoryId) {
        nextHistoryId = parsed.nextHistoryId;
      }
      if (Array.isArray(parsed.entries)) {
        for (const e of parsed.entries) {
          if (!e || typeof e.scopeId !== "string" || !e.scopeId) continue;
          scopeIndex.set(e.scopeId, {
            scopeId: e.scopeId,
            shortId: typeof e.shortId === "string" ? e.shortId : shortScopeLabel(e.scopeId),
            title: typeof e.title === "string" ? e.title : "Image Gallery",
            count: typeof e.count === "number" ? e.count : 0,
            mode: typeof e.mode === "string" ? e.mode : "single",
            updatedAt: typeof e.updatedAt === "number" ? e.updatedAt : Date.now(),
            historyCount: typeof e.historyCount === "number" ? e.historyCount : 0,
          });
        }
      }
    }
  } catch {
    // No v2 index yet
  }

  // 2. Load reviews
  try {
    const rawRev = await readFile(REVIEWS_FILE_PATH, "utf-8");
    const parsed = JSON.parse(rawRev);
    if (parsed?.reviews && typeof parsed.reviews === "object") {
      for (const [k, v] of Object.entries(parsed.reviews)) {
        if (v && typeof v === "object") reviewsByPath.set(k, v);
      }
    }
  } catch {
    // No reviews file yet
  }

  // 3. One-time seamless migration from legacy single-file `gallery-state.json`
  try {
    const rawLegacy = await readFile(LEGACY_STATE_FILE_PATH, "utf-8");
    const parsed = JSON.parse(rawLegacy);
    let migrated = false;
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.nextHistoryId === "number" && parsed.nextHistoryId > nextHistoryId) {
        nextHistoryId = parsed.nextHistoryId;
      }
      if (Array.isArray(parsed.scopes)) {
        for (const s of parsed.scopes) {
          if (!s || typeof s.id !== "string" || !s.id) continue;
          if (scopeIndex.has(s.id)) continue;
          const b = hydrateBucketFromData(s.id, s);
          updateScopeIndexFromBucket(b);
          dirtyScopeShards.set(b.id, serializeScopeShard(b));
          migrated = true;
        }
      }
      if (parsed.reviews && typeof parsed.reviews === "object") {
        for (const [k, v] of Object.entries(parsed.reviews)) {
          if (v && typeof v === "object" && !reviewsByPath.has(k)) {
            reviewsByPath.set(k, v);
            reviewsDirty = true;
            migrated = true;
          }
        }
      }
    }
    if (migrated) {
      await flushPersistedStateNow();
    }
  } catch {
    // No legacy state file
  }
}

function evictRamScopesIfNeeded(protectedKey) {
  while (scopes.size > MAX_MEMORY_SCOPES) {
    let oldestKey = "";
    let oldestTs = Infinity;
    for (const [k, b] of scopes.entries()) {
      if (k === protectedKey || k === DEFAULT_SCOPE_ID) continue;
      const hasClients =
        (sseClientsByScope.get(k)?.size || 0) > 0 ||
        (wsClientsByScope.get(k)?.size || 0) > 0;
      if (hasClients) continue;
      if (b.updatedAt < oldestTs) {
        oldestTs = b.updatedAt;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    scopes.delete(oldestKey);
  }
}

async function ensureScopeLoaded(scopeId, { allowTranscriptRecovery = true } = {}) {
  const key = normalizeScopeId(scopeId) || DEFAULT_SCOPE_ID;
  let bucket = scopes.get(key);
  if (bucket) {
    // Refresh RAM LRU position
    scopes.delete(key);
    scopes.set(key, bucket);
    if (bucket.historyStack.length === 0 && allowTranscriptRecovery) {
      await recoverScopeFromTranscript(bucket);
    }
    return bucket;
  }

  // Try loading per-session shard from disk (~1ms)
  if (process.env.IZV_DISABLE_PERSIST !== "1") {
    try {
      const raw = await readFile(scopeShardPath(key), "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        bucket = hydrateBucketFromData(key, parsed);
        scopes.set(key, bucket);
        evictRamScopesIfNeeded(key);
        if (bucket.historyStack.length === 0 && allowTranscriptRecovery) {
          await recoverScopeFromTranscript(bucket);
        }
        return bucket;
      }
    } catch {
      // No shard on disk yet
    }
  }

  bucket = createScopeBucket(key);
  scopes.set(key, bucket);
  evictRamScopesIfNeeded(key);
  if (allowTranscriptRecovery) {
    await recoverScopeFromTranscript(bucket);
  }
  return bucket;
}

async function recoverScopeFromTranscript(bucket) {
  if (!bucket || bucket.historyStack.length > 0) return false;
  if (!UUID_RE.test(bucket.id) || recoveredTranscriptScopes.has(bucket.id)) return false;
  recoveredTranscriptScopes.add(bucket.id);

  const candidates = [
    join(BRAIN_DIR, bucket.id, ".system_generated", "logs", "transcript_full.jsonl"),
    join(BRAIN_DIR, bucket.id, ".system_generated", "logs", "transcript.jsonl"),
  ];
  let raw = "";
  for (const p of candidates) {
    try {
      raw = await readFile(p, "utf-8");
      if (raw) break;
    } catch {
      // Try next candidate
    }
  }
  if (!raw || !raw.includes("open_image_gallery")) return false;

  const lines = raw.split("\n");
  const recoveredCalls = [];
  for (const line of lines) {
    if (!line.includes("open_image_gallery")) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(obj.tool_calls)) continue;
    for (const tc of obj.tool_calls) {
      if (tc?.args?.ToolName !== "open_image_gallery") continue;
      let a;
      try {
        a = typeof tc.args.Arguments === "string" ? JSON.parse(tc.args.Arguments) : tc.args.Arguments;
      } catch {
        continue;
      }
      if (!a || typeof a !== "object") continue;
      if (
        (Array.isArray(a.pairs) && a.pairs.length > 0) ||
        (Array.isArray(a.items) && a.items.length > 0) ||
        (Array.isArray(a.paths) && a.paths.length > 0) ||
        typeof a.path === "string"
      ) {
        recoveredCalls.push(a);
      }
    }
  }
  if (recoveredCalls.length === 0) return false;

  const slice = recoveredCalls.slice(-MAX_HISTORY_ENTRIES);
  let loadedAny = false;
  for (const callArgs of slice) {
    try {
      const p = await buildGalleryPayload(callArgs, {
        recordHistory: true,
        scopeId: bucket.id,
        explicitScope: true,
        notifySubscribers: false,
      });
      if (p.ok && ((p.pairSlides && p.pairSlides.length > 0) || (p.items && p.items.length > 0))) {
        loadedAny = true;
      }
    } catch {
      // Skip unrecoverable historical entry
    }
  }
  return loadedAny;
}

function normalizeScopeId(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";
  return s.slice(0, 128);
}

function resolveScopeId(args, extra) {
  const fromArgs = normalizeScopeId(args?.conversationId) || normalizeScopeId(args?.scope);
  if (fromArgs) return { scopeId: fromArgs, explicit: true };
  const meta = extra?._meta || extra?.requestInfo?.headers || null;
  const fromMeta =
    normalizeScopeId(meta?.conversationId) ||
    normalizeScopeId(meta?.["com.google.antigravity/conversationId"]) ||
    normalizeScopeId(meta?.sessionId);
  if (fromMeta) return { scopeId: fromMeta, explicit: true };
  return { scopeId: "", explicit: false };
}

function createScopeBucket(scopeId) {
  return {
    id: scopeId,
    historyStack: [],
    historyCursor: -1,
    recentDirs: [],
    revision: 0,
    updatedAt: Date.now(),
    latestTitle: "Image Gallery",
    latestCount: 0,
    latestMode: "single",
    latestSignature: "",
    latestPayload: null,
  };
}

function getOrCreateScope(scopeId) {
  const key = normalizeScopeId(scopeId) || DEFAULT_SCOPE_ID;
  let bucket = scopes.get(key);
  if (!bucket) {
    bucket = createScopeBucket(key);
    scopes.set(key, bucket);
    evictRamScopesIfNeeded(key);
  }
  return bucket;
}

function shortScopeLabel(scopeId) {
  if (!scopeId || scopeId === DEFAULT_SCOPE_ID) return "default";
  return scopeId.length > 8 ? scopeId.slice(0, 8) : scopeId;
}

function queryArchivedScopes(
  currentScopeId,
  { query = "", offset = 0, limit = MAX_AVAILABLE_SCOPES_IN_PAYLOAD } = {},
) {
  const merged = new Map();
  for (const [id, entry] of scopeIndex.entries()) {
    if (entry.historyCount === 0 && id !== currentScopeId) continue;
    merged.set(id, { ...entry, isCurrent: id === currentScopeId });
  }
  for (const b of scopes.values()) {
    if (b.historyStack.length === 0 && b.id !== currentScopeId) continue;
    const snap = b.historyCursor >= 0 ? b.historyStack[b.historyCursor] : b.historyStack[b.historyStack.length - 1];
    merged.set(b.id, {
      scopeId: b.id,
      shortId: shortScopeLabel(b.id),
      title: snap?.title || b.latestTitle || "Image Gallery",
      count: snap?.count ?? b.latestCount ?? 0,
      mode: snap?.mode || b.latestMode || "single",
      updatedAt: b.updatedAt,
      historyCount: b.historyStack.length,
      isCurrent: b.id === currentScopeId,
    });
  }

  let list = [...merged.values()];
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (q) {
    list = list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.scopeId.toLowerCase().includes(q) ||
        s.shortId.toLowerCase().includes(q) ||
        s.mode.toLowerCase().includes(q),
    );
  }
  list.sort((a, b) => b.updatedAt - a.updatedAt);

  const total = list.length;
  const start = Math.max(0, offset);
  const maxItems = Math.max(1, Math.min(100, limit));
  const slice = list.slice(start, start + maxItems);
  if (!q && start === 0 && currentScopeId && !slice.some((s) => s.scopeId === currentScopeId)) {
    const cur = list.find((s) => s.scopeId === currentScopeId);
    if (cur && slice.length > 0) slice[slice.length - 1] = cur;
  }
  return {
    scopes: slice,
    total,
    hasMore: start + slice.length < total,
  };
}

function listAvailableScopes(currentScopeId) {
  return queryArchivedScopes(currentScopeId, { limit: MAX_AVAILABLE_SCOPES_IN_PAYLOAD }).scopes;
}

function getTotalScopesCount(currentScopeId) {
  return queryArchivedScopes(currentScopeId, { limit: 1 }).total;
}

function getEventsUrl() {
  return eventsOrigin ? `${eventsOrigin}/events?t=${SERVER_TOKEN}` : "";
}

function getWsUrl() {
  return eventsWsOrigin ? `${eventsWsOrigin}/ws?t=${SERVER_TOKEN}` : "";
}

// Minimal RFC 6455 unmasked server->client frame encoder (zero dependencies)
function encodeWsFrame(opcode, payload = Buffer.alloc(0)) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len > 0 ? Buffer.concat([header, payload]) : header;
}

function sendWsJson(socket, obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf-8");
  socket.write(encodeWsFrame(0x1, payload));
}

function broadcastScopeUpdate(bucket, uiHash) {
  const msg = {
    type: "update",
    sessionId: SESSION_ID,
    scopeId: bucket.id,
    revision: bucket.revision,
    uiHash: uiHash || "",
    title: bucket.latestTitle,
    count: bucket.latestCount,
    updatedAt: bucket.updatedAt,
  };

  const wsClients = wsClientsByScope.get(bucket.id);
  if (wsClients && wsClients.size > 0) {
    const frame = encodeWsFrame(0x1, Buffer.from(JSON.stringify(msg), "utf-8"));
    for (const client of [...wsClients]) {
      try {
        client.socket.write(frame);
      } catch {
        clearInterval(client.heartbeat);
        wsClients.delete(client);
        client.socket.destroy();
      }
    }
    if (wsClients.size === 0) wsClientsByScope.delete(bucket.id);
  }

  const sseClients = sseClientsByScope.get(bucket.id);
  if (sseClients && sseClients.size > 0) {
    const chunk = `event: update\ndata: ${JSON.stringify(msg)}\n\n`;
    for (const client of [...sseClients]) {
      try {
        client.res.write(chunk);
      } catch {
        clearInterval(client.heartbeat);
        sseClients.delete(client);
      }
    }
    if (sseClients.size === 0) sseClientsByScope.delete(bucket.id);
  }
}

function registerAllowedImagePath(absPath) {
  const existing = pathToId.get(absPath);
  if (existing) {
    // Refresh LRU order
    pathToId.delete(absPath);
    pathToId.set(absPath, existing);
    idToPath.delete(existing);
    idToPath.set(existing, absPath);
    return existing;
  }
  const id = `g${nextImageId++}`;
  pathToId.set(absPath, id);
  idToPath.set(id, absPath);
  while (idToPath.size > MAX_IMAGE_IDS) {
    const oldestId = idToPath.keys().next().value;
    if (!oldestId) break;
    const oldestPath = idToPath.get(oldestId);
    idToPath.delete(oldestId);
    if (oldestPath) pathToId.delete(oldestPath);
  }
  return id;
}

function buildImageUrl(id, version) {
  if (!localOrigin) return "";
  const base = `${localOrigin}/img?t=${SERVER_TOKEN}&id=${id}`;
  return version !== undefined ? `${base}&v=${version}` : base;
}

function rememberDir(bucket, dirPath) {
  const normalized = resolve(dirPath);
  const idx = bucket.recentDirs.indexOf(normalized);
  if (idx >= 0) bucket.recentDirs.splice(idx, 1);
  bucket.recentDirs.unshift(normalized);
  if (bucket.recentDirs.length > 8) bucket.recentDirs.length = 8;
}

function pathKey(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

// Fast zero-dependency image header reader (PNG, JPEG, GIF, BMP, WebP)
async function readImageDimensions(absPath) {
  let fh;
  try {
    fh = await open(absPath, "r");
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (bytesRead < 16) return null;

    if (
      bytesRead >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (bytesRead >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
      return {
        width: Math.abs(buf.readInt32LE(18)),
        height: Math.abs(buf.readInt32LE(22)),
      };
    }
    if (
      bytesRead >= 30 &&
      buf.toString("ascii", 0, 4) === "RIFF" &&
      buf.toString("ascii", 8, 12) === "WEBP"
    ) {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X" && bytesRead >= 30) {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === "VP8L" && bytesRead >= 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === "VP8 " && bytesRead >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < bytesRead) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        let marker = buf[offset + 1];
        while (marker === 0xff && offset + 2 < bytesRead) {
          offset++;
          marker = buf[offset + 1];
        }
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 9 < bytesRead) {
          return {
            height: buf.readUInt16BE(offset + 5),
            width: buf.readUInt16BE(offset + 7),
          };
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          offset += 2;
        } else {
          if (offset + 4 >= bytesRead) break;
          const segLen = buf.readUInt16BE(offset + 2);
          if (segLen < 2) break;
          offset += 2 + segLen;
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function applyDisambiguatedNames(items) {
  const byBase = new Map();
  for (const it of items) {
    if (!it || !it.name) continue;
    const key = it.name.toLowerCase();
    const list = byBase.get(key) || [];
    list.push(it);
    byBase.set(key, list);
  }

  const genericDirs = new Set([
    "gorseller",
    "karsilastirma",
    "kontrol",
    "images",
    "img",
    "renders",
    "output",
    "out",
  ]);

  for (const group of byBase.values()) {
    if (group.length <= 1) {
      const only = group[0];
      only.displayName = only.label || only.name;
      continue;
    }

    const partsList = group.map((it) => {
      if (!it.path) return [];
      return dirname(it.path)
        .split(/[\\/]+/)
        .filter(Boolean)
        .reverse();
    });

    for (let i = 0; i < group.length; i++) {
      const it = group[i];
      if (it.label) {
        it.displayName = it.label;
        continue;
      }
      const segs = partsList[i];
      let chosen = "";
      for (let d = 0; d < Math.min(segs.length, 4); d++) {
        const candidate = segs[d];
        const isGeneric = genericDirs.has(candidate.toLowerCase());
        const sameAtDepth = partsList.filter(
          (other) => other[d]?.toLowerCase() === candidate.toLowerCase(),
        ).length;
        if (sameAtDepth < group.length && (!isGeneric || d === Math.min(segs.length, 4) - 1)) {
          chosen = candidate;
          break;
        }
      }
      if (!chosen && segs.length > 0) {
        chosen = segs.slice(0, 2).reverse().join("/");
      }
      it.displayName = chosen ? `${chosen} / ${it.name}` : it.name;
    }
  }
}

function getHistoryMeta(bucket) {
  const { scopes: avail, total } = queryArchivedScopes(bucket.id, {
    limit: MAX_AVAILABLE_SCOPES_IN_PAYLOAD,
  });
  return {
    scopeId: bucket.id,
    revision: bucket.revision,
    wsUrl: getWsUrl(),
    eventsUrl: getEventsUrl(),
    availableScopes: avail,
    totalScopesCount: total,
    historyIndex: bucket.historyCursor,
    historyCount: bucket.historyStack.length,
    historyList: bucket.historyStack.map((h, idx) => ({
      index: idx,
      id: h.id,
      title: h.title,
      count: h.count,
      mode: h.mode,
    })),
  };
}

function pushHistorySnapshot(bucket, snapshot) {
  if (bucket.historyCursor >= 0 && bucket.historyCursor < bucket.historyStack.length - 1) {
    bucket.historyStack.splice(bucket.historyCursor + 1);
  }
  const prev = bucket.historyStack[bucket.historyStack.length - 1];
  if (prev && prev.signature === snapshot.signature) {
    bucket.historyStack[bucket.historyStack.length - 1] = { ...prev, ...snapshot, id: prev.id };
    bucket.historyCursor = bucket.historyStack.length - 1;
  } else {
    bucket.historyStack.push(snapshot);
    if (bucket.historyStack.length > MAX_HISTORY_ENTRIES) {
      bucket.historyStack.shift();
    }
    bucket.historyCursor = bucket.historyStack.length - 1;
  }
  bucket.latestTitle = snapshot.title || bucket.latestTitle;
  bucket.latestCount = snapshot.count ?? bucket.latestCount;
  bucket.latestMode = snapshot.mode || bucket.latestMode;
  bucket.updatedAt = Date.now();
}

function serializeReviewsForPaths(paths) {
  const out = {};
  for (const p of paths) {
    if (!p) continue;
    const rev = reviewsByPath.get(pathKey(p));
    if (rev) out[p] = rev;
  }
  return out;
}

function listenWithPreferredPorts(srv, preferredPorts) {
  const ports = process.env.IZV_EPHEMERAL_PORTS === "1" ? [0] : [...preferredPorts, 0];
  return new Promise((resolvePort) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= ports.length) {
        resolvePort(0);
        return;
      }
      const port = ports[idx++];
      const onError = (err) => {
        srv.off("listening", onListening);
        if (err && (err.code === "EADDRINUSE" || err.code === "EACCES") && idx < ports.length) {
          tryNext();
        } else {
          resolvePort(0);
        }
      };
      const onListening = () => {
        srv.off("error", onError);
        const addr = srv.address();
        resolvePort(addr && typeof addr === "object" ? addr.port : 0);
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      srv.listen(port, "127.0.0.1");
    };
    tryNext();
  });
}

function startLocalImageServer() {
  return new Promise((resolveStart) => {
    const httpServer = createServer(async (req, res) => {
      try {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405);
          res.end();
          return;
        }
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (url.pathname !== "/img") {
          res.writeHead(404);
          res.end();
          return;
        }
        const token = url.searchParams.get("t");
        const id = url.searchParams.get("id");
        if (token !== SERVER_TOKEN || !id) {
          res.writeHead(403);
          res.end();
          return;
        }
        const absPath = idToPath.get(id);
        if (!absPath) {
          res.writeHead(404);
          res.end();
          return;
        }

        const info = await stat(absPath);
        if (!info.isFile()) {
          res.writeHead(404);
          res.end();
          return;
        }

        const ext = extname(absPath).toLowerCase();
        const mime = MIME_BY_EXT[ext] || "application/octet-stream";
        const etag = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
        const hasVersion = url.searchParams.has("v");

        const headers = {
          "Content-Type": mime,
          "Content-Length": String(info.size),
          ETag: etag,
          "Cache-Control": hasVersion
            ? "private, max-age=31536000, immutable"
            : "private, no-cache",
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Access-Control-Allow-Origin": "*",
        };

        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }

        res.writeHead(200, headers);
        if (req.method === "HEAD") {
          res.end();
          return;
        }

        const stream = createReadStream(absPath);
        stream.on("error", () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        stream.pipe(res);
      } catch {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      }
    });

    imgHttpServer = httpServer;
    void listenWithPreferredPorts(httpServer, [47821, 47822, 47823, 47824]).then((port) => {
      localOrigin = port ? `http://127.0.0.1:${port}` : "";
      resolveStart(localOrigin);
    });
  });
}

function startLocalEventsServer() {
  return new Promise((resolveStart) => {
    const sseServer = createServer(async (req, res) => {
      try {
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
          });
          res.end();
          return;
        }
        if (req.method !== "GET") {
          res.writeHead(405);
          res.end();
          return;
        }
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (url.pathname !== "/events") {
          res.writeHead(404);
          res.end();
          return;
        }
        const token = url.searchParams.get("t");
        if (token !== SERVER_TOKEN) {
          res.writeHead(403);
          res.end();
          return;
        }
        const scopeId = normalizeScopeId(url.searchParams.get("scope")) || DEFAULT_SCOPE_ID;
        const bucket = await ensureScopeLoaded(scopeId, { allowTranscriptRecovery: false });
        if (req.destroyed || res.destroyed) return;

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Access-Control-Allow-Origin": "*",
        });
        res.flushHeaders?.();

        // Immediately send current revision so the client catches any update missed during connect
        const hello = JSON.stringify({
          type: "hello",
          sessionId: SESSION_ID,
          scopeId: bucket.id,
          revision: bucket.revision,
          updatedAt: bucket.updatedAt,
        });
        res.write(`event: hello\ndata: ${hello}\n\n`);

        let clients = sseClientsByScope.get(bucket.id);
        if (!clients) {
          clients = new Set();
          sseClientsByScope.set(bucket.id, clients);
        }
        const heartbeat = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(heartbeat);
            clients.delete(entry);
          }
        }, 25000);
        heartbeat.unref?.();

        const entry = { res, heartbeat };
        clients.add(entry);

        const cleanup = () => {
          clearInterval(heartbeat);
          clients.delete(entry);
          if (clients.size === 0) sseClientsByScope.delete(bucket.id);
        };
        req.on("close", cleanup);
        res.on("error", cleanup);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });

    sseServer.on("upgrade", async (req, socket) => {
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const upgradeHdr = String(req.headers.upgrade || "").toLowerCase();
        const wsKey = req.headers["sec-websocket-key"];
        const token = url.searchParams.get("t");
        if (
          url.pathname !== "/ws" ||
          upgradeHdr !== "websocket" ||
          typeof wsKey !== "string" ||
          !wsKey ||
          token !== SERVER_TOKEN
        ) {
          socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        const accept = createHash("sha1")
          .update(wsKey + WS_MAGIC_GUID)
          .digest("base64");
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        socket.setNoDelay?.(true);

        const scopeId = normalizeScopeId(url.searchParams.get("scope")) || DEFAULT_SCOPE_ID;
        const bucket = await ensureScopeLoaded(scopeId, { allowTranscriptRecovery: false });
        if (socket.destroyed) return;

        let clients = wsClientsByScope.get(bucket.id);
        if (!clients) {
          clients = new Set();
          wsClientsByScope.set(bucket.id, clients);
        }

        const heartbeat = setInterval(() => {
          try {
            socket.write(encodeWsFrame(0x9)); // Ping
          } catch {
            cleanup();
          }
        }, 25000);
        heartbeat.unref?.();

        const entry = { socket, heartbeat };
        clients.add(entry);

        const cleanup = () => {
          clearInterval(heartbeat);
          clients.delete(entry);
          if (clients.size === 0) wsClientsByScope.delete(bucket.id);
        };

        // Handle minimal client control frames (close / ping)
        socket.on("data", (buf) => {
          if (!buf || buf.length < 2) return;
          const opcode = buf[0] & 0x0f;
          if (opcode === 0x8) {
            try {
              socket.write(encodeWsFrame(0x8));
            } catch {}
            socket.end();
            cleanup();
          } else if (opcode === 0x9) {
            try {
              socket.write(encodeWsFrame(0xa)); // Pong
            } catch {}
          }
        });
        socket.on("close", cleanup);
        socket.on("error", cleanup);

        // Immediately push current revision so client catches any update missed during connect
        sendWsJson(socket, {
          type: "hello",
          sessionId: SESSION_ID,
          scopeId: bucket.id,
          revision: bucket.revision,
          updatedAt: bucket.updatedAt,
        });
      } catch {
        socket.destroy();
      }
    });

    eventsHttpServer = sseServer;
    void listenWithPreferredPorts(sseServer, [47825, 47826, 47827, 47828]).then((port) => {
      if (port) {
        eventsOrigin = `http://127.0.0.1:${port}`;
        eventsWsOrigin = `ws://127.0.0.1:${port}`;
      } else {
        eventsOrigin = "";
        eventsWsOrigin = "";
      }
      resolveStart(eventsOrigin);
    });
  });
}

function normalizeUserPath(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.trim();
  if (!s) return "";
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith("file://")) {
    try {
      return fileURLToPath(s);
    } catch {
      s = s.slice("file://".length);
    }
  }
  if (s.startsWith("~")) {
    s = join(homedir(), s.slice(1));
  }
  if (process.platform === "win32" && /^\/[a-zA-Z]:[\\/]/.test(s)) {
    s = s.slice(1);
  }
  return resolve(s);
}

async function getQuickPlaces(bucket) {
  const home = homedir();
  const candidates = [
    ...(bucket?.recentDirs || []).map((p) => ({ label: basename(p) || p, path: p, recent: true })),
    { label: "Pictures", path: join(home, "Pictures"), recent: false },
    { label: "Downloads", path: join(home, "Downloads"), recent: false },
    { label: "Desktop", path: join(home, "Desktop"), recent: false },
  ];
  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    const key = item.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const info = await stat(item.path);
      if (info.isDirectory()) out.push(item);
    } catch {
      // Skip non-existent quick folder
    }
  }
  return out;
}

function sanitizeFocusRegion(fr) {
  if (!fr || typeof fr !== "object") return undefined;
  const x = Number(fr.x);
  const y = Number(fr.y);
  const w = Number(fr.w);
  const h = Number(fr.h);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0
  ) {
    return undefined;
  }
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    w: Math.max(0.01, Math.min(1, w)),
    h: Math.max(0.01, Math.min(1, h)),
  };
}

function sanitizeOpacity(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.max(0, Math.min(1, v));
}

function sanitizeDiffGain(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.max(1, Math.min(8, v));
}

async function resolveImageEntry(rawPath, extra = {}, skipped = []) {
  const abs = normalizeUserPath(rawPath);
  if (!abs) {
    skipped.push(`${rawPath} (empty path)`);
    return null;
  }
  if (!IMAGE_EXT_SET.has(extname(abs).toLowerCase())) {
    skipped.push(`${rawPath} (unsupported extension)`);
    return null;
  }
  try {
    const info = await stat(abs);
    if (!info.isFile()) {
      skipped.push(`${rawPath} (not a file)`);
      return null;
    }
    const id = registerAllowedImagePath(abs);
    const dims = await readImageDimensions(abs);
    const mtime = Math.trunc(info.mtimeMs);
    return {
      id,
      name: basename(abs),
      displayName: extra.label || basename(abs),
      ...(extra.label ? { label: extra.label } : {}),
      ...(extra.group ? { group: extra.group } : {}),
      ...(extra.note ? { note: extra.note } : {}),
      ...(extra.preferredMode ? { preferredMode: extra.preferredMode } : {}),
      ...(extra.focusRegion ? { focusRegion: extra.focusRegion } : {}),
      path: abs,
      url: buildImageUrl(id, mtime),
      size: info.size,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    };
  } catch {
    skipped.push(`${rawPath} (not found)`);
    return null;
  }
}

function normalizeRawSpecs(rawPaths, rawLabels, rawItems) {
  const specs = [];
  if (Array.isArray(rawItems) && rawItems.length > 0) {
    for (const entry of rawItems) {
      if (!entry || typeof entry.path !== "string") continue;
      specs.push({
        rawPath: entry.path,
        label: typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined,
        group: typeof entry.group === "string" && entry.group.trim() ? entry.group.trim() : undefined,
        note: typeof entry.note === "string" && entry.note.trim() ? entry.note.trim() : undefined,
        compareWith:
          typeof entry.compareWith === "number" ||
          (typeof entry.compareWith === "string" && entry.compareWith.trim())
            ? entry.compareWith
            : undefined,
        compareLabel:
          typeof entry.compareLabel === "string" && entry.compareLabel.trim()
            ? entry.compareLabel.trim()
            : undefined,
        preferredMode:
          typeof entry.preferredMode === "string" && ITEM_MODES.includes(entry.preferredMode)
            ? entry.preferredMode
            : undefined,
        overlayStyle:
          typeof entry.overlayStyle === "string" && OVERLAY_STYLES.includes(entry.overlayStyle)
            ? entry.overlayStyle
            : undefined,
        overlayOpacity: sanitizeOpacity(entry.overlayOpacity),
        focusRegion: sanitizeFocusRegion(entry.focusRegion),
      });
    }
  }
  if (Array.isArray(rawPaths) && rawPaths.length > 0) {
    for (let i = 0; i < rawPaths.length; i++) {
      const p = rawPaths[i];
      if (typeof p !== "string") continue;
      const lbl =
        Array.isArray(rawLabels) && typeof rawLabels[i] === "string" && rawLabels[i].trim()
          ? rawLabels[i].trim()
          : undefined;
      specs.push({ rawPath: p, label: lbl });
    }
  }
  return specs;
}

function normalizePairSpecs(rawPairs) {
  if (!Array.isArray(rawPairs) || rawPairs.length === 0) return [];
  const out = [];
  for (const p of rawPairs) {
    if (!p || typeof p.a !== "string" || typeof p.b !== "string") continue;
    out.push({
      a: p.a,
      b: p.b,
      label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : undefined,
      labelA: typeof p.labelA === "string" && p.labelA.trim() ? p.labelA.trim() : undefined,
      labelB: typeof p.labelB === "string" && p.labelB.trim() ? p.labelB.trim() : undefined,
      group: typeof p.group === "string" && p.group.trim() ? p.group.trim() : undefined,
      note: typeof p.note === "string" && p.note.trim() ? p.note.trim() : undefined,
      mode: typeof p.mode === "string" && COMPARE_MODES.includes(p.mode) ? p.mode : undefined,
      overlayStyle:
        typeof p.overlayStyle === "string" && OVERLAY_STYLES.includes(p.overlayStyle)
          ? p.overlayStyle
          : undefined,
      overlayOpacity: sanitizeOpacity(p.overlayOpacity),
      focusRegion: sanitizeFocusRegion(p.focusRegion),
    });
  }
  return out;
}

function inferDefaultTitle(paths, isCustomSet, directory, isPairDeck = false) {
  if (!isCustomSet) {
    return directory ? basename(directory) || directory : "Image Gallery";
  }
  if (paths.length === 0) return "Image Gallery";
  const dirs = new Set(paths.map((p) => dirname(p)).filter(Boolean));
  const suffix = isPairDeck ? ` (${paths.length} pairs)` : ` (${paths.length})`;
  if (dirs.size === 1) {
    const onlyDir = [...dirs][0];
    return `${basename(onlyDir) || onlyDir}${suffix}`;
  }
  const splitDirs = [...dirs].map((d) => d.split(sep).filter(Boolean));
  const common = [];
  for (let i = 0; i < splitDirs[0].length; i++) {
    const seg = splitDirs[0][i];
    if (splitDirs.every((arr) => arr[i]?.toLowerCase() === seg.toLowerCase())) {
      common.push(seg);
    } else {
      break;
    }
  }
  const rootName = common.length > 0 ? common[common.length - 1] : isPairDeck ? "Comparison Deck" : "Curated Set";
  return `${rootName}${suffix}`;
}

function buildSnapshotBrowseArgs(snap) {
  const commonArgs = {
    title: snap.title,
    activeIndex: snap.activeIndex,
    compareIndex: snap.compareIndex >= 0 ? snap.compareIndex : undefined,
    mode: snap.mode,
    overlayStyle: snap.overlayStyle,
    overlayOpacity: snap.overlayOpacity,
    diffGain: snap.diffGain,
    pinA: snap.pinA,
    pairMode: snap.pairMode,
    focusRegion: snap.focusRegion,
  };
  if (snap.isPairDeck) {
    return {
      ...commonArgs,
      pairs: snap.pairSpecs,
      ...(snap.itemSpecs?.length
        ? {
            items: snap.itemSpecs.map((s) => ({
              path: s.rawPath,
              ...(s.label ? { label: s.label } : {}),
              ...(s.group ? { group: s.group } : {}),
              ...(s.note ? { note: s.note } : {}),
              ...(s.preferredMode ? { preferredMode: s.preferredMode } : {}),
              ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
            })),
          }
        : {}),
    };
  }
  if (snap.isCustomSet) {
    return {
      ...commonArgs,
      items: snap.itemSpecs.map((s) => ({
        path: s.rawPath,
        ...(s.label ? { label: s.label } : {}),
        ...(s.group ? { group: s.group } : {}),
        ...(s.note ? { note: s.note } : {}),
        ...(s.compareWith !== undefined ? { compareWith: s.compareWith } : {}),
        ...(s.compareLabel ? { compareLabel: s.compareLabel } : {}),
        ...(s.preferredMode ? { preferredMode: s.preferredMode } : {}),
        ...(s.overlayStyle ? { overlayStyle: s.overlayStyle } : {}),
        ...(s.overlayOpacity !== undefined ? { overlayOpacity: s.overlayOpacity } : {}),
        ...(s.focusRegion ? { focusRegion: s.focusRegion } : {}),
      })),
    };
  }
  return { ...commonArgs, path: snap.directory };
}

function collectPayloadPaths(payload) {
  if (!payload) return [];
  if (payload.isPairDeck && Array.isArray(payload.pairSlides)) {
    return payload.pairSlides.flatMap((s) =>
      [s.a?.path, s.b?.path].filter((p) => typeof p === "string" && p),
    );
  }
  if (Array.isArray(payload.items)) {
    return payload.items.flatMap((it) =>
      [it.path, it.pairedRef?.path].filter((p) => typeof p === "string" && p),
    );
  }
  return [];
}

async function buildGalleryPayload(
  {
    title: rawTitle,
    path: rawPath,
    paths: rawPaths,
    labels: rawLabels,
    items: rawItems,
    pairs: rawPairs,
    activeIndex,
    compareIndex,
    mode,
    overlayStyle: rawOverlayStyle,
    overlayOpacity: rawOverlayOpacity,
    diffGain: rawDiffGain,
    pinA,
    pairMode,
    append,
    focusRegion: rawFocusRegion,
  },
  {
    recordHistory = true,
    scopeId: rawScopeId = "",
    explicitScope = false,
    notifySubscribers = false,
  } = {},
) {
  const focusRegion = sanitizeFocusRegion(rawFocusRegion);
  const overlayStyle =
    typeof rawOverlayStyle === "string" && OVERLAY_STYLES.includes(rawOverlayStyle)
      ? rawOverlayStyle
      : undefined;
  const overlayOpacity = sanitizeOpacity(rawOverlayOpacity);
  const diffGain = sanitizeDiffGain(rawDiffGain);

  let pairSpecs = normalizePairSpecs(rawPairs);
  let specs = normalizeRawSpecs(rawPaths, rawLabels, rawItems);
  const hasExplicitInput = pairSpecs.length > 0 || specs.length > 0 || Boolean(rawPath);

  const normalizedRequestedScope = normalizeScopeId(rawScopeId);

  // CRITICAL: Never hijack an empty `{}` entrypoint open onto another parallel session's `lastActiveScopeId`!
  // If no conversationId/scope and no explicit input were provided, return an unpinned session launcher
  // listing active sessions so parallel sessions NEVER contaminate each other.
  if (!normalizedRequestedScope && !hasExplicitInput) {
    const uiHash = await getGalleryUiHash();
    const defaultBucket = scopes.get(DEFAULT_SCOPE_ID) || createScopeBucket(DEFAULT_SCOPE_ID);
    const { scopes: avail, total } = queryArchivedScopes("", {
      limit: MAX_AVAILABLE_SCOPES_IN_PAYLOAD,
    });
    return {
      ok: true,
      sessionId: SESSION_ID,
      uiHash,
      scopeId: "",
      scopePinned: false,
      isEmptyLauncher: true,
      revision: 0,
      wsUrl: getWsUrl(),
      eventsUrl: getEventsUrl(),
      availableScopes: avail,
      totalScopesCount: total,
      title: "Image Gallery",
      directory: "",
      parentDir: "",
      subdirs: [],
      items: [],
      isPairDeck: false,
      skipped: [],
      activeIndex: -1,
      compareIndex: -1,
      mode: mode || "single",
      pinA: false,
      pairMode: false,
      reviews: {},
      quickPlaces: await getQuickPlaces(defaultBucket),
      isCustomSet: false,
      historyIndex: -1,
      historyCount: 0,
      historyList: [],
    };
  }

  const resolvedScopeId = normalizedRequestedScope || DEFAULT_SCOPE_ID;
  const bucket = await ensureScopeLoaded(resolvedScopeId, {
    allowTranscriptRecovery: !hasExplicitInput,
  });
  const scopePinned = Boolean(explicitScope || normalizedRequestedScope);
  const quickPlaces = await getQuickPlaces(bucket);

  const finalizeMutation = (payload, uiHash, signature = "") => {
    const sig = signature || payload.signature || `${payload.title || ""}:${payload.items?.length || 0}`;
    if (recordHistory) {
      bucket.revision += 1;
      bucket.updatedAt = Date.now();
      bucket.latestTitle = payload.title || bucket.latestTitle;
      bucket.latestCount = payload.isPairDeck
        ? payload.pairSlides?.length || 0
        : payload.items?.length || 0;
      bucket.latestMode = payload.mode || bucket.latestMode;
      bucket.latestSignature = sig;
      schedulePersistScope(bucket);
    }
    const enriched = {
      ...payload,
      signature: sig,
      scopePinned,
      ...getHistoryMeta(bucket),
    };
    if (recordHistory) {
      // Cache lean payload without dynamic availableScopes/quickPlaces to prevent O(N^2) RAM growth across many sessions
      const { availableScopes: _omitScopes, quickPlaces: _omitQuick, ...leanPayload } = enriched;
      bucket.latestPayload = leanPayload;
      if (notifySubscribers) {
        broadcastScopeUpdate(bucket, uiHash);
      }
    }
    return enriched;
  };

  // Append support for both Pair Decks and Curated Sets (strictly scoped to this session bucket!)
  let baseSnapshot = null;
  if (append && bucket.historyCursor >= 0 && bucket.historyStack[bucket.historyCursor]) {
    baseSnapshot = bucket.historyStack[bucket.historyCursor];
    if (pairSpecs.length > 0 && baseSnapshot.isPairDeck) {
      const existing = baseSnapshot.pairSpecs || [];
      const seen = new Set(
        existing.map((p) => `${pathKey(normalizeUserPath(p.a))}::${pathKey(normalizeUserPath(p.b))}`),
      );
      const merged = [...existing];
      for (const ps of pairSpecs) {
        const ka = pathKey(normalizeUserPath(ps.a));
        const kb = pathKey(normalizeUserPath(ps.b));
        const k = `${ka}::${kb}`;
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(ps);
        }
      }
      pairSpecs = merged;
    } else if (specs.length > 0 && !baseSnapshot.isPairDeck) {
      const existingSpecs = baseSnapshot.itemSpecs || [];
      const seen = new Set(existingSpecs.map((s) => pathKey(normalizeUserPath(s.rawPath))));
      const merged = [...existingSpecs];
      for (const s of specs) {
        const abs = normalizeUserPath(s.rawPath);
        if (!abs) continue;
        const k = pathKey(abs);
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(s);
        }
      }
      specs = merged;
    } else if (rawPath && !baseSnapshot.isPairDeck) {
      const abs = normalizeUserPath(rawPath);
      if (abs) {
        const existingSpecs = baseSnapshot.itemSpecs || [];
        const seen = new Set(existingSpecs.map((s) => pathKey(normalizeUserPath(s.rawPath))));
        specs = [...existingSpecs];
        if (!seen.has(pathKey(abs))) specs.push({ rawPath: abs });
      }
    }
  }

  // Mode 0: Explicit Agent-Paired Deck (`pairs`, optionally combined with standalone `items`/`paths` in one hybrid deck!)
  if (pairSpecs.length > 0) {
    const pairSlides = [];
    const validPairSpecs = [];
    const validStandaloneSpecs = [];
    const skipped = [];
    const allResolvedEntries = [];

    for (const ps of pairSpecs) {
      const itemA = await resolveImageEntry(ps.a, { label: ps.labelA }, skipped);
      const itemB = await resolveImageEntry(ps.b, { label: ps.labelB, group: ps.group, note: ps.note }, skipped);
      if (!itemA || !itemB) continue;
      allResolvedEntries.push(itemA, itemB);
      pairSlides.push({
        index: pairSlides.length,
        label: ps.label || "",
        ...(ps.group ? { group: ps.group } : {}),
        ...(ps.note ? { note: ps.note } : {}),
        ...(ps.mode ? { mode: ps.mode } : {}),
        ...(ps.overlayStyle ? { overlayStyle: ps.overlayStyle } : {}),
        ...(ps.overlayOpacity !== undefined ? { overlayOpacity: ps.overlayOpacity } : {}),
        ...(ps.focusRegion ? { focusRegion: ps.focusRegion } : {}),
        a: itemA,
        b: itemB,
      });
      validPairSpecs.push({ ...ps, a: itemA.path, b: itemB.path });
    }

    // Also include any standalone extras passed via `items` / `paths` in the SAME call (hybrid deck!)
    const extraSpecs =
      specs.length > 0
        ? specs
        : append && baseSnapshot?.isPairDeck && Array.isArray(baseSnapshot.itemSpecs)
          ? baseSnapshot.itemSpecs
          : [];
    for (const sp of extraSpecs) {
      const itemB = await resolveImageEntry(
        sp.rawPath,
        {
          label: sp.label,
          group: sp.group,
          note: sp.note,
          preferredMode: sp.preferredMode,
          focusRegion: sp.focusRegion,
        },
        skipped,
      );
      if (!itemB) continue;
      let itemA = null;
      if (typeof sp.compareWith === "string") {
        itemA = await resolveImageEntry(sp.compareWith, { label: sp.compareLabel }, skipped);
      }
      allResolvedEntries.push(itemB);
      if (itemA) allResolvedEntries.push(itemA);
      pairSlides.push({
        index: pairSlides.length,
        label: sp.label || "",
        ...(sp.group ? { group: sp.group } : {}),
        ...(sp.note ? { note: sp.note } : {}),
        mode: itemA ? sp.preferredMode || "split" : "single",
        ...(sp.overlayStyle ? { overlayStyle: sp.overlayStyle } : {}),
        ...(sp.overlayOpacity !== undefined ? { overlayOpacity: sp.overlayOpacity } : {}),
        ...(sp.focusRegion ? { focusRegion: sp.focusRegion } : {}),
        ...(itemA ? { a: itemA } : {}),
        b: itemB,
      });
      validStandaloneSpecs.push({ ...sp, rawPath: itemB.path });
    }

    // Disambiguate colliding basenames across all A/B items
    applyDisambiguatedNames(allResolvedEntries);
    for (const slide of pairSlides) {
      if (!slide.label) {
        slide.label = slide.b.displayName || slide.b.name;
      }
    }

    const bItems = pairSlides.map((s) => ({
      ...s.b,
      displayName: s.label || s.b.displayName,
      ...(s.group ? { group: s.group } : {}),
      ...(s.note ? { note: s.note } : {}),
    }));
    const commonDir = pairSlides.length > 0 ? dirname(pairSlides[0].b.path) : "";
    if (commonDir) rememberDir(bucket, commonDir);

    const firstSlide = pairSlides[0];
    const effectiveMode =
      mode && mode !== "single"
        ? mode
        : firstSlide?.mode ||
          (baseSnapshot?.mode && baseSnapshot.mode !== "single" ? baseSnapshot.mode : firstSlide?.a ? "split" : "single");

    const idx =
      typeof activeIndex === "number" && activeIndex >= 0 && activeIndex < pairSlides.length
        ? activeIndex
        : append && baseSnapshot && pairSlides.length > (baseSnapshot.count || 0)
          ? pairSlides.length - 1
          : 0;

    const title =
      (typeof rawTitle === "string" && rawTitle.trim()) ||
      (append && baseSnapshot?.title) ||
      inferDefaultTitle(
        pairSlides.map((s) => s.b.path),
        true,
        commonDir,
        true,
      );

    const sig = `pairs:${title}:${validPairSpecs.map((p) => `${p.a}::${p.b}`).join("|")}|ext:${validStandaloneSpecs.map((s) => s.rawPath).join("|")}`;
    if (recordHistory && pairSlides.length > 0) {
      pushHistorySnapshot(bucket, {
        id: `h${nextHistoryId++}`,
        signature: sig,
        title,
        count: pairSlides.length,
        isCustomSet: true,
        isPairDeck: true,
        directory: commonDir,
        pairSpecs: validPairSpecs,
        itemSpecs: validStandaloneSpecs,
        mode: effectiveMode,
        overlayStyle,
        overlayOpacity,
        diffGain,
        activeIndex: idx,
        compareIndex: -1,
        pinA: false,
        pairMode: false,
        focusRegion,
      });
    }

    const reviewPaths = pairSlides.flatMap((s) => (s.a ? [s.a.path, s.b.path] : [s.b.path]));

    const uiHash = await getGalleryUiHash();
    return finalizeMutation(
      {
        ok: true,
        sessionId: SESSION_ID,
        uiHash,
        title,
        directory: commonDir,
        parentDir: commonDir && dirname(commonDir) !== commonDir ? dirname(commonDir) : "",
        subdirs: [],
        items: bItems,
        pairSlides,
        isPairDeck: true,
        skipped,
        activeIndex: idx,
        compareIndex: -1,
        mode: effectiveMode,
        ...(overlayStyle ? { overlayStyle } : {}),
        ...(overlayOpacity !== undefined ? { overlayOpacity } : {}),
        ...(diffGain !== undefined ? { diffGain } : {}),
        pinA: false,
        pairMode: false,
        ...(focusRegion ? { focusRegion } : {}),
        reviews: serializeReviewsForPaths(reviewPaths),
        quickPlaces: await getQuickPlaces(bucket),
        isCustomSet: true,
      },
      uiHash,
      sig,
    );
  }

  // Mode 1: Explicit curated list of images (`paths` or `items`, with optional per-item `compareWith`)
  if (specs.length > 0) {
    const items = [];
    const skipped = [];
    const validSpecs = [];
    const originalToResolvedIdx = new Map();

    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const entry = await resolveImageEntry(
        spec.rawPath,
        {
          label: spec.label,
          group: spec.group,
          note: spec.note,
          preferredMode: spec.preferredMode,
          focusRegion: spec.focusRegion,
        },
        skipped,
      );
      if (!entry) continue;
      if (spec.overlayStyle) entry.overlayStyle = spec.overlayStyle;
      if (spec.overlayOpacity !== undefined) entry.overlayOpacity = spec.overlayOpacity;
      originalToResolvedIdx.set(i, items.length);
      items.push(entry);
      validSpecs.push({ ...spec, rawPath: entry.path });
    }

    // Resolve per-item `compareWith` (index into original specs OR external/internal file path)
    const externalRefs = [];
    for (let i = 0; i < items.length; i++) {
      const spec = validSpecs[i];
      if (spec.compareWith === undefined) continue;
      if (typeof spec.compareWith === "number") {
        const mapped = originalToResolvedIdx.get(spec.compareWith);
        if (mapped !== undefined && mapped !== i) {
          items[i].compareWithIndex = mapped;
        }
      } else if (typeof spec.compareWith === "string") {
        const refAbs = normalizeUserPath(spec.compareWith);
        if (refAbs) {
          const existingIdx = items.findIndex((it) => pathKey(it.path) === pathKey(refAbs));
          if (existingIdx >= 0 && existingIdx !== i) {
            items[i].compareWithIndex = existingIdx;
          } else {
            const refEntry = await resolveImageEntry(
              refAbs,
              { label: spec.compareLabel },
              skipped,
            );
            if (refEntry) {
              items[i].pairedRef = refEntry;
              externalRefs.push(refEntry);
            }
          }
        }
      }
    }

    applyDisambiguatedNames([...items, ...externalRefs]);

    const commonDir = items.length > 0 ? dirname(items[0].path) : "";
    if (commonDir) rememberDir(bucket, commonDir);

    const hasCompareBindings = items.some(
      (it) => typeof it.compareWithIndex === "number" || Boolean(it.pairedRef),
    );
    const effectiveMode =
      mode ||
      baseSnapshot?.mode ||
      (hasCompareBindings ? "split" : items.length === 2 ? "side" : "single");

    let idx =
      typeof activeIndex === "number" && activeIndex >= 0 && activeIndex < items.length
        ? activeIndex
        : baseSnapshot && typeof baseSnapshot.activeIndex === "number" && baseSnapshot.activeIndex < items.length
          ? baseSnapshot.activeIndex
          : 0;

    // If active item has compareWithIndex or pairedRef, wire A/B cleanly!
    let cmpIdx =
      typeof compareIndex === "number" &&
      compareIndex >= 0 &&
      compareIndex < items.length &&
      compareIndex !== idx
        ? compareIndex
        : -1;

    if (cmpIdx < 0 && items[idx]) {
      if (typeof items[idx].compareWithIndex === "number") {
        // Active item is a candidate referencing another item -> put Ref in A, Candidate in B
        cmpIdx = idx;
        idx = items[idx].compareWithIndex;
      } else if (append && baseSnapshot && items.length > (baseSnapshot.count || 0)) {
        cmpIdx = items.length - 1;
      } else if (items.length > 1) {
        cmpIdx = idx === 0 ? 1 : 0;
      }
    }
    if (cmpIdx === idx) {
      cmpIdx = items.length > 1 ? (idx === 0 ? 1 : 0) : -1;
    }

    const effectivePinA =
      typeof pinA === "boolean" ? pinA : Boolean(baseSnapshot?.pinA);
    const effectivePairMode =
      typeof pairMode === "boolean" ? pairMode : Boolean(baseSnapshot?.pairMode);
    const title =
      (typeof rawTitle === "string" && rawTitle.trim()) ||
      (append && baseSnapshot?.title) ||
      inferDefaultTitle(
        items.map((it) => it.path),
        true,
        commonDir,
      );

    const sig = `custom:${title}:${validSpecs.map((s) => s.rawPath).join("|")}`;
    if (recordHistory && items.length > 0) {
      pushHistorySnapshot(bucket, {
        id: `h${nextHistoryId++}`,
        signature: sig,
        title,
        count: items.length,
        isCustomSet: true,
        isPairDeck: false,
        directory: commonDir,
        itemSpecs: validSpecs,
        pairSpecs: [],
        mode: effectiveMode,
        overlayStyle,
        overlayOpacity,
        diffGain,
        activeIndex: idx,
        compareIndex: cmpIdx,
        pinA: effectivePinA,
        pairMode: effectivePairMode,
        focusRegion,
      });
    }

    const uiHash = await getGalleryUiHash();
    return finalizeMutation(
      {
        ok: true,
        sessionId: SESSION_ID,
        uiHash,
        title,
        directory: commonDir,
        parentDir: commonDir && dirname(commonDir) !== commonDir ? dirname(commonDir) : "",
        subdirs: [],
        items,
        isPairDeck: false,
        skipped,
        activeIndex: idx,
        compareIndex: cmpIdx,
        mode: effectiveMode,
        ...(overlayStyle ? { overlayStyle } : {}),
        ...(overlayOpacity !== undefined ? { overlayOpacity } : {}),
        ...(diffGain !== undefined ? { diffGain } : {}),
        pinA: effectivePinA,
        pairMode: effectivePairMode,
        ...(focusRegion ? { focusRegion } : {}),
        reviews: serializeReviewsForPaths(items.map((it) => it.path)),
        quickPlaces: await getQuickPlaces(bucket),
        isCustomSet: true,
      },
      uiHash,
      sig,
    );
  }

  // Mode 2: Empty open with an explicit scope -> recover from disk/transcript if needed, then restore latest set!
  if (!rawPath && bucket.historyStack.length === 0) {
    await recoverScopeFromTranscript(bucket);
  }
  if (!rawPath && bucket.historyCursor >= 0 && bucket.historyStack[bucket.historyCursor]) {
    const snap = bucket.historyStack[bucket.historyCursor];
    const restored = await buildGalleryPayload(buildSnapshotBrowseArgs(snap), {
      recordHistory: false,
      scopeId: bucket.id,
      explicitScope,
      notifySubscribers: false,
    });
    return { ...restored, scopePinned: Boolean(explicitScope) };
  }

  // Fallback empty open -> open most recent dir if available, else quick-start screen
  const uiHash = await getGalleryUiHash();
  const targetPath = rawPath ? normalizeUserPath(rawPath) : bucket.recentDirs[0] || "";
  if (!targetPath) {
    return {
      ok: true,
      sessionId: SESSION_ID,
      uiHash,
      scopePinned,
      title: "Image Gallery",
      directory: "",
      parentDir: "",
      subdirs: [],
      items: [],
      isPairDeck: false,
      skipped: [],
      activeIndex: -1,
      compareIndex: -1,
      mode: mode || "single",
      pinA: false,
      pairMode: false,
      reviews: {},
      quickPlaces,
      isCustomSet: false,
      ...getHistoryMeta(bucket),
    };
  }

  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch {
    return {
      ok: false,
      sessionId: SESSION_ID,
      uiHash,
      scopePinned,
      title: "Image Gallery",
      error: `Path not found: ${targetPath}`,
      directory: "",
      parentDir: "",
      subdirs: [],
      items: [],
      isPairDeck: false,
      skipped: [`${targetPath} (not found)`],
      activeIndex: -1,
      compareIndex: -1,
      mode: mode || "single",
      pinA: false,
      pairMode: false,
      reviews: {},
      quickPlaces,
      isCustomSet: false,
      ...getHistoryMeta(bucket),
    };
  }

  const dirPath = targetStat.isFile() ? dirname(targetPath) : targetPath;
  const focusName = targetStat.isFile() ? basename(targetPath) : "";
  rememberDir(bucket, dirPath);

  const entries = await readdir(dirPath, { withFileTypes: true });
  const imageNames = [];
  const subdirs = [];

  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (!ent.name.startsWith(".")) {
        subdirs.push({ name: ent.name, path: join(dirPath, ent.name) });
      }
    } else if (ent.isFile()) {
      if (IMAGE_EXT_SET.has(extname(ent.name).toLowerCase())) {
        imageNames.push(ent.name);
      }
    }
  }

  imageNames.sort((a, b) => naturalSort.compare(a, b));
  subdirs.sort((a, b) => naturalSort.compare(a.name, b.name));

  const limitedNames = imageNames.slice(0, MAX_GALLERY_ITEMS);
  const items = await Promise.all(
    limitedNames.map(async (name) => {
      const full = join(dirPath, name);
      const id = registerAllowedImagePath(full);
      try {
        const info = await stat(full);
        return {
          id,
          name,
          displayName: name,
          path: full,
          url: buildImageUrl(id, Math.trunc(info.mtimeMs)),
          size: info.size,
        };
      } catch {
        return { id, name, displayName: name, path: full, url: buildImageUrl(id), size: 0 };
      }
    }),
  );

  let idx = 0;
  if (focusName) {
    const found = items.findIndex((it) => it.name === focusName);
    if (found >= 0) idx = found;
  } else if (
    typeof activeIndex === "number" &&
    activeIndex >= 0 &&
    activeIndex < items.length
  ) {
    idx = activeIndex;
  } else if (items.length === 0) {
    idx = -1;
  }

  const cmpIdx =
    typeof compareIndex === "number" &&
    compareIndex >= 0 &&
    compareIndex < items.length &&
    compareIndex !== idx
      ? compareIndex
      : items.length > 1
        ? idx === 0
          ? 1
          : 0
        : -1;

  const parentDir = dirname(dirPath);
  const title =
    (typeof rawTitle === "string" && rawTitle.trim()) ||
    inferDefaultTitle([], false, dirPath);
  const effectiveMode = mode || "single";

  if (recordHistory && items.length > 0) {
    pushHistorySnapshot(bucket, {
      id: `h${nextHistoryId++}`,
      signature: `dir:${pathKey(dirPath)}`,
      title,
      count: items.length,
      isCustomSet: false,
      isPairDeck: false,
      directory: dirPath,
      itemSpecs: [],
      pairSpecs: [],
      mode: effectiveMode,
      overlayStyle,
      overlayOpacity,
      diffGain,
      activeIndex: idx,
      compareIndex: cmpIdx,
      pinA: Boolean(pinA),
      pairMode: Boolean(pairMode),
      focusRegion,
    });
  }

  return finalizeMutation(
    {
      ok: true,
      sessionId: SESSION_ID,
      uiHash,
      title,
      directory: dirPath,
      parentDir: parentDir !== dirPath ? parentDir : "",
      subdirs: subdirs.slice(0, 60),
      items,
      isPairDeck: false,
      skipped: [],
      totalImages: imageNames.length,
      activeIndex: idx,
      compareIndex: cmpIdx,
      mode: effectiveMode,
      ...(overlayStyle ? { overlayStyle } : {}),
      ...(overlayOpacity !== undefined ? { overlayOpacity } : {}),
      ...(diffGain !== undefined ? { diffGain } : {}),
      pinA: Boolean(pinA),
      pairMode: Boolean(pairMode),
      ...(focusRegion ? { focusRegion } : {}),
      reviews: serializeReviewsForPaths(items.map((it) => it.path)),
      quickPlaces: await getQuickPlaces(bucket),
      isCustomSet: false,
    },
    uiHash,
  );
}

const htmlCache = new Map();

async function getHtmlCached(filePath) {
  const info = await stat(filePath);
  const cached = htmlCache.get(filePath);
  if (cached && cached.mtimeMs === info.mtimeMs) {
    return cached;
  }
  const text = await readFile(filePath, "utf-8");
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 10);
  const entry = { mtimeMs: info.mtimeMs, text, hash };
  htmlCache.set(filePath, entry);
  return entry;
}

async function getGalleryUiHash() {
  try {
    const { hash } = await getHtmlCached(GALLERY_HTML_PATH);
    return hash;
  } catch {
    return "";
  }
}

function parseGalleryBundleParts(html) {
  const cssMatch = html.match(/<style id="izv-style">([\s\S]*?)<\/style>/);
  const bodyMatch = html.match(/<!--__BODY_START__-->([\s\S]*?)<!--__BODY_END__-->/);
  const jsMatch = html.match(/<script id="izv-script">([\s\S]*?)<\/script>/);
  return {
    css: cssMatch ? cssMatch[1] : "",
    bodyHtml: bodyMatch ? bodyMatch[1] : "",
    js: jsMatch ? jsMatch[1] : "",
  };
}

const server = new McpServer({
  name: "image-zoom-viewer",
  version: "2.1.0",
});

const focusRegionSchema = z.object({
  x: z.number().min(0).max(1).describe("Normalized left edge (0..1)."),
  y: z.number().min(0).max(1).describe("Normalized top edge (0..1)."),
  w: z.number().gt(0).max(1).describe("Normalized width (0..1)."),
  h: z.number().gt(0).max(1).describe("Normalized height (0..1)."),
});

const itemInputSchema = z.object({
  path: z.string().describe("Absolute path to the image file."),
  label: z.string().optional().describe("Human-readable short label shown on badges and thumbnails."),
  group: z.string().optional().describe("Optional group header in filmstrip (e.g. 'Front', 'Left', 'Summary')."),
  note: z.string().optional().describe("Short metric or note displayed in the gallery status bar for this image."),
  compareWith: z
    .union([z.number().int().min(0), z.string()])
    .optional()
    .describe("Auto-pair this item (as B) against a reference (as A): pass either an index in `items` or a file path."),
  compareLabel: z
    .string()
    .optional()
    .describe("Optional label for an external `compareWith` path."),
  preferredMode: z
    .enum(ITEM_MODES)
    .optional()
    .describe("Optional view mode when this item is selected (e.g. 'single' for a standalone image inside a split set)."),
  overlayStyle: z.enum(OVERLAY_STYLES).optional().describe("Optional X-Ray blend style for this item."),
  overlayOpacity: z.number().min(0).max(1).optional().describe("Optional X-Ray opacity (0..1) for this item."),
  focusRegion: focusRegionSchema.optional().describe("Optional normalized ROI to auto-zoom into — ONLY set when the user explicitly requests auto-zoom."),
});

const pairInputSchema = z.object({
  a: z.string().describe("Reference / Before image path (Image A)."),
  b: z.string().describe("Candidate / After image path (Image B)."),
  label: z.string().optional().describe("Slide label in the filmstrip (e.g. 'Miğfer (Ön)' or 'Boot Cuff v004→v005')."),
  labelA: z.string().optional().describe("Optional badge label for Image A."),
  labelB: z.string().optional().describe("Optional badge label for Image B."),
  group: z.string().optional().describe("Optional group divider in the filmstrip (e.g. 'Ön', 'Sol', 'Geri')."),
  note: z.string().optional().describe("Short metric or status note shown for this pair."),
  mode: z
    .enum(COMPARE_MODES)
    .optional()
    .describe("Optional per-pair compare mode ('split', 'overlay', 'diff', 'side')."),
  overlayStyle: z
    .enum(OVERLAY_STYLES)
    .optional()
    .describe("Optional per-pair X-Ray style ('alpha', 'anaglyph', 'screen')."),
  overlayOpacity: z.number().min(0).max(1).optional().describe("Optional per-pair X-Ray opacity (0..1)."),
  focusRegion: focusRegionSchema
    .optional()
    .describe("Optional normalized 0..1 ROI to auto-zoom onto a region — ONLY set when the user explicitly requests auto-zoom."),
});

// Tool 1: Native single-click file viewer replacement
registerAppTool(
  server,
  "view_image",
  {
    title: "Image Zoom Viewer",
    description:
      "Displays an image file in an interactive zoom and pan side-panel viewer.",
    inputSchema: z
      .object({
        file: z
          .object({
            name: z.string(),
            resourceUri: z.string(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough(),
    _meta: {
      ui: {
        resourceUri: VIEWER_RESOURCE_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          {
            type: "file",
            title: "Image Zoom Viewer",
            extensions: IMAGE_EXTENSIONS,
          },
        ],
      },
    },
  },
  async (args) => {
    const file = args?.file;
    return {
      content: [
        {
          type: "text",
          text: file
            ? `Opened ${file.name} in Image Zoom Viewer.`
            : "Image Zoom Viewer ready.",
        },
      ],
      structuredContent: args && typeof args === "object" ? args : {},
    };
  },
);

// Tool 2: Persistent aux_pane 0ms Image Gallery & Review Cockpit
registerAppTool(
  server,
  "open_image_gallery",
  {
    title: "Image Gallery",
    description:
      "Opens or updates the persistent 0ms Image Gallery & Visual Review Cockpit in the side panel. ALWAYS pass `conversationId` (your Conversation ID from <user_information>) so parallel sessions stay isolated with their own gallery & history and receive instant live auto-refresh. PROACTIVE RULE: Whenever presenting a new version, fix, edit, render, or UI iteration, ALWAYS proactively pre-match comparisons in `pairs` — (1) Previous vs New (`Before ↔ After`, mode='split' or 'overlay'/'diff') and (2) Reference/Mockup/Original vs New (`Reference ↔ Result`, mode='split'/'overlay'/'side') — without waiting for the user to ask. You can pass BOTH `pairs` (pre-matched A↔B slides first) AND standalone `items`/`paths` in the SAME call as one unified hybrid deck. Present full-frame original images directly; do NOT generate cropped/zoomed close-up sheets or set `focusRegion` auto-zoom unless the user explicitly asks.",
    inputSchema: z.object({
      conversationId: z
        .string()
        .optional()
        .describe("Current conversation/session ID (from <user_information>). ALWAYS pass this so parallel sessions have isolated Image Galleries and live auto-refresh."),
      title: z
        .string()
        .optional()
        .describe("Short title for the header bar (e.g. 'Guard Front & Side Alignment')."),
      pairs: z
        .array(pairInputSchema)
        .optional()
        .describe("Pre-matched A↔B comparison deck. Each entry is one ←/→ slide with its exact Reference A, Candidate B, optional mode/X-Ray style, label, and note."),
      path: z
        .string()
        .optional()
        .describe("Directory path or single image path (loads its folder and focuses that image)."),
      paths: z
        .array(z.string())
        .optional()
        .describe("Curated ordered list of specific image paths."),
      labels: z
        .array(z.string())
        .optional()
        .describe("Optional parallel display labels matching `paths`."),
      items: z
        .array(itemInputSchema)
        .optional()
        .describe("Rich curated items with path, label, group, note, optional `compareWith` reference binding, and `preferredMode`."),
      activeIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Initial slide/Image A index (defaults to 0)."),
      compareIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Initial Image B index when not using `pairs` or `compareWith`."),
      mode: z
        .enum(GALLERY_MODES)
        .optional()
        .describe("View mode: 'split' (curtain), 'overlay' (X-Ray alpha/anaglyph), 'diff' (pixel delta heatmap), 'side' (synced 2-up), 'grid' (multi-up synced), or 'single'."),
      overlayStyle: z
        .enum(OVERLAY_STYLES)
        .optional()
        .describe("Default X-Ray blend style when `mode='overlay'`: 'alpha', 'anaglyph' (Red/Cyan alignment), or 'screen'."),
      overlayOpacity: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe("Default X-Ray overlay opacity (0..1, default 0.5)."),
      diffGain: z
        .number()
        .min(1)
        .max(8)
        .optional()
        .describe("Default Diff heatmap gain multiplier (1..8, default 3)."),
      pinA: z
        .boolean()
        .optional()
        .describe("Pin Image A (e.g. single reference) so ←/→ cycles Image B through candidates."),
      pairMode: z
        .boolean()
        .optional()
        .describe("Step consecutive pairs (0,1) -> (2,3) -> (4,5) together when using flat `paths`."),
      append: z
        .boolean()
        .optional()
        .describe("Append new `pairs`/`paths`/`items` onto the currently open gallery set instead of replacing it."),
      focusRegion: focusRegionSchema
        .optional()
        .describe("Optional normalized 0..1 bounding box to auto-zoom on open — ONLY set when the user explicitly requests auto-zoom."),
    }),
    _meta: {
      ui: {
        resourceUri: GALLERY_RESOURCE_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          {
            type: "aux_pane",
            title: "Image Gallery",
          },
        ],
      },
    },
  },
  async (args, extra) => {
    const { scopeId, explicit } = resolveScopeId(args, extra);
    const payload = await buildGalleryPayload(args || {}, {
      recordHistory: true,
      scopeId,
      explicitScope: explicit,
      notifySubscribers: true,
    });
    const parts = [];
    if (!payload.ok) {
      parts.push(payload.error || "Could not open path.");
    } else if (payload.isPairDeck && Array.isArray(payload.pairSlides) && payload.pairSlides.length > 0) {
      const flags = [`mode=${payload.mode}`];
      if (payload.overlayStyle) flags.push(`overlayStyle=${payload.overlayStyle}`);
      if (payload.pairSlides.some((s) => Boolean(s.focusRegion))) flags.push("per-pair ROI");
      parts.push(
        `Opened Image Gallery Pair Deck ("${payload.title}", ${payload.pairSlides.length} pre-matched pair(s), ${flags.join(", ")}).`,
      );
      const first = payload.pairSlides[payload.activeIndex] || payload.pairSlides[0];
      if (
        first?.a?.width &&
        first?.b?.width &&
        (first.a.width !== first.b.width || first.a.height !== first.b.height)
      ) {
        parts.push(
          `Active pair #${payload.activeIndex + 1}: A=${first.a.displayName} (${first.a.width}x${first.a.height}) vs B=${first.b.displayName} (${first.b.width}x${first.b.height}, auto-scaled).`,
        );
      }
      if (Array.isArray(payload.skipped) && payload.skipped.length > 0) {
        parts.push(
          `Warning: skipped ${payload.skipped.length} invalid/missing path(s): ${payload.skipped.slice(0, 5).join("; ")}${payload.skipped.length > 5 ? " ..." : ""}`,
        );
      }
    } else if (payload.items.length > 0) {
      const flags = [];
      if (payload.mode) flags.push(`mode=${payload.mode}`);
      if (payload.overlayStyle) flags.push(`overlayStyle=${payload.overlayStyle}`);
      if (payload.pinA) flags.push("pinA");
      if (payload.pairMode) flags.push("pairMode");
      if (payload.items.some((it) => typeof it.compareWithIndex === "number" || Boolean(it.pairedRef))) {
        flags.push("auto-paired");
      }
      if (payload.focusRegion) flags.push("focusRegion");
      parts.push(
        `Opened Image Gallery ("${payload.title}", ${payload.items.length} image(s), ${flags.join(", ")}).`,
      );
      const itemA = payload.items[payload.activeIndex];
      const itemB = payload.items[payload.compareIndex];
      if (itemA?.width && itemB?.width && (itemA.width !== itemB.width || itemA.height !== itemB.height)) {
        parts.push(
          `Compare pair dimensions: A=${itemA.displayName} (${itemA.width}x${itemA.height}) vs B=${itemB.displayName} (${itemB.width}x${itemB.height}, auto-scaled to match).`,
        );
      }
      if (Array.isArray(payload.skipped) && payload.skipped.length > 0) {
        parts.push(
          `Warning: skipped ${payload.skipped.length} invalid/missing path(s): ${payload.skipped.slice(0, 5).join("; ")}${payload.skipped.length > 5 ? " ..." : ""}`,
        );
      }
    } else if (payload.directory) {
      parts.push(
        `Opened Image Gallery at ${payload.directory} (no images found, ${payload.subdirs.length} subfolder(s)).`,
      );
    } else {
      parts.push("Opened Image Gallery. Paste a folder path or drop images to browse.");
    }
    return {
      content: [{ type: "text", text: parts.join(" ") }],
      structuredContent: payload,
    };
  },
);

// Tool 3 (app-only): Interactive folder browsing, custom-set/pair-deck refresh & stale-session rehydration
registerAppTool(
  server,
  "gallery_browse",
  {
    title: "Browse Gallery Path",
    description: "Loads a directory, image file, curated set, or pair deck inside Image Gallery.",
    inputSchema: z.object({
      conversationId: z.string().optional(),
      scope: z.string().optional(),
      title: z.string().optional(),
      path: z.string().optional(),
      paths: z.array(z.string()).optional(),
      labels: z.array(z.string()).optional(),
      items: z.array(itemInputSchema).optional(),
      pairs: z.array(pairInputSchema).optional(),
      activeIndex: z.number().int().min(0).optional(),
      compareIndex: z.number().int().min(0).optional(),
      mode: z.enum(GALLERY_MODES).optional(),
      overlayStyle: z.enum(OVERLAY_STYLES).optional(),
      overlayOpacity: z.number().min(0).max(1).optional(),
      diffGain: z.number().min(1).max(8).optional(),
      pinA: z.boolean().optional(),
      pairMode: z.boolean().optional(),
      append: z.boolean().optional(),
      focusRegion: focusRegionSchema.optional(),
      recordHistory: z.boolean().optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args, extra) => {
    const { scopeId, explicit } = resolveScopeId(args, extra);
    const recHist = typeof args?.recordHistory === "boolean" ? args.recordHistory : true;
    const payload = await buildGalleryPayload(args || {}, {
      recordHistory: recHist,
      scopeId,
      explicitScope: explicit,
      notifySubscribers: recHist,
    });
    return {
      content: [{ type: "text", text: payload.ok ? "ok" : payload.error || "error" }],
      structuredContent: payload,
    };
  },
);

// Tool 4 (app-only): Session set history & unlimited archived-session search/switcher (0 model tokens)
registerAppTool(
  server,
  "gallery_history",
  {
    title: "Navigate Gallery Set History",
    description: "Lists, searches across all archived sessions, or jumps to a previous curated set, pair deck, folder, or session scope.",
    inputSchema: z.object({
      action: z.enum(["list", "goto", "switch_scope", "search_scopes"]),
      index: z.number().int().min(0).optional(),
      scope: z.string().optional(),
      targetScope: z.string().optional(),
      query: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ action, index, scope, targetScope, query, offset, limit }) => {
    const activeScopeId = normalizeScopeId(scope);

    if (action === "search_scopes") {
      const q = typeof query === "string" ? query.trim() : "";
      // If user pasted an exact old session UUID not yet indexed, auto-recover it from its transcript!
      if (UUID_RE.test(q) && !scopeIndex.has(q)) {
        await ensureScopeLoaded(q, { allowTranscriptRecovery: true });
      }
      const res = queryArchivedScopes(activeScopeId, {
        query: q,
        offset: typeof offset === "number" ? offset : 0,
        limit: typeof limit === "number" ? limit : 30,
      });
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          ok: true,
          scopes: res.scopes,
          total: res.total,
          hasMore: res.hasMore,
        },
      };
    }

    const bucket = await ensureScopeLoaded(activeScopeId || DEFAULT_SCOPE_ID, {
      allowTranscriptRecovery: Boolean(activeScopeId),
    });

    if (action === "list") {
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: { ok: true, ...getHistoryMeta(bucket) },
      };
    }

    if (action === "switch_scope") {
      const nextId = normalizeScopeId(targetScope) || bucket.id;
      const targetBucket = await ensureScopeLoaded(nextId, { allowTranscriptRecovery: true });
      const uiHash = await getGalleryUiHash();
      if (targetBucket.latestPayload && targetBucket.latestPayload.sessionId === SESSION_ID) {
        const snap =
          targetBucket.historyCursor >= 0
            ? targetBucket.historyStack[targetBucket.historyCursor]
            : targetBucket.historyStack[targetBucket.historyStack.length - 1];
        if (snap && targetBucket.historyCursor === targetBucket.historyStack.length - 1) {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ...targetBucket.latestPayload,
              sessionId: SESSION_ID,
              uiHash,
              scopePinned: true,
              reviews: serializeReviewsForPaths(collectPayloadPaths(targetBucket.latestPayload)),
              quickPlaces: await getQuickPlaces(targetBucket),
              ...getHistoryMeta(targetBucket),
            },
          };
        }
      }
      const snap =
        targetBucket.historyCursor >= 0
          ? targetBucket.historyStack[targetBucket.historyCursor]
          : targetBucket.historyStack[targetBucket.historyStack.length - 1];
      const payload = snap
        ? await buildGalleryPayload(buildSnapshotBrowseArgs(snap), {
            recordHistory: false,
            scopeId: targetBucket.id,
            explicitScope: true,
            notifySubscribers: false,
          })
        : await buildGalleryPayload(
            {},
            {
              recordHistory: false,
              scopeId: targetBucket.id,
              explicitScope: true,
              notifySubscribers: false,
            },
          );
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: { ...payload, scopePinned: true },
      };
    }

    if (typeof index !== "number" || index < 0 || index >= bucket.historyStack.length) {
      return {
        isError: true,
        content: [{ type: "text", text: "History index out of range." }],
      };
    }
    bucket.historyCursor = index;
    schedulePersistScope(bucket);
    const snap = bucket.historyStack[index];
    const payload = await buildGalleryPayload(buildSnapshotBrowseArgs(snap), {
      recordHistory: false,
      scopeId: bucket.id,
      explicitScope: true,
      notifySubscribers: false,
    });
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: payload,
    };
  },
);

// Tool 4b (app-only): Instant revision check & live update fetcher for a session scope (0 model tokens)
registerAppTool(
  server,
  "gallery_get_latest",
  {
    title: "Sync Latest Gallery Set for Session",
    description: "Returns { unchanged: true } when the session scope is up to date, or the latest gallery payload when a newer revision exists.",
    inputSchema: z.object({
      scope: z.string().optional(),
      sinceRevision: z.number().int().min(0).optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ scope, sinceRevision }) => {
    const scopeId = normalizeScopeId(scope);
    const uiHash = await getGalleryUiHash();

    // Unpinned empty launcher: return availableScopes list without hijacking onto another session
    if (!scopeId) {
      const { scopes: avail, total } = queryArchivedScopes("", {
        limit: MAX_AVAILABLE_SCOPES_IN_PAYLOAD,
      });
      return {
        content: [{ type: "text", text: "unchanged" }],
        structuredContent: {
          ok: true,
          unchanged: true,
          sessionId: SESSION_ID,
          uiHash,
          scopeId: "",
          revision: 0,
          wsUrl: getWsUrl(),
          eventsUrl: getEventsUrl(),
          availableScopes: avail,
          totalScopesCount: total,
        },
      };
    }

    const bucket = await ensureScopeLoaded(scopeId, { allowTranscriptRecovery: true });

    if (typeof sinceRevision === "number" && bucket.revision <= sinceRevision) {
      return {
        content: [{ type: "text", text: "unchanged" }],
        structuredContent: {
          ok: true,
          unchanged: true,
          sessionId: SESSION_ID,
          uiHash,
          ...getHistoryMeta(bucket),
        },
      };
    }

    if (bucket.latestPayload && bucket.latestPayload.sessionId === SESSION_ID) {
      return {
        content: [{ type: "text", text: "updated" }],
        structuredContent: {
          ...bucket.latestPayload,
          unchanged: false,
          sessionId: SESSION_ID,
          uiHash,
          scopePinned: true,
          reviews: serializeReviewsForPaths(collectPayloadPaths(bucket.latestPayload)),
          quickPlaces: await getQuickPlaces(bucket),
          ...getHistoryMeta(bucket),
        },
      };
    }

    if (bucket.historyStack.length > 0) {
      const snap =
        bucket.historyCursor >= 0 && bucket.historyCursor < bucket.historyStack.length
          ? bucket.historyStack[bucket.historyCursor]
          : bucket.historyStack[bucket.historyStack.length - 1];
      const payload = await buildGalleryPayload(buildSnapshotBrowseArgs(snap), {
        recordHistory: false,
        scopeId: bucket.id,
        explicitScope: true,
        notifySubscribers: false,
      });
      const { availableScopes: _omitScopes, quickPlaces: _omitQuick, ...leanPayload } = payload;
      bucket.latestPayload = leanPayload;
      return {
        content: [{ type: "text", text: "updated" }],
        structuredContent: { ...payload, unchanged: false, scopePinned: true },
      };
    }

    return {
      content: [{ type: "text", text: "unchanged" }],
      structuredContent: {
        ok: true,
        unchanged: true,
        sessionId: SESSION_ID,
        uiHash,
        ...getHistoryMeta(bucket),
      },
    };
  },
);

// Tool 5 (app-only): Persist user triage verdicts, notes & visual pin/box annotations in server memory
registerAppTool(
  server,
  "gallery_sync_review",
  {
    title: "Sync Image Review State",
    description: "Persists approval verdicts, notes, and visual annotations per image path.",
    inputSchema: z.object({
      reviews: z.record(z.string(), z.unknown()),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ reviews }) => {
    if (reviews && typeof reviews === "object") {
      for (const [rawPath, entry] of Object.entries(reviews)) {
        const abs = normalizeUserPath(rawPath);
        if (!abs) continue;
        const k = pathKey(abs);
        if (entry === null) reviewsByPath.delete(k);
        else {
          reviewsByPath.delete(k);
          reviewsByPath.set(k, entry);
          while (reviewsByPath.size > MAX_REVIEWS) {
            const oldestKey = reviewsByPath.keys().next().value;
            if (!oldestKey) break;
            reviewsByPath.delete(oldestKey);
          }
        }
      }
      schedulePersistReviews();
    }
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true, count: reviewsByPath.size },
    };
  },
);

// Tool 6 (app-only): Base64 fallback if loopback binary image load is ever blocked or server restarted mid-view
registerAppTool(
  server,
  "gallery_read_image",
  {
    title: "Read Gallery Image Fallback",
    description: "Returns a base64-encoded gallery image as fallback.",
    inputSchema: z.object({
      id: z.string().optional(),
      path: z.string().optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ id, path: rawPath }) => {
    let absPath = id ? idToPath.get(id) : undefined;
    if (!absPath && rawPath) {
      const normalized = normalizeUserPath(rawPath);
      if (normalized && IMAGE_EXT_SET.has(extname(normalized).toLowerCase())) {
        try {
          const check = await stat(normalized);
          if (check.isFile()) {
            registerAllowedImagePath(normalized);
            absPath = normalized;
          }
        } catch {
          // File missing on disk
        }
      }
    }
    if (!absPath) {
      return {
        isError: true,
        content: [{ type: "text", text: "Unknown image ID or file not found." }],
      };
    }
    const info = await stat(absPath);
    if (!info.isFile() || info.size > MAX_FALLBACK_BYTES) {
      return {
        isError: true,
        content: [{ type: "text", text: "Image unavailable or exceeds 12 MiB fallback cap." }],
      };
    }
    const buf = await readFile(absPath);
    const mime = MIME_BY_EXT[extname(absPath).toLowerCase()] || "image/png";
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        id: id || "",
        mime,
        size: buf.byteLength,
        base64: buf.toString("base64"),
      },
    };
  },
);

const MAX_CLIPBOARD_PNG_BYTES = 24 * 1024 * 1024;

function runExecFile(cmd, args, opts = {}) {
  return new Promise((resolveExec, rejectExec) => {
    const child = execFile(cmd, args, { timeout: 12000, ...opts }, (err, stdout, stderr) => {
      if (err) rejectExec(new Error(stderr?.trim() || err.message));
      else resolveExec(stdout);
    });
    if (opts.stdinBuffer !== undefined && child.stdin) {
      child.stdin.end(opts.stdinBuffer);
    }
  });
}

async function copyTextToOsClipboard(text) {
  if (process.platform === "win32") {
    const b64 = Buffer.from(text, "utf-8").toString("base64");
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:IZV_CLIP_B64));",
      "[System.Windows.Forms.Clipboard]::SetText($t);",
    ].join(" ");
    await runExecFile("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], {
      env: { ...process.env, IZV_CLIP_B64: b64 },
    });
    return;
  }
  if (process.platform === "darwin") {
    await runExecFile("pbcopy", [], { stdinBuffer: Buffer.from(text, "utf-8") });
    return;
  }
  try {
    await runExecFile("wl-copy", [], { stdinBuffer: Buffer.from(text, "utf-8") });
  } catch {
    await runExecFile("xclip", ["-selection", "clipboard"], {
      stdinBuffer: Buffer.from(text, "utf-8"),
    });
  }
}

async function copyImageFileToOsClipboard(filePath) {
  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$src = [System.Drawing.Image]::FromFile($env:IZV_CLIP_IMG);",
      "$bmp = New-Object System.Drawing.Bitmap($src);",
      "$src.Dispose();",
      "[System.Windows.Forms.Clipboard]::SetImage($bmp);",
      "$bmp.Dispose();",
    ].join(" ");
    await runExecFile("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], {
      env: { ...process.env, IZV_CLIP_IMG: filePath },
    });
    return;
  }
  if (process.platform === "darwin") {
    const escaped = filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await runExecFile("osascript", [
      "-e",
      `set the clipboard to (read (POSIX file "${escaped}") as «class PNGf»)`,
    ]);
    return;
  }
  const data = await readFile(filePath);
  try {
    await runExecFile("wl-copy", ["--type", "image/png"], { stdinBuffer: data });
  } catch {
    await runExecFile("xclip", ["-selection", "clipboard", "-t", "image/png"], {
      stdinBuffer: data,
    });
  }
}

// Tool 7 (app-only): OS Clipboard fallback for text (full paths) and PNG images (raw or composite views)
registerAppTool(
  server,
  "gallery_copy_clipboard",
  {
    title: "Copy Path or Image to Clipboard",
    description: "Copies UTF-8 text or a PNG image (from disk path or base64 composite) to the OS clipboard.",
    inputSchema: z.object({
      kind: z.enum(["text", "image"]),
      text: z.string().optional(),
      path: z.string().optional(),
      pngBase64: z.string().optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async ({ kind, text, path: rawPath, pngBase64 }) => {
    try {
      if (kind === "text") {
        if (!text) {
          return { isError: true, content: [{ type: "text", text: "Missing text to copy." }] };
        }
        await copyTextToOsClipboard(text);
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      }

      if (pngBase64) {
        const buf = Buffer.from(pngBase64, "base64");
        if (buf.byteLength === 0 || buf.byteLength > MAX_CLIPBOARD_PNG_BYTES) {
          return {
            isError: true,
            content: [{ type: "text", text: "Composite image empty or exceeds 24 MiB limit." }],
          };
        }
        const tmpFile = join(tmpdir(), `izv_clip_${randomBytes(6).toString("hex")}.png`);
        await writeFile(tmpFile, buf);
        try {
          await copyImageFileToOsClipboard(tmpFile);
        } finally {
          await unlink(tmpFile).catch(() => {});
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      }

      if (rawPath) {
        const abs = normalizeUserPath(rawPath);
        if (!abs || !IMAGE_EXT_SET.has(extname(abs).toLowerCase())) {
          return { isError: true, content: [{ type: "text", text: "Invalid image path." }] };
        }
        const info = await stat(abs);
        if (!info.isFile()) {
          return { isError: true, content: [{ type: "text", text: "Image file not found." }] };
        }
        await copyImageFileToOsClipboard(abs);
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      }

      return { isError: true, content: [{ type: "text", text: "Provide path or pngBase64." }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : "Clipboard copy failed." }],
      };
    }
  },
);

// Tool 8 (app-only): Live UI hot-swap bundle fetcher (0 model tokens)
registerAppTool(
  server,
  "gallery_get_ui",
  {
    title: "Fetch Latest Gallery UI Bundle",
    description: "Returns the latest compiled Gallery CSS, body markup, and JS for live hot-swap without reopening the tab.",
    inputSchema: z.object({}),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async () => {
    try {
      const { text, hash } = await getHtmlCached(GALLERY_HTML_PATH);
      const parts = parseGalleryBundleParts(text);
      if (!parts.bodyHtml || !parts.js) {
        return { isError: true, content: [{ type: "text", text: "Invalid gallery bundle markers." }] };
      }
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          ok: true,
          sessionId: SESSION_ID,
          uiHash: hash,
          wsUrl: getWsUrl(),
          eventsUrl: getEventsUrl(),
          ...parts,
        },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : "Could not read gallery UI." }],
      };
    }
  },
);

async function main() {
  await Promise.all([
    loadPersistedState(),
    startLocalImageServer(),
    startLocalEventsServer(),
  ]);

  const gracefulShutdown = () => {
    try { imgHttpServer?.close(); } catch {}
    try { eventsHttpServer?.close(); } catch {}
    void flushPersistedStateNow().finally(() => process.exit(0));
  };
  process.once("SIGTERM", gracefulShutdown);
  process.once("SIGINT", gracefulShutdown);

  await Promise.all([
    getHtmlCached(VIEWER_HTML_PATH).catch(() => {}),
    getHtmlCached(GALLERY_HTML_PATH).catch(() => {}),
  ]);

  registerAppResource(
    server,
    "Image Zoom Viewer UI",
    VIEWER_RESOURCE_URI,
    {
      description: "Interactive zoom and pan image viewer for Antigravity.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => {
      const { text: html } = await getHtmlCached(VIEWER_HTML_PATH);
      return {
        contents: [
          {
            uri: VIEWER_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    },
  );

  const csp = {};
  if (localOrigin) csp.resourceDomains = [localOrigin];
  const connectDomains = [eventsWsOrigin, eventsOrigin].filter(Boolean);
  if (connectDomains.length > 0) csp.connectDomains = connectDomains;
  const galleryUiMeta = {
    prefersBorder: false,
    ...(Object.keys(csp).length > 0 ? { csp } : {}),
  };

  registerAppResource(
    server,
    "Image Gallery & Compare UI",
    GALLERY_RESOURCE_URI,
    {
      description:
        "Persistent 0ms visual review cockpit with session-isolated galleries, live WebSocket/SSE auto-refresh, agent-paired Split/X-Ray/Diff decks, auto-paired items, Synced Grid, Loupe, and two-way chat feedback.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: galleryUiMeta },
    },
    async () => {
      const { text: rawHtml, hash } = await getHtmlCached(GALLERY_HTML_PATH);
      const wsUrl = getWsUrl();
      const evUrl = getEventsUrl();
      const html = rawHtml.replace(
        "</head>",
        () =>
          `<meta name="izv-session" content="${SESSION_ID}" /><meta name="izv-ui-hash" content="${hash}" />${
            wsUrl ? `<meta name="izv-ws-url" content="${wsUrl}" />` : ""
          }${evUrl ? `<meta name="izv-events-url" content="${evUrl}" />` : ""}</head>`,
      );
      return {
        contents: [
          {
            uri: GALLERY_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { ui: galleryUiMeta },
          },
        ],
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[image-zoom-viewer] Fatal error:", err);
  process.exit(1);
});
