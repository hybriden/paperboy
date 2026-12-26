import { DRAG_MIME, dragAtMessage, dropAtMessage } from "@paperboycms/preview/protocol";

/**
 * Drop catcher: a cross-origin preview iframe can't receive the parent's
 * drag events, so while a block is being dragged we overlay the stage,
 * accept the drop here, and forward the pointer (in iframe coords) to
 * the bridge to hit-test + insert. Only present during a drag.
 */
export function DropCatcher({
  payload: dragged,
  stageRef,
  tx,
  scale,
  postToPreview,
  onDropped,
}: {
  payload: unknown;
  stageRef: React.RefObject<HTMLDivElement | null>;
  tx: number;
  scale: number;
  postToPreview: (message: unknown) => void;
  onDropped: () => void;
}) {
  return (
    <div
      className="absolute inset-0 z-20"
      style={{ cursor: "copy" }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        const r = stageRef.current?.getBoundingClientRect();
        if (r) postToPreview(dragAtMessage((e.clientX - r.left - tx) / scale, (e.clientY - r.top) / scale));
      }}
      onDrop={(e) => {
        e.preventDefault();
        const r = stageRef.current?.getBoundingClientRect();
        let payload: unknown = dragged;
        const raw = e.dataTransfer.getData(DRAG_MIME);
        if (raw) { try { payload = JSON.parse(raw); } catch { /* fall back to broadcast payload */ } }
        if (r) postToPreview(dropAtMessage((e.clientX - r.left - tx) / scale, (e.clientY - r.top) / scale, payload));
        onDropped();
      }}
    >
      <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full bg-accent px-3 py-1 text-xs font-medium text-white shadow-panel">
        Drop onto a content area to add the block
      </div>
    </div>
  );
}
