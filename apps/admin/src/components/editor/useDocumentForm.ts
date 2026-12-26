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
  const [form, setForm] = useState<ContentDetail | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [conflict, setConflict] = useState(false);
  const [stashed, setStashed] = useState<UnsavedEdits | null>(null);
  // Why: The unmount cleanup closes over the first render, so it can only read the current save state through a ref.
  const saveStateRef = useRef<SaveState>("idle");
  useEffect(() => {
    saveStateRef.current = saveState;
  }, [saveState]);
  const [hideTranslateOffer, setHideTranslateOffer] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formRef = useRef<ContentDetail | null>(null);
  // Why: Two saves in flight carried the same revision, so the second was refused with a 409 against the editor's own first save.
  const saveChain = useRef<Promise<unknown> | null>(null);
  const pendingRef = useRef<ContentDetail | null>(null);
  // Why: Only a genuine document or language switch may reset the form, or a stale refetch would overwrite edits being typed.
  const loadedKey = useRef<string | null>(null);
  const variantKey = `${documentId}:${locale}`;

  useEffect(() => {
    formRef.current = form;
  }, [form]);

  // Why: After a sign-out in another tab every save fails with 401, so the stash is the only copy left of edits flushed on unmount.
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
        // Why: It waits for any save in flight, so it carries the revision that save advanced to.
        landed = landed
          .catch(() => undefined)
          .then(() =>
            api
              // Why: Without the revision this flush could silently overwrite a colleague's whole save, a worse loss than the last moment of typing.
              .update(documentId, locale, {
                name: p.name,
                slug: p.slug,
                displayInNav: p.displayInNav,
                data: p.data,
                revision: formRef.current?.revision ?? p.revision,
              }),
          )
          // Why: Coming straight back re-seeds from this cache, and a stale copy had the old revision and made the next edit a false conflict.
          .then((updated) => qc.setQueryData(["content", documentId, locale], updated));
        pendingRef.current = null;
      }
      if (unsaved) landed.then(() => clearUnsaved(user.id, documentId, locale), () => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (serverCopy && loadedKey.current !== variantKey) {
      loadedKey.current = variantKey;
      setStashed(readUnsaved(user.id, documentId, locale));
      setForm(serverCopy);
      formRef.current = serverCopy;
      // Why: The server's copy was chosen, so edits left pending by a failed save must not be flushed over it.
      pendingRef.current = null;
      setSaveState("idle");
      setHideTranslateOffer(false);
    }
  }, [serverCopy, variantKey, user.id, documentId, locale]);

  useEffect(() => {
    if (form) onName?.(form.name);
  }, [form, onName]);

  function applyFieldErrors(e: unknown): boolean {
    const err = e instanceof ApiError ? e : null;
    if (!err?.fields?.length) return false;
    const fields = err.fields;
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
        // Why: Autosave sends the whole data map, so without the revision it silently overwrites what another editor or agent just wrote.
        revision: f.revision,
      }),
    onSuccess: (updated) => {
      setSaveState(pendingRef.current ? "dirty" : "saved");
      setConflict(false);
      setFieldErrors({});
      qc.setQueryData(["content", documentId, locale], updated);
      // Why: Only server-computed fields are synced, because copying name or data back would overwrite text typed during the round trip.
      const meta = {
        urlPath: updated.urlPath,
        status: updated.status,
        hasUnpublishedChanges: updated.hasUnpublishedChanges,
        publishAt: updated.publishAt,
        expireAt: updated.expireAt,
        // Why: Without advancing the revision, the next autosave conflicts with our own previous one.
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
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        toast.error("Someone else changed this page", "Your changes are not saved — see the banner above the editor.");
        return;
      }
      const inline = applyFieldErrors(e);
      toast.error("Couldn’t save", inline ? "Some fields need attention — see the highlighted fields." : (e).message);
    },
  });

  // Why: The payload is read when the save starts, so it has the latest edits and the revision the previous save advanced to.
  function queueSave(): Promise<boolean> {
    const run = async () => {
      const latest = formRef.current;
      if (!latest) return;
      pendingRef.current = null;
      setSaveState("saving");
      try {
        await save.mutateAsync(latest);
      } catch (err) {
        // Why: A failed save's edits become pending again so a retry sends them, unless newer typing has already replaced them.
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

  function patch(updater: (prev: ContentDetail) => ContentDetail) {
    const current = formRef.current;
    if (!current) throw new Error("The document has not loaded yet, so there is nothing to edit.");
    // Why: The ref is written synchronously so rapid edits merge onto the latest base, outside the updater, which React may run twice.
    const next = updater(current);
    formRef.current = next;
    pendingRef.current = next;
    setForm(next);
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void queueSave(), 700);
  }

  function setField(name: string, value: unknown) {
    patch((prev) => ({ ...prev, data: { ...prev.data, [name]: value } }));
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (hasUnsaved(saveState)) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [saveState]);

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
    loadedKey.current = null;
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
