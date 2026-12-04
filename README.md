# Image Zoom Viewer (Antigravity Plugin)

Custom MCP Apps `file` viewer plugin for **Antigravity App (`v2.34.0+`)** that replaces the built-in side-panel image viewer for common image extensions with smooth cursor-centered zoom, pan, rotation, pixel inspection, and background switching.

## Supported Extensions

`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.bmp`, `.ico`, `.avif`

## Controls & Shortcuts

- **Mouse wheel / trackpad pinch**: Smooth cursor-centered zoom (`5%` – `3200%`)
- **Click & drag**: Pan
- **Double-click**: Toggle Fit ↔ `100%` (or `200%`)
- `+` / `-`: Zoom in / out
- `0` or `F`: Fit to view
- `1`: Actual size (`1:1`)
- `R` / `Shift+R`: Rotate 90° clockwise / counter-clockwise
- `H`: Flip horizontal
- `P`: Toggle crisp pixel rendering (`Auto` / `On` / `Off`)
- `B`: Cycle background (`Checker` / `Dark` / `Light`)
- Arrow keys (`Shift` for faster): Pan

## Development

```bash
npm install
npm run build
```

> Note: Antigravity's `antigravity-file://` resource reader has a **10 MiB** file size cap.
