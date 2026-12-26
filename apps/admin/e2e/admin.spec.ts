import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { type Locator, type Page, expect, test } from "@playwright/test";

async function pickType(dlg: Locator, typeName: string): Promise<void> {
  await dlg.getByLabel(/^(Content|Block) type\b/).click();
  await dlg.page().locator(`[role="menuitem"]:has([data-type="${typeName}"])`).click();
}

const SHOT = "../../proof/screenshots";
const TEST_RESULTS = join(process.cwd(), "test-results");

// Why: The cache is a file because Playwright restarts the worker after a failure, and logging in again would hit the login rate limit.
const SESSION_FILE = join(TEST_RESULTS, ".session-cache.json");
const sessionCache = new Map<string, { name: string; value: string }>(
  existsSync(SESSION_FILE) ? Object.entries(JSON.parse(readFileSync(SESSION_FILE, "utf8"))) : [],
);

async function login(page: Page, email = "admin@paperboy.test", password = "Admin!Passw0rd") {
  let cookie = sessionCache.get(email);
  if (cookie) {
    const me = await page.request.get("/api/v1/auth/me", { headers: { cookie: `${cookie.name}=${cookie.value}` } });
    if (!me.ok()) {
      cookie = undefined;
      sessionCache.delete(email);
    }
  }
  if (!cookie) {
    const res = await page.request.post("/api/v1/auth/login", { data: { email, password } });
    if (!res.ok()) throw new Error(`login failed ${res.status()}`);
    const setCookie = res.headersArray().find((h) => h.name.toLowerCase() === "set-cookie" && h.value.includes("paperboy_sid"));
    const pair = setCookie!.value.split(";")[0];
    const eq = pair.indexOf("=");
    cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
    sessionCache.set(email, cookie);
    mkdirSync(dirname(SESSION_FILE), { recursive: true });
    writeFileSync(SESSION_FILE, JSON.stringify(Object.fromEntries(sessionCache)));
  }
  await page.context().addCookies([{ name: cookie.name, value: cookie.value, domain: "localhost", path: "/" }]);
  await page.goto("/");
  try {
    await expect(page.getByLabel("Account menu")).toBeVisible({ timeout: 15_000 });
  } catch {
    await page.reload();
    await expect(page.getByLabel("Account menu")).toBeVisible({ timeout: 15_000 });
  }
}

function editorName(page: Page) {
  return page.locator("#editor").getByRole("textbox", { name: "Name", exact: true });
}

test("login form authenticates (smoke)", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("editor@paperboy.test");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("textbox", { name: "Password" }).fill("Editor!Passw0rd");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Account menu")).toBeVisible({ timeout: 15_000 });
});

test("PWA manifest and icons are served", async ({ page }) => {
  const res = await page.request.get("/manifest.webmanifest");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("manifest+json");
  const manifest = (await res.json()) as { name: string; display: string; icons: { src: string }[] };
  expect(manifest.name).toBe("Paperboy CMS");
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
  for (const icon of manifest.icons) {
    const r = await page.request.get(icon.src);
    expect(r.status(), icon.src).toBe(200);
    expect(r.headers()["content-type"], icon.src).toBe("image/png");
  }
});

async function axeClean(page: Page, context: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `${context}: ${JSON.stringify(serious.map((v) => v.id))}`).toEqual([]);
}

test("login screen renders and passes axe", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Paperboy", level: 1 })).toBeVisible();
  await page.screenshot({ path: `${SHOT}/01-login.png` });
  await axeClean(page, "login");
});

test("shell + tree + editor render; axe clean in LIGHT and DARK", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await expect(page.getByText("Main content area")).toBeVisible();
  await page.screenshot({ path: `${SHOT}/02-editor-light.png` });
  await axeClean(page, "editor-light");

  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Why: axe reads blended colours while the 160 ms colour transition runs, so the scan waits until the colour stops changing.
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".field-input");
      if (!el) return false;
      const now = getComputedStyle(el).color;
      const w = window as unknown as { __pbLastColor?: string };
      const settled = w.__pbLastColor === now;
      w.__pbLastColor = now;
      return settled;
    },
    undefined,
    { polling: 120 },
  );
  await page.screenshot({ path: `${SHOT}/03-editor-dark.png` });
  await axeClean(page, "editor-dark");
});

test("command palette (⌘K) searches content and navigates", async ({ page }) => {
  await login(page);
  await page.keyboard.press("Control+k");
  const input = page.getByPlaceholder(/Search/);
  await expect(input).toBeVisible();
  await input.fill("Author");
  await page.getByRole("option", { name: /Author Zone/ }).click();
  await expect(editorName(page)).toHaveValue("Author Zone");
  expect(page.url()).toContain("/edit/");
});

test("deep-link is refresh-safe (routing restores selection)", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  const url = page.url();
  await page.reload();
  await expect(editorName(page)).toHaveValue("Home");
  expect(page.url()).toBe(url);
});

test("rich text editor (TipTap) loads with a formatting toolbar", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(page.getByRole("button", { name: "Bold" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Heading 2" })).toBeVisible();
  const editor = page.locator(".prose-paperboy").first();
  await editor.click();
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type("Bold lede");
  await expect(editor.locator("strong")).toContainText("Bold lede");
});

test("create → edit → add block → translate → publish (with toast)", async ({ page }) => {
  await login(page);
  const pageName = `E2E ${Date.now().toString().slice(-5)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const createDlg = page.getByRole("dialog", { name: "Create content" });

  await createDlg.getByLabel("Content type").click();
  const option = page.locator('[role="menuitem"]:has([data-type="ArticlePage"])');
  await expect(option).toBeVisible();
  await expect(option.locator("svg")).toBeVisible();
  await option.click();
  await createDlg.getByLabel("Name").fill(pageName);
  await createDlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(pageName, { timeout: 15_000 });

  const heading = page.locator("#f-heading");
  await heading.fill("Hello from E2E");
  await page.getByRole("button", { name: "URL settings" }).click();
  await page.getByLabel("Slug").fill(`e2e-${Date.now().toString().slice(-5)}`);
  await page.keyboard.press("Escape");
  await addBlock(page, "Hero");
  await openBlock(page);
  await page.getByLabel("Title").first().fill("E2E hero");
  await page.waitForTimeout(1100);

  await page.getByLabel("Language").selectOption("nb");
  // Why: The editor remounts on a language switch, and typing before it has done so lands in the English draft.
  await expect(heading).toHaveValue("", { timeout: 10_000 });
  await heading.fill("Hei fra E2E");
  await page.waitForTimeout(1100);

  await page.getByLabel("Language").selectOption("en");
  await expect(heading).toHaveValue("Hello from E2E", { timeout: 10_000 });
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Published", { exact: false }).first()).toBeVisible({ timeout: 10_000 });
});

test("translate offer is directionless: content authored only in nb offers translation when opened in en", async ({ page }) => {
  await login(page);
  const pageName = `Rev ${Date.now().toString().slice(-5)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await pickType(dlg, "ArticlePage");
  await dlg.getByLabel("Name").fill(pageName);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(pageName, { timeout: 15_000 });

  await page.getByLabel("Language").selectOption("nb");
  const heading = page.locator("#f-heading");
  await expect(heading).toHaveValue("", { timeout: 10_000 });
  await heading.fill("Bare på norsk");
  await page.waitForTimeout(1100);

  await page.getByLabel("Language").selectOption("en");
  await expect(page.getByText("Not translated to", { exact: false })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: /(Translate|Copy) from .*Bokmål/i })).toBeVisible({ timeout: 10_000 });
});

test("tree reorder persists via the move endpoint", async ({ page }) => {
  await login(page);
  const names = async () =>
    page.getByRole("treeitem").evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? ""));
  const before = await names();
  const rows = page.getByRole("treeitem");
  const src = rows.nth(0);
  const dst = rows.nth(2);
  await src.hover();
  const grip = src.getByLabel("Drag to reorder");
  const sb = (await grip.boundingBox())!;
  const db = (await dst.boundingBox())!;
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(db.x + db.width / 2, db.y + db.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after = await names();
  expect(after).not.toEqual(before);
});

