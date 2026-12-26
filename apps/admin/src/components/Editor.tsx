import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { type ContentDetail, type ContentTypeDef, type Locale, partTypeNames, type SessionUser } from "@paperboy/shared";
import { api } from "../lib/api.js";
import { useAiEnabled } from "../lib/useAiStatus.js";
import { BasicInfoRow } from "./editor/BasicInfoRow.js";
import { EditorBanners } from "./editor/EditorBanners.js";
import { EditorCanvas } from "./editor/EditorCanvas.js";
import { EditorDialogs } from "./editor/EditorDialogs.js";
import { EditorPreview } from "./editor/EditorPreview.js";
import { EditorToolbar } from "./editor/EditorToolbar.js";
import { EditorLoadError, EditorSkeleton } from "./editor/LoadStates.js";
import { PropertyForm } from "./editor/PropertyForm.js";
import { useBlockPath } from "./editor/useBlockPath.js";
import { useDocumentActions } from "./editor/useDocumentActions.js";
import { useDocumentForm } from "./editor/useDocumentForm.js";
import { useEditorDialogs } from "./editor/useEditorDialogs.js";
import { useEditorView } from "./editor/useEditorView.js";
import { useExperimentEntry } from "./editor/useExperimentEntry.js";
import { useOnPageEditing } from "./editor/useOnPageEditing.js";
import { usePreviewMessages } from "./editor/usePreviewMessages.js";
import { usePreviewTarget } from "./editor/usePreviewTarget.js";
import { usePropertyTabs } from "./editor/usePropertyTabs.js";
import { useSplitLayout } from "./editor/useSplitLayout.js";
import { useTranslateOffer } from "./editor/useTranslateOffer.js";
import { useWritingAssistant } from "./editor/useWritingAssistant.js";
import { StockQueryContext } from "./MediaLibrary.js";
import type { PreviewMode } from "./PreviewPane.js";
import { useConfirm } from "./ui/confirm.js";
import { useToast } from "./ui/toast.js";

interface EditorProps {
  documentId: string;
  locale: string;
  setLocale: (l: string) => void;
  locales: Locale[];
  types: ContentTypeDef[];
  user: SessionUser;
  onName?: (name: string | null) => void;
  /** When the assets pane is hidden, bias the freed width to the preview (not the form). */
  widePreview?: boolean;
  /** Phone layout: single full-width column, no live-preview split. */
  mobile?: boolean;
}

// Seed image pickers' stock search with the page subject (name + heading).
const stockQueryFor = (form: ContentDetail): string =>
  [form.name, typeof form.data.heading === "string" ? form.data.heading : ""]
    .filter(Boolean).join(" ").trim().slice(0, 120);

