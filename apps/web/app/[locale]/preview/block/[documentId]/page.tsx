import type { Metadata } from "next";
import { draftMode } from "next/headers";
import { notFound } from "next/navigation";
import { PreviewBridge } from "../../../../components/PreviewBridge";
import { StandaloneBlock } from "../../../../components/Renderer";
import { fetchById } from "../../../../lib/delivery";
import { adminOriginsFromEnv } from "../../../../lib/csp";
import { isPreviewRequest } from "../../../../lib/preview";

export const dynamic = "force-dynamic";

// Why: Without the 404 gate, anyone could read drafts on the public site by enumerating document ids.
export const metadata: Metadata = { title: "Block preview", robots: "noindex, nofollow" };

export default async function BlockPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; documentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ locale, documentId }, dm, sp] = await Promise.all([params, draftMode(), searchParams]);
  const preview = await isPreviewRequest(dm.isEnabled, sp);
  if (!preview) notFound();

  const content = await fetchById(documentId, locale, true);
  if (!content) notFound();

  return (
    <>
      <div className="draft-ribbon">Standalone preview — this block renders here without a page</div>
      <StandaloneBlock content={content} locale={locale} preview />
      <PreviewBridge parentOrigins={adminOriginsFromEnv()} />
    </>
  );
}
