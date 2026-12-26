import type { ContentTypeDef } from "@paperboy/shared";
import { useState } from "react";
import { Icon } from "../lib/icons.js";
import { TypeIcon } from "../lib/typeIcons.js";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "./ui/menu.js";

export function TypePicker({
  id,
  label,
  types,
  value,
  onChange,
  secondary,
  secondaryLabel,
}: {
  id?: string;
  label: string;
  types: ContentTypeDef[];
  value: string;
  onChange: (typeName: string) => void;
  secondary?: ContentTypeDef[];
  secondaryLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = [...types, ...(secondary ?? [])].find((t) => t.name === value);

  const option = (t: ContentTypeDef) => (
    <MenuItem key={t.name} onSelect={() => onChange(t.name)}>
      <TypeIcon name={t.icon} fallback={fallbackFor(t.kind)} width={15} height={15} className="shrink-0 text-muted" />
      <span data-type={t.name} className="truncate">
        {t.displayName}
      </span>
    </MenuItem>
  );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger asChild>
        <button id={id} type="button" className="field-input mb-3 flex w-full items-center gap-2 text-left" aria-label={`${label}: ${selected?.displayName ?? "Choose a type"}`}>
          <TypeIcon
            name={selected?.icon}
            fallback={fallbackFor(selected?.kind)}
            width={15}
            height={15}
            className="shrink-0 text-muted"
          />
          <span className="truncate">{selected?.displayName ?? "Choose a type"}</span>
          <Icon.ChevronDown width={14} height={14} className="ml-auto shrink-0 text-muted" />
        </button>
      </MenuTrigger>
      <MenuContent align="start" label={label} className="max-h-64 overflow-y-auto">
        {types.map(option)}
        {secondary && secondary.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>{secondaryLabel}</MenuLabel>
            {secondary.map(option)}
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

const KIND_ICON: Record<ContentTypeDef["kind"], string> = { page: "file", block: "blocks", global: "settings" };

const fallbackFor = (kind: ContentTypeDef["kind"] | undefined): string => KIND_ICON[kind ?? "page"];
