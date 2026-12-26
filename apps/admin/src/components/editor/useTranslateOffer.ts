import { useMutation, useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ContentDetail, ContentTypeDef, Locale } from "@paperboy/shared";
import { api } from "../../lib/api.js";
import { pickTranslateSource } from "../../lib/translate-offer.js";
import { useToast } from "../ui/toast.js";
import { translatedDraft, translationBatch } from "./translate-draft.js";
import type { DocumentForm } from "./useDocumentForm.js";

export type TranslateOffer = ReturnType<typeof useTranslateOffer>;

const isEmptyVariant = (d?: ContentDetail) =>
  !d || d.versionNumber === 0 || Object.keys(d.data ?? {}).length === 0;

interface TranslateOfferInput {
  documentId: string;
  locale: string;
  locales: Locale[];
  type: ContentTypeDef | undefined;
  serverCopy: ContentDetail | undefined;
  doc: DocumentForm;
  aiEnabled: boolean | undefined;
}

export function useTranslateOffer({ documentId, locale, locales, type, serverCopy, doc, aiEnabled }: TranslateOfferInput) {
  const toast = useToast();
  // A variant is "empty" when it has no saved version (scaffold, versionNumber
  // 0) OR a version with no field values yet (e.g. a page just created in the
  // default locale carries name+slug but data {}). Offer to seed THIS locale
  // from any OTHER locale that has real content, preferring the default.
  const defaultLocale = useMemo(() => locales.find((l) => l.isDefault)?.code ?? "en", [locales]);
  const untranslated = !!serverCopy && isEmptyVariant(serverCopy);
  const otherLocales = useMemo(() => locales.filter((l) => l.code !== locale).map((l) => l.code), [locales, locale]);
  const probes = useQueries({
    queries: otherLocales.map((code) => ({
      queryKey: ["content", documentId, code],
      queryFn: ({ signal }: { signal?: AbortSignal }) => api.get(documentId, code, signal),
      enabled: untranslated,
    })),
  });
  // A locale "has content" only when its variant is NOT empty (an empty draft
  // is nothing to translate from).
  const localesWithContent = otherLocales.filter((_, i) => !isEmptyVariant(probes[i]?.data));
  const sourceLocale = untranslated
    ? pickTranslateSource({ currentLocale: locale, defaultLocale, localesWithContent })
    : null;
  const sourceData = sourceLocale ? probes[otherLocales.indexOf(sourceLocale)]?.data : undefined;
  const canTranslate = !!sourceLocale && !!sourceData;

  // Seed this locale from the default-locale version, AI-translating the text
  // fields (text/markdown) + name; other fields (richtext, blocks, references…)
  // are copied as a starting point. With no AI provider it only copies.
  const translate = useMutation({
    mutationFn: async () => {
      const src = sourceData;
      if (!src) throw new Error("No source content to translate from");
      const fields = type?.fields ?? [];
      const { segments, texts } = translationBatch(src, fields);
      const { results, provider } = texts.length && aiEnabled
        ? await api.aiTranslate(texts, locale)
        : { results: [] as string[], provider: "fallback" as const };
      const { name, data } = translatedDraft(src, fields, segments, results);
      return { name, slug: src.slug, data, usedFallback: provider === "fallback" };
    },
    onSuccess: (res) => {
      const base = doc.latest();
      if (!base) return;
      const next = { ...base, name: res.name, slug: res.slug, data: res.data };
      doc.replaceForm(next);
      void doc.queueSave();
      doc.setHideTranslateOffer(true);
      toast.success(
        res.usedFallback ? "Draft seeded from source" : "Translated draft created",
        res.usedFallback
          ? "Translate the copied text, then publish."
          : "Review the AI translation, then publish.",
      );
    },
    onError: (e) => toast.error("Couldn’t translate", (e).message),
  });

  return { offered: untranslated && canTranslate && !doc.hideTranslateOffer, sourceLocale, translate };
}
