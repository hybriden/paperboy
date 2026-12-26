// Why: The regex /\/+$/ takes quadratic time on a long run of slashes that is not at the end.
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}

// Why: A stored javascript: link is live XSS on any frontend that does not filter it, so it must be refused at write.
const SAFE_URL_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

// Why: Browsers strip tabs and control characters from URLs, so java<TAB>script: would pass a scheme check and still run.
function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isSafeUrl(raw: string): boolean {
  if (hasControlChar(raw)) return false;
  const v = raw.trim();
  if (v === "") return true;
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(v);
  if (!scheme) return true;
  return SAFE_URL_SCHEMES.has(scheme[0].toLowerCase());
}
