import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { AiSchemaFieldSuggestions, ContentTypeDef, type SeoRole, SEO_FIELD_NAMES, type ContentKind, type FieldOption, FieldType, type FieldValidation, type SchemaFieldGap, type SchemaFieldSuggestion, resolveSchemaSuggestions, schemaFieldGaps, seoRoleEligible } from "@paperboy/shared";
import { api, ApiError } from "../lib/api.js";
import { Icon } from "../lib/icons.js";
import { itemAt, oneOf, parseJson } from "../lib/narrow.js";
import { useAiEnabled } from "../lib/useAiStatus.js";
import { TypeIcon, resolveIconBase, usePhosphorIconNames } from "../lib/typeIcons.js";
import { Badge } from "./ui/badge.js";
import { Dialog, DialogContent } from "./ui/dialog.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { Switch } from "./ui/switch.js";
import { useToast } from "./ui/toast.js";

const KINDS: ContentKind[] = ["page", "block", "global"];

/** `_key`: a stable React key for editable rows — the array index shifted
 *  DOM state onto the wrong row when one was removed. Stripped on save. */
type DraftOption = FieldOption & { _key: string };

interface DraftField {
  _key: string;
  name: string;
  displayName: string;
  type: FieldType;
  localized: boolean;
  required: boolean;
  delivery: "public" | "private";
  group: string;
  allowedBlocks: string[];
  allowedTypes: string[];
  options: DraftOption[];
  multiple: boolean;
  slugifyValues: boolean;
  validation?: FieldValidation;
  helpText?: string;
  seoRole?: "title" | "description" | "image" | "datePublished" | "dateModified" | "author" | "keywords";
  /** schema.org property this field feeds in the delivered JSON-LD (e.g. "startDate", "offers.price"). */
  schemaProp?: string;
}

const SEO_ROLES = ["title", "description", "image", "datePublished", "dateModified", "author", "keywords"] as const;
const SEO_ROLE_LABELS: Record<(typeof SEO_ROLES)[number], string> = {
  title: "Title",
  description: "Description",
  image: "Image (Open Graph)",
  datePublished: "Published date",
  dateModified: "Modified date",
  author: "Author",
  keywords: "Keywords",
};
// Field-type eligibility per SEO role comes from @paperboy/shared
// (seoRoleEligible), shared with the catalog's coverage computation.

// Common page-level schema.org @types for the dropdown. The stored value stays
// a free string (MCP can set any @type); this is just discoverable admin UX.
const SCHEMA_TYPES = [
  "WebPage",
  "Article",
  "BlogPosting",
  "NewsArticle",
  "CollectionPage",
  "AboutPage",
  "ContactPage",
  "FAQPage",
  "Product",
  "Event",
  "Service",
  "Organization",
  "LocalBusiness",
  "Question",
];

let uid = 0;
const withKey = (o: FieldOption): DraftOption => ({ ...o, _key: `o${uid++}` });
const stripKey = <T extends { _key: string }>({ _key, ...rest }: T) => rest;
const newField = (): DraftField => ({
  _key: `nf${uid++}`,
  name: "",
  displayName: "",
  type: "text",
  localized: false,
  required: false,
  delivery: "private",
  group: "Content",
  allowedBlocks: [],
  allowedTypes: [],
  options: [],
  multiple: false,
  slugifyValues: false,
});

/** Visual icon picker: trigger shows the current icon; the popover is a searchable
 *  grid over the FULL Phosphor duotone set (~1.5k). Rendering is capped — search
 *  narrows; stored value is "ph:<name>". */
