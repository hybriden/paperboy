import { blockData, contentAreas, pbAreaAttrs, renderRichText, type AreaBlock, type DeliveryContent, type ExperimentExposure } from "@paperboycms/client";
import { ATTR } from "@paperboycms/preview/protocol";
import { standaloneAreaBlock } from "../lib/standalone-block";
import { DEFAULT_LOCALE } from "../lib/locale";
import { submitFormAction } from "../actions/submit-form";
import { Form } from "./Form";
import DOMPurify from "isomorphic-dompurify";
import { marked } from "marked";
import { fetchList } from "../lib/delivery";

marked.setOptions({ gfm: true, breaks: false });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return "";
}

const pbField = (name: string) => ({ [ATTR.field]: name });

// Why: React blocks javascript: links but lets data: and vbscript: through, and //host is an off-site link in disguise.
function safeHref(raw: string): string | null {
  const h = raw.trim();
  return /^(https?:|mailto:|tel:|\/(?!\/)|[#?.])/i.test(h) ? h : null;
}

function Rich({ doc, className }: { doc: unknown; className?: string }) {
  const html = richHtml(doc);
  if (html === null) return null;
  // oxlint-disable-next-line react/no-danger -- both branches of richHtml are safe HTML: DOMPurify-sanitised markdown, or renderRichText, which escapes text and allows safe URL schemes only
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

function richHtml(doc: unknown): string | null {
  if (typeof doc !== "string") return renderRichText(doc) || null;
  return doc.trim() ? DOMPurify.sanitize(marked.parse(doc, { async: false })) : null;
}

function richIsEmpty(doc: unknown): boolean {
  if (doc == null) return true;
  if (typeof doc === "string") return !doc.trim();
  return !nodeText(doc).trim() && !hasMedia(doc);
}

function nodeText(n: unknown): string {
  if (!isRecord(n)) return "";
  if (typeof n.text === "string") return n.text;
  return Array.isArray(n.content) ? n.content.map(nodeText).join("") : "";
}

function hasMedia(n: unknown): boolean {
  if (!isRecord(n)) return false;
  if (n.type && n.type !== "doc" && n.type !== "paragraph" && n.type !== "text") return true;
  return Array.isArray(n.content) && n.content.some(hasMedia);
}

function EditableRich({ field, label, value, className, preview, applies }: { field: string; label: string; value: unknown; className?: string; preview: boolean; applies: boolean }) {
  if (richIsEmpty(value)) {
    if (!preview || !applies) return null;
    return (
      <div
        {...pbField(field)}
        style={{ border: "1.5px dashed var(--pb-edit, #c8362f)", borderRadius: 8, padding: "1rem", opacity: 0.7, cursor: "pointer" }}
      >
        <span className="post-meta" style={{ margin: 0 }}>Empty {label} — click to write.</span>
      </div>
    );
  }
  return (
    <div {...pbField(field)}>
      <Rich doc={value} className={className} />
    </div>
  );
}

async function ListBlockTeasers({ d, locale, preview, edit }: { d: Record<string, unknown>; locale: string; preview: boolean; edit: Record<string, unknown> }) {
  const sourceId = isRecord(d.source) ? asText(d.source.documentId) : "";
  const count = typeof d.count === "number" && d.count > 0 ? d.count : 3;
  const items = sourceId
    ? (await fetchList(null, locale, preview, sourceId)).filter((p) => p.urlPath).slice(0, count)
    : [];
  return (
    <section className="block block--narrow" data-block="ListBlock" {...edit}>
      <h2>{asText(d.heading)}</h2>
      {items.length === 0 ? (
        <p className="post-meta">Nothing to list yet.</p>
      ) : (
        <ul className="post-list">
          {items.map((p) => {
            const pd = p.data;
            const date = fmtDate(pd.publishDate);
            return (
              <li key={p.documentId} className="card post-card">
                <a className="post-link" href={`/${locale}${p.urlPath}`}>
                  <h3>{asText(pd.title) || p.name}</h3>
                </a>
                {date ? <p className="post-meta">{date}</p> : null}
                {pd.summary ? <p className="post-summary">{asText(pd.summary)}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface BlockViewProps {
  b: AreaBlock;
  d: Record<string, unknown>;
  locale: string;
  edit: Record<string, unknown>;
}

function HeroBlock({ b, d, locale, edit }: BlockViewProps) {
  const img = isRecord(d.heroImage) ? d.heroImage : undefined;
  const imgUrl = asText(img?.url);
  const link = isRecord(d.primaryLink) ? d.primaryLink : undefined;
  const cta = safeHref(asText(d.ctaUrl) || asText(link?.href));
  const href = cta?.startsWith("/") ? `/${locale}${cta}` : cta;
  return (
    <section className={`block block--full block--${b.display}`} data-block="HeroBlock" {...edit}>
      {imgUrl ? <img className="hero-image" src={imgUrl} alt={asText(img?.alt)} loading="lazy" /> : null}
      <h2 {...pbField("title")}>{asText(d.title)}</h2>
      {d.subtitle ? <p {...pbField("subtitle")}>{asText(d.subtitle)}</p> : null}
      {href ? <a href={href}>{asText(link?.text) || "Learn more"}</a> : null}
    </section>
  );
}

function CardBlock({ b, d, edit }: Omit<BlockViewProps, "locale">) {
  return (
    <div className={`block card card--${b.display}`} data-block="CardBlock" {...edit}>
      <h3 {...pbField("title")}>{asText(d.title)}</h3>
      <div {...pbField("body")}>
        <Rich doc={d.body} className="richtext" />
      </div>
    </div>
  );
}

function PageTeaser({ b, c, d, locale, edit }: BlockViewProps & { c: NonNullable<AreaBlock["content"]> }) {
  if (!c.urlPath) return null;
  const summary = d.summary ?? d.metaDescription ?? null;
  const date = fmtDate(d.publishDate);
  return (
    <a className={`block card post-card post-link card--${b.display}`} href={`/${locale}${c.urlPath}`} data-block="PageTeaser" {...edit}>
      <h3>{asText(d.title) || c.name}</h3>
      {date ? <p className="post-meta">{date}</p> : null}
      {summary ? <p className="post-summary">{asText(summary)}</p> : <Rich doc={d.intro} className="post-summary" />}
    </a>
  );
}

function Block({ b, index, locale, preview, experiments }: { b: AreaBlock; index: number | null; locale: string; preview: boolean; experiments?: ExperimentExposure[] }) {
  const d = blockData(b);
  // Why: A standalone block gets no index marker, so that its fields report as the document's own and can be edited on the page.
  const edit = index == null ? {} : { [ATTR.blockIndex]: index, [ATTR.blockType]: b.blockType };
  if (b.blockType === "HeroBlock") return <HeroBlock b={b} d={d} locale={locale} edit={edit} />;
  if (b.blockType === "CardBlock") return <CardBlock b={b} d={d} edit={edit} />;
  if (b.blockType === "ListBlock") {
    return <ListBlockTeasers d={d} locale={locale} preview={preview} edit={edit} />;
  }
  if (b.shared && b.content?.type === "Form" && b.content.form && b.content.documentId) {
    // Why: The image is built without this NEXT_PUBLIC_ variable, so it must be read on the server for each request.
    return (
      <div className={`block block--${b.display}`} data-block="Form" {...edit}>
        <Form spec={b.content.form} formId={b.content.documentId} action={submitFormAction} experiments={experiments} turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY} />
      </div>
    );
  }
  if (b.shared && b.content?.kind === "page") {
    return <PageTeaser b={b} c={b.content} d={d} locale={locale} edit={edit} />;
  }
  return <div className="block card" data-block={b.blockType} {...edit}>Unknown block: {b.blockType}</div>;
}

export function StandaloneBlock({ content, locale, preview }: { content: DeliveryContent; locale: string; preview: boolean }) {
  return (
    <main className="wrap" data-document-id={content.documentId}>
      <Block b={standaloneAreaBlock(content)} index={null} locale={locale} preview={preview} />
    </main>
  );
}

function fmtDate(v: unknown): string | null {
  const s = typeof v === "string" ? v : "";
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function BlogPostView({ content }: { content: DeliveryContent }) {
  const d = content.data;
  const date = fmtDate(d.publishDate);
  return (
    <main className="wrap" data-document-id={content.documentId}>
      <article className="post">
        <h1 className="page-heading" {...pbField("title")}>{asText(d.title) || content.name}</h1>
        {date ? <p className="post-meta">{date}</p> : null}
        {d.summary ? <p className="post-summary" {...pbField("summary")}>{asText(d.summary)}</p> : null}
        <div {...pbField("body")}><Rich doc={d.body} className="richtext post-body" /></div>
      </article>
    </main>
  );
}

function PostList({ posts, locale, basePath }: { posts: DeliveryContent[]; locale: string; basePath: string }) {
  const href = (p: DeliveryContent) => `/${locale}${p.urlPath ?? `${basePath}/${p.slug ?? ""}`}`;
  return (
    <ul className="post-list">
      {posts.map((p) => {
        const d = p.data;
        const date = fmtDate(d.publishDate);
        return (
          <li key={p.documentId} className="card post-card">
            <a className="post-link" href={href(p)}>
              <h3>{asText(d.title) || p.name}</h3>
            </a>
            {date ? <p className="post-meta">{date}</p> : null}
            {d.summary ? <p className="post-summary">{asText(d.summary)}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}

interface AreaViewProps {
  field: string;
  blocks: AreaBlock[];
  exists: boolean;
  locale: string;
  preview: boolean;
  experiments?: ExperimentExposure[];
}

function AreaView({ field, blocks, exists, locale, preview, experiments }: AreaViewProps) {
  if (blocks.length > 0) {
    const rendered = blocks.map((b, i) => <Block key={i} b={b} index={i} locale={locale} preview={preview} experiments={experiments} />);
    return preview ? <div {...pbAreaAttrs(field, preview)}>{rendered}</div> : rendered;
  }
  if (!preview || !exists) return null;
  return (
    <div
      {...pbAreaAttrs(field, preview)}
      {...pbField(field)}
      style={{ border: "2px dashed var(--pb-edit, #c8362f)", borderRadius: 8, padding: "2.5rem 1rem", textAlign: "center", opacity: 0.7, cursor: "pointer" }}
    >
      <p className="post-meta" style={{ margin: 0 }}>This area is empty — click to open the block palette.</p>
    </div>
  );
}

export function Renderer({ content, posts, locale = DEFAULT_LOCALE, basePath = "", preview = false, experiments }: { content: DeliveryContent; posts?: DeliveryContent[]; locale?: string; basePath?: string; preview?: boolean; experiments?: ExperimentExposure[] }) {
  if (content.type === "BlogPost") return <BlogPostView content={content} />;

  const data = content.data;
  const areas = contentAreas(data, content.fieldTypes).sort((a, b) => Number(b.field === "mainArea") - Number(a.field === "mainArea"));
  const picked = areas.find((a) => a.blocks.length > 0) ?? areas[0] ?? { field: "mainArea", blocks: [] as AreaBlock[] };
  return (
    <main className="wrap" data-document-id={content.documentId}>
      <h1 className="page-heading" {...("heading" in content.fieldTypes ? pbField("heading") : {})}>{asText(data.heading) || content.name}</h1>
      <EditableRich field="intro" label="intro" value={data.intro} className="intro richtext" preview={preview} applies={"intro" in content.fieldTypes} />
      <EditableRich field="body" label="body" value={data.body} className="richtext" preview={preview} applies={"body" in content.fieldTypes} />
      <AreaView field={picked.field} blocks={picked.blocks} exists={areas.length > 0} locale={locale} preview={preview} experiments={experiments} />
      {posts && posts.length > 0 ? <PostList posts={posts} locale={locale} basePath={basePath} /> : null}
    </main>
  );
}
