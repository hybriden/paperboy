import { useId, useState } from "react";
import { fieldKeyFromLabel, fieldSpecFromBlock, parseChoices } from "@paperboy/shared";
import type { BlockInstance, ContentTypeDef, FieldDef, FormFieldSpec } from "@paperboy/shared";
import { Icon } from "../../lib/icons.js";

const ESSENTIALS = ["label", "required", "choices", "placeholder", "helpText", "rows", "min", "max", "heading", "text"];
const RULES = ["name", "minLength", "maxLength", "pattern", "errorMessage"];

interface Props {
  type: ContentTypeDef;
  block: BlockInstance;
  disabled: boolean;
  onUpdate: (patch: Partial<BlockInstance>) => void;
  renderField: (f: FieldDef, custom?: React.ReactNode) => React.ReactNode;
}

export function FormQuestionEditor({ type, block, disabled, onUpdate, renderField }: Props) {
  const [rulesOpen, setRulesOpen] = useState(false);
  const inline = block.inline ?? {};

  const storedKey = typeof inline.name === "string" ? inline.name.trim() : "";
  const keyPreview = storedKey || fieldKeyFromLabel(typeof inline.label === "string" ? inline.label : "");

  const spec = fieldSpecFromBlock(block.blockType, { ...inline, name: keyPreview || "draft" });

  const byName = new Map(type.fields.map((f) => [f.name, f]));
  const ruleSet = new Set(RULES);
  const essentials = [
    ...ESSENTIALS.flatMap((n) => byName.get(n) ?? []),
    ...type.fields.filter((f) => !ESSENTIALS.includes(f.name) && !ruleSet.has(f.name)),
  ];
  const rules = RULES.flatMap((n) => byName.get(n) ?? []);

  return (
    <div className="space-y-5">
      {spec && <QuestionPreview spec={spec} />}

      {essentials.map((f) =>
        f.name === "choices"
          ? renderField(
              f,
              <ChoicesEditor
                field={f}
                value={inline.choices}
                disabled={disabled}
                onChange={(v) => onUpdate({ inline: { ...block.inline, choices: v } })}
              />,
            )
          : renderField(f),
      )}

      {byName.has("name") && keyPreview && (
        <p data-testid="question-key" className="text-xs text-muted">
          Answers are stored under <code className="rounded bg-line/70 px-1 font-mono text-[11px] text-fg">{keyPreview}</code>
          {!storedKey && " (derived from the label when you leave it)"}
        </p>
      )}

      {rules.length > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={rulesOpen}
            onClick={() => setRulesOpen((o) => !o)}
            className="flex items-center gap-1.5 text-[13px] font-medium text-fg"
          >
            <Icon.Chevron width={14} height={14} className={`text-muted transition-transform ${rulesOpen ? "rotate-90" : ""}`} />
            Answer rules &amp; key
          </button>
          {rulesOpen && (
            <div className="mt-3 space-y-5 rounded-(--radius) border border-line bg-canvas/50 p-3">
              {rules.map((f) => renderField(f))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function QuestionPreview({ spec }: { spec: FormFieldSpec }) {
  return (
    <div data-testid="question-preview" className="rounded-(--radius) border border-line bg-canvas/60 px-3 pb-3 pt-2">
      <p className="eyebrow mb-2">As the visitor sees it</p>
      <div aria-hidden>
        <PreviewBody spec={spec} />
        {spec.helpText && <p className="mt-1 text-xs text-muted">{spec.helpText}</p>}
      </div>
    </div>
  );
}

const BOX_KINDS = new Set(["checkbox", "consent"]);

function PreviewBody({ spec }: { spec: FormFieldSpec }) {
  if (spec.kind === "static") {
    return (
      <>
        {spec.heading && <p className="text-sm font-semibold text-fg">{spec.heading}</p>}
        <p className="text-xs italic text-muted">Text between questions — collects no answer.</p>
      </>
    );
  }
  const label = (
    <>
      {spec.label || "…"}
      {spec.required && <span className="text-danger"> *</span>}
    </>
  );
  if (BOX_KINDS.has(spec.kind)) {
    return (
      <span className="flex items-start gap-2 text-sm text-fg">
        <span className="mt-0.5 h-4 w-4 shrink-0 rounded border border-line bg-panel" />
        <span>{label}</span>
      </span>
    );
  }
  return (
    <>
      <p className="text-sm font-medium text-fg">{label}</p>
      <PreviewControl spec={spec} />
    </>
  );
}

function PreviewControl({ spec }: { spec: FormFieldSpec }) {
  const ghost = <span className="text-muted/70">{spec.placeholder ?? ""}</span>;
  if (spec.kind === "textarea") {
    return (
      <div className="field-textarea mt-1.5 bg-panel" style={{ minHeight: `${Math.min(spec.rows ?? 5, 6) * 1.4}rem` }}>
        {ghost}
      </div>
    );
  }
  if (spec.kind === "select") {
    return (
      <div className="field-input mt-1.5 justify-between bg-panel">
        <span className="text-muted/70">{spec.placeholder ?? "Choose…"}</span>
        <Icon.ChevronDown width={12} height={12} className="text-muted" />
      </div>
    );
  }
  if (spec.kind === "radio") {
    const shown = (spec.choices ?? []).slice(0, 4);
    return (
      <div className="mt-1.5 space-y-1">
        {shown.length === 0 && <p className="text-xs italic text-muted">Add options below.</p>}
        {shown.map((c, i) => (
          <span key={`${c.value}-${i}`} className="flex items-center gap-2 text-sm text-fg">
            <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-line bg-panel" />
            {c.label}
          </span>
        ))}
        {(spec.choices?.length ?? 0) > shown.length && (
          <p className="text-xs text-muted">+ {(spec.choices?.length ?? 0) - shown.length} more</p>
        )}
      </div>
    );
  }
  return <div className="field-input mt-1.5 bg-panel">{ghost}</div>;
}

function ChoicesEditor({
  field,
  value,
  disabled,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  disabled: boolean;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const raw = typeof value === "string" ? value : "";
  const choices = parseChoices(raw);
  const values = choices.map((c) => c.value);
  const dupes = [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
  const halfBar = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && (l.startsWith("|") || l.endsWith("|"))).length;

  return (
    <div>
      <label className="field-label" htmlFor={id}>
        {field.displayName}
      </label>
      <textarea
        id={id}
        className="field-textarea"
        rows={Math.min(Math.max(3, raw.split("\n").length + 1), 10)}
        value={raw}
        disabled={disabled}
        placeholder={"One option per line\nvalue|Label stores value, shows Label"}
        onChange={(e) => onChange(e.target.value)}
      />
      {field.helpText && <p className="mt-1 text-xs text-muted">{field.helpText}</p>}
      {choices.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted">Visitors choose from:</span>
          {choices.map((c, i) => (
            <span
              key={`${c.value}-${i}`}
              data-testid="option-chip"
              title={c.value === c.label ? undefined : `stored as “${c.value}”`}
              className="rounded-full border border-line bg-canvas px-2 py-0.5 text-xs text-fg"
            >
              {c.label}
            </span>
          ))}
        </div>
      )}
      {dupes.length > 0 && (
        <p role="alert" className="mt-1 text-xs text-danger">
          Duplicate stored value{dupes.length > 1 ? "s" : ""}: {dupes.join(", ")} — each option must store a unique value.
        </p>
      )}
      {halfBar > 0 && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {halfBar} line{halfBar > 1 ? "s start" : " starts"} or end{halfBar > 1 ? "" : "s"} with “|” — the other side is
          used as both value and label. Write “value|Label”, or a bare line for the same text as both.
        </p>
      )}
    </div>
  );
}
