import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "../../lib/api.js";
import { isRecord, isString } from "../../lib/narrow.js";

export function ReferenceField({
  id,
  value,
  allowedTypes = [],
  disabled = false,
  onChange,
}: {
  id: string;
  value: unknown;
  allowedTypes?: string[];
  disabled?: boolean;
  onChange: (v: unknown) => void;
}) {
  const pages = useQuery({ queryKey: ["pages"], queryFn: ({ signal }) => api.pages(signal) });
  const blocks = useQuery({ queryKey: ["blocks"], queryFn: ({ signal }) => api.blocks(signal) });
  const types = useQuery({ queryKey: ["content-types"], queryFn: ({ signal }) => api.contentTypes(signal) });
  const selectedId = isRecord(value) && isString(value.documentId) ? value.documentId : "";

  const accepts = useMemo(() => {
    const allow = new Set(allowedTypes);
    return (type: string) => allow.size === 0 || allow.has(type);
  }, [allowedTypes]);

  const pageRows = useMemo(() => {
    const list = pages.data ?? [];
    const children = new Map<string | null, typeof list>();
    for (const p of list) {
      const k = p.parentId ?? null;
      children.set(k, [...(children.get(k) ?? []), p]);
    }
    const out: Array<{ documentId: string; type: string; label: string }> = [];
    const seen = new Set<string>();
    const walk = (parent: string | null, depth: number) => {
      if (depth > 20) return;
      for (const p of children.get(parent) ?? []) {
        if (seen.has(p.documentId)) continue;
        seen.add(p.documentId);
        if (accepts(p.type)) {
          out.push({ documentId: p.documentId, type: p.type, label: `${"  ".repeat(depth)}${p.name}` });
        }
        walk(p.documentId, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [pages.data, accepts]);

  const blockRows = useMemo(
    () =>
      (blocks.data ?? [])
        .filter((b) => accepts(b.type))
        .map((b) => ({ documentId: b.documentId, type: b.type, label: b.name }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [blocks.data, accepts],
  );

  const rows = useMemo(() => [...pageRows, ...blockRows], [pageRows, blockRows]);

  const placeholder = useMemo(() => {
    const [only, ...others] = allowedTypes;
    if (only === undefined || others.length > 0) return "— choose —";
    const display = (types.data ?? []).find((t) => t.name === only)?.displayName ?? only;
    return `— choose a ${display} —`;
  }, [allowedTypes, types.data]);

  return (
    <select
      id={id}
      className="field-input"
      value={selectedId}
      disabled={disabled}
      onChange={(e) => {
        const picked = rows.find((r) => r.documentId === e.target.value);
        onChange(picked ? { documentId: picked.documentId, type: picked.type } : null);
      }}
    >
      <option value="">{placeholder}</option>
      {pageRows.length > 0 && blockRows.length > 0 ? (
        <>
          <optgroup label="Pages">
            {pageRows.map((r) => <option key={r.documentId} value={r.documentId}>{r.label}</option>)}
          </optgroup>
          <optgroup label="Blocks">
            {blockRows.map((r) => <option key={r.documentId} value={r.documentId}>{r.label}</option>)}
          </optgroup>
        </>
      ) : (
        rows.map((r) => <option key={r.documentId} value={r.documentId}>{r.label}</option>)
      )}
    </select>
  );
}
