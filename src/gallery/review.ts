import type { GalleryItem, PairSlide, ReviewEntry, ViewMode } from "./types";

export function itemKey(item: GalleryItem): string {
  return item.path || item.id;
}

export function itemLabel(item: GalleryItem): string {
  return item.label || item.displayName || item.name;
}

export function isReviewEmpty(entry?: ReviewEntry): boolean {
  if (!entry) return true;
  const hasStatus = Boolean(entry.status);
  const hasNote = Boolean(entry.note && entry.note.trim());
  const hasAnn = Boolean(entry.annotations && entry.annotations.length > 0);
  return !hasStatus && !hasNote && !hasAnn;
}

export function countReviews(
  items: GalleryItem[],
  reviews: Map<string, ReviewEntry>,
): { approved: number; revise: number; rejected: number; notes: number; pins: number; totalItems: number } {
  let approved = 0;
  let revise = 0;
  let rejected = 0;
  let notes = 0;
  let pins = 0;
  let totalItems = 0;

  for (const it of items) {
    const rev = reviews.get(itemKey(it));
    if (!rev || isReviewEmpty(rev)) continue;
    totalItems++;
    if (rev.status === "approved") approved++;
    else if (rev.status === "revise") revise++;
    else if (rev.status === "rejected") rejected++;
    if (rev.note?.trim()) notes++;
    if (rev.annotations?.length) pins += rev.annotations.length;
  }

  return { approved, revise, rejected, notes, pins, totalItems };
}

export type ActiveViewContext = {
  title: string;
  mode: ViewMode;
  isPairDeck?: boolean;
  pairSlides?: PairSlide[];
  items: GalleryItem[];
  activeIndex: number;
  compareIndex: number;
  activeItemA?: GalleryItem;
  activeItemB?: GalleryItem;
  pinA: boolean;
  pairMode: boolean;
  roi?: { x: number; y: number; w: number; h: number } | null;
  dimsMap: Map<string, { w: number; h: number }>;
};