test("left rail navigates between views", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByRole("heading", { name: /Newsroom dashboard/i })).toBeVisible();
  await page.screenshot({ path: `${SHOT}/04-dashboard.png` });
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByRole("link", { name: "Content" }).click();
  await expect(page.getByRole("treeitem", { name: /Home/ })).toBeVisible();
});

test("RBAC: a Viewer cannot create content", async ({ page }) => {
  await login(page, "viewer@paperboy.test", "Viewer!Passw0rd");
  await expect(page.getByRole("button", { name: "Create new content" })).toHaveCount(0);
});

test("Admin can create a content type from Settings; Editor cannot", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Content types" }).first()).toBeVisible();
  await page.getByRole("button", { name: "New content type" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start blank" }).click();
  const unique = `Bulletin${Date.now().toString().slice(-5)}`;
  await page.getByLabel("Name (code)").fill(unique);
  await page.getByLabel("Display name", { exact: true }).fill("Bulletin");
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByLabel("Field name").fill("body");
  await page.getByLabel("Field display name").fill("Body");
  await page.getByRole("button", { name: "Create type" }).click();
  await expect(page.getByText(unique, { exact: false })).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: `${SHOT}/05-content-type-editor.png` });
});

test("Editor cannot manage content types (no New/Edit in Settings)", async ({ page }) => {
  await login(page, "editor@paperboy.test", "Editor!Passw0rd");
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New content type" })).toHaveCount(0);
});

test("content pane = pages only; shared blocks live in the asset pane", async ({ page }) => {
  await login(page);
  await expect(page.getByRole("treeitem", { name: /Featured Card/ })).toHaveCount(0);
  const assets = page.getByRole("complementary").filter({ hasText: "Assets" });
  await expect(assets.getByText("Featured Card")).toBeVisible();
  await page.screenshot({ path: `${SHOT}/06-panes.png` });
});

test("URL structure is built from the page hierarchy (start → child)", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /New child page/ }).click();
  const seg = `team${Date.now().toString().slice(-4)}`;
  const teamName = `Team-${seg}`;
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(teamName);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(teamName, { timeout: 15_000 });
  await page.getByRole("button", { name: "URL settings" }).click();
  await page.getByLabel("Slug").fill(seg);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1100);
  await expect(page.getByText(`/home/${seg}`, { exact: false })).toBeVisible();
});

test("re-parent a page via Move to… (change hierarchical position)", async ({ page }) => {
  await login(page);
  const mover = `Mover-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(mover);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: new RegExp(mover) })).toBeVisible();

  await page.getByRole("treeitem", { name: new RegExp(mover) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…", exact: true }).click();
  await page.getByLabel("New parent").selectOption({ label: "Home" });
  await page.getByRole("button", { name: "Move here" }).click();

  await expect(page.getByText("Page moved").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("treeitem", { name: new RegExp(mover) })).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole("treeitem", { name: /Home/ }).first()).toHaveAttribute("aria-expanded", "false");
});

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("media: upload an image in the asset pane and pick it in an image field", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(page.getByText("Main content area")).toBeVisible();

  await page.getByRole("tab", { name: "Media" }).click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "e2e.png", mimeType: "image/png", buffer: PNG_1x1 });
  const assets = page.getByRole("complementary").filter({ hasText: "Assets" });
  await expect(assets.locator("img")).toHaveCount(1, { timeout: 10_000 });

  await openBlock(page);
  await page.getByRole("button", { name: "Choose image" }).first().click();
  const picker = page.getByRole("dialog", { name: "Choose image" });
  await expect(picker).toBeVisible();
  await picker.locator("img").first().click();
  await expect(page.getByRole("button", { name: "Replace" }).first()).toBeVisible({ timeout: 10_000 });
});

test("duplicate a page from the tree context menu → opens a (copy)", async ({ page }) => {
  await login(page);
  const unique = `Dup-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  const nameInput = editorName(page);
  await expect(nameInput).toHaveValue(unique, { timeout: 10_000 });

  await page.getByRole("treeitem", { name: new RegExp(unique) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(nameInput).toHaveValue(`${unique} (copy)`, { timeout: 10_000 });
});

test("version history dialog lists versions and can restore", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "Content actions" }).click();
  await page.getByRole("menuitem", { name: "Version history…" }).click();
  const dlg = page.getByRole("dialog", { name: "Version history" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByText("live").first()).toBeVisible({ timeout: 10_000 });
});

