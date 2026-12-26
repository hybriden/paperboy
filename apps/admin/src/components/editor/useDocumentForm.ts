import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ContentDetail, ContentTypeDef, SessionUser } from "@paperboy/shared";
import { api, ApiError } from "../../lib/api.js";
import { clearUnsaved, readUnsaved, stashUnsaved, type UnsavedEdits } from "../../lib/unsaved-stash.js";
import { useToast } from "../ui/toast.js";
import { hasUnsaved, type SaveState } from "./save-state.js";

interface DocumentFormInput {
  documentId: string;
  locale: string;
  user: SessionUser;
  type: ContentTypeDef | undefined;
  serverCopy: ContentDetail | undefined;
  onName: ((name: string | null) => void) | undefined;
  showGroup: (group: string) => void;
  onSaved: () => void;
}

export type DocumentForm = ReturnType<typeof useDocumentForm>;

export function useDocumentForm({ documentId, locale, user, type, serverCopy, onName, showGroup, onSaved }: DocumentFormInput) {
  const qc = useQueryClient();
  const toast = useToast();
  // ----- local working copy + save state machine -----
  const [form, setForm] = useState<ContentDetail | null>(null);
  // Per-field validation messages from the last rejected save/publish, keyed by
  // field name, shown inline beneath the offending field.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // A save was refused because another editor (or an MCP agent) changed this
  // draft first. Sticky until reloaded or saved successfully — autosave keeps
  // retrying and would otherwise flash a toast the editor never connects to
  // "nothing I type is being stored any more".
  const [conflict, setConflict] = useState(false);
  // Edits kept from an editor that was torn down mid-save (a sign-out in another
  // tab) — offered back when this variant opens again.
  const [stashed, setStashed] = useState<UnsavedEdits | null>(null);
  // saveState for the unmount cleanup, whose closure is from the first render.
  const saveStateRef = useRef<SaveState>("idle");
  useEffect(() => {
    saveStateRef.current = saveState;
  }, [saveState]);
  const [hideTranslateOffer, setHideTranslateOffer] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formRef = useRef<ContentDetail | null>(null);
  // The save chain: at most one save is in flight, and the next one starts from
  // formRef AFTER the previous one's onSuccess advanced the revision. Two saves
  // in flight at once both carried the pre-save revision, so the second was
  // refused with a 409 against the editor's OWN first save.
  const saveChain = useRef<Promise<unknown> | null>(null);
  // Holds not-yet-persisted edits; null once a save has been initiated for them.
  const pendingRef = useRef<ContentDetail | null>(null);
  // Tracks which (document, locale) the working copy belongs to, so we only
  // re-initialise the form on a genuine switch — never on a same-variant refetch.
  const loadedKey = useRef<string | null>(null);
  const variantKey = `${documentId}:${locale}`;

  useEffect(() => {
    formRef.current = form;
  }, [form]);

  // On unmount (e.g. switching language/page): cancel the debounce and FLUSH any
  // pending edits with a fire-and-forget save, so unsaved work is never lost.
  // Until that save (or the one already in flight) lands, the edits are also
  // kept in this tab's sessionStorage: when the unmount is the app falling back
  // to the Login screen (a sign-out in another tab), every save fails with 401
  // and the stash is the only copy left.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      const p = pendingRef.current;
      const latest = formRef.current;
      const unsaved = hasUnsaved(saveStateRef.current);
      if (unsaved && latest) {
        stashUnsaved(user.id, documentId, locale, { name: latest.name, slug: latest.slug, displayInNav: latest.displayInNav, data: latest.data });
      }
      let landed: Promise<unknown> = saveChain.current ?? Promise.resolve();
      if (p) {
        // After any save still in flight, so it carries the revision that save
        // advanced to (read from formRef when it actually runs).
        landed = landed
          .catch(() => undefined)
          .then(() =>
            api
              // Revision-checked like every other save. Nobody is left to see a 409
              // here, so this trades the departing editor's last sub-second of typing
              // for not silently overwriting a colleague's whole save — the strictly
              // smaller loss, and the only one of the two that is recoverable.
              .update(documentId, locale, {
                name: p.name,
                slug: p.slug,
                displayInNav: p.displayInNav,
                data: p.data,
                revision: formRef.current?.revision ?? p.revision,
              }),
          )
          // Keep the cached copy authoritative, as a normal save does: coming
          // straight back re-seeds the editor from this cache, and a stale copy
          // put the old text on screen with the old revision — so the next edit
          // was refused as a conflict with this very save.
          .then((updated) => qc.setQueryData(["content", documentId, locale], updated));
        pendingRef.current = null;
      }
      if (unsaved) landed.then(() => clearUnsaved(user.id, documentId, locale), () => undefined);
    };
    // documentId/locale are constant for this mount (Shell remounts on change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initialise the working copy from the server when the variant changes
  // (mount, or switching document/locale). Same-variant refetches do NOT reset
  // the form, so an in-flight autosave is never clobbered by a stale fetch.
  useEffect(() => {
    if (serverCopy && loadedKey.current !== variantKey) {
      loadedKey.current = variantKey;
      setStashed(readUnsaved(user.id, documentId, locale));
      setForm(serverCopy);
      formRef.current = serverCopy;
      // The server's copy is the working copy now ("Reload their version" lands
      // here): edits a failed save left pending must not be flushed over it.
      pendingRef.current = null;
      setSaveState("idle");
      setHideTranslateOffer(false);
    }
  }, [serverCopy, variantKey, user.id, documentId, locale]);

  // Report the document name up for the breadcrumb / tab title.
  useEffect(() => {
    if (form) onName?.(form.name);
  }, [form, onName]);

  /** Map a rejected save/publish (an ApiError carrying `fields`) onto the inline
   *  per-field errors and jump to the first offending field (switch to its group
   *  and scroll it into view). Returns true if the error was field-specific. */
  function applyFieldErrors(e: unknown): boolean {
    const err = e instanceof ApiError ? e : null;
    if (!err?.fields?.length) return false;
    const fields = err.fields;
    // The message is "field: reason; field2: reason …" — give each field its own
    // segment, falling back to the whole message if a segment can't be isolated.
    const segments = err.message.split(/;\s+/);
    const map: Record<string, string> = {};
    for (const name of fields) {
      const seg = segments.find((s) => s.startsWith(`${name}:`));
      map[name] = seg ? seg.slice(name.length + 1).trim() : err.message;
    }
    setFieldErrors(map);
    const first = fields[0];
    if (first) {
      const def = type?.fields.find((f) => f.name === first);
      if (def) showGroup(def.group);
      requestAnimationFrame(() => {
        document.querySelector(`[data-pb-prop="${CSS.escape(first)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
    }
    return true;
  }

  const save = useMutation({
    mutationFn: (f: ContentDetail) =>
      api.update(documentId, locale, {
        name: f.name,
        slug: f.slug,
        displayInNav: f.displayInNav,
        data: f.data,
        // Autosave sends the WHOLE data map from the snapshot loaded on mount, so
        // without this token a save silently overwrites whatever another editor
        // (or an MCP agent) wrote in the meantime.
        revision: f.revision,
      }),
    onSuccess: (updated) => {
      // Edits typed while this save was in flight are still unsaved.
      setSaveState(pendingRef.current ? "dirty" : "saved");
      setConflict(false);
      setFieldErrors({});
      // Keep the query cache authoritative so switching away and back shows the
      // latest saved state (not the initial fetch).
      qc.setQueryData(["content", documentId, locale], updated);
      // Sync the server-computed metadata live (derived, never user-edited —
      // user-typed name/data must NOT be clobbered by the round-trip): the URL
      // path and the publish status. Without the status sync, editing a
      // published page didn't show "Published · changes" (or enable "Discard
      // draft changes") until a full reload.
      const meta = {
        urlPath: updated.urlPath,
        status: updated.status,
        hasUnpublishedChanges: updated.hasUnpublishedChanges,
        publishAt: updated.publishAt,
        expireAt: updated.expireAt,
        // Advance the concurrency token, or the NEXT autosave conflicts with our
        // own previous one. Server-computed and never user-edited, like the rest
        // of this block, so syncing it can't clobber anything the editor typed.
        revision: updated.revision,
      };
      setForm((prev) => (prev ? { ...prev, ...meta } : prev));
      formRef.current = formRef.current ? { ...formRef.current, ...meta } : formRef.current;
      void qc.invalidateQueries({ queryKey: ["tree"] });
      void qc.invalidateQueries({ queryKey: ["blocks"] });
      onSaved();
    },
    onError: (e) => {
      setSaveState("error");
      // A concurrent edit is not a validation failure: the editor's own text is
      // still fine and still on screen. Surface it as a standing banner with a
      // reload, never as a transient toast — a 4-second toast during autosave is
      // exactly how someone keeps typing into a document that can no longer save.
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        toast.error("Someone else changed this page", "Your changes are not saved — see the banner above the editor.");
        return;
      }
      const inline = applyFieldErrors(e);
      toast.error("Couldn’t save", inline ? "Some fields need attention — see the highlighted fields." : (e).message);
    },
  });

  /**
   * Save the current working copy, queued behind any save still in flight.
   * The payload is read from formRef when the save STARTS, so it carries both
   * the latest edits and the revision the previous save advanced to.
   * Resolves to whether this save went through (never rejects — the
   * mutation's onError already reports a failure).
   */
  function queueSave(): Promise<boolean> {
    const run = async () => {
      const latest = formRef.current;
      if (!latest) return;
      pendingRef.current = null; // a save is now in flight for these edits
      setSaveState("saving");
      try {
        await save.mutateAsync(latest);
      } catch (err) {
        // Not saved after all: pending again, so a retry (Ctrl+S, Publish,
        // leaving the page) sends them. Newer typing already replaced them.
        pendingRef.current ??= latest;
        throw err;
      }
    };
    const next = (saveChain.current ?? Promise.resolve()).catch(() => undefined).then(run);
    saveChain.current = next;
    return next.then(
      () => true,
      () => false,
    );
  }

  // Debounced autosave. Uses functional state + a ref so rapid sequential edits
  // never clobber each other (the saved payload is always the merged latest).
  function patch(updater: (prev: ContentDetail) => ContentDetail) {
    const current = formRef.current;
    if (!current) throw new Error("The document has not loaded yet, so there is nothing to edit.");
    // formRef mirrors the committed form (synced in an effect) and is written
    // synchronously here, so it is the current base to merge onto — and the
    // writes stay OUT of the state updater, which React may run more than once.
    const next = updater(current);
    formRef.current = next;
    pendingRef.current = next; // unsaved until a save is initiated
    setForm(next);
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void queueSave(), 700);
  }

  function setField(name: string, value: unknown) {
    patch((prev) => ({ ...prev, data: { ...prev.data, [name]: value } }));
    // Editing a field clears its inline error.
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }

  // Warn on navigation with unsaved changes.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (hasUnsaved(saveState)) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [saveState]);

  // ⌘S / Ctrl+S — force an immediate save of pending edits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (timer.current) clearTimeout(timer.current);
        if (formRef.current && hasUnsaved(saveState)) void queueSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveState]);

  const latest = () => formRef.current ?? form;

  function replaceForm(updated: ContentDetail) {
    setForm(updated);
    formRef.current = updated;
  }

  function mergeMeta(meta: Partial<ContentDetail>) {
    setForm((prev) => (prev ? { ...prev, ...meta } : prev));
    formRef.current = formRef.current ? { ...formRef.current, ...meta } : formRef.current;
  }

  async function saveNow(): Promise<boolean> {
    if (timer.current) clearTimeout(timer.current);
    return hasUnsaved(saveState) && formRef.current ? queueSave() : true;
  }

  function dropPendingEdits() {
    pendingRef.current = null;
  }

  function cancelAutosave() {
    if (timer.current) clearTimeout(timer.current);
    dropPendingEdits();
  }

  function markLoaded() {
    loadedKey.current = variantKey;
  }

  function reseedFromServer() {
    loadedKey.current = null; // let the load effect re-seed the form
    void qc.invalidateQueries({ queryKey: ["content", documentId, locale] });
  }

  function reloadAfterConflict() {
    setConflict(false);
    reseedFromServer();
  }

  function takeStashed(): UnsavedEdits | null {
    setStashed(null);
    clearUnsaved(user.id, documentId, locale);
    return stashed;
  }

  return {
    form,
    fieldErrors,
    saveState,
    conflict,
    stashed,
    hideTranslateOffer,
    setHideTranslateOffer,
    setFieldErrors,
    setSaveState,
    latest,
    patch,
    setField,
    applyFieldErrors,
    queueSave,
    saveNow,
    replaceForm,
    mergeMeta,
    dropPendingEdits,
    cancelAutosave,
    markLoaded,
    reseedFromServer,
    reloadAfterConflict,
    takeStashed,
  };
}
