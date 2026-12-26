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

export function EditorCanvas({ mobile, onPageView, split, formSection, previewPane }: EditorCanvasProps) {
  const { splitRef, previewPct, formPct, bandMax, ultrawide, splitLayout } = split;
  if (mobile) return <div className="min-h-0 flex-1">{formSection}</div>;
  if (onPageView && previewPane) {
    return <div className="min-h-0 flex-1 border-l border-line bg-panel">{previewPane}</div>;
  }
  return (
    // Why: Measuring the width-capped element fed the cap back into the measurement and flipped the layout, so the outer one is measured.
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
