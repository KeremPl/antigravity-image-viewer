# Image Gallery Auto-Display Rule

When the `image-zoom-viewer_viewer` MCP tool `open_image_gallery` is available, proactively open it in the side panel—without waiting for the user to ask—whenever:
- You generate, edit, render, download, or find **2 or more images** for the user to inspect, review, or choose from.
- The user asks to **compare** images (before/after, alignment checks, versions, variants, angles, screenshots).
- The user wants to **browse or review a folder** of images.
- A single image exceeds **10 MiB** (the gallery streams locally with no 10 MiB cap).

Before calling `open_image_gallery`, pair and curate the presentation yourself—never make the user manually right-click or hunt for matching A/B files:
1. **Pre-match Split / X-Ray / Diff / Before-After pairs (`pairs` or `items[].compareWith`):**
   - Whenever comparing multiple items against their references (same or different references—e.g. front parts vs `ana.jpg` and side parts vs `ana_sol.jpg`, or `v1` vs `v2` across angles), pass **`pairs: [{ a, b, label, labelA?, labelB?, group?, note?, mode?, overlayStyle?, focusRegion? }]`**. Each `←`/`→` step then switches directly to the next pre-matched A↔B pair (and auto-zooms to its `focusRegion` if provided).
   - For mixed sets containing both paired comparisons and standalone sheets (e.g. summary panos), pass **`items`** with **`compareWith`** (index or ref path) on comparable items and **`preferredMode: "single"`** on standalone overviews.
   - For a simple flat list with 1 reference vs N candidates, you can also pass `pinA: true`; for adding to an already open set, pass `append: true`.
2. **Label clearly (`title` + `label`/`note`):** Give the set a concise `title` and human-readable labels/metrics whenever files share basenames (`on.jpg`, `v02_02.jpg`) or span multiple folders.
3. **Match `mode` to the task:**
   - `"split"` for before/after edits, retouches, upscales, or same-frame alignment checks.
   - `"overlay"` (with `overlayStyle: "anaglyph"` for Red/Cyan alignment or `"alpha"` + `overlayOpacity`) or `"diff"` (`diffGain`) for alignment/overlay checks instead of generating throwaway PIL composite images when only human visual inspection is needed.
   - `"side"` for comparing 2 variants, versions, or angles side by side.
   - `"grid"` for inspecting 4 angles (turnarounds) or 2–9 variants simultaneously with synced zoom.
   - `"single"` for sequential browsing of standalone images or folders (`path`).

For a single ordinary image (`<= 10 MiB`) where no comparison, annotation, or folder context is helpful, a standard clickable `file://` link (handled by the single-click zoom viewer) is sufficient.
