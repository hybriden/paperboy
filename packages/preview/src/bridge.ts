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
  target?: Window;
  doc?: Document;
  accent?: string;
  badge?: boolean;
  parentOrigin?: string | string[];
}

const EDITABLE = `[${ATTR.field}],[${ATTR.blockIndex}]`;

// Why: CSP sources such as cms.example.com are not origins, and postMessage throws on them.
function parentOrigins(input: string | string[] | undefined): string[] | null {
  if (input === undefined) return null;
  const out: string[] = [];
  for (const entry of [input].flat()) {
    let origin = "null";
    try {
      origin = new URL(entry).origin;
    } catch {
      // Why: An entry that isn't a URL is dropped like any other unusable origin.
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

// Why: A second init would stack its listeners and post every click twice.
const active = new WeakMap<Document, { style: HTMLStyleElement; teardown: () => void }>();

export function initPreviewBridge(options: PreviewBridgeOptions = {}): () => void {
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
  // Why: Firefox does not report ancestorOrigins, so the message goes to every listed origin and the browser drops a mismatch.
  const ancestor = options.target ? undefined : win.location?.ancestorOrigins?.[0];
  const postOrigins = outboundOrigins(allowed, ancestor);
  const post = (message: unknown): void => {
    for (const origin of postOrigins) target?.postMessage(message, origin);
  };

  // Why: A patch sets innerHTML, and any page can open the preview and post to it, so the sender's window must be the parent.
  const fromParent = (e: MessageEvent): boolean => {
    if (e.source !== target) return false;
    if (allowed && !allowed.includes(e.origin)) return false;
    return true;
  };

  const style = doc.createElement("style");
  style.dataset.pbBridge = "";
  // Why: The rules have equal specificity, so their order decides: area outlines first, the drop highlight last.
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

  let tracked: HTMLElement | null = null;

  const editableFrom = (t: EventTarget | null): HTMLElement | null => closestElement(t, EDITABLE);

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
    if (!node || node.nodeType !== 3 || !el.contains(node)) return null;
    const text = node.nodeValue;
    if (!text?.trim()) return null;
    const start = Math.max(0, off - 80);
    return { snippet: text.slice(start, off + 80), offset: off - start };
  };

  const onClick = (e: MouseEvent) => {
    const el = editableFrom(e.target);
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    tracked = el;
    post({ type: "paperboy:edit", ...describe(el), click: { x: e.clientX, y: e.clientY }, caret: caretAt(e, el) });
  };

  // Why: Browsers hide drag data from a cross-origin iframe, so the admin sends the payload in a message.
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
    if (!e.dataTransfer?.types.includes(DRAG_MIME) && dragPayload == null) return;
    // Why: A visible add chip lies outside the area in the DOM and would swallow the drop.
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
    let payload: unknown = dragPayload;
    if (payload == null) {
      const raw = e.dataTransfer?.getData(DRAG_MIME);
      if (raw) { try { payload = JSON.parse(raw); } catch { /* Why: Drag data from elsewhere may not be JSON, and the raw value cannot be used. */ } }
    }
    const index = zone ? dropIndex(zone, e.clientY) : undefined;
    onDragEnd();
    if (!zone || payload == null) return;
    e.preventDefault();
    postDrop(zone, payload, index);
  };

  // Why: The chrome sits in the body because an element inside an area would become a grid or flex item and break the layout.
  const areaTag = doc.createElement("div");
  areaTag.className = "pb-area-tag";
  areaTag.setAttribute("aria-hidden", "true");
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
    // Why: The chip sits outside the area, so hovering it must not count as leaving the area.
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
  // Why: Leaving the document fires no pointerover, so the chip would linger and catch a later drop.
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
        positionAreaChrome();
      });
    }
    try { win.sessionStorage.setItem(`pb-scroll:${doc.location.pathname}`, String(win.scrollY)); } catch { /* Why: Storage can be blocked, and then only the scroll position is lost. */ }
  };

  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const applyPatch = (msg: PatchMessage) => {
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
    const byPath = msg.path?.length ? blockAtPath(msg.path) : undefined;
    if (byPath === null) return null;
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
    if (!fromParent(e)) return;
    const msg = parsePreviewMessage(e.data);
    if (!msg) return;
    switch (msg.type) {
      case "paperboy:ping":
        // Why: The admin may miss the message sent at init, so it must be able to ask again at any time.
        post({ type: "paperboy:preview-ready", version: PROTOCOL_VERSION });
        break;
      case "paperboy:patch":
        applyPatch(msg);
        break;
      case "paperboy:focus":
        applyFocus(msg);
        break;
      case "paperboy:dragsource":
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

  doc.addEventListener("click", onClick, true); // Why: Capture runs before the page's own handlers, so links don't navigate first.
  doc.addEventListener("pointerover", onPointerOver);
  doc.documentElement.addEventListener("pointerleave", onPointerLeaveDoc);
  doc.addEventListener("dragover", onDragOver);
  doc.addEventListener("dragleave", onDragLeave);
  doc.addEventListener("drop", onDrop);
  win.addEventListener("dragend", onDragEnd);
  win.addEventListener("scroll", onScrollOrResize, { passive: true });
  win.addEventListener("resize", onScrollOrResize);
  win.addEventListener("message", onMessage);

  try {
    const saved = win.sessionStorage.getItem(`pb-scroll:${doc.location.pathname}`);
    if (saved) win.scrollTo(0, Number(saved));
  } catch { /* Why: Storage can be blocked, and then the page just starts at the top. */ }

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
