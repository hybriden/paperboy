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
  widePreview?: boolean;
  mobile?: boolean;
}

const stockQueryFor = (form: ContentDetail): string =>
  [form.name, typeof form.data.heading === "string" ? form.data.heading : ""]
    .filter(Boolean).join(" ").trim().slice(0, 120);

export function Editor({ documentId, locale, setLocale, locales, types, user, onName, widePreview = false, mobile = false }: EditorProps) {
  const nestedOnlyTypeNames = useMemo(() => partTypeNames(types), [types]);
  const toast = useToast();
  const confirm = useConfirm();
  const dialogs = useEditorDialogs();
  const split = useSplitLayout(widePreview);
  const detail = useQuery({
    queryKey: ["content", documentId, locale],
    queryFn: ({ signal }) => api.get(documentId, locale, signal),
  });

  const sharedBlocks = useQuery({ queryKey: ["blocks"], queryFn: ({ signal }) => api.blocks(signal) });

  const site = useQuery({ queryKey: ["site"], queryFn: ({ signal }) => api.site(signal) });
  const previewFrameRef = useRef<HTMLIFrameElement>(null);

  const reviewGate = useQuery({ queryKey: ["agent-review"], queryFn: ({ signal }) => api.agentReview(signal) });

  const type = useMemo(
    () => types.find((t) => t.name === detail.data?.type),
    [types, detail.data?.type],
  );
  const tabs = usePropertyTabs(type, user);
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

  // Why: A failed load never initialises the form, so checking loading first would spin forever and hide the error.
  if (detail.isError) return <EditorLoadError error={detail.error} />;
  if (detail.isLoading || !form) return <EditorSkeleton />;

  const blocks = sharedBlocks.data ?? [];
  const previewOpen = view !== "props" && !mobile;
  const showSchedule = () => dialogs.setShowSchedule(true);

  return (
    <StockQueryContext.Provider value={stockQueryFor(form)}>
    <div className="flex h-full flex-col">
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