test("Settings is tabbed and exposes the admin sections for an Admin", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Content types" }).first()).toBeVisible();
  for (const tab of ["General", "Delivery keys", "Webhooks", "Sites", "Users & roles", "Agent access", "AI provider", "Audit log", "Sign-in & security", "Connected apps", "Languages"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await expect(page.getByRole("heading", { name: tab }).first()).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Back to settings", exact: true })).toHaveCount(0);
  await page.screenshot({ path: `${SHOT}/08-admin-panels.png` });
});

test("Trash and Form submissions are main-nav pages, not Settings tabs", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Trash" }).click();
  await expect(page).toHaveURL(/\/trash$/);
  await expect(page.getByRole("heading", { name: "Trash", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Forms" }).click();
  await expect(page.getByRole("heading", { name: "Form submissions", level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(nav).toBeVisible();
  for (const gone of ["Trash", "Form submissions"]) await expect(nav.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
});

test("content-type editor offers the new field types (datetime, select, link)", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Content types" }).first()).toBeVisible();
  await page.getByRole("button", { name: "New content type" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start blank" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Add field" }).click();
  const typeSelect = dlg.getByLabel("Field type").first();
  for (const t of ["datetime", "select", "link"]) {
    await expect(typeSelect.locator(`option[value="${t}"]`)).toHaveCount(1);
  }
  await typeSelect.selectOption("select");
  await expect(dlg.getByRole("button", { name: "Add option" })).toBeVisible();
});

test("drag a shared block from the Assets pane into a content area", async ({ page }) => {
  await login(page);
  const unique = `DnD-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(unique, { timeout: 10000 });

  const area = page.getByTestId("content-area-mainArea");
  await expect(area).toContainText(/drag in a shared block/i);
  // Why: Playwright's dragTo drops the custom dataTransfer payload, so the HTML5 drag events are dispatched by hand.
  const src = page.getByRole("button", { name: /Featured Card/ });
  await expect(src).toBeVisible();
  await src.evaluate((srcEl, testId) => {
    const target = document.querySelector(`[data-testid="${testId}"]`)!;
    const dt = new DataTransfer();
    const fire = (el: Element, type: string) =>
      el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    fire(srcEl, "dragstart");
    fire(target, "dragenter");
    fire(target, "dragover");
    fire(target, "drop");
    fire(srcEl, "dragend");
  }, "content-area-mainArea");
  await expect(area.getByText("Featured Card")).toBeVisible({ timeout: 10000 });
  await expect(area.getByText(/· shared/)).toBeVisible();

  await page.getByRole("treeitem", { name: new RegExp(unique) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
});

test("a reference row's menu opens its target — a page teaser and a shared block", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  await page.goto("/edit");
  const headers = { "x-csrf-token": csrf, origin: new URL(page.url()).origin };
  const stamp = Date.now().toString(36);

  const make = async (type: string, name: string) => {
    const res = await page.request.post("/api/v1/manage/content", { headers, data: { type, parentId: null, locale: "en", name } });
    expect(res.ok(), `create ${type}: ${res.status()} ${await res.text()}`).toBe(true);
    return ((await res.json()) as { documentId: string }).documentId;
  };
  const teaserName = `RefMenu page ${stamp}`;
  const blockName = `RefMenu block ${stamp}`;
  const targetPage = await make("LandingPage", teaserName);
  const targetBlock = await make("CardBlock", blockName);
  const host = await make("LandingPage", `RefMenu host ${stamp}`);

  const put = await page.request.put(`/api/v1/manage/content/${host}?locale=en`, {
    headers,
    data: {
      data: {
        heading: "Ref menu host",
        mainArea: [
          { key: "t", blockType: "LandingPage", ref: targetPage, display: "automatic" },
          { key: "s", blockType: "CardBlock", ref: targetBlock, display: "automatic" },
        ],
      },
    },
  });
  expect(put.ok(), `place refs: ${put.status()} ${await put.text()}`).toBe(true);

  await page.goto(`/edit/${host}`);
  await expect(page.getByTestId("content-area-mainArea")).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: `Actions for ${teaserName}` }).click();
  await page.getByRole("menuitem", { name: "Edit page" }).click();
  await expect(page).toHaveURL(new RegExp(`/edit/${targetPage}`), { timeout: 10_000 });
  await expect(editorName(page)).toHaveValue(teaserName, { timeout: 10_000 });

  await page.goto(`/edit/${host}`);
  await expect(page.getByTestId("content-area-mainArea")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: `Actions for ${blockName}` }).click();
  await page.getByRole("menuitem", { name: "Edit block" }).click();
  await expect(page).toHaveURL(new RegExp(`/edit/${targetBlock}`), { timeout: 10_000 });
  await expect(editorName(page)).toHaveValue(blockName, { timeout: 10_000 });

  for (const id of [host, targetPage, targetBlock]) {
    await page.request.delete(`/api/v1/manage/content/${id}`, { headers });
  }
});

test("an open block's end cap collapses it and hands focus back; area notes appear once", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");

  const area = page.getByTestId("content-area-mainArea");
  await expect(area.getByText(/Shared blocks are edited from their own page/)).toHaveCount(1);
  await expect(area.locator("ul").getByText(/Shared blocks are edited/)).toHaveCount(0);

  const row = await openBlock(area, 0);
  const toggle = blockToggle(row);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const endCap = row.getByRole("button", { name: /^Collapse / });
  await expect(endCap).toBeVisible();

  await endCap.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(endCap).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test("drag an IMAGE into a content area → a block carrying it is auto-created", async ({ page }) => {
  await login(page);
  const unique = `ImgDrop-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(unique, { timeout: 10000 });

  const area = page.getByTestId("content-area-mainArea");
  await expect(area).toBeVisible();
  await area.evaluate((target) => {
    const dt = new DataTransfer();
    dt.setData("application/x-paperboy", JSON.stringify({ kind: "media", documentId: "e2e-img-asset", url: "/api/v1/media/e2e.png", alt: "E2E" }));
    const fire = (type: string) => target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    fire("dragenter");
    fire("dragover");
    fire("drop");
  });
  await expect(area.getByText("Hero", { exact: false }).first()).toBeVisible({ timeout: 10_000 });
  await openBlock(area);
  await expect(area.getByText(/Image not found/)).toBeVisible();

  await page.getByRole("treeitem", { name: new RegExp(unique) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
});

test("an image dropped on a block's image field uploads ONCE (no duplicate asset, no extra block)", async ({ page }) => {
  await login(page);
  const unique = `DupDrop-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(unique, { timeout: 10000 });

  await addBlock(page, "Hero");
  const area = page.getByTestId("content-area-mainArea");
  await openBlock(area);
  await expect(area.getByRole("button", { name: "Choose image" }).first()).toBeVisible();

  const mediaCount = async () => {
    await page.getByRole("tab", { name: "Media" }).click();
    const read = async () => Number((await page.getByRole("tab", { name: /^\d+ images?$/ }).textContent())?.match(/\d+/)?.[0] ?? Number.NaN);
    let prev = await read();
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(400);
      const next = await read();
      if (next === prev && Number.isFinite(next)) return next;
      prev = next;
    }
    return prev;
  };
  const before = await mediaCount();

  await area.getByRole("button", { name: "Choose image" }).first().evaluate((target) => {
    const bytes = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
    const arr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) arr[i] = bytes.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([arr], "dup-check.png", { type: "image/png" }));
    const fire = (t: string) => target.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
    fire("dragenter");
    fire("dragover");
    fire("drop");
  });

  await expect(area.getByRole("button", { name: "Replace" }).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2000);
  expect(await mediaCount()).toBe(before + 1);
  await expect(area.getByRole("listitem")).toHaveCount(1);

  await page.getByRole("treeitem", { name: new RegExp(unique) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
});

test("dragging an EXISTING library image onto an image field references it — no duplicate (reported: stock image, dragged in, became two)", async ({ page }) => {
  await login(page);
  const unique = `RefDrop-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editorName(page)).toHaveValue(unique, { timeout: 10000 });
  await addBlock(page, "Hero");
  const area = page.getByTestId("content-area-mainArea");
  await openBlock(area);
  await expect(area.getByRole("button", { name: "Choose image" }).first()).toBeVisible();

  const assetId = await page.evaluate(async () => {
    const csrf = await (await fetch("/api/v1/auth/me", { credentials: "include" })).json();
    const bytes = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
    const arr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) arr[i] = bytes.charCodeAt(i);
    const fd = new FormData();
    fd.append("file", new File([arr], "library-original.png", { type: "image/png" }));
    const r = await fetch("/api/v1/manage/assets", { method: "POST", body: fd, credentials: "include", headers: { "x-csrf-token": csrf.csrfToken } });
    return (await r.json()).documentId as string;
  });
  expect(assetId).toBeTruthy();

  const mediaCount = async () => {
    await page.getByRole("tab", { name: "Media" }).click();
    const read = async () => Number((await page.getByRole("tab", { name: /^\d+ images?$/ }).textContent())?.match(/\d+/)?.[0] ?? Number.NaN);
    let prev = await read();
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(400);
      const next = await read();
      if (next === prev && Number.isFinite(next)) return next;
      prev = next;
    }
    return prev;
  };
  const before = await mediaCount();

  await area.getByRole("button", { name: "Choose image" }).first().evaluate((target, id) => {
    const bytes = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
    const arr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) arr[i] = bytes.charCodeAt(i);
    const dt = new DataTransfer();
    dt.setData("application/x-paperboy", JSON.stringify({ kind: "media", documentId: id, url: "/api/v1/media/library-original.png", alt: "" }));
    dt.items.add(new File([arr], "tagalong.png", { type: "image/png" }));
    const fire = (t: string) => target.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
    fire("dragenter");
    fire("dragover");
    fire("drop");
  }, assetId);

  await expect(area.getByRole("button", { name: "Replace" }).first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(2000);
  expect(await mediaCount()).toBe(before);

  await page.getByRole("treeitem", { name: new RegExp(unique) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
});

test("side panes can be pinned or set to auto-hide (collapse to an edge rail)", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");

  await expect(page.getByPlaceholder("Filter…")).toBeVisible();
  await page.getByRole("button", { name: "Auto-hide this panel" }).first().click();
  await expect(page.getByPlaceholder("Filter…")).toBeHidden();
  const rail = page.getByRole("button", { name: "Show Content panel" });
  await expect(rail).toBeVisible();
  await rail.click();
  await expect(page.getByPlaceholder("Filter…")).toBeVisible();
});

test("editor workspace panes are resizable (drag handles present)", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await expect(page.getByRole("separator")).toHaveCount(2);
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(page.getByRole("separator")).toHaveCount(3);
  const handle = page.getByRole("separator").last();
  const b = await handle.boundingBox();
  if (b) {
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x - 120, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
  }
  await expect(editorName(page)).toHaveValue("Home");
});

test("block card header controls stay inside the card in a narrow form column", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "Side by side" }).click();
  const handle = page.getByRole("separator").last();
  const hb = await handle.boundingBox();
  if (hb) {
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x - 600, hb.y + hb.height / 2, { steps: 10 });
    await page.mouse.up();
  }
  const card = page.locator('[id^="pb-block-"]').first();
  await card.scrollIntoViewIfNeeded();
  const actions = card.getByRole("button", { name: /^Actions for / }).first();
  const cardBox = (await card.boundingBox())!;
  const btnBox = (await actions.boundingBox())!;
  expect(btnBox.x + btnBox.width, "Row actions must not overflow their block row").toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
});

async function addBlock(page: Page, name: string, scope?: Locator) {
  await (scope ?? page).getByRole("button", { name: /^Add (block|question)$/ }).first().click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

const blockToggle = (row: Locator) => row.locator("> div > button[aria-expanded]:not([aria-haspopup])");

async function openBlock(scope: Page | Locator, index = 0) {
  const row = scope.locator(`li#pb-block-${index}`);
  const toggle = blockToggle(row);
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  return row;
}

async function waitPreviewFrame(page: Page) {
  for (let i = 0; i < 40; i++) {
    const f = page.frames().find((fr) => /:8092(\/|$)/.test(fr.url()));
    if (f) return f;
    await page.waitForTimeout(250);
  }
  throw new Error(`preview iframe never appeared; frames: ${page.frames().map((f) => f.url()).join(", ")}`);
}

test("visual editing: a preview 'edit' message switches tab + focuses the field/block", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");

  await page.getByRole("button", { name: "Side by side" }).click();
  const previewFrame = await waitPreviewFrame(page);

  await previewFrame.evaluate(() => window.parent.postMessage({ type: "paperboy:edit", field: "metaTitle" }, "*"));
  await expect(page.locator("#f-metaTitle")).toBeFocused({ timeout: 5000 });

  await previewFrame.evaluate(() =>
    window.parent.postMessage({ type: "paperboy:edit", field: "mainArea", blockIndex: 0 }, "*"),
  );
  await expect(page.locator("#pb-block-0")).toBeVisible({ timeout: 5000 });
});

test("visual editing: a field INSIDE a block opens the on-page overlay scoped to that block", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "On-page" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.evaluate(() =>
    window.parent.postMessage(
      { type: "paperboy:edit", field: "title", blockIndex: 0, blockType: "HeroBlock", rect: { x: 40, y: 40, w: 240, h: 28 }, click: { x: 60, y: 54 } },
      "*",
    ),
  );
  await expect(page.getByText("Edit on page")).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Property groups" })).toHaveCount(0);
});

