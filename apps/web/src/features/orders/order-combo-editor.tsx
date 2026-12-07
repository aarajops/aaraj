"use client";

import { useEffect, useId, useState } from "react";
import type { CatalogCombo, OrderManagementDetail } from "@aaraj/contracts";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fetchOrderComboEditOptions,
  updateOrderComboSelections,
} from "./orders-client";

type ComboGroup = OrderManagementDetail["comboGroups"][number];
type ComboOption = {
  key: string;
  componentId: string;
  componentName: string;
  productName: string;
  variantId: string;
  color: string;
  sizeLabel: string;
  availableQuantity: number;
};

type OrderComboEditorProps = {
  disabled: boolean;
  group: ComboGroup;
  onCancel: () => void;
  onPendingChange: (pending: boolean) => void;
  onSaved: (order: OrderManagementDetail) => void;
  orderId: string;
};

export function OrderComboEditor({
  disabled,
  group,
  onCancel,
  onPendingChange,
  onSaved,
  orderId,
}: OrderComboEditorProps) {
  const [combo, setCombo] = useState<CatalogCombo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Array<string | null>>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const fieldId = useId();
  // Keep the selections the editor opened with, so a background refresh of the
  // Order doesn't reload options and discard the staff member's choices.
  const [initialSelections] = useState(group.selections);
  const groupId = group.id;

  useEffect(() => {
    const controller = new AbortController();
    fetchOrderComboEditOptions(orderId, groupId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        const options = getComboOptions(result.combo);
        setCombo(result.combo);
        setChoices(
          initialSelections.map((selection) => {
            const match =
              options.find(
                (option) =>
                  option.componentId === selection.componentId &&
                  option.variantId === selection.variantId,
              ) ??
              options.find(
                (option) => option.variantId === selection.variantId,
              );
            return match?.key ?? null;
          }),
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          error instanceof Error
            ? error.message
            : "The combo options could not be loaded.",
        );
      });
    return () => controller.abort();
  }, [orderId, groupId, initialSelections]);

  const options = combo ? getComboOptions(combo) : [];
  const optionByKey = new Map(options.map((option) => [option.key, option]));
  const resolved = choices.map((key) =>
    key ? (optionByKey.get(key) ?? null) : null,
  );
  const oneSize =
    combo !== null && combo.selectionMode !== "mix_sizes_and_colors";
  const currentSize = oneSize
    ? (resolved.find((choice) => choice !== null)?.sizeLabel ?? null)
    : null;
  const sizes = oneSize ? uniqueSizes(options) : [];
  const complete =
    combo !== null &&
    resolved.length === combo.itemCount &&
    resolved.every((choice) => choice !== null);
  const unchanged =
    complete &&
    resolved.every(
      (choice, index) =>
        choice!.variantId === initialSelections[index]?.variantId,
    );
  const busy = disabled || saving;

  function optionsForSlot(slot: number): ComboOption[] {
    if (!combo) return [];
    const fixedComponent =
      combo.selectionMode === "fixed_combo" ? combo.components[slot] : null;
    return options.filter((option) => {
      if (fixedComponent) {
        if (
          option.componentId !== fixedComponent.id ||
          !sameText(option.color, fixedComponent.fixedColor ?? "")
        ) {
          return false;
        }
      }
      if (currentSize !== null && !sameText(option.sizeLabel, currentSize)) {
        return false;
      }
      if (choices[slot] === option.key) return true;
      const chosenElsewhere = resolved.filter(
        (choice, index) =>
          index !== slot && choice?.variantId === option.variantId,
      ).length;
      return (chosenElsewhere + 1) * group.quantity <= option.availableQuantity;
    });
  }

  function changeSize(sizeLabel: string) {
    setSaveError(null);
    setChoices((current) =>
      current.map((key, slot) => {
        const previous = key ? optionByKey.get(key) : null;
        const fixedComponent =
          combo?.selectionMode === "fixed_combo"
            ? combo.components[slot]
            : null;
        const candidates = options.filter(
          (option) =>
            sameText(option.sizeLabel, sizeLabel) &&
            option.availableQuantity >= group.quantity &&
            (!fixedComponent ||
              (option.componentId === fixedComponent.id &&
                sameText(option.color, fixedComponent.fixedColor ?? ""))),
        );
        const sameItem = previous
          ? candidates.find(
              (option) =>
                option.componentId === previous.componentId &&
                sameText(option.color, previous.color),
            )
          : undefined;
        return (
          (sameItem ?? (fixedComponent ? candidates[0] : undefined))?.key ??
          null
        );
      }),
    );
  }

  async function save() {
    if (!complete || unchanged || busy) return;
    setSaving(true);
    onPendingChange(true);
    setSaveError(null);
    try {
      const updated = await updateOrderComboSelections(orderId, group.id, {
        expectedVariantIds: initialSelections.map(({ variantId }) => variantId),
        selections: resolved.map((choice) => ({
          componentId: choice!.componentId,
          variantId: choice!.variantId,
        })),
      });
      onSaved(updated);
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : "The combo items could not be changed.",
      );
    } finally {
      setSaving(false);
      onPendingChange(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <p className="text-sm font-medium">Change items in {group.comboName}</p>
      {loadError ? (
        <p className="text-sm text-destructive" role="alert">
          {loadError}
        </p>
      ) : !combo ? (
        <div className="grid gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <>
          {oneSize && (
            <div className="grid gap-1.5">
              <label
                className="text-sm font-medium"
                htmlFor={`${fieldId}-size`}
              >
                Size
              </label>
              <Select
                disabled={busy}
                items={sizes.map((size) => ({ value: size, label: size }))}
                onValueChange={(value) => {
                  if (value) changeSize(value);
                }}
                value={currentSize}
              >
                <SelectTrigger className="h-9" id={`${fieldId}-size`}>
                  <SelectValue placeholder="Choose a size" />
                </SelectTrigger>
                <SelectContent>
                  {sizes.map((size) => (
                    <SelectItem key={size} value={size}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {choices.map((choice, slot) => {
            const slotOptions = optionsForSlot(slot);
            const triggerId = `${fieldId}-item-${slot}`;
            return (
              <div className="grid min-w-0 gap-1.5" key={slot}>
                <label className="text-sm font-medium" htmlFor={triggerId}>
                  Item {slot + 1}
                </label>
                <Select
                  disabled={busy}
                  items={slotOptions.map((option) => ({
                    value: option.key,
                    label: optionLabel(option, !oneSize),
                  }))}
                  onValueChange={(value) => {
                    setSaveError(null);
                    setChoices((current) =>
                      current.map((key, index) =>
                        index === slot ? (value ?? null) : key,
                      ),
                    );
                  }}
                  value={choice}
                >
                  <SelectTrigger className="h-9 min-w-0" id={triggerId}>
                    <SelectValue placeholder="Choose an item" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {slotOptions.length === 0 ? (
                      <p className="px-2 py-1.5 text-sm text-muted-foreground">
                        Nothing in stock in this size.
                      </p>
                    ) : (
                      groupByProduct(slotOptions).map(
                        ([productName, productOptions]) => (
                          <SelectGroup key={productName}>
                            <SelectLabel>{productName}</SelectLabel>
                            {productOptions.map((option) => (
                              <SelectItem key={option.key} value={option.key}>
                                <span>
                                  {option.color}
                                  {!oneSize && ` · ${option.sizeLabel}`}
                                </span>
                                <span className="ml-2 text-xs text-muted-foreground">
                                  {option.availableQuantity} left
                                </span>
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ),
                      )
                    )}
                  </SelectContent>
                </Select>
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">
            The combo price stays the same. Stock is moved to the new items when
            you save.
          </p>
        </>
      )}
      {saveError && (
        <p className="text-sm text-destructive" role="alert">
          {saveError}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          disabled={saving}
          onClick={onCancel}
          size="sm"
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          disabled={!complete || unchanged || busy}
          onClick={() => void save()}
          size="sm"
          type="button"
        >
          {saving ? "Saving..." : "Save items"}
        </Button>
      </div>
    </div>
  );
}

function getComboOptions(combo: CatalogCombo): ComboOption[] {
  return combo.components.flatMap((component) =>
    component.variants.map((variant) => ({
      key: `${component.id}:${variant.variantId}`,
      componentId: component.id,
      componentName: component.productName,
      productName: baseProductName(component.productName, variant.color),
      variantId: variant.variantId,
      color: variant.color,
      sizeLabel: variant.sizeLabel,
      availableQuantity: variant.availableQuantity,
    })),
  );
}

// Catalog products are often named per colour ("Full-Zip Jacket - Ash"), so
// strip the colour suffix to group every colour under one product heading.
function baseProductName(productName: string, color: string): string {
  const name = productName.trim();
  const lower = name.toLocaleLowerCase();
  const colour = color.trim().toLocaleLowerCase();
  if (!colour) return name;
  for (const [open, close] of [
    [" - ", ""],
    [" – ", ""],
    [" (", ")"],
  ] as const) {
    const suffix = `${open}${colour}${close}`;
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return name.slice(0, name.length - suffix.length).trim();
    }
  }
  return name;
}

function optionLabel(option: ComboOption, withSize: boolean): string {
  return [option.productName, option.color, withSize ? option.sizeLabel : null]
    .filter(Boolean)
    .join(" · ");
}

function groupByProduct(
  options: readonly ComboOption[],
): Array<[string, ComboOption[]]> {
  const groups = new Map<string, ComboOption[]>();
  for (const option of options) {
    const group = groups.get(option.productName);
    if (group) group.push(option);
    else groups.set(option.productName, [option]);
  }
  return [...groups.entries()];
}

function uniqueSizes(options: readonly ComboOption[]): string[] {
  const seen = new Map<string, string>();
  for (const option of options) {
    const key = option.sizeLabel.trim().toLocaleLowerCase();
    if (!seen.has(key)) seen.set(key, option.sizeLabel);
  }
  return [...seen.values()];
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}
