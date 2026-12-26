import type { ContentDetail, Locale } from "@paperboy/shared";
import { Icon } from "../../lib/icons.js";
import type { DocumentForm } from "./useDocumentForm.js";
import type { TranslateOffer } from "./useTranslateOffer.js";

interface EditorBannersProps {
  form: ContentDetail;
  doc: DocumentForm;
  offer: TranslateOffer;
  locale: string;
  locales: Locale[];
  aiEnabled: boolean | undefined;
  canEdit: boolean;
  canPublish: boolean;
  onEditSchedule: () => void;
}

export function EditorBanners({ form, doc, offer, locale, locales, aiEnabled, canEdit, canPublish, onEditSchedule }: EditorBannersProps) {
  return (
    <>
      {doc.stashed && <StashedBanner doc={doc} />}
      {doc.conflict && <ConflictBanner onReload={doc.reloadAfterConflict} />}
      {offer.offered && <TranslateBanner offer={offer} locale={locale} locales={locales} aiEnabled={aiEnabled} canEdit={canEdit} onDismiss={() => doc.setHideTranslateOffer(true)} />}
      {(form.publishAt || form.expireAt) && <ScheduleBanner form={form} canPublish={canPublish} onEdit={onEditSchedule} />}
    </>
  );
}

/**
 * Edits that were on screen when this editor was torn down mid-save (a
 * sign-out in another tab) — the editor chooses whether to put them back.
 */
function StashedBanner({ doc }: { doc: DocumentForm }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-accent/10 px-4 py-2 text-sm">
      <span className="text-fg">
        <strong>You have unsaved changes from before you were signed out.</strong> Restore them to keep editing, or discard them.
      </span>
      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          className="btn-primary px-3 py-1 text-xs"
          onClick={() => {
            const edits = doc.takeStashed();
            if (edits) doc.patch((prev) => ({ ...prev, name: edits.name, slug: edits.slug, displayInNav: edits.displayInNav, data: edits.data }));
          }}
        >
          Restore my changes
        </button>
        <button
          type="button"
          className="btn-subtle px-3 py-1 text-xs"
          onClick={() => doc.takeStashed()}
        >
          Discard
        </button>
      </div>
    </div>
  );
}

/**
 * Concurrent-edit conflict. Deliberately NOT auto-reloading: the editor's
 * own unsaved text is still on screen and reloading would destroy it. They
 * get told what happened, and choose when to take the other version.
 */
function ConflictBanner({ onReload }: { onReload: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-danger/10 px-4 py-2 text-sm"
    >
      <span className="text-fg">
        <strong>Someone else changed this page while you were editing.</strong> Your changes are still here but are{" "}
        <strong>not being saved</strong> — copy anything you need, then reload to get their version.
      </span>
      <button
        type="button"
        className="btn-subtle"
        onClick={onReload}
      >
        Reload their version
      </button>
    </div>
  );
}

/** Untranslated-locale → offer an AI translation seeded from any locale with content */
function TranslateBanner({ offer, locale, locales, aiEnabled, canEdit, onDismiss }: { offer: TranslateOffer; locale: string; locales: Locale[]; aiEnabled: boolean | undefined; canEdit: boolean; onDismiss: () => void }) {
  const { translate, sourceLocale } = offer;
  const localeName = (code: string | null) => locales.find((l) => l.code === code)?.displayName ?? code;
  const idleLabel = `${aiEnabled ? "Translate" : "Copy"} from ${localeName(sourceLocale)}`;
  const busyLabel = aiEnabled ? "Translating…" : "Copying…";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-accent/10 px-4 py-2 text-sm">
      <span className="text-fg">
        Not translated to <strong>{localeName(locale)}</strong> yet.
      </span>
      <div className="ml-auto flex items-center gap-2">
        {canEdit && (
          <button className="btn-primary px-3 py-1 text-xs" disabled={translate.isPending} onClick={() => translate.mutate()}>
            {translate.isPending ? busyLabel : idleLabel}
          </button>
        )}
        <button className="btn-subtle px-3 py-1 text-xs" onClick={onDismiss}>
          Start blank
        </button>
      </div>
    </div>
  );
}

/** Scheduled publish / expiry banner */
function ScheduleBanner({ form, canPublish, onEdit }: { form: ContentDetail; canPublish: boolean; onEdit: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-accent/5 px-4 py-1.5 text-xs">
      {form.publishAt && (
        <span className="inline-flex items-center gap-1.5 font-medium text-accent-700">
          <Icon.History width={13} height={13} /> Scheduled to publish {new Date(form.publishAt).toLocaleString()}
        </span>
      )}
      {form.expireAt && (
        <span className="inline-flex items-center gap-1.5 text-muted">
          Expires {new Date(form.expireAt).toLocaleString()}
        </span>
      )}
      {canPublish && (
        <button className="ml-auto btn-subtle px-2 py-0.5 text-xs" onClick={onEdit}>Edit schedule…</button>
      )}
    </div>
  );
}