test("visual editing: a shared block edits On-page on its standalone preview (#99)", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const headers = { "x-csrf-token": ((await me.json()) as { csrfToken: string }).csrfToken, origin: "http://localhost:8090" };
  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "CardBlock", parentId: null, locale: "en", name: `OPE Card ${Date.now().toString(36)}`, data: { title: "Before" } },
  });
  expect(created.ok(), `create card: ${created.status()} ${await created.text()}`).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${documentId}`);
  await page.getByRole("button", { name: "On-page" }).click();
  await expect(page.getByRole("button", { name: "On-page" })).toHaveAttribute("aria-pressed", "true");
  const frame = await waitPreviewFrame(page);
  await expect.poll(() => frame.url(), { timeout: 15_000 }).toContain(`/preview/block/${documentId}`);
  await frame.locator('[data-pb-field="title"]').click();
  await expect(page.getByText("Edit on page")).toBeVisible({ timeout: 5000 });
  await page.getByRole("textbox", { name: "Title" }).fill("After on-page");
  await expect
    .poll(async () => ((await (await page.request.get(`/api/v1/manage/content/${documentId}?locale=en`)).json()) as { data: { title?: string } }).data.title, { timeout: 10_000 })
    .toBe("After on-page");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Edit on page")).toHaveCount(0);
  await expect(async () => {
    await frame.evaluate(() =>
      window.parent.postMessage(
        { type: "paperboy:edit", field: "title", blockIndex: 0, blockType: "CardBlock", rect: { x: 40, y: 40, w: 240, h: 28 }, click: { x: 60, y: 54 } },
        "*",
      ),
    );
    await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("After on-page", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
});

test("the preview is framed once: a fresh preview token (mount, focus, interval) does not reload the page", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const headers = { "x-csrf-token": ((await me.json()) as { csrfToken: string }).csrfToken, origin: "http://localhost:8090" };
  const created = await page.request.post("/api/v1/manage/content", { headers, data: { type: "LandingPage", parentId: null, locale: "en", name: `Framed ${Date.now().toString(36)}` } });
  expect(created.ok(), await created.text()).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };
  let frameLoads = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() !== page.mainFrame() && r.url().includes("pbt=")) frameLoads++;
  });

  await page.goto(`/edit/${documentId}`);
  await page.getByRole("button", { name: "On-page", exact: true }).click();
  const frame = await waitPreviewFrame(page);
  await expect.poll(() => frame.locator("[data-pb-field]").count(), { timeout: 20_000 }).toBeGreaterThan(0);
  const loaded = frameLoads;
  expect(loaded, "framed once on open").toBe(1);

  const minted = page.waitForResponse((r) => r.url().includes("/manage/preview-token"));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await minted;
  await page.waitForTimeout(1500);
  expect(frameLoads, "no reload for a new token").toBe(loaded);
  await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
});

test("visual editing: an add-block message from the preview opens the area palette and appends", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };
  const inst = await page.request.post("/api/v1/manage/type-templates/SectionPage/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate SectionPage: ${inst.status()} ${await inst.text()}`).toBe(true);
  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "SectionPage", parentId: null, locale: "en", name: `AreaAdd ${Date.now().toString(36)}` },
  });
  expect(created.ok(), `create host: ${created.status()} ${await created.text()}`).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${documentId}`);
  await page.getByRole("button", { name: "Side by side" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.evaluate(() =>
    window.parent.postMessage(
      { type: "paperboy:add-block", field: "mainArea", rect: { x: 40, y: 120, w: 600, h: 300 } },
      "*",
    ),
  );
  const dialog = page.getByRole("dialog", { name: "Add block" });
  await expect(dialog.getByRole("button", { name: "Existing block…" })).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Hero", exact: true }).click();
  await expect(page.getByText("Block added").first()).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole("button", { name: /^Actions for Hero/ })).toBeVisible();
  await frame.evaluate(() =>
    window.parent.postMessage(
      { type: "paperboy:add-block", field: "notAField", rect: { x: 10, y: 10, w: 100, h: 100 } },
      "*",
    ),
  );
  await expect(page.getByText("Couldn’t add here").first()).toBeVisible({ timeout: 5000 });
  await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
});

test("visual editing: anchored block palette follows content area on preview scroll", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };
  const inst = await page.request.post("/api/v1/manage/type-templates/SectionPage/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate SectionPage: ${inst.status()} ${await inst.text()}`).toBe(true);
  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "SectionPage", parentId: null, locale: "en", name: `PaletteScroll ${Date.now().toString(36)}` },
  });
  expect(created.ok(), `create host: ${created.status()} ${await created.text()}`).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${documentId}`);
  await page.getByRole("button", { name: "Side by side" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.locator("body.pb-editing").waitFor({ state: "attached", timeout: 20_000 });

  await frame.evaluate(() => {
    document.body.style.minHeight = "3000px";
  });

  const area = frame.locator('[data-pb-area="mainArea"]');
  await expect(area).toBeVisible({ timeout: 10_000 });
  await area.hover();
  const addChip = frame.locator(".pb-area-add");
  await expect(addChip).toBeVisible({ timeout: 5000 });
  await addChip.click();

  const dialog = page.getByRole("dialog", { name: "Add block" });
  await expect(dialog).toBeVisible({ timeout: 5000 });

  const dialogBefore = (await dialog.boundingBox())!;
  const areaBefore = (await area.boundingBox())!;
  const offsetBefore = dialogBefore.y - areaBefore.y;

  await frame.evaluate(() => window.scrollBy(0, 150));

  await expect.poll(async () => {
    const d = await dialog.boundingBox();
    return d?.y;
  }, { timeout: 5000 }).not.toBe(dialogBefore.y);

  const dialogAfter = (await dialog.boundingBox())!;
  const areaAfter = (await area.boundingBox())!;
  const offsetAfter = dialogAfter.y - areaAfter.y;

  expect(offsetAfter).toBeCloseTo(offsetBefore, 1);

  await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
});

test("focusing a block field in the form highlights that block's field in the preview", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "Side by side" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.locator("body.pb-editing").waitFor({ state: "attached", timeout: 20_000 });
  await openBlock(page);
  await page.locator("#bf-h1-title").click();
  await expect(frame.locator('[data-pb-block-index="0"] [data-pb-field="title"]')).toHaveClass(/pb-focus/, { timeout: 3000 });
});

test("the 'no bridge' hint never appears for a frontend that runs the bridge", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "Side by side" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.locator("body.pb-editing").waitFor({ state: "attached", timeout: 20_000 });
  const hint = page.getByText("No response from the preview bridge");
  await expect(hint).toHaveCount(0);
  for (const device of ["tablet", "mobile", "desktop"]) {
    await page.getByRole("button", { name: new RegExp(`^${device}$`, "i") }).click();
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(5000);
  await expect(hint).toHaveCount(0);
});

test("on-page edit of a block field called 'name' edits the BLOCK, not the page title", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const heroRes = await page.request.get("/api/v1/manage/content-types/HeroBlock");
  const hero = (await heroRes.json()) as { fields: { name: string }[]; [k: string]: unknown };
  if (!hero.fields.some((f) => f.name === "name")) {
    const put = await page.request.put("/api/v1/manage/content-types/HeroBlock", {
      headers,
      data: {
        ...hero,
        fields: [
          ...hero.fields,
          { name: "name", displayName: "Person name", type: "text", delivery: "public", helpText: "The person's name." },
        ],
      },
    });
    expect(put.ok(), `add name field: ${put.status()} ${await put.text()}`).toBe(true);
  }

  const tree = await page.request.get("/api/v1/manage/content/tree");
  const home = ((await tree.json()) as { documentId: string; name: string }[]).find((n) => /Home/.test(n.name))!;
  const current = await page.request.get(`/api/v1/manage/content/${home.documentId}?locale=en`);
  const data = ((await current.json()) as { data: Record<string, unknown> }).data;
  const area = (Array.isArray(data.mainArea) ? data.mainArea : []) as { blockType: string; inline: Record<string, unknown> | null }[];
  const heroIndex = area.findIndex((b) => b.blockType === "HeroBlock" && b.inline !== null);
  expect(heroIndex, "the seeded Home page has an inline hero block").toBeGreaterThanOrEqual(0);
  const save = await page.request.put(`/api/v1/manage/content/${home.documentId}?locale=en`, {
    headers,
    data: {
      data: {
        ...data,
        mainArea: area.map((b, i) => (i === heroIndex ? { ...b, inline: { ...b.inline, name: "Hans Christian" } } : b)),
      },
    },
  });
  expect(save.ok(), `save hero name: ${save.status()} ${await save.text()}`).toBe(true);

  await page.reload();
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "On-page" }).click();
  const frame = await waitPreviewFrame(page);
  await frame.locator("body.pb-editing").waitFor({ state: "attached", timeout: 20_000 });

  await frame.evaluate(
    (i) =>
      window.parent.postMessage(
        { type: "paperboy:edit", field: "name", blockIndex: i, blockType: "HeroBlock", rect: { x: 30, y: 30, w: 200, h: 24 }, click: { x: 40, y: 40 } },
        "*",
      ),
    heroIndex,
  );

  await expect(page.getByText("Edit on page")).toBeVisible({ timeout: 5000 });
  const input = page.getByRole("textbox", { name: "Person name" });
  await expect(input).toBeVisible();
  await expect(input).toHaveValue("Hans Christian");

  // Why: Leaving the extra field behind makes earlier tests ambiguous on "Name" when the suite is run again locally.
  await page.request.put("/api/v1/manage/content-types/HeroBlock", {
    headers,
    data: { ...hero, fields: hero.fields.filter((f) => f.name !== "name") },
  });
});

test("building a form: the key fills itself in from the label, and a clash is called out", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const inst = await page.request.post("/api/v1/manage/type-templates/Form/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate Form: ${inst.status()} ${await inst.text()}`).toBe(true);

  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "Form", parentId: null, locale: "en", name: `E2E form ${Date.now()}` },
  });
  expect(created.ok(), `create form: ${created.status()} ${await created.text()}`).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${documentId}`);
  await page.reload();
  const area = page.getByTestId("content-area-fields");
  await expect(area).toBeVisible({ timeout: 20_000 });

  await addBlock(page, "Text field", area);
  await addBlock(page, "Email field", area);

  const first = await openBlock(area, 0);
  await expect(first.getByRole("textbox").first()).toHaveAttribute("aria-label", "Label");

  await first.getByRole("button", { name: /Answer rules/ }).click();

  const firstKey = first.getByRole("textbox", { name: "Field key" });
  await expect(firstKey).toHaveValue("");
  await first.getByRole("textbox", { name: "Label" }).fill("Company name");
  await first.getByRole("textbox", { name: "Label" }).blur();
  await expect(firstKey).toHaveValue("companyName");

  await firstKey.fill("firm");
  await first.getByRole("textbox", { name: "Label" }).fill("Company or organisation");
  await first.getByRole("textbox", { name: "Label" }).blur();
  await expect(firstKey).toHaveValue("firm");

  const second = await openBlock(area, 1);
  await second.getByRole("button", { name: /Answer rules/ }).click();
  const clash = area.getByText("duplicate key");
  await expect(clash).toHaveCount(0);
  await second.getByRole("textbox", { name: "Field key" }).fill("firm");
  await expect(first.getByText("duplicate key")).toBeVisible();
  await expect(second.getByText("duplicate key")).toBeVisible();

  await second.getByRole("textbox", { name: "Field key" }).fill("email");
  await expect(clash).toHaveCount(0);

  const del = await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  expect(del.ok(), `delete form: ${del.status()}`).toBe(true);
});

test("the existing-block picker searches, and never offers a block the area forbids", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const inst = await page.request.post("/api/v1/manage/type-templates/Form/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate Form: ${inst.status()}`).toBe(true);

  const outsider = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "CardBlock", parentId: null, locale: "en", name: `Picker outsider ${Date.now()}` },
  });
  expect(outsider.ok(), `create CardBlock: ${outsider.status()} ${await outsider.text()}`).toBe(true);
  const outsiderDoc = (await outsider.json()) as { documentId: string; name: string };
  const outsiderName = outsiderDoc.name;

  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "Form", parentId: null, locale: "en", name: `Picker form ${Date.now()}` },
  });
  const formDoc = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${formDoc.documentId}`);
  await page.reload();
  await expect(page.getByTestId("content-area-fields")).toBeVisible({ timeout: 20_000 });

  await page.getByTestId("content-area-fields").getByRole("button", { name: "Add question" }).click();
  await page.getByRole("menuitem", { name: /^Existing block/ }).click();
  const picker = page.getByRole("dialog", { name: "Insert an existing block" });
  await expect(picker).toBeVisible();

  await expect(picker.getByText(outsiderName)).toHaveCount(0);
  await expect(picker.getByText(/not allowed in this area/)).toBeVisible();

  await picker.getByRole("searchbox", { name: "Search blocks and pages" }).fill("home");
  await expect(picker.getByText("Pages (as teaser)")).toBeVisible();
  await picker.getByRole("searchbox", { name: "Search blocks and pages" }).fill("zzz-no-such-block");
  await expect(picker.getByText(/Nothing matches/)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  for (const id of [formDoc.documentId, outsiderDoc.documentId]) {
    await page.request.delete(`/api/v1/manage/content/${id}`, { headers });
  }
});

test("an area that allows ANY block still does not offer parts (a form's field blocks)", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const inst = await page.request.post("/api/v1/manage/type-templates/Form/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate Form: ${inst.status()}`).toBe(true);

  const typeName = "PartsProbePage";
  await page.request.put(`/api/v1/manage/content-types/${typeName}`, {
    headers,
    data: {
      name: typeName,
      displayName: "Parts probe page",
      kind: "page",
      fields: [{ name: "openArea", displayName: "Open area", type: "contentArea", delivery: "public", allowedBlocks: [] }],
    },
  }).catch(() => undefined);
  const createType = await page.request.post("/api/v1/manage/content-types", {
    headers,
    data: {
      name: typeName,
      displayName: "Parts probe page",
      kind: "page",
      fields: [{ name: "openArea", displayName: "Open area", type: "contentArea", delivery: "public", allowedBlocks: [] }],
    },
  });
  expect([200, 409]).toContain(createType.status());

  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: typeName, parentId: null, locale: "en", name: `Parts probe ${Date.now()}` },
  });
  expect(created.ok(), `create page: ${created.status()} ${await created.text()}`).toBe(true);
  const doc = (await created.json()) as { documentId: string };

  await page.goto(`/edit/${doc.documentId}`);
  await page.reload();
  const openArea = page.getByTestId("content-area-openArea");
  await expect(openArea).toBeVisible({ timeout: 20_000 });

  await openArea.getByRole("button", { name: "Add block" }).click();

  const palette = page.getByRole("menu");
  await expect(palette.getByRole("menuitem").first()).toBeVisible({ timeout: 20_000 });

  await expect(palette.getByRole("menuitem", { name: "Hero", exact: true })).toBeVisible();
  for (const part of [
    "Date field",
    "Number field",
    "Consent checkbox",
    "Explanatory text",
    "Accordion item",
    "Link item",
    "Question with answer",
  ]) {
    await expect(palette.getByRole("menuitem", { name: part, exact: true }), part).toHaveCount(0);
  }
  await expect(palette.getByRole("menuitem", { name: "Form", exact: true })).toHaveCount(0);
  await expect(palette.getByRole("menuitem", { name: /^Existing block/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.request.delete(`/api/v1/manage/content/${doc.documentId}`, { headers });
  await page.request.delete(`/api/v1/manage/content-types/${typeName}`, { headers });
});

test("a reference field offers what its allowedTypes say — including blocks", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const inst = await page.request.post("/api/v1/manage/type-templates/Form/instantiate", {
    headers,
    data: { withBlocks: true, updateExisting: true },
  });
  expect(inst.ok(), `instantiate Form: ${inst.status()}`).toBe(true);

  const typeName = "RefProbePage";
  const def = {
    name: typeName,
    displayName: "Ref probe page",
    kind: "page",
    fields: [{ name: "pickedForm", displayName: "Picked form", type: "reference", delivery: "public", allowedTypes: ["Form"] }],
  };
  const createType = await page.request.post("/api/v1/manage/content-types", { headers, data: def });
  if (createType.status() === 409) {
    const put = await page.request.put(`/api/v1/manage/content-types/${typeName}`, { headers, data: def });
    expect(put.ok(), `update probe type: ${put.status()}`).toBe(true);
  } else {
    expect(createType.ok(), `create probe type: ${createType.status()} ${await createType.text()}`).toBe(true);
  }

  const formName = `Ref target form ${Date.now()}`;
  const form = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "Form", parentId: null, locale: "en", name: formName },
  });
  expect(form.ok(), `create form: ${form.status()}`).toBe(true);
  const formDoc = (await form.json()) as { documentId: string };

  const probe = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: typeName, parentId: null, locale: "en", name: `Ref probe ${Date.now()}` },
  });
  const probeDoc = (await probe.json()) as { documentId: string };

  await page.goto(`/edit/${probeDoc.documentId}`);
  await page.reload();
  const picker = page.getByLabel("Picked form");
  await expect(picker).toBeVisible({ timeout: 20_000 });

  await expect(picker.locator("option", { hasText: formName })).toHaveCount(1);
  await expect(picker.locator("option", { hasText: "Home" })).toHaveCount(0);
  await expect(picker.locator("option").first()).not.toHaveText(/choose a page/);

  await picker.selectOption({ label: formName });
  const saved = await page.request.get(`/api/v1/manage/content/${probeDoc.documentId}?locale=en`);
  expect(saved.ok()).toBe(true);

  for (const id of [probeDoc.documentId, formDoc.documentId]) {
    await page.request.delete(`/api/v1/manage/content/${id}`, { headers });
  }
  await page.request.delete(`/api/v1/manage/content-types/${typeName}`, { headers });
});

