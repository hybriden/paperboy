// Why: A missing lang means the configured default, so leaving it off for English opened Norwegian on a Norwegian instance.
export const editPath = (documentId: string, locale: string): string => `/edit/${documentId}?lang=${encodeURIComponent(locale)}`;
