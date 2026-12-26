// Why: Never re-export this from the index: it takes PREVIEW_SECRET. It uses WebCrypto because Workers has no synchronous HMAC.

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Why: A plain === leaks through its timing how much of a guess was right.
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Why: The expiry is checked only after the MAC, so that an unsigned guess learns nothing, and an empty secret authorises nothing.
export async function verifyPreviewToken(
  secret: string,
  token: string | null | undefined,
  now: number = Date.now(),
): Promise<boolean> {
  if (!secret || !token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(exp) || !/^[0-9a-f]+$/.test(sig)) return false;

  if (!constantTimeEqual(await hmacHex(secret, exp), sig)) return false;
  return Number(exp) > now;
}

// Why: One secret signs every site's tokens, so the token alone would open another site's drafts.
export async function verifySitePreviewToken(
  secret: string,
  token: string | null | undefined,
  siteProof: string | null | undefined,
  site: string,
  now: number = Date.now(),
): Promise<boolean> {
  if (!site || !siteProof || !token || !(await verifyPreviewToken(secret, token, now))) return false;
  const dot = siteProof.lastIndexOf(".");
  if (dot <= 0 || siteProof.slice(0, dot) !== site) return false;
  const exp = token.slice(0, token.indexOf("."));
  return constantTimeEqual(await hmacHex(secret, `site.${exp}.${site}`), siteProof.slice(dot + 1));
}