test("the link editor picks a PAGE, so the link cannot rot", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const typeName = "LinkGuiProbePage";
  const def = {
    name: typeName,
    displayName: "Link GUI probe",
    kind: "page",
    fields: [{ name: "cta", displayName: "Call to action", type: "link", delivery: "public" }],
  };
  const created = await page.request.post("/api/v1/manage/content-types", { headers, data: def });
  if (created.status() === 409) {
    expect((await page.request.put(`/api/v1/manage/content-types/${typeName}`, { headers, data: def })).ok()).toBe(true);
  } else {
    expect(created.ok(), `create type: ${created.status()} ${await created.text()}`).toBe(true);
  }

  const probe = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: typeName, parentId: null, locale: "en", name: `Link GUI probe ${Date.now()}` },
  });
  const doc = (await probe.json()) as { documentId: string };

  await page.goto(`/edit/${doc.documentId}`);
  await page.reload();
  const modes = page.getByRole("radiogroup", { name: "Link type" });
  await expect(modes).toBeVisible({ timeout: 20_000 });

  await expect(modes.getByRole("radio", { name: "Page" })).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Call to action" }).click();
  const picker = page.getByRole("dialog", { name: "Choose a page" });
  await picker.getByRole("searchbox", { name: "Search pages" }).fill("home");
  await picker.getByRole("button", { name: "Home", exact: true }).click();
  await expect(page.getByText("follows the page")).toBeVisible();

  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 15_000 });

  const saved = await page.request.get(`/api/v1/manage/content/${doc.documentId}?locale=en`);
  const cta = ((await saved.json()) as { data: { cta?: { documentId?: string; href?: string } } }).data.cta;
  expect(cta?.documentId, "the page's documentId is what got stored").toBeTruthy();
  expect(cta?.href ?? "").toBe("");

  await modes.getByRole("radio", { name: "URL" }).click();
  await page.getByRole("textbox", { name: "Link URL" }).fill(["javascript", ":alert(1)"].join(""));
  await expect(page.getByText(/would run code in the visitor/)).toBeVisible();

  await modes.getByRole("radio", { name: "Anchor" }).click();
  await page.getByRole("textbox", { name: "Anchor on this page" }).fill("contact");
  await expect(page.getByText("#contact", { exact: false })).toBeVisible();

  await page.request.delete(`/api/v1/manage/content/${doc.documentId}`, { headers });
  await page.request.delete(`/api/v1/manage/content-types/${typeName}`, { headers });
});

