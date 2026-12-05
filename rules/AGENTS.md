# Image Gallery Auto-Display Rule

When the `image-zoom-viewer_viewer` MCP tool `open_image_gallery` is available, proactively open it in the side panel—without waiting for the user to ask—whenever:
- You generate, edit, render, download, or find **2 or more images** for the user to inspect, review, or choose from.
- The user asks to **compare** images (before/after, versions, variants, angles, screenshots).
- The user wants to **browse or review a folder** of images.
- A single image exceeds **10 MiB** (the gallery streams locally with no 10 MiB cap).

Before calling `open_image_gallery`, think about what the user actually wants to inspect:
1. **Curate the image set (`paths` vs `path`):** Pass an explicit, logically ordered `paths` array containing only the relevant images (e.g., `before → after`, `v1 → v2 → v3`, `front → left → right → back`) and skip temp, mask, or unrelated files. Pass a folder `path` when the user wants to browse an entire directory.
2. **Match `mode` to user intent:**
   - `"split"` for before/after edits, retouches, upscales, or same-frame diffs.
   - `"side"` for comparing 2 variants, versions, or angles side by side.
   - `"single"` for browsing 3+ images, turnaround sets, or folders.
3. **Pair A and B purposefully:** Set `activeIndex` (A) and `compareIndex` (B) to the two images the user most likely wants to compare first (e.g., original vs latest, or top two candidates).

For a single ordinary image (`<= 10 MiB`) where no comparison or folder context is helpful, a standard clickable `file://` link (handled by the single-click zoom viewer) is sufficient.
