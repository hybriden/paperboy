/**
 * Drops trailing "/" characters. A loop, not `replace(/\/+$/, "")`: that regex
 * is quadratic in V8 on a long run of slashes that isn't at the end
 * (CodeQL js/polynomial-redos; trailing-slash-redos.test.ts).
 */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === "/") end--;
  return s.slice(0, end);
}

/**
 * Schemes a stored link may use. Same rule the richtext renderer already enforces
 * (`rtSafeHref` in packages/client) — but that guard is unreachable for a STRUCTURED
 * link field, whose `href` used to be accepted and delivered verbatim. So
 * `javascript:` / `data:` survived the write and reached every consumer; React
 * happens to neutralise `javascript:` hrefs, but @paperboycms/client is published for
 * arbitrary frontends (Astro `set:html`, Vue, vanilla) where it is live stored XSS on
 * the customer's public site. Rejected at the WRITE chokepoint, not patched at render.
 */
/**
 * Is this URL safe to store and deliver?
 *
 * The check is on the SCHEME, not a prefix allowlist. A schemeless value is a
 * relative URL ("about", "docs/x", "/path", "#anchor", "?q=1") and cannot execute
 * anything, so it is allowed — a prefix allowlist rejected plain relative links like
 * "x", which the richtext sanitizer's own fixture uses. Only an explicit
 * non-navigational scheme (javascript:, data:, vbscript:, file:, …) is dangerous.
 */
const SAFE_URL_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

/**
 * ASCII control characters (C0 + DEL). A URL containing one is never legitimate
 * authored content, and they defeat any scheme test because the HTML URL parser
 * normalises them AWAY before resolving:
 *
 *   - tab/LF/CR are stripped from ANYWHERE in a URL, so `java<TAB>script:` matches
 *     no scheme here (→ looks like a harmless relative URL) and then executes as
 *     `javascript:` in the browser.
 *   - leading C0 controls are also stripped, and JS `trim()` does not remove them,
 *     so `\x01javascript:` slipped past too.
 *
 * Rejecting the whole class beats enumerating the variants. Note SPACE is
 * deliberately NOT in here: the parser percent-encodes internal spaces rather
 * than removing them, so they cannot splice a scheme together, and real links
 * contain them.
 */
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
  if (v === "") return true; // cleared input, not a link
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(v);
  if (!scheme) return true; // relative / anchor / query — no scheme to abuse
  return SAFE_URL_SCHEMES.has(scheme[0].toLowerCase());
}
