import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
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
const VIEWER_HTML_PATH =
  process.env.IMAGE_VIEWER_HTML || resolve(__dirname, "viewer.html");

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

let cachedHtml = "";
let cachedHtmlMtimeMs = -1;

async function getViewerHtml() {
  const info = await stat(VIEWER_HTML_PATH);
  if (cachedHtml && info.mtimeMs === cachedHtmlMtimeMs) {
    return cachedHtml;
  }
  cachedHtml = await readFile(VIEWER_HTML_PATH, "utf-8");
  cachedHtmlMtimeMs = info.mtimeMs;
  return cachedHtml;
}

const server = new McpServer({
  name: "image-zoom-viewer",
  version: "1.1.0",
});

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

registerAppResource(
  server,
  "Image Zoom Viewer UI",
  VIEWER_RESOURCE_URI,
  {
    description: "Interactive zoom and pan image viewer for Antigravity.",
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = await getViewerHtml();
    return {
      contents: [
        {
          uri: VIEWER_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  },
);

async function main() {
  // Warm HTML cache on startup so first resources/read is instant
  await getViewerHtml().catch(() => {});
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[image-zoom-viewer] Fatal error:", err);
  process.exit(1);
});
