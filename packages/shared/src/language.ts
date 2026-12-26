// Why: A false positive blocks a legitimate publish, so the thresholds are strict and unclear text counts as unknown.

const NB_STOPWORDS = new Set([
  "og", "ikke", "det", "som", "på", "til", "av", "er", "en", "et", "med",
  "for", "den", "jeg", "vi", "du", "har", "kan", "skal", "fra", "om", "seg",
  "å", "de", "i", "var", "blir", "ble", "også", "eller", "men", "etter",
]);
const EN_STOPWORDS = new Set([
  "the", "and", "of", "to", "in", "is", "that", "it", "for", "with", "as",
  "are", "was", "this", "have", "from", "not", "they", "you", "be", "we",
  "has", "had", "but", "their", "its", "about", "which", "will", "would",
]);

export type DetectedLanguage = "en" | "nb" | "unknown";

export function detectContentLanguage(text: string): DetectedLanguage {
  const words = text
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, " ")
    .split(/[^a-zæøåäöü]+/)
    .filter(Boolean);
  if (words.length < 30) return "unknown";

  const aeoeaa = (text.match(/[æøå]/gi) ?? []).length;
  let nbHits = 0;
  let enHits = 0;
  for (const w of words) {
    if (NB_STOPWORDS.has(w)) nbHits++;
    if (EN_STOPWORDS.has(w)) enHits++;
  }
  const nbRatio = nbHits / words.length;
  const enRatio = enHits / words.length;

  if (aeoeaa >= 3 && nbRatio >= 0.12 && nbRatio > enRatio) return "nb";
  if (aeoeaa === 0 && enRatio >= 0.15 && enRatio > nbRatio * 1.5) return "en";
  return "unknown";
}

export function expectedLanguageForLocale(localeCode: string): DetectedLanguage | null {
  const base = localeCode.toLowerCase().split("-")[0];
  if (base === "en") return "en";
  if (base === "nb" || base === "no" || base === "nn") return "nb";
  return null;
}
