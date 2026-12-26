import { useState } from "react";
import type { ContentDetail } from "@paperboy/shared";
import { blockAtPath, type BlockPath } from "../../lib/block-path.js";

/**
 * Which block row is OPEN, as a path from the document down.
 *
 * A content area lists its blocks as compact rows and the open one shows its
 * fields underneath, in place — so the area you are working in stays on screen
 * and there is nothing to navigate back from. A path rather than a single key
 * because opening a block inside an open block must not collapse its parent:
 * `[{mainArea, hero-key}, {items, item-key}]` is one chain, and every other
 * row at every level is closed.
 *
 * Tried and rejected: replacing the pane's contents with the block's fields
 * (you lose sight of the page and the area — measured against a real edit) and
 * a modal (hides the area AND the live preview, and stacks two deep on a Form
 * block's field parts).
 *
 * These hooks sit ABOVE the Editor's loading/error returns, because hooks after
 * an early return run on some renders and not others — React counts them and
 * throws "rendered more hooks than during the previous render".
 */
export function useBlockPath(form: ContentDetail | null) {
  // The block opened in the form pane ([] = the document itself); see the drill-in notes above.
  const [blockPath, setBlockPath] = useState<BlockPath>([]);
  // The path points at something that is gone (an undo, or another editor's save
  // arriving): step back out rather than rendering an empty form under a live
  // breadcrumb. `form` may still be null here — this runs before the guards.
  const formData = form?.data;
  if (blockPath.length > 0 && formData && !blockAtPath(formData, blockPath)) setBlockPath([]);
  return { blockPath, setBlockPath };
}