test("clicking outside a property in on-page mode STAYS in on-page mode", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.getByRole("button", { name: "On-page" }).click();
  const onpage = page.getByRole("button", { name: "On-page" });
  await expect(onpage).toHaveAttribute("aria-pressed", "true");

  const frame = await waitPreviewFrame(page);
  await frame.evaluate(() =>
    window.parent.postMessage(
      { type: "paperboy:edit", field: "mainArea", rect: { x: 40, y: 400, w: 600, h: 220 }, click: { x: 300, y: 500 } },
      "*",
    ),
  );
  await page.waitForTimeout(1200);

  await expect(onpage).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "false");

  await frame.evaluate(() =>
    window.parent.postMessage(
      { type: "paperboy:edit", field: "heading", rect: { x: 40, y: 80, w: 400, h: 40 }, click: { x: 60, y: 90 } },
      "*",
    ),
  );
  await expect(page.getByText("Edit on page")).toBeVisible({ timeout: 5000 });
  await expect(onpage).toHaveAttribute("aria-pressed", "true");
});

test("Publish is inert when there is nothing to publish, and wakes up on a change", async ({ page }) => {
  await login(page);
  const me = await page.request.get("/api/v1/auth/me");
  const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
  const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };

  const created = await page.request.post("/api/v1/manage/content", {
    headers,
    data: { type: "LandingPage", parentId: null, locale: "en", name: `Publish state ${Date.now()}` },
  });
  expect(created.ok(), `create: ${created.status()} ${await created.text()}`).toBe(true);
  const { documentId } = (await created.json()) as { documentId: string };

  const saved = await page.request.put(`/api/v1/manage/content/${documentId}?locale=en`, {
    headers,
    data: { data: { heading: "Nothing pending" } },
  });
  expect(saved.ok(), `save: ${saved.status()} ${await saved.text()}`).toBe(true);
  const published = await page.request.post(`/api/v1/manage/content/${documentId}/publish?locale=en`, { headers, data: {} });
  expect(published.ok(), `publish: ${published.status()} ${await published.text()}`).toBe(true);

  await page.goto(`/edit/${documentId}`);
  const publishBtn = page.getByRole("button", { name: "Publish", exact: true });
  await expect(publishBtn).toBeVisible({ timeout: 20_000 });

  await expect(publishBtn).toBeDisabled();

  const heading = page.locator("#f-heading");
  await expect(heading).toBeVisible();
  await heading.fill("Now there is something to publish");
  await expect(page.getByText("All changes saved")).toBeVisible({ timeout: 15_000 });
  await expect(publishBtn).toBeEnabled();

  await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
});

