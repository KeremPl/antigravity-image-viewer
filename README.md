# Antigravity Image Viewer & Gallery

A native **MCP Apps** plugin for **Google Antigravity App (`v2.34.0+`)** that ships two complementary side-panel tools with zero host patching:

1. **Single-Click Image Zoom Viewer (`file` entrypoint):** Replaces Antigravity's built-in side-panel image preview for `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`, `.ico`, `.avif` with cursor-centered zoom, pan, 1:1 pixel inspection, rotation, flip, and background switching (`~20 KB` lightweight viewer).
2. **0ms Image Gallery & Compare (`aux_pane` entrypoint):** A persistent side-panel gallery & comparator that stays mounted without remounting iframes, streams local images over a token-authenticated loopback server with background pre-decoding, and enables **instant 0ms `← / →` folder browsing**, **thumbnail filmstrip**, **A/B blink toggle (`Q`)**, **Side-by-Side synced zoom (`S`)**, **Split Curtain Slider (`C`)**, **View Lock (`L`)**, and **Drag & Drop / Paste**.

## Features

- **Native `file` viewer replacement** — single-click any image file or `file://` link for smooth zoom & pan (`5%` – `3200%`), edge-to-edge Fit, `1:1` actual pixels, rotate, flip, crisp pixel mode, and Checker/Dark/Light backgrounds.
- **Persistent 0ms Folder Gallery (`Image Gallery` in `+` / Plugins menu or via agent)** — browse entire folders instantly like Windows Photos, navigate subfolders, paste any path, or drag & drop local images.
- **Pro Comparison Modes:**
  - **A/B Blink (`Q`)** — instant 0ms flip between Image A and Image B with locked zoom/pan.
  - **Side-by-Side (`S`)** — synchronized zoom & pan across two images simultaneously (even across different resolutions).
  - **Split Slider (`C`)** — draggable vertical curtain wipe overlaying A and B with synced zoom/pan.
- **Smart auto-trigger rule (`rules/AGENTS.md`)** — automatically opens Image Gallery when the agent presents 2+ images, comparisons, before/after edits, or folder reviews, curating only relevant images in the right order and picking the best mode (`split` for before/after, `side` for 2-image compare, `single` for 3+ browsing) with A/B paired automatically.
- **Theme-aware** — follows Antigravity's light/dark theme variables automatically.

## Supported Formats

`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`, `.ico`, `.avif`

## Installation

Pre-built `dist/server.mjs`, `dist/viewer.html`, and `dist/gallery.html` are included, so no build step is required.

**macOS / Linux:**
```bash
git clone https://github.com/KeremPl/antigravity-image-viewer.git ~/.gemini/config/plugins/image-zoom-viewer
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/KeremPl/antigravity-image-viewer.git "$env:USERPROFILE\.gemini\config\plugins\image-zoom-viewer"
```

Antigravity discovers plugins in `~/.gemini/config/plugins/` automatically.
- **Single-click viewer:** Click any image file or `file://` link.
- **0ms Gallery & Compare:** Open **Image Gallery** from the side panel **`+`** menu / **Overview → Plugins**, or ask the agent to open a folder or image list in `open_image_gallery`.

## Controls & Shortcuts

| Action | Control / Shortcut |
| --- | --- |
| Zoom in / out (cursor-centered) | Mouse wheel / Trackpad pinch / `+` `-` |
| Pan | Click & drag, or Arrow keys |
| Toggle Fit ↔ `100%` (or `200%`) | Double-click canvas |
| Fit to view / Actual size (`1:1`) | `F` or `0` / `1` |
| Rotate 90° CW / CCW | `R` / `Shift+R` |
| Flip horizontal | `H` |
| Crisp pixel mode (`Auto` / `Crisp` / `Smooth`) | `P` |
| Background (`Checker` / `Dark` / `Light`) | `B` |
| **Gallery:** 0ms Prev / Next image | `←` / `→` (in Fit) or `[` / `]` or `PageUp` / `PageDown` |
| **Gallery:** Assign Compare B | Right-click or `Shift+Click` thumbnail (or hover **Set B**) |
| **Gallery:** A/B Blink Toggle | `Q` |
| **Gallery:** Side-by-Side Synced Compare | `S` |
| **Gallery:** Split Curtain Slider Compare | `C` |
| **Gallery:** Lock zoom & pan across switches | `L` |
| **Gallery:** Toggle bottom filmstrip | `T` |

## Requirements & Notes

- Requires **Antigravity App `v2.34.0+`**.
- The single-click `file` viewer uses Antigravity's `antigravity-file://` reader (**10 MiB** host limit).
- The `Image Gallery` (`aux_pane`) streams allowlisted local images directly over `127.0.0.1` with a per-session random token (no 10 MiB cap, with automatic MCP fallback).
- Update-safe: lives entirely in your user plugins folder without modifying Antigravity binaries.

## Development

```bash
npm install
npm run build
agy plugin validate . --strict
```

## License

[MIT](./LICENSE) © 2026 Kerem Pulcu
