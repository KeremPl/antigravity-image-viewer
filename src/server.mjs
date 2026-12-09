import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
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

const MAX_GALLERY_ITEMS = 600;
const MAX_FALLBACK_BYTES = 12 * 1024 * 1024;
const naturalSort = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

// Token-authenticated loopback HTTP server for zero-copy binary image streaming (gallery only)
const SERVER_TOKEN = randomBytes(24).toString("hex");
const SESSION_ID = randomBytes(8).toString("hex");
const idToPath = new Map();
const pathToId = new Map();
const recentDirs = [];
let nextImageId = 1;
let localOrigin = "";

function registerAllowedImagePath(absPath) {
  const existing = pathToId.get(absPath);
  if (existing) return existing;
  const id = `g${nextImageId++}`;
  pathToId.set(absPath, id);
  idToPath.set(id, absPath);
  return id;
}

function buildImageUrl(id, version) {
  if (!localOrigin) return "";
  const base = `${localOrigin}/img?t=${SERVER_TOKEN}&id=${id}`;
  return version !== undefined ? `${base}&v=${version}` : base;
}

function rememberDir(dirPath) {
  const normalized = resolve(dirPath);
  const idx = recentDirs.indexOf(normalized);
  if (idx >= 0) recentDirs.splice(idx, 1);
  recentDirs.unshift(normalized);
  if (recentDirs.length > 8) recentDirs.length = 8;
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

    httpServer.on("error", () => {
      localOrigin = "";
      resolveStart("");
    });

    httpServer.listen(0, "127.0.0.1", () => {
      const addr = httpServer.address();
      if (addr && typeof addr === "object") {
        localOrigin = `http://127.0.0.1:${addr.port}`;
      }
      resolveStart(localOrigin);
    });
  });
}

function normalizeUserPath(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.trim();
  if (!s) return "";
  // Strip surrounding quotes copied from Windows "Copy as path"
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

async function getQuickPlaces() {
  const home = homedir();
  const candidates = [
    ...recentDirs.map((p) => ({ label: basename(p) || p, path: p, recent: true })),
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
      if (info.isDirectory()) {
        out.push(item);
      }
    } catch {
      // Skip non-existent quick folder
    }
  }
  return out;
}

async function buildGalleryPayload({
  path: rawPath,
  paths: rawPaths,
  activeIndex,
  compareIndex,
  mode,
}) {
  const quickPlaces = await getQuickPlaces();

  // Mode 1: Explicit list of image paths (e.g. compare 2-10 specific files across folders)
  if (Array.isArray(rawPaths) && rawPaths.length > 0) {
    const items = [];
    for (const entry of rawPaths) {
      const abs = normalizeUserPath(entry);
      if (!abs) continue;
      if (!IMAGE_EXT_SET.has(extname(abs).toLowerCase())) continue;
      try {
        const info = await stat(abs);
        if (!info.isFile()) continue;
        const id = registerAllowedImagePath(abs);
        items.push({
          id,
          name: basename(abs),
          path: abs,
          url: buildImageUrl(id, Math.trunc(info.mtimeMs)),
          size: info.size,
        });
      } catch {
        // Ignore missing path
      }
    }
    const commonDir = items.length > 0 ? dirname(items[0].path) : "";
    if (commonDir) rememberDir(commonDir);
    const idx =
      typeof activeIndex === "number" && activeIndex >= 0 && activeIndex < items.length
        ? activeIndex
        : 0;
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
    return {
      ok: true,
      sessionId: SESSION_ID,
      directory: commonDir,
      parentDir: commonDir && dirname(commonDir) !== commonDir ? dirname(commonDir) : "",
      subdirs: [],
      items,
      activeIndex: idx,
      compareIndex: cmpIdx,
      mode: mode || (items.length === 2 ? "side" : "single"),
      quickPlaces: await getQuickPlaces(),
      isCustomSet: true,
    };
  }

  // Mode 2: Empty open -> open most recent dir if available, else quick-start screen
  const targetPath = rawPath ? normalizeUserPath(rawPath) : recentDirs[0] || "";
  if (!targetPath) {
    return {
      ok: true,
      sessionId: SESSION_ID,
      directory: "",
      parentDir: "",
      subdirs: [],
      items: [],
      activeIndex: -1,
      compareIndex: -1,
      mode: mode || "single",
      quickPlaces,
    };
  }

  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch {
    return {
      ok: false,
      sessionId: SESSION_ID,
      error: `Path not found: ${targetPath}`,
      directory: "",
      parentDir: "",
      subdirs: [],
      items: [],
      activeIndex: -1,
      compareIndex: -1,
      mode: mode || "single",
      quickPlaces,
    };
  }

  const dirPath = targetStat.isFile() ? dirname(targetPath) : targetPath;
  const focusName = targetStat.isFile() ? basename(targetPath) : "";
  rememberDir(dirPath);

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
          path: full,
          url: buildImageUrl(id, Math.trunc(info.mtimeMs)),
          size: info.size,
        };
      } catch {
        return { id, name, path: full, url: buildImageUrl(id), size: 0 };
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
  return {
    ok: true,
    sessionId: SESSION_ID,
    directory: dirPath,
    parentDir: parentDir !== dirPath ? parentDir : "",
    subdirs: subdirs.slice(0, 60),
    items,
    totalImages: imageNames.length,
    activeIndex: idx,
    compareIndex: cmpIdx,
    mode: mode || "single",
    quickPlaces: await getQuickPlaces(),
  };
}

