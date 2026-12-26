import { Group, Panel } from "react-resizable-panels";
import { ResizeHandle } from "../ui/resize.js";
import type { SplitLayout } from "./useSplitLayout.js";

interface EditorCanvasProps {
  mobile: boolean;
  onPageView: boolean;
  split: SplitLayout;
  formSection: React.ReactNode;
  previewPane: React.ReactNode;
}

/**
 * Canvas + (optional) preview. On phones it's just the full-width form;
 * on desktop a resizable split — drag the divider to give the on-page
 * preview more room. In on-page edit mode the preview takes the WHOLE
 * row (the all-properties form needs no real estate until you exit).
 */
export function EditorCanvas({ mobile, onPageView, split, formSection, previewPane }: EditorCanvasProps) {
  const { splitRef, previewPct, formPct, bandMax, ultrawide, splitLayout } = split;
  if (mobile) return <div className="min-h-0 flex-1">{formSection}</div>;
  if (onPageView && previewPane) {
    return <div className="min-h-0 flex-1 border-l border-line bg-panel">{previewPane}</div>;
  }
  return (
    // TWO wrappers on purpose. The outer one is measured and never capped;
    // the inner one carries the band cap. Measuring the capped element made
    // splitW collapse to the cap, which flipped `ultrawide` back off and
    // lifted it again — a feedback loop that settled differently depending
    // on ResizeObserver timing (caught by screenshotting after measuring).
    <div ref={splitRef} className="flex min-h-0 flex-1">
    <div
      className={`flex min-h-0 flex-1 ${ultrawide ? "mx-auto w-full" : ""}`}
      style={ultrawide ? { maxWidth: bandMax } : undefined}
    >
    <Group orientation="horizontal" defaultLayout={splitLayout.defaultLayout} onLayoutChanged={splitLayout.onLayoutChanged} className="flex min-h-0 flex-1">
      <Panel id="form" defaultSize={String(formPct)} minSize="24" className="min-w-0">
        {formSection}
      </Panel>
      {previewPane && <ResizeHandle />}
      {previewPane && (
        <Panel id="preview" defaultSize={String(previewPct)} minSize="20" className="min-w-0 border-l border-line bg-panel">
          {previewPane}
        </Panel>
      )}
    </Group>
    </div>
    </div>
  );
}