export function Editor({ documentId, locale, setLocale, locales, types, user, onName, widePreview = false, mobile = false }: EditorProps) {
  const nestedOnlyTypeNames = useMemo(() => partTypeNames(types), [types]);
  const toast = useToast();
  // Irreversible actions go through this. `MenuItem destructive` is styling only,
  // so trash/unpublish/discard were each one click from destroying work.
  const confirm = useConfirm();
  const dialogs = useEditorDialogs();
  const split = useSplitLayout(widePreview);
  const detail = useQuery({
    queryKey: ["content", documentId, locale],
    queryFn: ({ signal }) => api.get(documentId, locale, signal),
  });

  // Same key + shape as the asset pane (BlockSummary[]) — sharing the key with a
  // different shape would let one consumer overwrite the other's cache.
  const sharedBlocks = useQuery({ queryKey: ["blocks"], queryFn: ({ signal }) => api.blocks(signal) });

  // Site config (preview base URL + start page) for the "View on site" shortcut.
  // Same query key as PreviewPane, so the request is shared, not duplicated.
  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  // The preview iframe (mounted by PreviewPane). Inbound bridge messages are
  // authenticated against ITS window, not just the preview origin — that
  // origin is the public site, which any page there can post from.
  const previewFrameRef = useRef<HTMLIFrameElement>(null);

  // The agent-review gate (Settings → Agent access). The "Needs review" badge is the
  // visible side of this gate, so it only shows when review is actually required.
  // Same query key as the settings panel, so the request is shared.
  const reviewGate = useQuery({ queryKey: ["agent-review"], queryFn: ({ signal }) => api.agentReview(signal) });

  const type = useMemo(
    () => types.find((t) => t.name === detail.data?.type),
    [types, detail.data?.type],
  );
  const tabs = usePropertyTabs(type, user);
  /**
   * Property filter. Empty = the pane behaves exactly as it always did, showing
   * the open group; non-empty = matches from EVERY group, captioned.
   *
   * Additive on purpose: the tab strip keeps working, and nobody has to learn a
   * new way to reach the fields they already know where to find.
   */
  const [fieldQuery, setFieldQuery] = useState("");

  const canEdit = user.permissions.includes("content.update");
  const canPublish = user.permissions.includes("content.publish");
  const aiEnabled = useAiEnabled();

  const previewTarget = usePreviewTarget({ documentId, locale, isBlock: detail.data?.kind === "block" });
  const borrowsPage = !!previewTarget.previewPage;
  const onPage = useOnPageEditing({ previewFrameRef, site: site.data });
  const editorView = useEditorView({ type, borrowsPage, closeOverlay: onPage.closeOpe });
  const { view, blockFrame } = editorView;
  const experiments = useExperimentEntry({ documentId, locale, previewable: editorView.previewable });
  const externalPreview = (blockFrame && borrowsPage) || !!experiments.forcedArm;
  // ---- On-page edit (Optimizely-style OPE) ----------------------------------
  // Derived from the view: in "onpage" the preview clicks open anchored overlay
  // editors; in "split" they focus the sidebar field (classic side-by-side).
  const opeMode: PreviewMode = view === "onpage" && !experiments.forcedArm ? "edit" : "inspect";

  const doc = useDocumentForm({ documentId, locale, user, type, serverCopy: detail.data, onName, showGroup: tabs.setTab, onSaved: onPage.refreshAfterSave });
  const { form } = doc;
  const { blockPath, setBlockPath } = useBlockPath(form);
  const actions = useDocumentActions({ documentId, locale, doc });
  const assistant = useWritingAssistant({ type, doc, canEdit });
  const offer = useTranslateOffer({ documentId, locale, locales, type, serverCopy: detail.data, doc, aiEnabled });
  usePreviewMessages({
    previewFrameRef,
    site: site.data,
    session: { externalPreview, standalone: blockFrame && !externalPreview, canEdit, opeMode },
    type,
    types,
    nestedOnlyTypeNames,
    toast,
    doc,
    overlay: onPage,
    showGroup: tabs.setTab,
    openBlock: setBlockPath,
  });

  // Error first: on a failed load `form` never initialises, so the loading
  // check would swallow the error and spin forever (e.g. a deleted document).
  if (detail.isError) return <EditorLoadError error={detail.error} />;
  if (detail.isLoading || !form) return <EditorSkeleton />;

  const blocks = sharedBlocks.data ?? [];
  // Live preview is a desktop-only split pane; never open it on phones.
  const previewOpen = view !== "props" && !mobile;
  const showSchedule = () => dialogs.setShowSchedule(true);

  return (
    <StockQueryContext.Provider value={stockQueryFor(form)}>
    <div className="flex h-full flex-col">
      {/* Workflow toolbar */}
      <EditorToolbar
        documentId={documentId}
        locale={locale}
        setLocale={setLocale}
        locales={locales}
        user={user}
        type={type}
        site={site.data}
        form={form}
        saveState={doc.saveState}
        reviewRequired={reviewGate.data?.required ?? false}
        aiEnabled={aiEnabled}
        mobile={mobile}
        borrowsPage={borrowsPage}
        actions={actions}
        assistant={assistant}
        editorView={editorView}
        experiments={experiments}
        dialogs={dialogs}
        confirm={confirm}
      />
      <EditorBanners form={form} doc={doc} offer={offer} locale={locale} locales={locales} aiEnabled={aiEnabled} canEdit={canEdit} canPublish={canPublish} onEditSchedule={showSchedule} />
      <BasicInfoRow form={form} type={type} patch={doc.patch} canEdit={canEdit} usage={previewTarget.usage} onShowReferences={() => dialogs.setShowReferences(true)} />
      <EditorCanvas
        mobile={mobile}
        onPageView={view === "onpage"}
        split={split}
        formSection={
          <PropertyForm
            documentId={documentId}
            user={user}
            type={type}
            types={types}
            sharedBlocks={blocks}
            form={form}
            doc={doc}
            canEdit={canEdit}
            tabs={tabs}
            fieldQuery={fieldQuery}
            setFieldQuery={setFieldQuery}
            blockPath={blockPath}
            setBlockPath={setBlockPath}
            onActivate={onPage.activateProp}
            experiments={experiments}
            locale={locale}
          />
        }
        previewPane={
          previewOpen ? (
            <EditorPreview
              frameRef={previewFrameRef}
              documentId={documentId}
              locale={locale}
              type={type}
              types={types}
              sharedBlocks={blocks}
              form={form}
              doc={doc}
              canEdit={canEdit}
              onPage={onPage}
              opeMode={opeMode}
              blockFrame={blockFrame}
              externalPreview={externalPreview}
              previewTarget={previewTarget}
              experiments={experiments}
            />
          ) : null
        }
      />
      <EditorDialogs documentId={documentId} locale={locale} type={type} types={types} sharedBlocks={blocks} form={form} doc={doc} canEdit={canEdit} dialogs={dialogs} experiments={experiments} />
      {confirm.dialog}
    </div>
    </StockQueryContext.Provider>
  );
}
