export interface LocaleIndicator {
  translated: boolean;
  fallbackCode: string | null;
  availableCodes: string[];
}

export function localeIndicator(
  nodeLocales: Record<string, unknown>,
  activeLocale: string,
  localeOrder: readonly string[] = [],
): LocaleIndicator {
  const rank = (code: string) => {
    const i = localeOrder.indexOf(code);
    return i === -1 ? localeOrder.length : i;
  };
  const availableCodes = Object.keys(nodeLocales).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const translated = activeLocale in nodeLocales;
  return {
    translated,
    fallbackCode: translated ? null : (availableCodes[0] ?? null),
    availableCodes,
  };
}
