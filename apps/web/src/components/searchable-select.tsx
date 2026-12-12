"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "cn";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox";

export type SearchableSelectOption = {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  content?: ReactNode;
};

type OptionGroup = { label: string; items: SearchableSelectOption[] };

type SearchableSelectProps = Omit<
  ComponentProps<"button">,
  "value" | "defaultValue" | "onChange" | "children" | "disabled"
> & {
  options: readonly SearchableSelectOption[];
  value: string | null;
  onValueChange: (value: string | null) => void;
  placeholder?: string;
  noneLabel?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  name?: string;
  required?: boolean;
};

const NONE_VALUE = "";

export function SearchableSelect({
  options,
  value,
  onValueChange,
  placeholder = "Choose an option",
  noneLabel,
  searchPlaceholder = "Search...",
  emptyMessage = "No results found.",
  disabled = false,
  name,
  required,
  className,
  ...triggerProps
}: SearchableSelectProps) {
  const noneOption: SearchableSelectOption | null =
    noneLabel === undefined ? null : { value: NONE_VALUE, label: noneLabel };
  const allOptions = noneOption ? [noneOption, ...options] : [...options];
  const selected =
    (value
      ? allOptions.find((option) => option.value === value)
      : noneOption) ?? null;
  const grouped = options.some((option) => option.group);

  return (
    <Combobox
      disabled={disabled}
      isItemEqualToValue={(
        item: SearchableSelectOption,
        current: SearchableSelectOption,
      ) => item.value === current.value}
      items={grouped ? groupOptions(allOptions) : allOptions}
      itemToStringLabel={(option: SearchableSelectOption) => option.label}
      name={name}
      onValueChange={(option: SearchableSelectOption | null) =>
        onValueChange(option?.value ? option.value : null)
      }
      required={required}
      value={selected}
    >
      <ComboboxTrigger
        className={cn(
          "flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-left text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 aria-invalid:focus-visible:ring-destructive/30 data-popup-open:border-ring",
          className,
        )}
        {...triggerProps}
      >
        <ComboboxValue>
          {(option: SearchableSelectOption | null) => (
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                !option && "text-muted-foreground",
              )}
            >
              {option?.label ?? placeholder}
            </span>
          )}
        </ComboboxValue>
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxInput
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          showTrigger={false}
        />
        <ComboboxEmpty>{emptyMessage}</ComboboxEmpty>
        <ComboboxList>
          {grouped
            ? (group: OptionGroup) => (
                <ComboboxGroup
                  items={group.items}
                  key={group.label || NONE_VALUE}
                >
                  {group.label && <ComboboxLabel>{group.label}</ComboboxLabel>}
                  <ComboboxCollection>{renderOption}</ComboboxCollection>
                </ComboboxGroup>
              )
            : renderOption}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

function renderOption(option: SearchableSelectOption) {
  return (
    <ComboboxItem
      disabled={option.disabled}
      key={option.value || NONE_VALUE}
      value={option}
    >
      {option.content ?? option.label}
    </ComboboxItem>
  );
}

function groupOptions(
  options: readonly SearchableSelectOption[],
): OptionGroup[] {
  const groups = new Map<string, SearchableSelectOption[]>();
  for (const option of options) {
    const label = option.group ?? "";
    const items = groups.get(label);
    if (items) items.push(option);
    else groups.set(label, [option]);
  }
  return [...groups].map(([label, items]) => ({ label, items }));
}
