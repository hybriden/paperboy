import { useEffect, useRef, useState } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { PREVIEW_USEFUL_MAX } from "../PreviewPane.js";

export type SplitLayout = ReturnType<typeof useSplitLayout>;

export function useSplitLayout(widePreview: boolean) {
  const splitRef = useRef<HTMLDivElement>(null);
  // Why: A Panel reads defaultSize only at mount, when a width measured in an effect is still 0, so it is seeded synchronously.
  const [splitW, setSplitW] = useState(() => (typeof window === "undefined" ? 0 : window.innerWidth));
  useEffect(() => {
    const el = splitRef.current;
    if (!el) return;
    const measure = () => setSplitW(el.clientWidth || window.innerWidth);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  const previewPct = widePreview ? 68 : 58;
  const formPct = 100 - previewPct;
  const bandMax = Math.round((PREVIEW_USEFUL_MAX + 24) / (previewPct / 100));
  const ultrawide = splitW > bandMax;

  const splitLayout = useDefaultLayout({ id: `paperboy-editor-split-${widePreview ? "w" : "n"}` });
  return { splitRef, previewPct, formPct, bandMax, ultrawide, splitLayout };
}
