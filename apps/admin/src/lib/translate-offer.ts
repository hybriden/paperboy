export interface TranslateOfferInput {
  currentLocale: string;
  defaultLocale: string;
  localesWithContent: string[];
}

export function pickTranslateSource({ currentLocale, defaultLocale, localesWithContent }: TranslateOfferInput): string | null {
  if (localesWithContent.includes(currentLocale)) return null;
  const candidates = localesWithContent.filter((code) => code !== currentLocale);
  if (candidates.includes(defaultLocale)) return defaultLocale;
  return candidates[0] ?? null;
}