test("visual editing: the admin IGNORES an edit message that is not from the preview origin", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await page.evaluate(() => window.postMessage({ type: "paperboy:edit", field: "metaTitle" }, "*"));
  await page.waitForTimeout(1000);
  await expect(page.locator("#f-metaTitle")).toHaveCount(0);
});

test("editor has a dedicated SEO tab with meta + OpenGraph fields", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  const seoTab = page.getByRole("tab", { name: "SEO" });
  await expect(seoTab).toBeVisible();
  await seoTab.click();
  await expect(page.getByLabel("Meta title")).toBeVisible();
  await expect(page.getByLabel("Meta description")).toBeVisible();
  await expect(page.getByText("Social share image")).toBeVisible();
});

test("with no AI provider the editor shows no AI entry points", async ({ page }) => {
  await login(page);
  await page.getByRole("treeitem", { name: /Home/ }).click();
  await expect(editorName(page)).toHaveValue("Home");
  await expect(page.getByRole("button", { name: "Content actions" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Writing assistant/ })).toHaveCount(0);
});

test("a nested child renders its OWN name (not its parent's) and a unique row", async ({ page }) => {
  await login(page);
  const x = `Child-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(x);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: new RegExp(x) })).toBeVisible({ timeout: 10000 });
  await page.getByRole("treeitem", { name: new RegExp(x) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…", exact: true }).click();
  await page.getByLabel("New parent").selectOption({ label: "Home" });
  await page.getByRole("button", { name: "Move here" }).click();
  await page.getByRole("treeitem", { name: /Home/ }).first().locator("button[aria-label='Expand']").click().catch(() => {});
  await expect(page.getByRole("treeitem", { name: new RegExp(x) })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("treeitem", { name: /Home/ })).toHaveCount(1);
});

test("drag a page to the RIGHT onto another page nests it (drag-to-nest)", async ({ page }) => {
  await login(page);
  const moves: Array<{ parentId?: string | null }> = [];
  page.on("request", (r) => {
    if (r.url().includes("/move") && r.method() === "POST") {
      try { moves.push(JSON.parse(r.postData() ?? "{}")); } catch { /* Why: A move request without a JSON body is not a re-parent, so there is nothing to record. */ }
    }
  });
  const unique = `Nestme-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "Create new content" }).click();
  const dlg = page.getByRole("dialog", { name: "Create content" });
  await dlg.getByLabel("Name").fill(unique);
  await dlg.getByRole("button", { name: "Create", exact: true }).click();
  const row = page.getByRole("treeitem", { name: new RegExp(unique) });
  await expect(row).toBeVisible();

  const grip = row.getByRole("button", { name: /Drag to reorder/ });
  const home = page.getByRole("treeitem", { name: /Home/ }).first();
  const g = await grip.boundingBox();
  const h = await home.boundingBox();
  if (!g || !h) throw new Error("missing bounding boxes");
  const h0 = await home.boundingBox();
  if (!h0) throw new Error("missing home box");
  const sx = g.x + g.width / 2;
  const sy = g.y + g.height / 2;
  const ty = h0.y + h0.height / 2;
  async function dragRightOntoHome() {
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 12, sy, { steps: 3 });
    await page.waitForTimeout(50);
    await page.mouse.move(sx + 30, ty, { steps: 10 });
    await page.waitForTimeout(50);
    await page.mouse.move(sx + 50, ty, { steps: 4 });
    await page.waitForTimeout(50);
    await page.mouse.up();
    await page.waitForTimeout(250);
  }
  const nested = () => moves.some((m) => typeof m.parentId === "string" && m.parentId.length > 0);
  for (let i = 0; i < 8 && !nested(); i++) await dragRightOntoHome();

  expect(nested()).toBe(true);
});