const PICKER_CAP = 168;
function IconPicker({ id, value, onChange }: { id?: string; value: string; onChange: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const all = usePhosphorIconNames();
  const selected = resolveIconBase(value);
  const query = q.trim().toLowerCase();
  const matches = query ? all.filter((name) => name.includes(query)) : all;
  const shown = matches.slice(0, PICKER_CAP);
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <PopoverTrigger id={id} className="field-input flex items-center gap-2 text-left" aria-label={`Choose icon: ${selected}`}>
        <TypeIcon name={value} width={16} height={16} className="shrink-0 text-muted" />
        <span className="truncate">{selected}</span>
        <Icon.ChevronDown width={14} height={14} className="ml-auto shrink-0 text-muted" />
      </PopoverTrigger>
      <PopoverContent className="w-[296px]">
        <input
          className="field-input mb-2 py-1"
          placeholder={`Search ${all.length || ""} icons…`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search icons"
        />
        <div className="grid max-h-56 grid-cols-8 gap-0.5 overflow-y-auto" role="listbox" aria-label="Icons">
          {shown.map((name) => (
            <button
              key={name}
              type="button"
              role="option"
              aria-selected={name === selected}
              title={name}
              onClick={() => { onChange(`ph:${name}`); setOpen(false); setQ(""); }}
              className={`grid h-8 w-8 place-items-center rounded ${
                name === selected ? "bg-accent/15 text-accent-700 ring-1 ring-accent" : "text-fg hover:bg-line/60"
              }`}
            >
              <TypeIcon name={`ph:${name}`} width={16} height={16} />
            </button>
          ))}
          {all.length === 0 && <p className="col-span-8 py-3 text-center text-xs text-muted">Loading icons…</p>}
          {all.length > 0 && shown.length === 0 && <p className="col-span-8 py-3 text-center text-xs text-muted">No icons match.</p>}
        </div>
        {matches.length > shown.length && (
          <p className="mt-1.5 text-center text-[11px] text-muted">Showing {shown.length} of {matches.length} — search to narrow.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Delete a content type — only enabled when totally unused; two-step confirm.
 *  `usage` undefined = counts not loaded yet (don't offer delete, don't claim
 *  in-use); zero counts = deletable; non-zero = in use. */
function DeleteTypeButton({ name, usage, onDeleted }: { name: string; usage?: { items: number; inlineIn: number }; onDeleted: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const del = useMutation({
    mutationFn: () => api.deleteContentType(name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["content-types"] });
      void qc.invalidateQueries({ queryKey: ["content-types-usage"] });
      toast.success("Content type deleted", name);
      onDeleted();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 403) toast.error("Admins only", "You need the content-type permission.");
      else toast.error("Couldn’t delete", (e).message);
    },
  });

  if (!usage) return null; // usage counts still loading
  const unused = usage.items === 0 && usage.inlineIn === 0;
  if (!unused) {
    return (
      <span className="text-xs text-muted" title="Only content types with no items and no inline usage can be deleted.">
        In use — can’t delete
      </span>
    );
  }
  if (!confirming) {
    return <button className="btn-ghost text-danger hover:bg-danger/10" onClick={() => setConfirming(true)}>Delete type</button>;
  }
  return (
    <span className="flex items-center gap-2 text-xs">
      <span className="text-danger">Delete “{name}”?</span>
      <button className="btn-danger px-2 py-1 text-xs" disabled={del.isPending} onClick={() => del.mutate()}>
        {del.isPending ? "Deleting…" : "Confirm"}
      </button>
      <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setConfirming(false)}>Cancel</button>
    </span>
  );
}

type EditorMode = "create" | "edit";
type EditorTarget = "types" | "templates";
type SetFields = React.Dispatch<React.SetStateAction<DraftField[]>>;

interface TypeBasics {
  name: string;
  displayName: string;
  kind: ContentKind;
  icon: string;
  description: string;
  nestedOnly: boolean;
  siteId: string | null;
}

const BLANK_BASICS: TypeBasics = { name: "", displayName: "", kind: "page", icon: "ph:file", description: "", nestedOnly: false, siteId: null };

function basicsOf(initial: ContentTypeDef | undefined): TypeBasics {
  if (!initial) return BLANK_BASICS;
  const { name, displayName, kind, icon, description, nestedOnly, siteId } = initial;
  return { name, displayName, kind, icon: icon ?? BLANK_BASICS.icon, description: description ?? "", nestedOnly: nestedOnly ?? false, siteId: siteId ?? null };
}

function saveDefinition(target: EditorTarget, mode: EditorMode, name: string, def: ContentTypeDef) {
  if (target === "templates") return mode === "create" ? api.createTypeTemplate(def) : api.updateTypeTemplate(name, def);
  return mode === "create" ? api.createContentType(def) : api.updateContentType(name, def);
}

function editorTitle(isTemplate: boolean, mode: EditorMode, initial: ContentTypeDef | undefined): string {
  if (mode === "create") return isTemplate ? "New type template" : "New content type";
  return isTemplate ? `Edit template “${initial?.displayName}”` : `Edit “${initial?.displayName}”`;
}

function saveLabel(saving: boolean, mode: EditorMode, isTemplate: boolean): string {
  if (saving) return "Saving…";
  if (mode === "edit") return "Save changes";
  return isTemplate ? "Create template" : "Create type";
}

function EditNotices({ kind, usage, isTemplate }: { kind: ContentKind; usage?: { items: number; inlineIn: number }; isTemplate: boolean }) {
  return (
    <>
      {usage && (
        <div className="mb-3 flex items-center gap-2 rounded-(--radius) border border-line bg-canvas px-3 py-2 text-xs text-fg">
          <Icon.Content width={14} height={14} className="shrink-0 text-muted" />
          <span>
            <strong>Usage:</strong>{" "}
            {usage.items === 0 && usage.inlineIn === 0 ? (
              <span className="text-muted">Not used by any content yet.</span>
            ) : (
              <>
                {usage.items > 0 && <>{usage.items} {kind === "block" ? "shared" : ""} {usage.items === 1 ? "item" : "items"}</>}
                {usage.items > 0 && usage.inlineIn > 0 && " · "}
                {usage.inlineIn > 0 && <>embedded inline in {usage.inlineIn} {usage.inlineIn === 1 ? "page" : "pages"}</>}
              </>
            )}
          </span>
        </div>
      )}
      {!isTemplate && (
        <div className="mb-3 rounded-(--radius) border border-draft/40 bg-draft/10 px-3 py-2 text-xs text-draft">
          Editing affects existing content: renaming or retyping a field orphans its stored value, and adding a
          <strong> required</strong> field will block re-publishing existing items until it’s filled. Name and kind are locked.
        </div>
      )}
      {isTemplate && (
        <div className="mb-3 rounded-(--radius) border border-draft/40 bg-draft/10 px-3 py-2 text-xs text-draft">
          Editing a template does not affect content types instantiated from it. Name and kind are locked.
        </div>
      )}
    </>
  );
}

function BasicsFields({ basics, onChange, locked, scoped }: {
  basics: TypeBasics;
  onChange: (p: Partial<TypeBasics>) => void;
  /** Name and kind can't change once the type exists. */
  locked: boolean;
  scoped: boolean;
}) {
  // Scope (#159): shared by every site, or only the active one. Offered once
  // there is more than one site; templates are recipes and carry no scope.
  const sites = useQuery({ queryKey: ["sites"], queryFn: () => api.sites(), staleTime: 60_000, enabled: scoped });
  const activeSite = sites.data?.sites.find((s) => s.id === sites.data?.activeSiteId);
  const showScope = scoped && Boolean(activeSite) && ((sites.data?.sites.length ?? 0) > 1 || basics.siteId !== null);
  return (
    <div className="grid grid-cols-2 gap-3">
      <div>
        <label className="field-label" htmlFor="ct-name">Name (code)</label>
        <input id="ct-name" aria-label="Name (code)" className="field-input font-mono" value={basics.name} disabled={locked}
          placeholder="StandardPage" onChange={(e) => onChange({ name: e.target.value })} />
      </div>
      <div>
        <label className="field-label" htmlFor="ct-display">Display name</label>
        <input id="ct-display" aria-label="Display name" className="field-input" value={basics.displayName} onChange={(e) => onChange({ displayName: e.target.value })} />
      </div>
      <div>
        <label className="field-label" htmlFor="ct-kind">Kind</label>
        <select id="ct-kind" className="field-input" value={basics.kind} disabled={locked}
          onChange={(e) => onChange({ kind: oneOf(KINDS, e.target.value) })}>
          {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </div>
      <div>
        <label className="field-label" htmlFor="ct-icon">Icon</label>
        <IconPicker id="ct-icon" value={basics.icon} onChange={(icon) => onChange({ icon })} />
      </div>
      {basics.kind === "block" && (
        // AVAILABILITY, not storage: a part is still a block (shareable,
        // versioned, localized). It is simply never offered where "any
        // block" goes, because it has no meaning outside its parent.
        <div className="col-span-2">
          <Switch
            checked={basics.nestedOnly}
            onCheckedChange={(nestedOnly) => onChange({ nestedOnly })}
            label="Only used inside another type (a part)"
          />
          <p className="mt-1 text-xs text-muted">
            Parts are left out of the block palette and the reuse picker unless a content area names
            them in its allowed blocks — how a form’s field blocks work. Turn this on for a block that
            makes no sense on its own.
          </p>
        </div>
      )}
      {showScope && activeSite && (
        <div className="col-span-2">
          <label className="field-label" htmlFor="ct-scope">Available in</label>
          <select id="ct-scope" className="field-input" value={basics.siteId ?? ""} onChange={(e) => onChange({ siteId: e.target.value || null })}>
            <option value="">Every site (shared)</option>
            <option value={activeSite.id}>Only {activeSite.name}</option>
          </select>
          <p className="mt-1 text-xs text-muted">
            A type for one site only is left out of the other sites’ type pickers and block palettes. A type other
            sites already use can’t be limited to this one.
          </p>
        </div>
      )}
      <div className="col-span-2">
        <label className="field-label" htmlFor="ct-desc">Description</label>
        <input id="ct-desc" aria-label="Description" className="field-input" value={basics.description} onChange={(e) => onChange({ description: e.target.value })} />
      </div>
    </div>
  );
}

const DELIVERY = ["public", "private"] as const;

function FieldRow({ field: f, blockTypeOptions, refTypeOptions, onChange, onMove, onRemove }: {
  field: DraftField;
  blockTypeOptions: string[];
  refTypeOptions: string[];
  onChange: (patch: Partial<DraftField>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div className="rounded-(--radius) border border-line bg-canvas/60 p-2.5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input className="field-input font-mono" placeholder="fieldName" value={f.name} onChange={(e) => onChange({ name: e.target.value })} aria-label="Field name" />
        <input className="field-input" placeholder="Display name" value={f.displayName} onChange={(e) => onChange({ displayName: e.target.value })} aria-label="Field display name" />
        <select className="field-input" value={f.type} aria-label="Field type"
          onChange={(e) => onChange({ type: oneOf(FieldType.options, e.target.value), allowedBlocks: [], allowedTypes: [] })}>
          {FieldType.options
            .filter((t) => t !== "media" || f.type === "media") // legacy kind: keep, never offer
            .map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input className="field-input" placeholder="Group" value={f.group} onChange={(e) => onChange({ group: e.target.value })} aria-label="Field group" />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Switch checked={f.localized} onCheckedChange={(v) => onChange({ localized: v })} label="Localized" />
        <Switch checked={f.required} onCheckedChange={(v) => onChange({ required: v })} label="Required" />
        <label className="inline-flex items-center gap-1.5 text-sm">
          <span className="text-muted">Delivery</span>
          <select className="rounded border border-line bg-panel px-1.5 py-0.5 text-xs text-fg" value={f.delivery} aria-label="Field delivery"
            onChange={(e) => onChange({ delivery: oneOf(DELIVERY, e.target.value) })}>
            <option value="private">private</option>
            <option value="public">public</option>
          </select>
        </label>
        {f.delivery === "public" && <Badge tone="caution">exposed to public API</Badge>}
        {(f.delivery === "public" || f.schemaProp) && (
          <label className="inline-flex items-center gap-1.5 text-sm" title="The schema.org property this field feeds in the delivered JSON-LD. One dot builds a nested object (address.streetAddress); on a content area, the blocks' own nodes become the list (mainEntity, department).">
            <span className="text-muted">schema.org</span>
            <input className="w-44 rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-xs text-fg" value={f.schemaProp ?? ""}
              placeholder={f.type === "contentArea" ? "e.g. mainEntity" : "e.g. telephone"} aria-label="Field schema.org property"
              onChange={(e) => onChange({ schemaProp: e.target.value.trim() || undefined })} />
          </label>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <button className="rounded p-1 text-muted hover:bg-line" aria-label="Move field up" onClick={() => onMove(-1)}><Icon.Up width={14} height={14} /></button>
          <button className="rounded p-1 text-muted hover:bg-line" aria-label="Move field down" onClick={() => onMove(1)}><Icon.Down width={14} height={14} /></button>
          <button className="rounded p-1 text-danger hover:bg-danger/10" aria-label="Remove field" onClick={onRemove}><Icon.Trash width={14} height={14} /></button>
        </div>
      </div>

      {f.type === "contentArea" && (
        <ChipSelect label="Allowed blocks" options={blockTypeOptions} value={f.allowedBlocks} onChange={(v) => onChange({ allowedBlocks: v })} empty="any block" />
      )}
      {f.type === "reference" && (
        <ChipSelect label="Allowed types" options={refTypeOptions} value={f.allowedTypes} onChange={(v) => onChange({ allowedTypes: v })} empty="any type" />
      )}
      {f.type === "select" && (
        <OptionsEditor
          options={f.options}
          multiple={f.multiple}
          slugifyValues={f.slugifyValues}
          onChange={(options) => onChange({ options })}
          onMultiple={(multiple) => onChange({ multiple })}
          onSlugify={(slugifyValues) => onChange({ slugifyValues })}
        />
      )}
      {(f.type === "text" || f.type === "number") && (
        <ValidationEditor type={f.type} value={f.validation} onChange={(validation) => onChange({ validation })} />
      )}
    </div>
  );
}

const SCHEMA_HINT: Record<ContentKind, string> = {
  page: "Optional. Delivery builds the SEO / JSON-LD block automatically from field-name conventions — set these only to override that guess (e.g. force a schema.org type, or point a role at a differently-named field).",
  global: "Optional. With a schema.org type, delivery adds this global's own JSON-LD node — a SiteSettings typed Organization is the site's identity. Map fields to properties in each field's schema.org box.",
  block: "Optional. With a schema.org type, each instance of this block becomes a JSON-LD node: on its page, or in the list a parent's content area maps (e.g. Question blocks as an FAQ's mainEntity).",
};

/** What closing a gap does: "adds", "tags", or why it can't. */
function gapNote(g: SchemaFieldGap, fields: DraftField[]): string {
  if (g.coveredBy) return `→ ${g.coveredBy}`;
  if (g.tagField) return `tags existing “${g.tagField}”`;
  const wanted = g.suggestion.field.name;
  const nameTaken = fields.some((f) => f.name.toLowerCase() === wanted.toLowerCase());
  return nameTaken ? `“${wanted}” is taken by an incompatible field` : `adds “${wanted}”`;
}

function SchemaGaps({ heading, gaps, fields, onApply }: { heading: string; gaps: SchemaFieldGap[]; fields: DraftField[]; onApply: (toApply: SchemaFieldGap[]) => void }) {
  const missingGaps = gaps.filter((g) => !g.coveredBy);
  return (
    <div className="mb-3 rounded-(--radius) border border-line bg-panel/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-fg">
          {heading}
        </span>
        {missingGaps.length > 0 ? (
          <button type="button" className="btn-subtle px-2 py-1 text-xs" onClick={() => onApply(missingGaps)}>
            <Icon.Plus width={12} height={12} /> Add {missingGaps.length} missing {missingGaps.length === 1 ? "field" : "fields"}
          </button>
        ) : (
          <span className="text-xs text-published">All covered</span>
        )}
      </div>
      <ul className="mt-1.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2">
        {gaps.map((g) => (
          <li key={g.suggestion.prop} className="flex items-center gap-1.5 text-xs">
            <span aria-hidden className={g.coveredBy ? "text-published" : "text-muted"}>{g.coveredBy ? "✓" : "·"}</span>
            <code className="font-mono text-fg">{g.suggestion.prop}</code>
            {g.suggestion.required && !g.coveredBy && <span className="rounded bg-danger/10 px-1 text-[10px] font-medium text-danger">required</span>}
            <span className="min-w-0 truncate text-muted">
              {gapNote(g, fields)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function withRole(field: DraftField, role: SeoRole, key: string): DraftField {
  if (field._key === key) return { ...field, seoRole: role };
  return field.seoRole === role ? { ...field, seoRole: undefined } : field;
}

function SeoRoleMapping({ fields, setFields }: { fields: DraftField[]; setFields: SetFields }) {
  // SEO mapping (one focused card): at most one field per role. Assigning a role
  // to a field clears it from any other (the contract enforces one-per-role).
  const fieldForRole = (role: SeoRole) => fields.find((f) => f.seoRole === role)?._key ?? "";
  const assignSeoRole = (role: SeoRole, key: string) =>
    setFields((prev) => prev.map((f) => withRole(f, role, key)));
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      {SEO_ROLES.map((role) => {
        const current = fieldForRole(role);
        const opts = fields.filter((f) => f.name.trim() && (seoRoleEligible(role, f.type) || f._key === current));
        return (
          <label key={role} className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted">{SEO_ROLE_LABELS[role]}</span>
            <select className="field-input" style={{ maxWidth: 200 }} value={current}
              onChange={(e) => assignSeoRole(role, e.target.value)} aria-label={`SEO ${role} field`}>
              <option value="">Auto (by field name)</option>
              {opts.map((f) => <option key={f._key} value={f._key}>{f.displayName || f.name}</option>)}
            </select>
          </label>
        );
      })}
    </div>
  );
}

function SchemaCard({ kind, schemaType, onSchemaType, initialSchemaType, fields, setFields }: {
  kind: ContentKind;
  schemaType: string;
  onSchemaType: (t: string) => void;
  initialSchemaType?: string;
  fields: DraftField[];
  setFields: SetFields;
}) {
  const toast = useToast();
  // schema.org coverage: what the chosen @type needs for its rich result vs
  // what the current fields carry (explicit role/schemaProp or delivery's name
  // convention). Catalog @types resolve statically; for custom @types the AI
  // proposes the same suggestion shape and it flows through the same resolver.
  const aiEnabled = useAiEnabled();
  const [aiSuggestions, setAiSuggestions] = useState<SchemaFieldSuggestion[] | null>(null);
  const suggest = useMutation({
    mutationFn: async () => {
      const r = await api.aiAssist("schema_fields", schemaType.trim(), {
        context: JSON.stringify(fields.filter((f) => f.name.trim()).map(({ name, type, seoRole, schemaProp }) => ({ name, type, seoRole, schemaProp }))),
      });
      return AiSchemaFieldSuggestions.parse(parseJson(r.result)); // the server ran the same schema (normalizeSchemaFields)
    },
    onSuccess: setAiSuggestions,
    onError: (e) => toast.error("Couldn’t suggest fields", (e).message),
  });
  const catalogGaps = useMemo(
    () => (kind === "page" && schemaType.trim() ? schemaFieldGaps(schemaType.trim(), fields) : null),
    [kind, schemaType, fields],
  );
  const unknownType = kind === "page" && Boolean(schemaType.trim()) && catalogGaps === null;
  const gaps = catalogGaps ?? (unknownType && aiSuggestions ? resolveSchemaSuggestions(aiSuggestions, fields) : null);
  // Free-entry @type (any schema.org type, e.g. Recipe/JobPosting) — the AI
  // suggestion path serves these; the select alone would make it unreachable.
  const [customSchema, setCustomSchema] = useState(
    () => Boolean(initialSchemaType && !SCHEMA_TYPES.includes(initialSchemaType)),
  );
  /** Close gaps: tag the same-named existing field where one exists, else add
   *  the suggested field (delivery: public — it exists to feed the JSON-LD). */
  const applySuggestions = (toApply: SchemaFieldGap[]) =>
    setFields((prev) => {
      let next = [...prev];
      for (const g of toApply) {
        const want = g.suggestion.field;
        if (g.tagField) {
          next = next.map((f) =>
            f.name === g.tagField ? { ...f, seoRole: want.seoRole ?? f.seoRole, schemaProp: want.schemaProp ?? f.schemaProp } : f,
          );
        } else if (!next.some((f) => f.name.toLowerCase() === want.name.toLowerCase())) {
          next.push({
            ...newField(),
            name: want.name,
            displayName: want.displayName,
            type: want.type,
            localized: want.localized ?? false,
            delivery: "public",
            ...(want.helpText ? { helpText: want.helpText } : {}),
            ...(want.seoRole ? { seoRole: want.seoRole } : {}),
            ...(want.schemaProp ? { schemaProp: want.schemaProp } : {}),
          });
        }
      }
      return next;
    });

  return (
    <div className="mt-4 rounded-(--radius) border border-line bg-canvas/40 p-3">
        <h4 className="pane-title">SEO &amp; schema.org</h4>
        <p className="mb-3 mt-1 text-xs text-muted">
          {SCHEMA_HINT[kind]}
        </p>
        <div className="mb-3 flex items-end gap-2">
          <label className="block flex-1 text-sm" style={{ maxWidth: 280 }}>
            <span className="field-label">schema.org @type</span>
            <select
              className="field-input"
              value={customSchema ? "__custom" : schemaType}
              onChange={(e) => {
                const v = e.target.value;
                setAiSuggestions(null);
                if (v === "__custom") {
                  setCustomSchema(true);
                  onSchemaType("");
                } else {
                  setCustomSchema(false);
                  onSchemaType(v);
                }
              }}
              aria-label="schema.org type"
            >
              <option value="">Auto (derived from the type)</option>
              {SCHEMA_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value="__custom">Custom…</option>
            </select>
          </label>
          {customSchema && (
            <label className="block flex-1 text-sm" style={{ maxWidth: 220 }}>
              <span className="field-label">Custom @type</span>
              <input
                className="field-input"
                value={schemaType}
                placeholder="e.g. Recipe, JobPosting"
                onChange={(e) => { onSchemaType(e.target.value); setAiSuggestions(null); }}
                aria-label="Custom schema.org type"
              />
            </label>
          )}
        </div>
        {unknownType && aiEnabled && !aiSuggestions && (
          <div className="mb-3 flex items-center gap-2 rounded-(--radius) border border-line bg-panel/60 px-2.5 py-2 text-xs text-muted">
            <span className="min-w-0 flex-1">“{schemaType.trim()}” isn’t in the built-in catalog — AI can propose the fields its rich result needs.</span>
            <button type="button" className="btn-subtle px-2 py-1 text-xs" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
              {suggest.isPending ? "Asking…" : "Suggest fields with AI"}
            </button>
          </div>
        )}
        {gaps && (
          <SchemaGaps
            heading={catalogGaps ? `What ${schemaType.trim()} needs for its rich result` : `AI-suggested fields for ${schemaType.trim()} — review before adding`}
            gaps={gaps}
            fields={fields}
            onApply={applySuggestions}
          />
        )}
        {kind === "page" && <SeoRoleMapping fields={fields} setFields={setFields} />}
    </div>
  );
}

interface Props {
  mode: "create" | "edit";
  initial?: ContentTypeDef;
  allTypes: ContentTypeDef[];
  /** Usage counts for this type, shown in the edit header. */
  usage?: { items: number; inlineIn: number };
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** "templates" saves into the type-template collection (reusable recipes)
   *  instead of the live content types. */
  target?: "types" | "templates";
}

export function ContentTypeEditor({ mode, initial, allTypes, usage, open, onOpenChange, target = "types" }: Props) {
  const qc = useQueryClient();
  const toast = useToast();

  const [basics, setBasics] = useState(() => basicsOf(initial));
  const patchBasics = (p: Partial<TypeBasics>) => setBasics((old) => ({ ...old, ...p }));
  const { name, kind } = basics;
  const [schemaType, setSchemaType] = useState(initial?.schemaType ?? "");
  const [fields, setFields] = useState<DraftField[]>(
    // The reserved SEO group is injected on read but is system-managed — never
    // edited or stored here, so it can't be removed. Filter it out of the CRUD
    // list; a locked note tells the editor it's automatic on every page.
    () => (initial?.fields ?? [])
      .filter((f) => !SEO_FIELD_NAMES.has(f.name))
      .map((f) => ({ ...f, _key: `f${uid++}`, options: f.options.map(withKey), helpText: f.helpText })),
  );
  const [errors, setErrors] = useState<string[]>([]);

  const blockTypeOptions = useMemo(() => allTypes.filter((t) => t.kind === "block").map((t) => t.name), [allTypes]);
  const refTypeOptions = useMemo(() => allTypes.map((t) => t.name), [allTypes]);

  const patchField = (key: string, patch: Partial<DraftField>) =>
    setFields((prev) => prev.map((f) => (f._key === key ? { ...f, ...patch } : f)));
  const removeField = (key: string) => setFields((prev) => prev.filter((f) => f._key !== key));
  const moveField = (key: string, dir: -1 | 1) =>
    setFields((prev) => {
      const i = prev.findIndex((f) => f._key === key);
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [itemAt(next, j), itemAt(next, i)];
      return next;
    });

  const isTemplate = target === "templates";
  const save = useMutation({
    mutationFn: (def: ContentTypeDef) => saveDefinition(target, mode, name, def),
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: isTemplate ? ["type-templates"] : ["content-types"] });
      toast.success(`${isTemplate ? "Template" : "Content type"} ${mode === "create" ? "created" : "updated"}`, saved.displayName);
      onOpenChange(false);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 403) toast.error("Admins only", "You need the content-type permission.");
      else setErrors([(e).message]);
    },
  });

  function submit() {
    setErrors([]);
    const def = {
      name,
      displayName: basics.displayName,
      kind,
      description: basics.description,
      icon: basics.icon,
      ...(schemaType.trim() ? { schemaType: schemaType.trim() } : {}),
      nestedOnly: basics.nestedOnly,
      ...(target === "types" ? { siteId: basics.siteId } : {}),
      fields: fields.map((f) => ({ ...stripKey(f), options: f.options.map(stripKey) })),
    };
    const parsed = ContentTypeDef.safeParse(def);
    if (!parsed.success) {
      setErrors(parsed.error.issues.map((i) => `${i.path.join(".") || "type"}: ${i.message}`));
      return;
    }
    save.mutate(parsed.data);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={editorTitle(isTemplate, mode, initial)}
        description={
          isTemplate
            ? "A reusable recipe. Define its fields here, then instantiate it into a live content type from the templates panel."
            : "Define the fields editors fill in. Fields marked public are exposed by the delivery API."
        }
        className="w-[min(760px,94vw)]"
      >
        {mode === "edit" && <EditNotices kind={kind} usage={usage} isTemplate={isTemplate} />}

        <BasicsFields basics={basics} onChange={patchBasics} locked={mode === "edit"} scoped={target === "types"} />

        <div className="mt-4 mb-1.5 flex items-center justify-between">
          <h4 className="pane-title">Fields</h4>
          <button className="btn-subtle px-2 py-1 text-xs" onClick={() => setFields((p) => [...p, newField()])}>
            <Icon.Plus width={14} height={14} /> Add field
          </button>
        </div>

        {kind === "page" && (
          <p className="mb-2 rounded-(--radius) border border-line bg-canvas px-3 py-2 text-xs text-muted">
            🔒 Every page automatically includes the reserved <strong>SEO</strong> group (meta title/description,
            canonical, noindex, Open Graph, Twitter) — managed by the system, not editable here.
          </p>
        )}

        <div className="space-y-2">
          {fields.length === 0 && <p className="rounded border border-dashed border-line px-3 py-4 text-center text-sm text-muted">No fields yet.</p>}
          {fields.map((f) => (
            <FieldRow
              key={f._key}
              field={f}
              blockTypeOptions={blockTypeOptions}
              refTypeOptions={refTypeOptions}
              onChange={(patch) => patchField(f._key, patch)}
              onMove={(dir) => moveField(f._key, dir)}
              onRemove={() => removeField(f._key)}
            />
          ))}
        </div>

        <SchemaCard kind={kind} schemaType={schemaType} onSchemaType={setSchemaType} initialSchemaType={initial?.schemaType} fields={fields} setFields={setFields} />

        {errors.length > 0 && (
          <ul role="alert" className="mt-3 list-disc rounded border border-danger/40 bg-danger/10 px-5 py-2 text-xs text-danger">
            {errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}

        <div className="mt-4 flex items-center gap-2">
          {mode === "edit" && !isTemplate && (
            <DeleteTypeButton name={name} usage={usage} onDeleted={() => onOpenChange(false)} />
          )}
          <div className="ml-auto flex gap-2">
            <button className="btn-ghost" onClick={() => onOpenChange(false)}>Cancel</button>
            <button className="btn-primary" disabled={save.isPending} onClick={submit}>
              {saveLabel(save.isPending, mode, isTemplate)}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OptionsEditor({
  options,
  multiple,
  slugifyValues,
  onChange,
  onMultiple,
  onSlugify,
}: {
  options: DraftOption[];
  multiple: boolean;
  slugifyValues: boolean;
  onChange: (o: DraftOption[]) => void;
  onMultiple: (m: boolean) => void;
  onSlugify: (s: boolean) => void;
}) {
  const patch = (key: string, p: Partial<FieldOption>) => onChange(options.map((o) => (o._key === key ? { ...o, ...p } : o)));
  return (
    <div className="mt-2 border-t border-line pt-2">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="group-label">Options</span>
        <span className="flex items-center gap-3">
          {/* Tag-style fields: every write is normalized to a URL-safe slug
              ("AI"/"Llama.CPP" → "ai"/"llama-cpp") so tag pages and sitemaps
              can't fragment on casing or punctuation. */}
          <span title="Normalize written values to URL-safe slugs (lowercase, hyphens) — for tag-style fields with a free value list.">
            <Switch checked={slugifyValues} onCheckedChange={onSlugify} label="Slugify values (tags)" />
          </span>
          <Switch checked={multiple} onCheckedChange={onMultiple} label="Allow multiple" />
        </span>
      </div>
      <div className="space-y-1">
        {options.map((o) => (
          <div key={o._key} className="flex items-center gap-1.5">
            <input className="field-input font-mono" placeholder="value" value={o.value} aria-label="Option value"
              onChange={(e) => patch(o._key, { value: e.target.value })} />
            <input className="field-input" placeholder="Label" value={o.label} aria-label="Option label"
              onChange={(e) => patch(o._key, { label: e.target.value })} />
            <button className="rounded p-1 text-danger hover:bg-danger/10" aria-label="Remove option" onClick={() => onChange(options.filter((x) => x._key !== o._key))}>
              <Icon.Trash width={13} height={13} />
            </button>
          </div>
        ))}
        <button className="btn-subtle px-2 py-0.5 text-xs" onClick={() => onChange([...options, withKey({ value: "", label: "" })])}>
          <Icon.Plus width={12} height={12} /> Add option
        </button>
      </div>
    </div>
  );
}

function ValidationEditor({
  type,
  value,
  onChange,
}: {
  type: "text" | "number";
  value: FieldValidation | undefined;
  onChange: (v: FieldValidation | undefined) => void;
}) {
  const v = value ?? {};
  const set = (p: Partial<FieldValidation>) => {
    const next = { ...v, ...p };
    // Drop empties so we don't persist an all-undefined object.
    const cleaned = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined && x !== "" && !Number.isNaN(x)));
    onChange(Object.keys(cleaned).length ? (cleaned) : undefined);
  };
  const num = (s: string) => (s === "" ? undefined : Number(s));
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <span className="group-label">Validation</span>
      {type === "text" ? (
        <>
          <input className="field-input w-24 py-1" type="number" placeholder="min len" value={v.minLength ?? ""} aria-label="Minimum length"
            onChange={(e) => set({ minLength: num(e.target.value) })} />
          <input className="field-input w-24 py-1" type="number" placeholder="max len" value={v.maxLength ?? ""} aria-label="Maximum length"
            onChange={(e) => set({ maxLength: num(e.target.value) })} />
          <input className="field-input w-40 py-1 font-mono" placeholder="regex pattern" value={v.pattern ?? ""} aria-label="Pattern"
            onChange={(e) => set({ pattern: e.target.value || undefined })} />
        </>
      ) : (
        <>
          <input className="field-input w-24 py-1" type="number" placeholder="min" value={v.min ?? ""} aria-label="Minimum"
            onChange={(e) => set({ min: num(e.target.value) })} />
          <input className="field-input w-24 py-1" type="number" placeholder="max" value={v.max ?? ""} aria-label="Maximum"
            onChange={(e) => set({ max: num(e.target.value) })} />
        </>
      )}
    </div>
  );
}

function ChipSelect({
  label,
  options,
  value,
  onChange,
  empty,
}: {
  label: string;
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
  empty: string;
}) {
  const toggle = (o: string) => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  return (
    <div className="mt-2 border-t border-line pt-2">
      <div className="mb-1 group-label">
        {label} <span className="font-normal normal-case text-muted/80">({value.length ? value.join(", ") : empty})</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.length === 0 && <span className="text-xs text-muted">No block types yet.</span>}
        {options.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={value.includes(o)}
            onClick={() => toggle(o)}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${value.includes(o) ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:bg-line/60"}`}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}
