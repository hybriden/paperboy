/**
 * initPreviewBridge — the browser-side on-page-editing bridge that runs INSIDE
 * the Paperboy preview iframe. Framework-agnostic: it operates purely on the
 * DOM-attribute conventions in ./protocol (data-pb-field / data-pb-area /
 * data-pb-block-index), so any frontend (Astro, Next, plain HTML) calls it once
 * and gets identical behavior:
 *
 *   - hover/click an editable region → posts `paperboy:edit` (with rect + click
 *     + caret) so the admin can focus the field or open an anchored overlay;
 *   - drag a shared block / page from the Assets pane onto a content area →
 *     posts `paperboy:drop`;
 *   - streams the picked element's rect on scroll/resize (`paperboy:rect`);
 *   - applies `paperboy:patch` (live content swap, no reload) and
 *     `paperboy:focus` (scroll + highlight) from the admin;
 *   - persists scroll position across the reloads autosave triggers.
 *
 * It injects its own minimal styles, so consumers ship NO bridge CSS. Returns a
 * teardown function (removes listeners, injected nodes, body class).
 */
import {
  ATTR,
  DRAG_MIME,
  PROTOCOL_VERSION,
  parsePreviewMessage,
  type DragAtMessage,
  type DropAtMessage,
  type FocusMessage,
  type PatchMessage,
  type PreviewBlockPathStep,
  type Rect,
  type RectMessage,
} from "./protocol.js";

export interface PreviewBridgeOptions {
  /** Window to post messages to. Default: the parent window. */
  target?: Window;
  /** Document to bind to. Default: the ambient `document`. */
  doc?: Document;
  /** Outline/highlight color. Default: Paperboy blue. */
  accent?: string;
  /**
   * Show the "Preview — click to edit" badge. Default: true. It is an entry
   * hint, not chrome: fixed top-center it inevitably covers page content, so it
   * is click-transparent and fades itself out after a few seconds — the dashed
   * outlines on editable elements carry the mode from there.
   */
  badge?: boolean;
  /**
   * Origin of the embedding admin, e.g. "https://cms.example.com", or a list when
   * more than one admin previews this frontend. Optional (omit it and nothing
   * changes for already-deployed frontends, apart from a console warning), but
   * RECOMMENDED: when set, inbound messages must come from a listed origin, and
   * outbound messages are addressed to it instead of "*" — so field text and
   * caret snippets can't leak to whatever origin happens to be the parent.
   *
   * Regardless of this option, the bridge only ever accepts messages whose
   * `event.source` IS the target window (see `fromParent`).
   */
  parentOrigin?: string | string[];
}

const EDITABLE = `[${ATTR.field}],[${ATTR.blockIndex}]`;

/**
 * The admin origins as postMessage can use them, or null when none are usable
 * (treated like no parentOrigin). An entry that isn't an origin (CSP sources such
 * as `cms.example.com` or `https://cms.example.com:*` are legal in frame-ancestors)
 * would make postMessage throw, so it is dropped with a warning; `https://x/`
 * becomes `https://x`.
 */
function parentOrigins(input: string | string[] | undefined): string[] | null {
  if (input === undefined) return null;
  const out: string[] = [];
  for (const entry of [input].flat()) {
    let origin = "null";
    try {
      origin = new URL(entry).origin;
    } catch {
      // not a URL
    }
    if (origin === "null") console.warn(`[paperboy/preview] Ignoring parentOrigin "${entry}": not an origin like "https://cms.example.com".`);
    else if (!out.includes(origin)) out.push(origin);
  }
  return out.length ? out : null;
}

function outboundOrigins(allowed: string[] | null, ancestor: string | undefined): string[] {
  if (!allowed) return ["*"];
  return ancestor && allowed.includes(ancestor) ? [ancestor] : allowed;
}

function closestElement(target: EventTarget | null | undefined, selector: string): HTMLElement | null {
  return target != null && isElement(target) ? target.closest<HTMLElement>(selector) : null;
}

const isElement = (target: EventTarget): target is Element => "closest" in target;

interface CaretSource {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
}

/** One live bridge per document. A second init returns the first one's teardown
 *  instead of stacking styles, chrome and listeners (every click would post
 *  paperboy:edit twice). The style node is the liveness check: once it is gone
 *  (teardown, or a test resetting <head>) the document is free again. */
