# Maintaining and operating Paperboy

Reasons and limits that need more than the one `Why:` line the code allows. Deploy rules are in [CLAUDE.md](../CLAUDE.md).

## Rotating MFA_SECRET
- The key (`MFA_SECRET`, else `SESSION_SECRET`) encrypts TOTP secrets and the stored AI and stock image keys. Changing it without re-keying makes them unreadable, and 2FA users are locked out.
- Take a backup first (`ops/backup.sh`). Then do a dry run, which writes nothing:
  `DATABASE_URL=… OLD_MFA_SECRET=… NEW_MFA_SECRET=… node scripts/rekey-mfa-secret.mjs`
- Run it again with `--commit`. A wrong old secret fails before anything is written, and all writes are in one transaction.
- Set `MFA_SECRET` to the new value and recreate the `api` and `mcp` containers with `--no-deps`.
- If `MFA_SECRET` was unset and only `SESSION_SECRET` is to change, set `MFA_SECRET` to the old `SESSION_SECRET` instead.
- The script does NOT cover the mail secret (SMTP password or Resend key, Settings → Email), which uses the same key. Enter it again after the rotation, or extend the script.

## Secrets encrypted before purposes were added
- Values in the form `v2:purpose:…` are bound to one slot (2FA, AI key, stock key, mail secret). Older `iv:tag:ciphertext` values still work but are not bound. Saving the secret again rewrites it as v2.

## Operating the API
- `DATABASE_POOL_MAX` (default 10, 1-100) sets the Postgres connections per process. Reads inside a transaction reuse its connection, so the value limits concurrency, not correctness. Keep the total across processes below the server's `max_connections`.
- Each delivery request's "request completed" log line carries `site` and `cache` (`hit`, `miss` or `off`), so logs can show traffic per site and the cache's hit rate. The key and the visitor's IP are left out.
- The delivery cache holds at most 1000 responses and counts entries, not bytes. Measure memory if a site has thousands of URLs.

## Compose
- The `mcp` service joins the external network `cloudflared_default`, so `--profile mcp` fails on a host without it. Create it with `docker network create cloudflared_default`, or remove the network from the service. Other stacks on it reach the server at `http://paperboy-mcp:8093/mcp`.
- `mcp` needs the same `SESSION_SECRET` and `MFA_SECRET` as `api`; otherwise it reports stored provider keys as not configured.
- While `mcp` isn't running, `/mcp` answers 502. Set `MCP_UPSTREAM_URL` to empty to drop the route.

## Finding out why a richtext body looks wrong
- When a save changes a richtext value (Markdown parsed to a document, or a document normalized), the audit log gets `content.richtext_coerced` with the field, the kind of input and the first 600 characters of the raw input. The draft itself is overwritten by the next save, so start there.

## Delivery list responses and ETags
- `GET /delivery/content` (lists) sends an ETag built from the highest `cv` among the items it returned, but the API never answers a list request with 304.
- Keep it that way unless the ETag changes: unpublishing or trashing a page removes it from the list, so if another page holds the highest `cv`, the ETag stays the same and a 304 would keep the withdrawn page in clients' caches.
- Conditional GET for lists would need a value that also moves on removal, such as a per-site change counter or a hash of the body (what robots.txt, sitemap.xml and the other generated files use).

## Stock images (Unsplash)
- The API terms require three things: search thumbnails are hotlinked from their CDN and not proxied, each import calls the download-tracking endpoint, and the photographer is credited (stored in the asset's `source_meta`, with UTM-tagged links).
- An Unsplash demo key allows 50 requests per hour, which is why the search route has its own rate limit.
- The MCP server writes imported and uploaded files itself, so its `UPLOADS_DIR` must be the same volume as the API's. Otherwise the files answer 404.

## Admin editor: choices that were tried the other way
- **A block opens in place, as a row in its content area.** Replacing the pane with the block's fields lost sight of the page
  and the area; a modal covered the live preview and stacked two deep on a Form's field blocks. One row is open per level,
  and the open chain is a path of block keys (`lib/block-path.ts`).
- **The assets pane is docked by default.** Auto-hiding it gave the preview far more room, but the pane is the drag source for
  shared blocks and media, and a hover rail cannot be dragged from. The pin is there for anyone who wants the trade.
- **The desktop preview is fluid between 1280 and 1920 px.** Below 1280 it is scaled down, so the site keeps its desktop layout;
  above 1920 a fluid site only gains empty gutters. On wider screens the whole workspace becomes a centred band, because the
  form's field column is capped too and would be just as empty.
- **A click in the preview never changes the editor's view.** A field that can be edited in place opens the overlay; a stray
  background click does nothing; a click on something only the form can edit gives a one-line hint (`lib/ope-target.ts`).

## Admin editor: known limits
- AI translation of rich text works per text node, so a sentence split by bold or a link is translated in fragments
  (`lib/richtext-strings.ts`).
- A frame that refuses embedding (`frame-ancestors`, `X-Frame-Options`) cannot be told apart from a frontend that doesn't run the
  bridge: the admin can't read a cross-origin frame. The "Preview looks empty?" hint is therefore advice, dismissible per frontend.
- If the server refuses or can't take the last save when an editor is closed (language or page switch, sign-out in another tab),
  the edits stay in that tab's sessionStorage, per user, and are offered back when the same document and language is opened again.

## Maintenance
- After bumping `@iconify-json/ph`, run `node scripts/gen-ph-duotone.mjs` in `apps/admin` to regenerate `src/lib/ph-duotone.json`.
- `latest` images follow main. Pin a real deployment to a `sha-…` tag, which can be rolled back to.
- Open task: run the image as the `node` user. The uploads volume must be owned by uid 1000 and Next's `.next/cache` must be writable; the test suite can't verify either.
- `scripts/glama-setup.sh` and `glama-start.sh` serve only the Glama directory check, with a throwaway demo database.
