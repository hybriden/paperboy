import type { ContentDetail, ContentTypeDef } from "@paperboy/shared";
import { Icon } from "../../lib/icons.js";
import { publicSiteUrl } from "../PreviewPane.js";
import type { ConfirmApi } from "../ui/confirm.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../ui/menu.js";
import type { DocumentActions } from "./useDocumentActions.js";
import type { ExperimentEntry } from "./useExperimentEntry.js";

interface PublishControlsProps {
  documentId: string;
  locale: string;
  form: ContentDetail;
  type: ContentTypeDef | undefined;
  site: { startPageId: string | null; previewBaseUrl: string } | undefined;
  canEdit: boolean;
  actions: DocumentActions;
  experiments: ExperimentEntry;
  confirm: ConfirmApi;
  onReviewChanges: () => void;
  onSchedule: () => void;
}

export function PublishControls({ documentId, locale, form, type, site, canEdit, actions, experiments, confirm, onReviewChanges, onSchedule }: PublishControlsProps) {
  const { publish, unpublish, discard } = actions;
  const { pageExperiments, setExperimentPanel } = experiments;
  // Publishing is only an ACTION when there is something to publish; the API
  // 409s otherwise ("Nothing to publish (no draft changes)").
  const nothingToPublish = form.status === "published" && !form.hasUnpublishedChanges;
  return (
    // Nothing pending is a REAL state, not a cosmetic one: publishContent
    // answers "Nothing to publish (no draft changes)" with a 409, so a
    // full-emphasis button here could only ever produce an error toast.
    // It drops to the quiet variant and goes inert, which also makes the
    // button agree with the status pill beside it instead of contradicting
    // it. A taken-down page reads as status "draft", so re-publishing it
    // stays available.
    <div className="flex items-stretch">
      <button
        className={`${nothingToPublish ? "btn-inert" : "btn-primary"} rounded-r-none`}
        onClick={() => {
          // Version A of a running test is the PUBLISHED area: publishing
          // mid-test changes the control and mixes two tests in one count.
          const running = pageExperiments.filter((e) => e.status === "running");
          if (!running.length) return publish.mutate();
          const areas = running.map((e) => type?.fields.find((f) => f.name === e.area)?.displayName ?? e.area).join(", ");
          confirm.ask({
            title: "Publish while an A/B test runs?",
            description: `An experiment is running on ${areas}. Its version A is the published area, so if you changed it, visitors in version A see the new content from now on and the results mix two tests. Pause or end the experiment first if that matters, or publish anyway.`,
            confirmLabel: "Publish anyway",
            onConfirm: () => publish.mutate(),
          });
        }}
        disabled={publish.isPending || !canEdit || nothingToPublish}
        title={nothingToPublish ? "Nothing to publish — the live version already matches this draft." : undefined}
      >
        {publish.isPending ? "Publishing…" : "Publish"}
      </button>
      <Menu>
        <MenuTrigger
          className={`${nothingToPublish ? "btn-inert border-l-line" : "btn-primary border-l-accent-fg/25"} rounded-l-none border-l px-1.5`}
          aria-label="More publish actions"
        >
          <Icon.ChevronDown width={15} height={15} />
        </MenuTrigger>
        <MenuContent>
          {form.hasUnpublishedChanges && (
            <>
              <MenuItem onSelect={() => { onReviewChanges(); }}>Review changes…</MenuItem>
              <MenuSeparator />
            </>
          )}
          {pageExperiments.length > 0 && (
            <>
              {pageExperiments.map((e) => (
                <MenuItem key={e.id} onSelect={() => setExperimentPanel({ id: e.id, area: e.area })}>
                  {pageExperiments.length === 1 ? "View experiment" : `View experiment: ${e.name}`}
                </MenuItem>
              ))}
              <MenuSeparator />
            </>
          )}
          {form.status === "published" && form.urlPath != null && (
            <>
              <MenuItem
                onSelect={() =>
                  window.open(publicSiteUrl(site, locale, form.urlPath, documentId), "_blank", "noopener")
                }
              >
                View on site ↗
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          <MenuItem onSelect={() => onSchedule()}>Schedule publish…</MenuItem>
          {form.status === "published" && (
            <>
              <MenuSeparator />
              <MenuItem
                onSelect={() =>
                  confirm.ask({
                    title: "Unpublish this page?",
                    description:
                      "It disappears from the live site immediately. Your content is kept as a draft, so you can publish it again.",
                    confirmLabel: "Unpublish",
                    onConfirm: () => unpublish.mutate(),
                  })
                }
              >
                Unpublish
              </MenuItem>
            </>
          )}
          {/* Only offered when there is a version to revert TO. On a
              never-published page the draft is the only version, so
              discarding it would leave an empty page in the tree — the
              API refuses that, and "Move to trash" is the way out. */}
          {form.hasUnpublishedChanges && (form.status === "published" || form.versionNumber > 1) && (
            <>
              {form.status !== "published" && <MenuSeparator />}
              <MenuItem
                destructive
                onSelect={() =>
                  confirm.ask({
                    title: "Discard draft changes?",
                    description:
                      "This permanently throws away every unpublished edit on this language version and reverts it to the last published version. This cannot be undone.",
                    confirmLabel: "Discard changes",
                    onConfirm: () => discard.mutate(),
                  })
                }
              >
                Discard draft changes
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
    </div>
  );
}