const active = new WeakMap<Document, { style: HTMLStyleElement; teardown: () => void }>();

export function initPreviewBridge(options: PreviewBridgeOptions = {}): () => void {
  // No DOM (SSR / prerender evaluating a module-scope call): nothing to bind to.
  const doc = options.doc ?? (typeof document === "undefined" ? null : document);
  if (!doc) return () => {};
  const prior = active.get(doc);
  if (prior) {
    if (prior.style.isConnected) return prior.teardown;
    prior.teardown();
  }
  const win = doc.defaultView ?? window;
  const target = options.target ?? win.parent;
  const accent = options.accent ?? "#0077BC";
  const showBadge = options.badge ?? true;
  const allowed = parentOrigins(options.parentOrigin);
  if (!allowed) console.warn("[paperboy/preview] No parentOrigin given: any page that frames this preview can patch its HTML. Pass initPreviewBridge({ parentOrigin: \"https://<your admin>\" }).");
  // Where outbound messages are addressed: "*" only without parentOrigin. With a
  // list, the parent's own origin when the browser reports it (not Firefox),
  // else every listed origin; postMessage drops a mismatch.
  const ancestor = options.target ? undefined : win.location?.ancestorOrigins?.[0];
  const postOrigins = outboundOrigins(allowed, ancestor);
  const post = (message: unknown): void => {
    for (const origin of postOrigins) target?.postMessage(message, origin);
  };

  /**
   * Is this message really from the admin that embedded us?
   *
   * `paperboy:patch` ends in `el.innerHTML = …`, so this handler is an HTML
   * injection sink. Framing rules (CSP frame-ancestors) don't protect it: any page
   * can `window.open(previewUrl)`, hold the returned handle, and postMessage into
   * it without ever framing it. So identity is checked on the WINDOW HANDLE — a
   * foreign sender has a different `source`, and one that can't be attributed at
   * all (no source) is refused too.
   */
  const fromParent = (e: MessageEvent): boolean => {
    if (e.source !== target) return false;
    if (allowed && !allowed.includes(e.origin)) return false;
    return true;
  };

  // ---- injected chrome (styles + optional badge); consumers ship no CSS ----
  const style = doc.createElement("style");
  style.dataset.pbBridge = "";
  // RULE ORDER IS THE CASCADE TIEBREAK (equal specificity throughout): area
  // outlines first so an element carrying BOTH markers (apps/web's empty-area
  // placeholder has data-pb-field + data-pb-area) keeps its field affordance,
  // and .pb-drop-active last so the drop highlight beats the area :hover.
  style.textContent = `
    body.pb-editing [${ATTR.area}]{outline:1px dotted ${accent}59;outline-offset:6px}
    body.pb-editing [${ATTR.area}]:hover{outline:2px dotted ${accent}a6;outline-offset:6px}
    body.pb-editing [${ATTR.area}]:empty{min-height:3rem}
    body.pb-editing [${ATTR.field}],body.pb-editing [${ATTR.blockIndex}]{cursor:pointer;outline:1px dashed ${accent}73;outline-offset:3px}
    body.pb-editing [${ATTR.field}]:hover,body.pb-editing [${ATTR.blockIndex}]:hover{outline:2px solid ${accent};outline-offset:3px}
    body.pb-editing [${ATTR.field}].pb-focus{outline:3px solid ${accent};outline-offset:3px;box-shadow:0 0 0 6px ${accent}2e}
    body.pb-editing [${ATTR.area}].pb-drop-active{outline:3px solid ${accent};outline-offset:4px;background:${accent}14}
    .pb-drop-indicator{position:fixed;z-index:99998;pointer-events:none;height:3px;background:${accent};border-radius:2px;box-shadow:0 0 4px ${accent}80}
    .pb-area-tag{position:fixed;z-index:99998;pointer-events:none;background:${accent};color:#fff;font:600 10px/1 ui-sans-serif,system-ui,sans-serif;padding:3px 7px;border-radius:4px;opacity:.92;transform:translateY(-50%)}
    .pb-area-add{position:fixed;z-index:99998;background:#fff;color:${accent};border:1px solid ${accent};font:600 12px/1 ui-sans-serif,system-ui,sans-serif;padding:6px 12px;border-radius:999px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.18);transform:translate(-50%,-50%)}
    .pb-area-add:hover{background:${accent};color:#fff}
    .pb-edit-badge{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:99999;pointer-events:none;background:${accent};color:#fff;font:600 12px/1 ui-sans-serif,system-ui,sans-serif;padding:7px 14px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.25);animation:pb-badge-out .4s ease 4s forwards}
    @keyframes pb-badge-out{to{opacity:0;visibility:hidden}}
  `;
  doc.head.appendChild(style);
  doc.body.classList.add("pb-editing");

  let badgeEl: HTMLElement | null = null;
  if (showBadge) {
    badgeEl = doc.createElement("div");
    badgeEl.className = "pb-edit-badge";
    badgeEl.textContent = "Preview — click any element to edit it";
    doc.body.appendChild(badgeEl);
  }

  let tracked: HTMLElement | null = null; // last-clicked element (rect updates follow it)

  const editableFrom = (t: EventTarget | null): HTMLElement | null => closestElement(t, EDITABLE);

  // data-pb-area's VALUE must be the contentArea FIELD NAME (it is posted back
  // as paperboy:drop {field} and looked up on the content type). A boolean-ish
  // marker is the classic mistake and makes every drop fail silently in the
  // editor — call it out in the frontend dev's own console.
  const warnedAreas = new Set<string>();
  const checkAreaValue = (zone: HTMLElement): string | null => {
    const field = zone.getAttribute(ATTR.area);
    if (field && /^(true|false|1|0|yes)$/i.test(field) && !warnedAreas.has(field)) {
      warnedAreas.add(field);
      console.warn(
        `[paperboy] ${ATTR.area}="${field}" looks like a boolean marker, but its value must be the contentArea FIELD NAME ` +
          `(e.g. ${ATTR.area}="mainArea") — the editor maps drops to the form field by this value. Use pbAreaAttrs() from @paperboycms/client.`,
      );
    }
    return field;
  };

  /**
   * Build ancestor path by walking [data-pb-area] / [data-pb-block-index] pairs,
   * outermost first (Issue #97).
   */
  const blockPathFor = (el: HTMLElement, isAreaTarget = false): PreviewBlockPathStep[] | undefined => {
    const steps: PreviewBlockPathStep[] = [];
    let curr: HTMLElement | null = isAreaTarget ? el.parentElement : el;

    while (curr) {
      const blockEl = curr.closest<HTMLElement>(`[${ATTR.blockIndex}]`);
      if (!blockEl) break;
      const biAttr = blockEl.getAttribute(ATTR.blockIndex);
      const blockIndex = biAttr != null ? Number(biAttr) : NaN;
      const areaEl = blockEl.parentElement?.closest<HTMLElement>(`[${ATTR.area}]`);
      if (!areaEl) break;
      const field = checkAreaValue(areaEl);
      let resolvedIndex = blockIndex;
      if (!Number.isInteger(resolvedIndex) || resolvedIndex < 0) {
        const directBlocks = Array.from(areaEl.querySelectorAll<HTMLElement>(`[${ATTR.blockIndex}]`))
          .filter((b) => b.parentElement?.closest(`[${ATTR.area}]`) === areaEl);
        resolvedIndex = directBlocks.indexOf(blockEl);
      }
      if (field && resolvedIndex >= 0) {
        steps.push({ field, blockIndex: resolvedIndex });
      }
      curr = areaEl.parentElement;
    }

    if (steps.length === 0) return undefined;
    steps.reverse();
    return steps;
  };

  /** The block a path names: each step's area, then its own (direct) block at
   *  that index. Null when the page has no such block. */
  const blockAtPath = (path: PreviewBlockPathStep[]): HTMLElement | null => {
    let scope: HTMLElement | null = null;
    for (const step of path) {
      const areas = Array.from(doc.querySelectorAll<HTMLElement>(`[${ATTR.area}="${CSS.escape(step.field)}"]`))
        .filter((a) => (a.parentElement?.closest<HTMLElement>(`[${ATTR.blockIndex}]`) ?? null) === scope);
      const area = areas[0];
      if (!area) return null;
      const direct = Array.from(area.querySelectorAll<HTMLElement>(`[${ATTR.blockIndex}]`))
        .filter((b) => b.parentElement?.closest(`[${ATTR.area}]`) === area);
      scope = direct.find((b) => Number(b.getAttribute(ATTR.blockIndex)) === step.blockIndex) ?? direct[step.blockIndex] ?? null;
      if (!scope) return null;
    }
    return scope;
  };

  const describe = (el: HTMLElement) => {
    // A field rendered INSIDE a block carries data-pb-field while the enclosing
    // block root carries data-pb-block-index — report both so the admin can
    // open the field editor scoped to that block instance. closest() includes
    // el itself, so a plain block-root click keeps its pre-0.3 shape.
    const blockEl = el.closest<HTMLElement>(`[${ATTR.blockIndex}]`);
    const r = el.getBoundingClientRect();
    const isArea = el.hasAttribute(ATTR.area) && !el.hasAttribute(ATTR.field);
    const reportedBlock = isArea ? null : blockEl;
    const bi = reportedBlock?.getAttribute(ATTR.blockIndex) ?? null;
    const path = blockPathFor(el, isArea);
    return {
      field: el.getAttribute(ATTR.field) ?? checkAreaValue(el),
      blockIndex: bi != null ? Number(bi) : null,
      blockType: reportedBlock?.getAttribute(ATTR.blockType) ?? null,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      ...(path ? { path } : {}),
    };
  };

  // Click position INSIDE a field → text snippet + offset, so the admin can put
  // its caret at the click (long bodies open where you clicked, not at the top).
  const caretAt = (e: MouseEvent, el: HTMLElement) => {
    let node: Node | null = null;
    let off = 0;
    const d: CaretSource = doc;
    if (d.caretPositionFromPoint) {
      const pos = d.caretPositionFromPoint(e.clientX, e.clientY);
      if (pos) { node = pos.offsetNode; off = pos.offset; }
    } else if (d.caretRangeFromPoint) {
      const r = d.caretRangeFromPoint(e.clientX, e.clientY);
      if (r) { node = r.startContainer; off = r.startOffset; }
    }
    if (!node || node.nodeType !== 3 /* TEXT_NODE */ || !el.contains(node)) return null;
    const text = node.nodeValue;
    if (!text?.trim()) return null;
    const start = Math.max(0, off - 80);
    return { snippet: text.slice(start, off + 80), offset: off - start };
  };

  // ---- preview → admin: click a region to edit its field/block ----
  const onClick = (e: MouseEvent) => {
    const el = editableFrom(e.target);
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    tracked = el;
    post({ type: "paperboy:edit", ...describe(el), click: { x: e.clientX, y: e.clientY }, caret: caretAt(e, el) });
  };

  // ---- preview → admin: drag a shared block / page onto a content area ----
  // Same-origin: the MIME type is visible on dragover and the payload readable
  // on drop. CROSS-ORIGIN (admin and preview on different hosts): the browser
  // hides drag data from this iframe, so we rely on `dragPayload` — broadcast by
  // the admin via paperboy:dragsource on dragstart (see onMessage below).
  let dragPayload: unknown = null;
  let dropZone: HTMLElement | null = null;
  let dragInsertionIndex: number | null = null;

  const dropIndicator = doc.createElement("div");
  dropIndicator.className = "pb-drop-indicator";
  dropIndicator.setAttribute("aria-hidden", "true");
  dropIndicator.style.display = "none";
  doc.body.appendChild(dropIndicator);

  const computeInsertion = (zone: HTMLElement, y?: number): { index?: number; lineRect?: Rect } => {
    if (typeof y !== "number" || Number.isNaN(y)) return {};
    const blocks = Array.from(zone.querySelectorAll<HTMLElement>(`[${ATTR.blockIndex}]`))
      .filter((el) => el.closest(`[${ATTR.area}]`) === zone);
    const firstBlock = blocks[0];
    if (!firstBlock) return {};

    let nearestBlock: HTMLElement = firstBlock;
    let minDistance = Infinity;
    let isAbove = false;
    let nearestRect = firstBlock.getBoundingClientRect();

    for (const b of blocks) {
      const r = b.getBoundingClientRect();
      const midY = r.top + r.height / 2;
      const dist = Math.abs(y - midY);
      if (dist < minDistance) {
        minDistance = dist;
        nearestBlock = b;
        isAbove = y < midY;
        nearestRect = r;
      }
    }

    const biAttr = nearestBlock.getAttribute(ATTR.blockIndex);
    const parsedBi = biAttr != null ? Number(biAttr) : NaN;
    const baseIndex = Number.isInteger(parsedBi) && parsedBi >= 0 ? parsedBi : blocks.indexOf(nearestBlock);
    const index = isAbove ? baseIndex : baseIndex + 1;
    const lineY = isAbove ? nearestRect.top : nearestRect.bottom;
    const lineRect: Rect = {
      x: nearestRect.left,
      y: lineY,
      w: nearestRect.width,
      h: 3,
    };
    return { index, lineRect };
  };

  const showDropIndicator = (rect?: Rect) => {
    if (!rect) {
      dropIndicator.style.display = "none";
      return;
    }
    dropIndicator.style.left = `${rect.x}px`;
    dropIndicator.style.top = `${rect.y - 1}px`;
    dropIndicator.style.width = `${rect.w}px`;
    dropIndicator.style.display = "";
  };
  const hideDropIndicator = () => {
    dropIndicator.style.display = "none";
  };

  const setDropZone = (z: HTMLElement | null) => {
    if (dropZone === z) return;
    dropZone?.classList.remove("pb-drop-active");
    dropZone = z;
    dropZone?.classList.add("pb-drop-active");
    if (!z) hideDropIndicator();
  };
  const onDragOver = (e: DragEvent) => {
    // Opt in when the drag carries our MIME (same-origin) OR the admin told us a
    // drag is in progress (cross-origin, where types/data are hidden here).
    if (!e.dataTransfer?.types.includes(DRAG_MIME) && dragPayload == null) return;
    // The add chip must never sit between a drag and its area: a visible chip
    // at the area's bottom edge would swallow the drop (it lives in <body>, so
    // closest([data-pb-area]) misses) and the block silently vanished.
    hideAreaChrome();
    const zone = closestElement(e.target, `[${ATTR.area}]`);
    if (!zone) {
      setDropZone(null);
      dragInsertionIndex = null;
      hideDropIndicator();
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setDropZone(zone);
    const insertion = computeInsertion(zone, e.clientY);
    dragInsertionIndex = insertion.index ?? null;
    showDropIndicator(insertion.lineRect);
  };
  const onDragLeave = (e: DragEvent) => {
    const relatedArea = closestElement(e.relatedTarget, `[${ATTR.area}]`);
    if (!relatedArea || relatedArea !== dropZone) {
      setDropZone(null);
      dragInsertionIndex = null;
      hideDropIndicator();
    }
  };
  const onDragEnd = () => {
    dragPayload = null;
    setDropZone(null);
    dragInsertionIndex = null;
    hideDropIndicator();
  };
  const dropIndex = (zone: HTMLElement, clientY: number): number | null | undefined => {
    const hasClientY = typeof clientY === "number" && !Number.isNaN(clientY);
    if (hasClientY) return computeInsertion(zone, clientY).index;
    return dropZone === zone ? dragInsertionIndex : undefined;
  };
  const postDrop = (zone: HTMLElement, payload: unknown, index: number | null | undefined) => {
    const path = blockPathFor(zone, true);
    post({
      type: "paperboy:drop",
      field: checkAreaValue(zone),
      payload,
      ...(index != null ? { index } : {}),
      ...(path ? { path } : {}),
    });
  };
  const onDrop = (e: DragEvent) => {
    const zone = closestElement(e.target, `[${ATTR.area}]`);
    // Prefer the admin-broadcast payload (works cross-origin); fall back to
    // dataTransfer for same-origin drags.
    let payload: unknown = dragPayload;
    if (payload == null) {
      const raw = e.dataTransfer?.getData(DRAG_MIME);
      if (raw) { try { payload = JSON.parse(raw); } catch { /* ignore */ } }
    }
    const index = zone ? dropIndex(zone, e.clientY) : undefined;
    onDragEnd();
    if (!zone || payload == null) return;
    e.preventDefault();
    postDrop(zone, payload, index);
  };

  // ---- area chrome: name tag + "add block" chip for the hovered area ----
  // ONE fixed-position pair in <body>, tracked to whichever area the pointer is
  // over — never DOM injected INSIDE an area, where it would become a grid/flex
  // item and break the frontend's layout. The dotted outline (CSS above) shows
  // every area's extent; hovering names it and offers the add affordance.
  const areaTag = doc.createElement("div");
  areaTag.className = "pb-area-tag";
  areaTag.setAttribute("aria-hidden", "true"); // decorative — the chip's aria-label names the area for AT
  areaTag.style.display = "none";
  const areaAdd = doc.createElement("button");
  areaAdd.type = "button";
  areaAdd.className = "pb-area-add";
  areaAdd.textContent = "＋ Add block";
  areaAdd.style.display = "none";
  doc.body.appendChild(areaTag);
  doc.body.appendChild(areaAdd);

  let hoveredArea: HTMLElement | null = null;
  let addBlockIndex: number | null = null;
  let lastPointerY: number | undefined;

  const hideAreaChrome = () => {
    hoveredArea = null;
    addBlockIndex = null;
    lastPointerY = undefined;
    areaTag.style.display = "none";
    areaAdd.style.display = "none";
  };
  const positionAreaChrome = (pointerY?: number) => {
    if (!hoveredArea?.isConnected) { hideAreaChrome(); return; }
    if (pointerY !== undefined) lastPointerY = pointerY;
    const r = hoveredArea.getBoundingClientRect();
    // Tag straddles the top-left corner; chip straddles the target seam
    // (both transform-centered in the CSS), so neither covers area content.
    areaTag.style.left = `${Math.max(4, r.x + 8)}px`;
    areaTag.style.top = `${Math.max(10, r.y)}px`;

    const blocks = Array.from(hoveredArea.querySelectorAll<HTMLElement>(`[${ATTR.blockIndex}]`))
      .filter((el) => el.closest(`[${ATTR.area}]`) === hoveredArea);

    if (blocks.length === 0 || lastPointerY === undefined) {
      addBlockIndex = null;
      areaAdd.style.left = `${r.x + r.width / 2}px`;
      areaAdd.style.top = `${Math.min(win.innerHeight - 20, r.y + r.height)}px`;
      return;
    }

    const insertion = computeInsertion(hoveredArea, lastPointerY);
    addBlockIndex = insertion.index ?? null;

    if (insertion.lineRect) {
      areaAdd.style.left = `${insertion.lineRect.x + insertion.lineRect.w / 2}px`;
      areaAdd.style.top = `${Math.min(win.innerHeight - 20, insertion.lineRect.y)}px`;
    } else {
      areaAdd.style.left = `${r.x + r.width / 2}px`;
      areaAdd.style.top = `${Math.min(win.innerHeight - 20, r.y + r.height)}px`;
    }
  };
  const onPointerOver = (e: PointerEvent) => {
    // The chip sits OUTSIDE the area element — hovering it must not count as
    // leaving the area, or it vanishes under the pointer. (The tag can't be a
    // pointer target: it is pointer-events:none.)
    if (e.target === areaAdd) return;
    const area = closestElement(e.target, `[${ATTR.area}]`);
    if (!area) { hideAreaChrome(); return; }
    const changedArea = area !== hoveredArea;
    hoveredArea = area;
    if (changedArea) {
      const areaName = area.getAttribute(ATTR.area) ?? "";
      areaTag.textContent = areaName;
      areaAdd.setAttribute("aria-label", areaName ? `Add block to ${areaName}` : "Add block");
      areaTag.style.display = "";
      areaAdd.style.display = "";
    }
    positionAreaChrome(e.clientY);
  };
  // Leaving the DOCUMENT fires no pointerover anywhere, so without this the
  // chip lingers after the pointer moves into the admin chrome — and a later
  // drop near the area's bottom edge would land on the chip, not the area.
  const onPointerLeaveDoc = () => hideAreaChrome();
  const onAddClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!hoveredArea?.isConnected) return;
    tracked = hoveredArea;
    const r = hoveredArea.getBoundingClientRect();
    const chipRect = areaAdd.getBoundingClientRect();
    const chipY = chipRect.top + chipRect.height / 2;
    const anchorHeight = Math.max(0, Math.min(r.height, chipY - r.top));
    const path = hoveredArea ? blockPathFor(hoveredArea, true) : undefined;
    post({
      type: "paperboy:add-block",
      field: checkAreaValue(hoveredArea),
      rect: { x: r.x, y: r.y, w: r.width, h: anchorHeight },
      ...(addBlockIndex != null ? { index: addBlockIndex } : {}),
      ...(path ? { path } : {}),
    });
  };
  areaAdd.addEventListener("click", onAddClick);

  // ---- track the picked element's rect on scroll/resize; persist scroll ----
  let rafId = 0;
  const onScrollOrResize = () => {
    if (tracked && !tracked.isConnected) tracked = null;
    if ((tracked || hoveredArea) && !rafId) {
      rafId = win.requestAnimationFrame(() => {
        rafId = 0;
        if (tracked) {
          if (!tracked.isConnected) {
            tracked = null;
          } else {
            const { field, blockIndex, rect } = describe(tracked);
            post({ type: "paperboy:rect", field, blockIndex, rect });
          }
        }
        positionAreaChrome(); // keep the hovered area's tag + chip glued to it
      });
    }
    try { win.sessionStorage.setItem(`pb-scroll:${doc.location.pathname}`, String(win.scrollY)); } catch { /* ignore */ }
  };

  // ---- admin → preview: live patch + focus ----
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const applyPatch = (msg: PatchMessage) => {
    // blockIndex (sent for fields inside blocks) scopes the lookup to that
    // block root, so same-named fields in sibling blocks stay untouched. An
    // unresolvable scope falls back to the page-wide lookup (old behavior).
    const scope: ParentNode =
      (msg.blockIndex != null ? doc.querySelector(`[${ATTR.blockIndex}="${msg.blockIndex}"]`) : null) ?? doc;
    const el = scope.querySelector<HTMLElement>(`[${ATTR.field}="${CSS.escape(msg.field)}"]`);
    if (!el) return;
    // oxlint-disable-next-line no-restricted-properties -- applying the admin's rendered HTML is this message's purpose; onMessage has already checked sender window and origin (fromParent)
    if (typeof msg.html === "string") el.innerHTML = msg.html;
    else if (typeof msg.text === "string") el.textContent = msg.text;
    if (tracked && !tracked.isConnected) tracked = el;
    onScrollOrResize();
  };

  const focusedElement = (msg: FocusMessage): HTMLElement | null => {
    // blockIndex scopes the highlight to that block; a field the markup does
    // not tag falls back to flashing the block root itself, so the editor's
    // form always answers with SOME visible anchor on the page.
    // A path names the block exactly (the same steps paperboy:edit reports);
    // blockIndex alone matches the first block with that index on the page.
    const byPath = msg.path?.length ? blockAtPath(msg.path) : undefined;
    if (byPath === null) return null; // the page doesn't have that block (yet)
    const blockEl = byPath ?? (msg.blockIndex != null ? doc.querySelector<HTMLElement>(`[${ATTR.blockIndex}="${msg.blockIndex}"]`) : null);
    const fieldEl = msg.field ? (blockEl ?? doc).querySelector<HTMLElement>(`[${ATTR.field}="${CSS.escape(msg.field)}"]`) : null;
    return fieldEl ?? blockEl;
  };

  const applyFocus = (msg: FocusMessage) => {
    const el = focusedElement(msg);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("pb-focus");
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => el.classList.remove("pb-focus"), 1600);
  };

  const releaseTracked = (msg: RectMessage) => {
    if (msg.rect !== null || !tracked) return;
    const current = describe(tracked);
    const matchesField = msg.field == null || msg.field === current.field;
    const matchesBlock = msg.blockIndex === undefined || msg.blockIndex === current.blockIndex;
    if (!matchesField || !matchesBlock) return;
    tracked = null;
    if (rafId) {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const areaAtPoint = (msg: DragAtMessage | DropAtMessage): HTMLElement | null =>
    closestElement(doc.elementFromPoint(msg.x, msg.y), `[${ATTR.area}]`);

  const highlightDropTarget = (msg: DragAtMessage) => {
    // Cross-origin: the admin caught the drag over its overlay and forwarded
    // the pointer (in our viewport coords). Highlight the content area under it.
    const zone = areaAtPoint(msg);
    setDropZone(zone);
    const insertion = zone ? computeInsertion(zone, msg.y) : {};
    dragInsertionIndex = insertion.index ?? null;
    showDropIndicator(insertion.lineRect);
  };

  const dropAtPoint = (msg: DropAtMessage) => {
    const zone = areaAtPoint(msg);
    const index = zone ? computeInsertion(zone, msg.y).index : undefined;
    onDragEnd();
    if (zone) postDrop(zone, msg.payload, index);
  };

  const onMessage = (e: MessageEvent) => {
    if (!fromParent(e)) return; // sender check BEFORE parsing — see fromParent
    const msg = parsePreviewMessage(e.data);
    if (!msg) return;
    switch (msg.type) {
      case "paperboy:ping":
        // Liveness probe: answer with the same announcement sent at init, so the
        // admin can confirm the bridge is alive at ANY time instead of having to
        // catch that one-shot message (see PingMessage in ./protocol).
        post({ type: "paperboy:preview-ready", version: PROTOCOL_VERSION });
        break;
      case "paperboy:patch":
        applyPatch(msg);
        break;
      case "paperboy:focus":
        applyFocus(msg);
        break;
      case "paperboy:dragsource":
        // The admin started dragging an Assets-pane item — remember the payload so
        // a same-origin drop on a content area works (dataTransfer is hidden
        // cross-origin; the cross-origin path uses drop-at below). Clear the area
        // chip too: no pointer event fires here to do it, and a visible chip would
        // swallow the drop (elementFromPoint in drop-at hits the chip, zone null).
        dragPayload = msg.payload;
        hideAreaChrome();
        hideDropIndicator();
        break;
      case "paperboy:dragend":
        onDragEnd();
        break;
      case "paperboy:rect":
        releaseTracked(msg);
        break;
      case "paperboy:drag-at":
        highlightDropTarget(msg);
        break;
      case "paperboy:drop-at":
        dropAtPoint(msg);
        break;
      default:
        break;
    }
  };

  doc.addEventListener("click", onClick, true); // capture so links don't navigate first
  doc.addEventListener("pointerover", onPointerOver);
  doc.documentElement.addEventListener("pointerleave", onPointerLeaveDoc);
  doc.addEventListener("dragover", onDragOver);
  doc.addEventListener("dragleave", onDragLeave);
  doc.addEventListener("drop", onDrop);
  win.addEventListener("dragend", onDragEnd);
  win.addEventListener("scroll", onScrollOrResize, { passive: true });
  win.addEventListener("resize", onScrollOrResize);
  win.addEventListener("message", onMessage);

  // restore scroll from before the last autosave reload
  try {
    const saved = win.sessionStorage.getItem(`pb-scroll:${doc.location.pathname}`);
    if (saved) win.scrollTo(0, Number(saved));
  } catch { /* ignore */ }

  post({ type: "paperboy:preview-ready", version: PROTOCOL_VERSION });

  const teardown = () => {
    active.delete(doc);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("pointerover", onPointerOver);
    doc.documentElement.removeEventListener("pointerleave", onPointerLeaveDoc);
    doc.removeEventListener("dragover", onDragOver);
    doc.removeEventListener("dragleave", onDragLeave);
    doc.removeEventListener("drop", onDrop);
    win.removeEventListener("dragend", onDragEnd);
    win.removeEventListener("scroll", onScrollOrResize);
    win.removeEventListener("resize", onScrollOrResize);
    win.removeEventListener("message", onMessage);
    if (rafId) {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    tracked = null;
    clearTimeout(focusTimer);
    dragPayload = null;
    dragInsertionIndex = null;
    setDropZone(null);
    hideDropIndicator();
    hideAreaChrome();
    dropIndicator.remove();
    areaAdd.removeEventListener("click", onAddClick);
    areaTag.remove();
    areaAdd.remove();
    style.remove();
    badgeEl?.remove();
    doc.body.classList.remove("pb-editing");
  };
  active.set(doc, { style, teardown });
  return teardown;
}