export function buildReviewPayload(
  ctx: ActiveViewContext,
  reviews: Map<string, ReviewEntry>,
): { pillLabel: string; text: string } {
  const counts = countReviews(ctx.items, reviews);
  const lines: string[] = [];

  if (counts.totalItems > 0) {
    lines.push(`[Image Gallery Review — ${ctx.title || "Gallery"}]`);

    const byStatus: Record<
      string,
      Array<{ idx: number; item: GalleryItem; rev: ReviewEntry; refA?: GalleryItem }>
    > = {
      approved: [],
      revise: [],
      rejected: [],
      annotated: [],
    };

    ctx.items.forEach((item, idx) => {
      const rev = reviews.get(itemKey(item));
      if (!rev || isReviewEmpty(rev)) return;
      const slide = ctx.isPairDeck && ctx.pairSlides ? ctx.pairSlides[idx] : undefined;
      const refA =
        slide?.a ||
        item.pairedRef ||
        (typeof item.compareWithIndex === "number" ? ctx.items[item.compareWithIndex] : undefined);
      const record = { idx, item, rev, refA };
      if (rev.status === "approved") byStatus.approved.push(record);
      else if (rev.status === "revise") byStatus.revise.push(record);
      else if (rev.status === "rejected") byStatus.rejected.push(record);
      else byStatus.annotated.push(record);
    });

    const formatItemBlock = (
      prefix: string,
      entries: Array<{ idx: number; item: GalleryItem; rev: ReviewEntry; refA?: GalleryItem }>,
    ) => {
      if (!entries.length) return;
      lines.push("");
      lines.push(prefix);
      for (const { idx, item, rev, refA } of entries) {
        const refPath = item.path || item.name;
        const lbl = itemLabel(item);
        const vsPart = refA ? ` [vs ${itemLabel(refA)}]` : "";
        const notePart = rev.note?.trim() ? ` — Note: "${rev.note.trim()}"` : "";
        lines.push(`- #${idx + 1} ${lbl}${vsPart} (${refPath})${notePart}`);
        if (rev.annotations && rev.annotations.length > 0) {
          const dims =
            ctx.dimsMap.get(itemKey(item)) ||
            (item.width && item.height ? { w: item.width, h: item.height } : null);
          rev.annotations.forEach((ann, aIdx) => {
            const noteTxt = ann.note?.trim() ? `: "${ann.note.trim()}"` : "";
            if (ann.kind === "box" && ann.w && ann.h) {
              const norm = `norm[${ann.x.toFixed(3)}, ${ann.y.toFixed(3)}, ${ann.w.toFixed(3)}, ${ann.h.toFixed(3)}]`;
              const px = dims
                ? ` px[${Math.round(ann.x * dims.w)}, ${Math.round(ann.y * dims.h)}, ${Math.round(ann.w * dims.w)}, ${Math.round(ann.h * dims.h)}]`
                : "";
              lines.push(`  • Box #${aIdx + 1} (${norm}${px})${noteTxt}`);
            } else {
              const norm = `norm(${ann.x.toFixed(3)}, ${ann.y.toFixed(3)})`;
              const px = dims
                ? ` px(${Math.round(ann.x * dims.w)}, ${Math.round(ann.y * dims.h)})`
                : "";
              lines.push(`  • Pin #${aIdx + 1} (${norm}${px})${noteTxt}`);
            }
          });
        }
      }
    };

    formatItemBlock("APPROVED:", byStatus.approved);
    formatItemBlock("REVISE:", byStatus.revise);
    formatItemBlock("REJECTED:", byStatus.rejected);
    formatItemBlock("ANNOTATED / NOTES:", byStatus.annotated);

    const badges: string[] = [];
    if (counts.approved) badges.push(`${counts.approved} OK`);
    if (counts.revise) badges.push(`${counts.revise} Revise`);
    if (counts.rejected) badges.push(`${counts.rejected} Reject`);
    if (counts.pins) badges.push(`${counts.pins} Pin`);
    if (!badges.length && counts.notes) badges.push(`${counts.notes} Note`);

    return {
      pillLabel: `Image Review (${badges.join(" · ")})`,
      text: lines.join("\n"),
    };
  }

  // Fallback: attach active view / A-B pair / current zoomed ROI
  const itemA = ctx.activeItemA || ctx.items[ctx.activeIndex];
  const itemB = ctx.activeItemB || (ctx.compareIndex >= 0 ? ctx.items[ctx.compareIndex] : undefined);
  lines.push(`[Image Gallery View — ${ctx.title || "Gallery"} | mode=${ctx.mode}]`);
  if (itemA) {
    lines.push(`- Reference / A: ${itemLabel(itemA)} (${itemA.path || itemA.name})`);
  }
  if (itemB && ctx.mode !== "single") {
    lines.push(`- Candidate / B: ${itemLabel(itemB)} (${itemB.path || itemB.name})`);
  }
  if (ctx.roi && (itemB || itemA)) {
    const target = itemB && ctx.mode !== "single" ? itemB : itemA!;
    const dims =
      ctx.dimsMap.get(itemKey(target)) ||
      (target.width && target.height ? { w: target.width, h: target.height } : null);
    const norm = `norm[${ctx.roi.x.toFixed(3)}, ${ctx.roi.y.toFixed(3)}, ${ctx.roi.w.toFixed(3)}, ${ctx.roi.h.toFixed(3)}]`;
    const px = dims
      ? ` px[${Math.round(ctx.roi.x * dims.w)}, ${Math.round(ctx.roi.y * dims.h)}, ${Math.round(ctx.roi.w * dims.w)}, ${Math.round(ctx.roi.h * dims.h)}]`
      : "";
    lines.push(`- Zoomed Region (ROI): ${norm}${px}`);
  }

  const labelTarget = itemB && ctx.isPairDeck ? itemLabel(itemB) : itemA ? itemLabel(itemA) : "Active View";
  return {
    pillLabel: `Gallery: ${labelTarget}`,
    text: lines.join("\n"),
  };
}
