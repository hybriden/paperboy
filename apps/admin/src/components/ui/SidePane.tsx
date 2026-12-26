import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../lib/icons.js";

export function usePinned(key: string, fallback = true): [boolean, () => void] {
  const [pinned, setPinned] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v === "1";
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, pinned ? "1" : "0");
    } catch {
      // Why: Storage can be blocked, and then the pin is just not remembered.
    }
  }, [key, pinned]);
  const toggle = useCallback(() => setPinned((p) => !p), []);
  return [pinned, toggle];
}

export function PinButton({ pinned, onToggle }: { pinned: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={pinned}
      title={pinned ? "Auto-hide this panel" : "Keep this panel open"}
      className={`grid h-7 w-7 place-items-center rounded ${pinned ? "text-fg hover:bg-line/60" : "text-muted hover:bg-line/60"}`}
    >
      {pinned ? <Icon.Pin width={15} height={15} /> : <Icon.PinOff width={15} height={15} />}
    </button>
  );
}

const HIDE_DELAY_MS = 1500;

export function AutoHideRail({
  side,
  label,
  width = 288,
  onPin,
  children,
}: {
  side: "left" | "right";
  label: string;
  width?: number;
  onPin: () => void;
  children: ReactNode;
}) {
  const isLeft = side === "left";
  const [revealed, setRevealed] = useState(false);
  const hideTimer = useRef<number | null>(null);

  const cancelHide = useCallback(() => {
    if (hideTimer.current != null) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);
  const reveal = useCallback(() => {
    cancelHide();
    setRevealed(true);
  }, [cancelHide]);
  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => setRevealed(false), HIDE_DELAY_MS);
  }, [cancelHide]);
  useEffect(() => cancelHide, [cancelHide]);

  return (
    <div
      onMouseEnter={reveal}
      onMouseLeave={scheduleHide}
      className={`relative z-20 flex h-full w-9 shrink-0 flex-col bg-panel ${isLeft ? "border-r border-line" : "border-l border-line"}`}
    >
      <button
        type="button"
        onClick={onPin}
        aria-label={`Show ${label} panel`}
        title={`Show ${label} (click to pin open)`}
        className="flex flex-1 flex-col items-center gap-2 py-3 text-muted hover:bg-line/40 hover:text-fg"
      >
        <Icon.Chevron width={14} height={14} className={isLeft ? "" : "rotate-180"} />
        <span className="text-xs font-medium [writing-mode:vertical-rl]">{label}</span>
      </button>
      <div
        style={{ width }}
        data-side={side}
        data-revealed={revealed}
        className={`pb-flyout absolute top-0 z-30 h-full shadow-panel ${isLeft ? "left-9" : "right-9"}`}
      >
        {children}
      </div>
    </div>
  );
}