const htmlCache = new Map();

async function getHtmlCached(filePath) {
  const info = await stat(filePath);
  const cached = htmlCache.get(filePath);
  if (cached && cached.mtimeMs === info.mtimeMs) {
    return cached.text;
  }
  const text = await readFile(filePath, "utf-8");
  htmlCache.set(filePath, { mtimeMs: info.mtimeMs, text });
  return text;
}

const server = new McpServer({
  name: "image-zoom-viewer",
  version: "1.3.1",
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

// Tool 2: Persistent aux_pane 0ms Image Gallery & A/B Compare panel
registerAppTool(
  server,
  "open_image_gallery",
  {
    title: "Image Gallery",
    description:
      "Opens or updates the persistent 0ms Image Gallery & Compare side panel. Proactively use whenever presenting 2+ images, before/after edits, comparisons, renders, or folder reviews. Curate `paths` to only the images relevant to the user's intent (or pass `path` to browse a whole folder), pick `mode` (`split` for before/after edits, `side` for 2-image comparison, `single` for 3+ browsing), and set `activeIndex`/`compareIndex` to pair A and B.",
    inputSchema: z.object({
      path: z
        .string()
        .optional()
        .describe("Directory path or single image path (loads its folder and focuses that image)."),
      paths: z
        .array(z.string())
        .optional()
        .describe("Curated ordered list of specific image paths matching the user's intent."),
      activeIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Initial Image A index (defaults to 0)."),
      compareIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Initial Image B index for A/B, side-by-side, or split comparison."),
      mode: z
        .enum(["single", "side", "split"])
        .optional()
        .describe("View mode: 'split' (curtain slider for before/after), 'side' (side-by-side synced zoom), or 'single' (0ms folder/set browsing)."),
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
  async (args) => {
    const payload = await buildGalleryPayload(args || {});
    const summary = payload.ok
      ? payload.items.length > 0
        ? `Opened Image Gallery with ${payload.items.length} image(s)${payload.directory ? ` from ${payload.directory}` : ""}.`
        : payload.directory
          ? `Opened Image Gallery at ${payload.directory} (no images found, ${payload.subdirs.length} subfolder(s)).`
          : "Opened Image Gallery. Paste a folder path or drop images to browse."
      : payload.error || "Could not open path.";
    return {
      content: [{ type: "text", text: summary }],
      structuredContent: payload,
    };
  },
);

// Tool 3 (app-only): Interactive folder browsing & stale-session rehydration from inside the Gallery UI
registerAppTool(
  server,
  "gallery_browse",
  {
    title: "Browse Gallery Path",
    description: "Loads a directory, image file, or explicit image list inside Image Gallery.",
    inputSchema: z.object({
      path: z.string().optional(),
      paths: z.array(z.string()).optional(),
      activeIndex: z.number().int().min(0).optional(),
      compareIndex: z.number().int().min(0).optional(),
      mode: z.enum(["single", "side", "split"]).optional(),
    }),
    _meta: {
      ui: {
        visibility: ["app"],
      },
    },
  },
  async (args) => {
    const payload = await buildGalleryPayload(args || {});
    return {
      content: [{ type: "text", text: payload.ok ? "ok" : payload.error || "error" }],
      structuredContent: payload,
    };
  },
);

// Tool 4 (app-only): Base64 fallback if loopback binary image load is ever blocked or server restarted mid-view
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

async function main() {
  await startLocalImageServer();

  // Warm HTML caches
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
      const html = await getHtmlCached(VIEWER_HTML_PATH);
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

  const galleryUiMeta = {
    prefersBorder: false,
    ...(localOrigin ? { csp: { resourceDomains: [localOrigin] } } : {}),
  };

  registerAppResource(
    server,
    "Image Gallery & Compare UI",
    GALLERY_RESOURCE_URI,
    {
      description:
        "Persistent 0ms folder gallery and A/B/Side-by-Side/Split-Slider image comparison panel.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: galleryUiMeta },
    },
    async () => {
      const rawHtml = await getHtmlCached(GALLERY_HTML_PATH);
      const html = rawHtml.replace(
        "</head>",
        () => `<meta name="izv-session" content="${SESSION_ID}" /></head>`,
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
