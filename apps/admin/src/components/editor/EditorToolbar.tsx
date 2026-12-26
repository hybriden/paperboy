import type { ContentDetail, ContentTypeDef, Locale, SessionUser } from "@paperboy/shared";
import { Icon } from "../../lib/icons.js";
import type { ConfirmApi } from "../ui/confirm.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../ui/menu.js";
import { AgentReviewBadge } from "./AgentReviewBadge.js";
import { PublishControls } from "./PublishControls.js";
import { SaveIndicator } from "./SaveIndicator.js";
import type { SaveState } from "./save-state.js";
import type { DocumentActions } from "./useDocumentActions.js";
import type { EditorDialogState } from "./useEditorDialogs.js";
import type { EditorViewState } from "./useEditorView.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";
import type { WritingAssistant } from "./useWritingAssistant.js";
import { ViewSwitch } from "./ViewSwitch.js";

interface EditorToolbarProps {
  documentId: string;
  locale: string;
  setLocale: (l: string) => void;
  locales: Locale[];
  user: SessionUser;
  type: ContentTypeDef | undefined;
  site: { startPageId: string | null; previewBaseUrl: string } | undefined;
  form: ContentDetail;
  saveState: SaveState;
  reviewRequired: boolean;
  aiEnabled: boolean | undefined;
  mobile: boolean;
  borrowsPage: boolean;
  actions: DocumentActions;
  assistant: WritingAssistant;
  editorView: EditorViewState;
  experiments: ExperimentEntry;
  dialogs: EditorDialogState;
  confirm: ConfirmApi;
}

export function EditorToolbar(props: EditorToolbarProps) {
  const { locale, setLocale, locales, user, form, actions, assistant, dialogs, confirm, mobile } = props;
  const canEdit = user.permissions.includes("content.update");
  const canCreate = user.permissions.includes("content.create");
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-panel px-4 py-1.5">
      <div className="flex items-center gap-2">
        <AgentReviewBadge form={form} reviewRequired={props.reviewRequired} canEdit={canEdit} approve={actions.approve} />
        <SaveIndicator state={props.saveState} />
      </div>

      {/* Language selector */}
      <label className="ml-2 flex items-center gap-1.5 text-sm text-muted">
        <Icon.Globe width={16} height={16} />
        <select
          className="field-input-dense w-auto"
          value={locale}
          onChange={(e) => setLocale(e.target.value)}
          aria-label="Language"
        >
          {locales.map((l) => (
            <option key={l.code} value={l.code}>{l.displayName}{l.isDefault ? " (default)" : ""}</option>
          ))}
        </select>
      </label>

      <div className="ml-auto flex items-center gap-2">
        {(assistant.available || canCreate) && props.aiEnabled && !mobile && (
          <AssistantMenu assistant={assistant} canCreate={canCreate} onBrief={() => dialogs.setShowBrief(true)} />
        )}
        <ActionsMenu canCreate={canCreate} canDelete={user.permissions.includes("content.delete")} actions={actions} dialogs={dialogs} confirm={confirm} />
        {!mobile && <ViewSwitch editorView={props.editorView} borrowsPage={props.borrowsPage} />}
        {/* The state and the button that changes it are ONE decision, so they sit
            together. This pill used to live at the far left of the toolbar,
            ~900px from Publish. */}
        <StatusPill form={form} />
        {user.permissions.includes("content.publish") && (
          <PublishControls
            documentId={props.documentId}
            locale={locale}
            form={form}
            type={props.type}
            site={props.site}
            canEdit={canEdit}
            actions={actions}
            experiments={props.experiments}
            confirm={confirm}
            onReviewChanges={() => dialogs.openVersions("review")}
            onSchedule={() => dialogs.setShowSchedule(true)}
          />
        )}
      </div>
    </div>
  );
}

function StatusPill({ form }: { form: ContentDetail }) {
  const live = form.status === "published" && !form.hasUnpublishedChanges;
  const publishedLabel = form.hasUnpublishedChanges ? "Published · changes" : "Published";
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm ${live ? "text-muted" : "font-medium text-draft"}`}>
      <span className={`h-2 w-2 rounded-full ${live ? "bg-published" : "bg-draft"}`} />
      {form.status === "published" ? publishedLabel : "Draft"}
    </span>
  );
}

function AssistantMenu({ assistant, canCreate, onBrief }: { assistant: WritingAssistant; canCreate: boolean; onBrief: () => void }) {
  return (
    <Menu>
      {/* The writing assistant polishes copy, writes headlines and
          standfirsts, and drafts on a brief. */}
      <MenuTrigger className="btn-subtle" aria-label="Writing assistant" disabled={assistant.isPending}>
        <Icon.Edit width={14} height={14} aria-hidden /> <span className="hidden min-[1500px]:inline">{assistant.isPending ? "Working…" : "Writing assistant"}</span>
      </MenuTrigger>
      <MenuContent>
        {canCreate && (
          <MenuItem onSelect={() => onBrief()}>Build from brief…</MenuItem>
        )}
        {canCreate && assistant.available && <MenuSeparator />}
        {assistant.hasTitle && assistant.hasDescription && (
          <MenuItem onSelect={assistant.suggestBoth}>Generate SEO title + description</MenuItem>
        )}
        {assistant.hasTitle && <MenuItem onSelect={assistant.suggestTitle}>Generate SEO title</MenuItem>}
        {assistant.hasDescription && <MenuItem onSelect={assistant.suggestDescription}>Generate SEO description</MenuItem>}
      </MenuContent>
    </Menu>
  );
}

function ActionsMenu({ canCreate, canDelete, actions, dialogs, confirm }: { canCreate: boolean; canDelete: boolean; actions: DocumentActions; dialogs: EditorDialogState; confirm: ConfirmApi }) {
  return (
    <Menu>
      <MenuTrigger className="btn-subtle px-2" aria-label="Content actions">
        <Icon.Dots width={16} height={16} />
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => dialogs.openVersions("history")}>Version history…</MenuItem>
        <MenuItem onSelect={() => dialogs.setShowReferences(true)}>Used on…</MenuItem>
        {canCreate && <MenuItem onSelect={() => actions.duplicate.mutate()}>Duplicate</MenuItem>}
        {canDelete && (
          <>
            <MenuSeparator />
            <MenuItem
              destructive
              onSelect={() =>
                confirm.ask({
                  title: "Move to trash?",
                  description:
                    "This unpublishes the page and its whole subtree, so it disappears from the live site immediately. You can restore it from Trash.",
                  confirmLabel: "Move to trash",
                  onConfirm: () => actions.trash.mutate(),
                })
              }
            >
              Move to trash
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