test.describe("forms builder", () => {
  async function createForm(page: Page): Promise<{ documentId: string; headers: Record<string, string> }> {
    const me = await page.request.get("/api/v1/auth/me");
    const csrf = ((await me.json()) as { csrfToken: string }).csrfToken;
    const headers = { "x-csrf-token": csrf, origin: "http://localhost:8090" };
    const inst = await page.request.post("/api/v1/manage/type-templates/Form/instantiate", {
      headers,
      data: { withBlocks: true, updateExisting: true },
    });
    expect(inst.ok(), `instantiate Form template: ${inst.status()} ${await inst.text()}`).toBe(true);
    const created = await page.request.post("/api/v1/manage/content", {
      headers,
      data: { type: "Form", parentId: null, locale: "en", name: `Builder-${Date.now().toString(36)}` },
    });
    expect(created.ok(), `create form: ${created.status()} ${await created.text()}`).toBe(true);
    const { documentId } = (await created.json()) as { documentId: string };
    return { documentId, headers };
  }

  test("questions are built, not block-plumbed: essentials first, rules behind a disclosure", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);
    await page.goto(`/edit/${documentId}`);
    const area = page.getByTestId("content-area-fields");
    await expect(area).toBeVisible({ timeout: 20_000 });

    await area.getByRole("button", { name: "Add question" }).click();
    await page.getByRole("menuitem", { name: "Text field" }).click();

    const q = area.locator("li#pb-block-0");
    const label = q.getByLabel("Label", { exact: true });
    await label.fill("Your name");
    await expect(q.getByTestId("question-preview").getByText("Your name")).toBeVisible();
    await expect(q.getByLabel("Required")).toBeVisible();

    await label.press("Tab");
    await expect(q.getByTestId("question-key")).toContainText("yourName");

    const rules = q.getByRole("button", { name: /Answer rules/ });
    await expect(rules).toHaveAttribute("aria-expanded", "false");
    await expect(q.getByLabel("Field key")).toHaveCount(0);
    await rules.click();
    await expect(q.getByLabel("Field key")).toHaveValue("yourName");
    await expect(q.getByLabel("Pattern")).toBeVisible();

    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("choice questions edit options as plain lines with parsed, warning-bearing feedback", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);
    await page.goto(`/edit/${documentId}`);
    const area = page.getByTestId("content-area-fields");
    await expect(area).toBeVisible({ timeout: 20_000 });

    await area.getByRole("button", { name: "Add question" }).click();
    await page.getByRole("menuitem", { name: "Dropdown" }).click();

    const q = area.locator("li#pb-block-0");
    const opts = q.getByLabel("Options", { exact: true });
    await opts.fill("support|I need help\nsales");
    await expect(q.getByTestId("option-chip")).toHaveCount(2);
    await expect(q.getByTestId("option-chip").filter({ hasText: "I need help" })).toBeVisible();

    await opts.fill("support|I need help\nsupport|Something else");
    await expect(q.getByText(/duplicate/i)).toBeVisible();

    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("a form never hides its editor: remembered On-page falls back to the builder", async ({ page }) => {
    await login(page);
    await page.getByRole("treeitem", { name: /Home/ }).click();
    await expect(editorName(page)).toHaveValue("Home");
    await page.getByRole("button", { name: "On-page" }).click();
    await expect(page.getByRole("button", { name: "On-page" })).toHaveAttribute("aria-pressed", "true");

    const { documentId, headers } = await createForm(page);
    await page.goto(`/edit/${documentId}`);
    await expect(page.getByTestId("content-area-fields")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "On-page" })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Standalone", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await page.locator("iframe").first().getAttribute("src")) ?? "", { timeout: 15_000 })
      .toContain(`/preview/block/${documentId}`);

    await page.getByRole("treeitem", { name: /Home/ }).click();
    await expect(editorName(page)).toHaveValue("Home");
    await expect(page.getByRole("button", { name: "On-page" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "On-page" })).toHaveAttribute("aria-pressed", "true");

    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("form settings are grouped into native tabs", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);
    await page.goto(`/edit/${documentId}`);
    await expect(page.getByRole("tab", { name: "After submitting" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("tab", { name: "Protection & privacy" })).toBeVisible();
    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("a used form shows where it lives, and Side by side previews the page that embeds it", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);

    await page.goto(`/edit/${documentId}`);
    await expect(page.getByText("not placed on any page yet")).toBeVisible({ timeout: 20_000 });

    const instSection = await page.request.post("/api/v1/manage/type-templates/SectionPage/instantiate", {
      headers,
      data: { withBlocks: true, updateExisting: true },
    });
    expect(instSection.ok(), `instantiate SectionPage: ${instSection.status()} ${await instSection.text()}`).toBe(true);
    const pageName = `Form host ${Date.now().toString(36)}`;
    const createdPage = await page.request.post("/api/v1/manage/content", {
      headers,
      data: { type: "SectionPage", parentId: null, locale: "en", name: pageName },
    });
    expect(createdPage.ok(), `create host: ${createdPage.status()} ${await createdPage.text()}`).toBe(true);
    const host = (await createdPage.json()) as { documentId: string };
    const put = await page.request.put(`/api/v1/manage/content/${host.documentId}?locale=en`, {
      headers,
      data: {
        data: {
          heading: pageName,
          mainArea: [{ key: "b_e2e_usage", blockType: "Form", display: "automatic", inline: null, ref: documentId }],
        },
      },
    });
    expect(put.ok(), `place form: ${put.status()} ${await put.text()}`).toBe(true);

    await page.goto(`/edit/${documentId}`);
    await expect(page.getByRole("button", { name: pageName, exact: true })).toBeVisible({ timeout: 20_000 });
    const split = page.getByRole("button", { name: "Side by side" });
    await expect(split).toBeEnabled();
    await expect(page.getByRole("button", { name: "On-page" })).toBeEnabled();
    await split.click();
    const src = async () => (await page.locator("iframe").first().getAttribute("src")) ?? "";
    await expect.poll(src, { timeout: 15_000 }).toContain(`/preview/block/${documentId}`);
    await page.getByRole("combobox", { name: "Preview target" }).selectOption({ label: `on ${pageName}` });
    await expect.poll(src, { timeout: 15_000 }).toContain("/form-host");
    await expect(page.getByRole("button", { name: "On-page" })).toBeDisabled();
    const hostFrame = await waitPreviewFrame(page);
    await hostFrame.evaluate(() =>
      window.parent.postMessage({ type: "paperboy:add-block", field: "mainArea", rect: { x: 10, y: 10, w: 100, h: 100 } }, "*"),
    );
    await page.waitForTimeout(600);
    await expect(page.getByRole("dialog", { name: /Add block|Edit property/ })).toHaveCount(0);

    await page.request.delete(`/api/v1/manage/content/${host.documentId}`, { headers });
    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("standalone block preview is this document: an add-block on its own area opens the palette", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);
    await page.goto(`/edit/${documentId}`);
    await page.getByRole("button", { name: "Side by side" }).click();
    const src = async () => (await page.locator("iframe").first().getAttribute("src")) ?? "";
    await expect.poll(src, { timeout: 15_000 }).toContain(`/preview/block/${documentId}`);
    const frame = await waitPreviewFrame(page);
    await frame.evaluate(() =>
      window.parent.postMessage(
        { type: "paperboy:add-block", field: "fields", rect: { x: 10, y: 10, w: 100, h: 100 } },
        "*",
      ),
    );
    await expect(page.getByRole("dialog", { name: "Add block" })).toBeVisible({ timeout: 5000 });
    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });

  test("the asset pane can filter shared blocks down to forms", async ({ page }) => {
    await login(page);
    const { documentId, headers } = await createForm(page);
    await page.goto("/edit");
    const kindFilter = page.getByRole("group", { name: "Block kind" });
    await expect(kindFilter).toBeVisible({ timeout: 20_000 });

    const assets = page.getByRole("complementary").filter({ hasText: "Assets" });
    await kindFilter.getByRole("button", { name: "Forms" }).click();
    await expect(assets.getByRole("button", { name: /Featured Card/ })).toHaveCount(0);
    await expect(assets.getByRole("button", { name: /^Builder-/ }).first()).toBeVisible();

    await kindFilter.getByRole("button", { name: "All" }).click();
    await expect(assets.getByRole("button", { name: /Featured Card/ }).first()).toBeVisible();

    await page.request.delete(`/api/v1/manage/content/${documentId}`, { headers });
  });
});

test.describe("mobile (390×844)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("settings drills list → panel → back, and hash deep-links open the panel", async ({ page }) => {
    await login(page);
    await page.goto("/settings");
    const nav = page.getByRole("navigation", { name: "Settings sections" });
    await expect(nav).toBeVisible();
    const listHeading = page.getByRole("heading", { name: "Settings", level: 1 });
    await expect(listHeading).toBeVisible();
    await expect(listHeading).not.toBeFocused();
    await expect(page.getByRole("heading", { name: "Content types" })).toHaveCount(0);

    await nav.getByRole("button", { name: "Redirects" }).click();
    const panelHeading = page.getByRole("heading", { name: "Redirects", level: 2 }).first();
    await expect(panelHeading).toBeVisible();
    await expect(panelHeading).toBeFocused();
    await expect(nav).toHaveCount(0);

    const back = page.getByRole("button", { name: "Back to settings", exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(nav).toBeVisible();
    await expect(listHeading).toBeVisible();
    await expect(listHeading).toBeFocused();
    await expect(page.getByRole("heading", { name: "Redirects" })).toHaveCount(0);

    // Why: Going from settings to settings#redirects is a fragment change that never remounts, unlike a real deep link.
    await page.goto("/dashboard");
    await page.goto("/settings#redirects");
    const deepHeading = page.getByRole("heading", { name: "Redirects", level: 2 }).first();
    await expect(deepHeading).toBeVisible();
    await expect(deepHeading).toBeFocused();
    await expect(page.getByRole("button", { name: "Back to settings", exact: true })).toBeVisible();
  });

  test("mobile settings (list and panel) and dashboard pass axe", async ({ page }) => {
    const paneSettled = (p: Page) =>
      p.locator(".animate-slide-up").first().evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

    await login(page);
    await page.goto("/settings");
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    await axeClean(page, "settings-mobile-list");
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Redirects" }).click();
    await expect(page.getByRole("button", { name: "Back to settings", exact: true })).toBeVisible();
    await paneSettled(page);
    await axeClean(page, "settings-mobile-panel");
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: "Newsroom dashboard" })).toBeVisible();
    await paneSettled(page);
    await axeClean(page, "dashboard-mobile");
  });

  test("dashboard and settings fit the phone: no horizontal overflow", async ({ page }) => {
    await login(page);
    await page.goto("/dashboard");
    const h1 = page.getByRole("heading", { name: "Newsroom dashboard" });
    await expect(h1).toBeVisible();
    const paneOverflow = await h1.evaluate((h) => {
      let n = h.parentElement;
      while (n && getComputedStyle(n).overflowY !== "auto") n = n.parentElement;
      return n ? n.scrollWidth - n.clientWidth : -1;
    });
    expect(paneOverflow).toBe(0);
    const docOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await docOverflow()).toBe(0);
    await page.goto("/settings");
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    expect(await docOverflow()).toBe(0);
  });
});
