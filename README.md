# Antigravity Image Viewer & Visual Review Cockpit

A native **MCP Apps** plugin for **Google Antigravity App (`v2.34.0+`)** that ships two complementary side-panel tools with zero host patching and minimal token overhead (~10 tokens total):

1. **Single-Click Image Zoom Viewer (`file` entrypoint):** Replaces Antigravity's built-in side-panel image preview for `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`, `.ico`, `.avif` with cursor-centered zoom, pan, 1:1 pixel inspection, rotation, flip, and background switching (`~20 KB`).
2. **0ms Image Gallery & Visual Review Cockpit (`aux_pane` entrypoint):** A persistent side-panel gallery, comparator, and two-way visual review cockpit that streams local images over a token-authenticated loopback server with background pre-decoding and zero-jump mixed-resolution sync.

## Features (v2.0)

- **Pro Comparison & Diagnostic Modes:**
  - **A/B Blink (`Q`)** — 0ms toggle between A and B with automatic mixed-resolution scale normalization (e.g. 4K vs 1K without jumping).
  - **Side-by-Side (`S`)** — aspect-ratio-safe synchronized zoom & pan with independent per-pane auto-pixelation.
  - **Split Curtain (`C`)** — draggable vertical wipe overlaying A and B.
  - **X-Ray / Opacity Overlay (`O`)** — adjustable opacity (0–100%) + Alpha, **Red/Cyan Anaglyph**, and Screen blend modes.
  - **Diff Heatmap (`D`)** — live GPU pixel-difference mode with adjustable `1×–8×` gain slider.
  - **Synced Multi-Up Grid (`G`)** — inspect 2–9 images (turnarounds or variants) simultaneously with synced zoom & pan (`Auto`, `2×2`, `4-Up`, `3×3`).
  - **Pixel RGB & ΔRGB Eyedropper (`I`)** — live `(x, y)` coordinates, `RGB`/`#HEX`, and A↔B color-cast delta readout.
- **Purpose-Built Agent Pairing, Navigation & Identity:**
  - **Agent-Paired & Hybrid Decks (`pairs` + `items`)** — AI agents proactively pre-match `Previous ↔ New` and `Reference ↔ New` in `pairs` (`[{ a, b, label, mode?, overlayStyle?, focusRegion?, note? }]`) and can mix standalone extras (`items`/`paths`) in the same call so paired slides open in Split/X-Ray/Diff/Side while standalone slides switch cleanly to Single.
  - **Auto-Paired Mixed Sets (`items[].compareWith`)** — bind each part to its matching reference index or path while standalone summary sheets stay in `single` mode (`preferredMode: "single"`).
  - **Pin A (`K`)** & **Pair Step (`E`)** — lock Reference A while `←`/`→` cycles B, or step consecutive flat pairs `(0,1) → (2,3)`.
  - **Swap A ↔ B (`X`)** & **Session History (`◀ / ▶`)** to jump back to previous sets.
  - **Smart Labels & Auto-Disambiguation** — supports `title`, `labels`, `items`, `overlayStyle`/`overlayOpacity`/`diffGain`, plus automatic shortest unique parent-folder disambiguation when filenames collide.
  - **Append (`append: true`) & Focus Region (`focusRegion`)** — add pairs/images to the current set or open pre-zoomed to a target ROI.
- **Two-Way User → AI Agent Feedback (0 extra model tools):**
  - **Quick Triage Stamps** (`V` Approve, `N` Revise, `Del` Reject) + per-image short notes + filmstrip filters.
  - **Pin & Box Visual Annotations (`M`)** — click to drop numbered pins or drag bounding boxes directly on the image with notes and exact pixel + normalized coordinates.
  - **One-Click Attach (`updateModelContext`) or Send (`sendMessage`)** — attaches structured review verdicts, notes, annotations, or your active zoomed ROI directly to the chat.
- **Space-Efficient Side-Panel UI:** Collapsible path bar (hidden by default on curated sets), clickable folder breadcrumbs, non-wrapping SVG toolbar, wheel-scrollable filmstrip with captions/groups, and `?` shortcuts modal.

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

## Controls & Shortcuts

| Action | Control / Shortcut |
| --- | --- |
| Zoom in / out (cursor-centered) | Mouse wheel / Trackpad pinch / `+` `-` |
| Pan | Click & drag, or `Shift+Arrow` keys |
| Toggle Fit ↔ `100%` (or `200%`) | Double-click canvas |
| Fit to view / Actual size (`1:1`) | `F` or `0` / `1` |
| 0ms Prev / Next (or Cycle B / Pair) | `←` / `→`, `[` / `]`, or `PageUp` / `PageDown` |
| Assign Compare B | Right-click or `Shift+Click` thumbnail (or hover **Set B**) |
| A/B Blink / Side / Split | `Q` / `S` / `C` |
| X-Ray Overlay / Diff / Synced Grid | `O` / `D` / `G` |
| Pin A / Pair Step / Swap A↔B | `K` / `E` / `X` |
| Pin & Box Mark / Pixel RGB Eyedropper | `M` / `I` |
| Approve / Revise / Reject | `V` / `N` / `Delete` |
| Copy raw image or Split / X-Ray / Diff composite | `Ctrl+C` (or toolbar / badge copy button) |
| Copy full file path | Double-click any filename/badge, or `Ctrl+Shift+C` |
| Lock zoom / Rotate / Flip / Pixels / BG | `L` / `R` / `H` / `P` / `B` |
| Toggle filmstrip / Path bar / Shortcuts | `T` / `Ctrl+L` / `?` |

## Development

```bash
npm install
npm run build
agy plugin validate . --strict
```

## License

[MIT](./LICENSE) © 2026 Kerem Pulcu
