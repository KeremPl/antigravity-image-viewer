# Image Gallery Auto-Display & Proactive Pairing Rule

When the `image-zoom-viewer_viewer` MCP tool `open_image_gallery` is available, proactively open it in the side panel—without waiting for the user to ask—whenever:
- You generate, edit, fix, render, screenshot, download, or find **2 or more images** for the user to inspect, review, or choose from.
- You produce a **new version, fix, or iteration** of any visual artifact (UI/web screenshot, photo/image edit, AI generation, 3D render, texture, chart, video frame) where a previous version or reference exists.
- The user asks to **compare** images or **browse/review a folder**, or a single image exceeds **10 MiB**.

## Proactive Pairing Reflexes (Never Wait to Be Asked!)

- **Session Isolation (`conversationId`):** ALWAYS pass your `Conversation ID` from `<user_information>` as `conversationId` in every `open_image_gallery` call so parallel sessions maintain isolated galleries/histories and receive instant live auto-refresh without colliding.

Think ahead about what the user actually needs to verify visually—across **all** visual tasks (UI, image editing, design mockups, 3D renders, diagrams, video frames):

1. **Before ↔ After Reflex (Every Update / Fix / Iteration):**
   - Whenever you deliver an updated version (`v1 → v2`, `before → after`, fixed screenshot, re-render, retouch) and a prior version exists on disk, **AUTOMATICALLY pair `Previous ↔ New`** in `pairs` (`mode: "split"` or `"overlay"`/`"diff"`) as the **very first slide(s)**—even if the user only said *"apply / fix / update"* and never asked to compare.
   - **Never silently overwrite an already-displayed file:** Save each new iteration to a distinct versioned filename (`v1`, `v2`, `v3`…) so earlier versions stay comparable and `labelA`/`labelB` explicitly show which versions are paired (e.g. `v0 (Basis)` ↔ `v2 (Updated)`).
   - When capturing/rendering the updated version, match the previous camera/viewport/framing whenever possible so `split` / `overlay` / `diff` aligns cleanly.
2. **Reference / Target Reflex (Whenever a Reference Exists):**
   - Whenever the task has a **main reference, original image, design mockup, or target** (e.g., `ana.jpg`, concept art, original photo, Figma/UI target), **AUTOMATICALLY include pre-matched `Reference ↔ New` pair(s)** (per angle/view if multi-view) in the same `pairs` deck—never wait for the user to say *"compare with the main reference"*.
3. **Use Unified Hybrid Decks (`pairs` + `items` in ONE call) — Never Dump Flat `single` Lists When Pairs Exist:**
   - Put all matched comparisons first in **`pairs: [{ a, b, label, labelA?, labelB?, group?, note?, mode?, overlayStyle?, overlayOpacity? }]`**.
   - Put any standalone extras in **`items`** (or `paths`) **in the exact same call**—the gallery merges them into one seamless deck (paired slides open in Split/X-Ray/Side/Diff; standalone slides switch cleanly to `single`).
   - **Full-frame only (No unrequested crops / auto-zoom):** Always present the full-frame images directly. Do **NOT** generate cropped/zoomed close-up sheets or set `focusRegion` auto-zoom unless the user explicitly asks for it—the user zooms and pans freely in the viewer.
   - Never force the user to hunt through a flat `mode: "single"` list, manually right-click `Set B`, or ask for the previous version / reference.

## Mode & Presentation Guidelines

- **Label clearly (`title` + `label`/`labelA`/`labelB`/`note`):** Always give a concise `title` and clear labels/metrics (especially when basenames collide like `on.jpg`, `v02_02.jpg`, `screenshot.png`).
- **Pick the best mode per slide:**
  - `"split"` — before/after edits, fixes, UI changes, upscales, or same-frame alignment checks.
  - `"overlay"` (`overlayStyle: "anaglyph"` for Red/Cyan alignment or `"alpha"` + `overlayOpacity`) or `"diff"` (`diffGain`) — alignment/silhouette/pixel-delta checks instead of generating throwaway PIL composite scripts when only human visual inspection is needed.
  - `"side"` — comparing 2 variants, versions, or different-framing reference vs result side by side.
  - `"grid"` — inspecting 4 angles (turnarounds) or 2–9 variants simultaneously with synced zoom.
  - `"single"` — standalone images with no counterpart, or whole-folder browsing (`path`).
- **Incremental additions:** Pass `append: true` when adding images or pairs to the already open set.

For a single ordinary standalone image (`<= 10 MiB`) with no prior version, reference, or folder context, a clickable `file://` link (single-click zoom viewer) is sufficient.
