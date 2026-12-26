import { useEffect, useRef, useState } from "react";

export type Device = "desktop" | "tablet" | "mobile";
const WIDTHS: Record<Device, number> = { desktop: 1280, tablet: 834, mobile: 390 };
// Why: Below 1280 the site would switch to its mobile layout, so a narrow pane scales a desktop render down instead.
const DESKTOP_MIN = WIDTHS.desktop;
export const PREVIEW_USEFUL_MAX = 1920;
const HEIGHTS: Record<Device, number> = { desktop: 860, tablet: 1112, mobile: 844 };

export function useStageScale(device: Device) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const pad = 16;
  const vh = HEIGHTS[device];
  const target =
    device === "desktop"
      ? Math.round(Math.min(PREVIEW_USEFUL_MAX, Math.max(DESKTOP_MIN, box.w ? box.w - pad : DESKTOP_MIN)))
      : WIDTHS[device];
  const widthScale = box.w ? (box.w - pad) / target : 1;
  const fitScale = box.w && box.h ? Math.min((box.w - pad) / target, (box.h - pad) / vh) : 1;
  const scale = Math.max(0.1, Math.min(1, device === "desktop" ? widthScale : fitScale));
  const scaledW = target * scale;
  const tx = Math.max(0, (box.w - scaledW) / 2);
  const innerH = device === "desktop" && scale ? box.h / scale : vh;
  return { stageRef, box, target, scale, tx, innerH };
}
