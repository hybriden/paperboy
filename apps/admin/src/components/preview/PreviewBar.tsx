import { Icon } from "../../lib/icons.js";
import type { PreviewMode } from "./types.js";
import type { Device } from "./useStageScale.js";

const DEVICES: Device[] = ["desktop", "tablet", "mobile"];

export function PreviewBar({
  device,
  setDevice,
  onRefresh,
  toolbarExtra,
  target,
  scale,
  mode,
  location,
}: {
  device: Device;
  setDevice: (d: Device) => void;
  onRefresh: () => void;
  toolbarExtra: React.ReactNode;
  target: number;
  scale: number;
  mode: PreviewMode;
  location: string;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
      <div className="flex rounded-(--radius) bg-line/70 p-0.5" role="group" aria-label="Preview size">
        {DEVICES.map((d) => (
          <button key={d} aria-pressed={device === d} className={`rounded-[calc(var(--radius)-2px)] px-2.5 py-0.5 text-sm capitalize ${device === d ? "bg-panel font-medium text-fg shadow-panel" : "text-muted hover:text-fg"}`}
            onClick={() => setDevice(d)}>{d}</button>
        ))}
      </div>
      <button type="button" className="btn-ghost p-1.5" aria-label="Refresh preview" title="Refresh preview" onClick={onRefresh}><Icon.Refresh width={15} height={15} /></button>
      {toolbarExtra}
      <span className="tnum hidden whitespace-nowrap text-xs text-muted min-[1500px]:inline">{target}px · {Math.round(scale * 100)}%</span>
      <span role="status" className={`ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs ${mode === "edit" ? "text-muted" : "font-medium text-draft"}`}>
        <span className={`h-2 w-2 rounded-full ${mode === "edit" ? "bg-accent" : "bg-draft"}`} />
        {mode === "edit" ? "On-page editing: click an element to edit it" : "Showing drafts"}
      </span>
      <span className="hidden min-w-0 truncate text-xs text-muted min-[1500px]:inline">{location}</span>
    </div>
  );
}
