"use client";

import { useEffect, useEffectEvent, useId, useState } from "react";
import {
  CatalogManagedProductDetailSchema,
  MAX_CART_QUANTITY_PER_VARIANT,
  type CatalogCombo,
  type CatalogManagedProductDetail,
  type ManualOrderInput,
} from "@aaraj/contracts";
import { Minus, Plus, X } from "lucide-react";
import { SearchableSelect } from "@/components/searchable-select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchManagedProductDetail } from "@/features/catalog/catalog-client";
import { formatBdtPrice } from "@/lib/currency";
import { OrderProductSearch, type ProductChoice } from "./order-product-search";
import { formatItemStyle } from "./orders-format";

export type OrderVariantItem = {
  variantId: string;
  productId: string;
  productName: string;
  color: string;
  sizeLabel: string;
  unitPriceBdt: number;
  quantity: number;
};

export type OrderComboItem = ManualOrderInput["combos"][number] & {
  productName: string;
  unitPriceBdt: number;
};

export type OrderItem = OrderVariantItem | OrderComboItem;
export type OrderItems = {
  lines: OrderVariantItem[];
  combos: OrderComboItem[];
};

export type OrderItemDraft = {
  key: string;
  productId: string;
  productName: string;
  value: OrderItem | null;
  preferred?: { sizeLabel?: string; quantity: number };
};

export function isOrderCombo(item: OrderItem): item is OrderComboItem {
  return "lineId" in item;
}

export function OrderItemCard({
  draft,
  heldQuantities,
  initialItems,
  onChange,
  onChangeProduct,
  onRemove,
  usedVariantIds,
}: {
  draft: OrderItemDraft;
  heldQuantities: Record<string, number>;
  initialItems: OrderItems;
  onChange: (value: OrderItem | null) => void;
  onChangeProduct: (
    product: ProductChoice,
    preferred: OrderItemDraft["preferred"],
  ) => void;
  onRemove: () => void;
  usedVariantIds: string[];
}) {
  const { productId, productName, value } = draft;
  const [product, setProduct] = useState<CatalogManagedProductDetail | null>(
    null,
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [changingProduct, setChangingProduct] = useState(false);

  const showProduct = useEffectEvent((detail: CatalogManagedProductDetail) => {
    const { combo } = detail;
    if (!value && draft.preferred?.sizeLabel && combo) {
      const options = getComboOptions(combo, heldQuantities);
      const chosen = getChoicesForSize(
        combo,
        options,
        draft.preferred.sizeLabel,
      ).map((key) => options.find((option) => option.key === key));
      const item = buildComboItem(
        combo,
        draft,
        chosen,
        draft.preferred.quantity,
      );
      if (item) onChange(item);
    }
    setProduct(detail);
  });

  useEffect(() => {
    const controller = new AbortController();
    void fetchManagedProductDetail(productId, controller.signal)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const detail = CatalogManagedProductDetailSchema.parse(
          await response.json(),
        );
        if (!controller.signal.aborted) showProduct(detail);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [productId]);

  return (
    <li
      aria-label={productName}
      className="grid min-w-0 gap-4 rounded-lg border border-border p-3"
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium">{productName}</p>
        {value && (
          <span className="text-sm font-medium tabular-nums">
            {formatBdtPrice({
              amountBdt: value.unitPriceBdt * value.quantity,
            })}
          </span>
        )}
        <Button
          aria-label={`Remove ${productName}`}
          className="-mt-1 -mr-1 text-muted-foreground"
          onClick={onRemove}
          size="icon-sm"
          title="Remove"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {changingProduct ? (
        <OrderProductSearch
          autoFocus
          excludedProductId={productId}
          initialQuery={/^(.+?)\s+[–-]\s/.exec(productName)?.[1]}
          label="Change to"
          onCancel={() => setChangingProduct(false)}
          onChoose={(next) =>
            onChangeProduct(
              next,
              value
                ? {
                    sizeLabel: getSharedSize(value, product?.combo ?? null),
                    quantity: value.quantity,
                  }
                : undefined,
            )
          }
        />
      ) : (
        <>
          {loadFailed && (
            <p className="text-sm text-destructive" role="alert">
              Options for this item could not be loaded.
            </p>
          )}
          {!product && !loadFailed && (
            <Skeleton aria-label="Loading options" className="h-16 w-full" />
          )}
          {product?.combo && (
            <ComboFields
              combo={product.combo}
              draft={draft}
              heldQuantities={heldQuantities}
              onChange={onChange}
              savedPriceBdt={
                initialItems.combos.find(
                  (combo) =>
                    combo.lineId === draft.key && combo.productId === productId,
                )?.unitPriceBdt
              }
            />
          )}
          {product && !product.combo && (
            <VariantFields
              draft={draft}
              onChange={onChange}
              product={product}
              savedLines={initialItems.lines}
              usedVariantIds={usedVariantIds}
            />
          )}
          <Button
            className="justify-self-start px-0 text-muted-foreground underline underline-offset-4"
            onClick={() => setChangingProduct(true)}
            size="sm"
            type="button"
            variant="link"
          >
            Change product
          </Button>
        </>
      )}
    </li>
  );
}

function VariantFields({
  draft,
  onChange,
  product,
  savedLines,
  usedVariantIds,
}: {
  draft: OrderItemDraft;
  onChange: (value: OrderItem | null) => void;
  product: CatalogManagedProductDetail;
  savedLines: OrderVariantItem[];
  usedVariantIds: string[];
}) {
  const inputId = useId();
  const initial =
    draft.value && !isOrderCombo(draft.value) ? draft.value : null;
  const [variantId, setVariantId] = useState(initial?.variantId ?? null);
  const [quantity, setQuantity] = useState(
    initial?.quantity ?? draft.preferred?.quantity ?? 1,
  );
  const options = product.variants.flatMap((variant) => {
    if (usedVariantIds.includes(variant.id)) return [];
    const saved = savedLines.find((line) => line.variantId === variant.id);
    if (saved) return [{ ...variant, unitPriceBdt: saved.unitPriceBdt }];
    return variant.isActive && variant.price
      ? [{ ...variant, unitPriceBdt: variant.price.amountBdt }]
      : [];
  });

  function change(nextVariantId: string | null, nextQuantity: number) {
    setVariantId(nextVariantId);
    setQuantity(nextQuantity);
    const variant = options.find(({ id }) => id === nextVariantId);
    onChange(
      variant
        ? {
            variantId: variant.id,
            productId: product.id,
            productName: product.name,
            color: variant.color,
            sizeLabel: variant.sizeLabel,
            unitPriceBdt: variant.unitPriceBdt,
            quantity: nextQuantity,
          }
        : null,
    );
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-2 text-sm">
        <label className="font-medium" htmlFor={inputId}>
          Color and size
        </label>
        <SearchableSelect
          className="h-9"
          id={inputId}
          onValueChange={(value) => change(value, quantity)}
          options={options.map((variant) => ({
            value: variant.id,
            label: `${variant.color} · ${variant.sizeLabel}`,
          }))}
          placeholder="Choose color and size"
          searchPlaceholder="Search colors and sizes..."
          value={variantId}
        />
      </div>
      <QuantityStepper
        max={MAX_CART_QUANTITY_PER_VARIANT}
        onChange={(next) => change(variantId, next)}
        value={quantity}
      />
    </div>
  );
}

type ComboOption = {
  key: string;
  componentId: string;
  componentName: string;
  variantId: string;
  color: string;
  sizeLabel: string;
  availableQuantity: number;
};

function ComboFields({
  combo,
  draft,
  heldQuantities,
  onChange,
  savedPriceBdt,
}: {
  combo: CatalogCombo;
  draft: OrderItemDraft;
  heldQuantities: Record<string, number>;
  onChange: (value: OrderItem | null) => void;
  savedPriceBdt?: number;
}) {
  const fieldId = useId();
  const options = getComboOptions(combo, heldQuantities);
  const fixedCombo = combo.selectionMode === "fixed_combo";
  const oneSize = combo.selectionMode !== "mix_sizes_and_colors";
  const initial = draft.value && isOrderCombo(draft.value) ? draft.value : null;
  const [choices, setChoices] = useState<Array<ComboOption["key"] | null>>(() =>
    Array.from({ length: combo.itemCount }, (_, slot) => {
      const selection = initial?.selections[slot];
      const key = `${selection?.componentId}:${selection?.variantId}`;
      return options.some((option) => option.key === key) ? key : null;
    }),
  );
  const [size, setSize] = useState(() =>
    oneSize
      ? (options.find(({ key }) => choices.includes(key))?.sizeLabel ??
        uniqueSizes(options).find((label) =>
          sameText(label, draft.preferred?.sizeLabel ?? ""),
        ) ??
        null)
      : null,
  );
  const [quantity, setQuantity] = useState(
    initial?.quantity ?? draft.preferred?.quantity ?? 1,
  );
  const resolved = resolve(choices);
  const maxQuantity = getCapacity(resolved);

  function resolve(keys: Array<string | null>) {
    return keys.map((key) => options.find((option) => option.key === key));
  }

  function change(nextChoices: Array<string | null>, nextQuantity: number) {
    const chosen = resolve(nextChoices);
    const allowedQuantity = Math.max(
      1,
      Math.min(nextQuantity, getCapacity(chosen)),
    );
    setChoices(nextChoices);
    setQuantity(allowedQuantity);
    onChange(
      buildComboItem(combo, draft, chosen, allowedQuantity, savedPriceBdt),
    );
  }

  function choicesForSize(nextSize: string) {
    return getChoicesForSize(combo, options, nextSize, resolved);
  }

  function isSizeAvailable(candidate: string) {
    if (!fixedCombo) {
      return options.some(
        ({ availableQuantity, sizeLabel }) =>
          availableQuantity > 0 && sameText(sizeLabel, candidate),
      );
    }
    const chosen = resolve(choicesForSize(candidate));
    return (
      chosen.every((option) => option !== undefined) && getCapacity(chosen) > 0
    );
  }

  return (
    <div className="grid min-w-0 gap-4">
      {fixedCombo && (
        <ul className="grid gap-1 text-sm text-muted-foreground">
          {combo.components.map((component) => (
            <li key={component.id}>
              {formatItemStyle(
                component.productName,
                component.fixedColor ?? "",
              )}
            </li>
          ))}
        </ul>
      )}
      {oneSize && (
        <div className="grid gap-2 text-sm">
          <p className="font-medium" id={`${fieldId}-size`}>
            Size
          </p>
          <div
            aria-labelledby={`${fieldId}-size`}
            className="flex flex-wrap gap-2"
            role="group"
          >
            {uniqueSizes(options).map((label) => {
              const selected = size !== null && sameText(size, label);
              const available = isSizeAvailable(label);
              return (
                <Button
                  aria-pressed={selected}
                  className="min-w-11"
                  disabled={!available && !selected}
                  key={label}
                  onClick={() => {
                    setSize(label);
                    change(choicesForSize(label), quantity);
                  }}
                  title={available ? undefined : "Out of stock"}
                  type="button"
                  variant={selected ? "default" : "outline"}
                >
                  {label}
                </Button>
              );
            })}
          </div>
        </div>
      )}
      {!fixedCombo &&
        choices.map((choice, slot) => {
          const slotOptions = options.filter((option) => {
            if (oneSize && !(size && sameText(option.sizeLabel, size))) {
              return false;
            }
            const next = [...resolved];
            next[slot] = option;
            return option.key === choice || getCapacity(next) >= 1;
          });
          return (
            <div className="grid min-w-0 gap-2 text-sm" key={slot}>
              <label className="font-medium" htmlFor={`${fieldId}-${slot}`}>
                Item {slot + 1}
              </label>
              <SearchableSelect
                className="h-9"
                disabled={oneSize && size === null}
                emptyMessage="No items in stock match."
                id={`${fieldId}-${slot}`}
                onValueChange={(value) =>
                  change(
                    choices.map((key, index) => (index === slot ? value : key)),
                    quantity,
                  )
                }
                options={slotOptions.map((option) => ({
                  value: option.key,
                  label: formatItemStyle(
                    option.componentName,
                    option.color,
                    oneSize ? undefined : option.sizeLabel,
                  ),
                }))}
                placeholder={
                  oneSize && size === null
                    ? "Choose a size first"
                    : "Choose an item"
                }
                searchPlaceholder="Search items..."
                value={choice}
              />
            </div>
          );
        })}
      <QuantityStepper
        max={Math.min(
          MAX_CART_QUANTITY_PER_VARIANT,
          Math.max(maxQuantity, quantity),
        )}
        note={
          resolved.some(Boolean) && maxQuantity < MAX_CART_QUANTITY_PER_VARIANT
            ? `${maxQuantity} in stock`
            : undefined
        }
        onChange={(next) => change(choices, next)}
        value={quantity}
      />
    </div>
  );
}

function QuantityStepper({
  max,
  note,
  onChange,
  value,
}: {
  max: number;
  note?: string;
  onChange: (quantity: number) => void;
  value: number;
}) {
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="font-medium">Quantity</span>
      <div className="flex items-center gap-1">
        <Button
          aria-label="Decrease quantity"
          disabled={value <= 1}
          onClick={() => onChange(value - 1)}
          size="icon"
          type="button"
          variant="outline"
        >
          <Minus aria-hidden="true" />
        </Button>
        <output
          aria-label="Quantity"
          className="w-8 text-center font-medium tabular-nums"
        >
          {value}
        </output>
        <Button
          aria-label="Increase quantity"
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
          size="icon"
          type="button"
          variant="outline"
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      {note && <span className="text-muted-foreground">{note}</span>}
    </div>
  );
}

function getComboOptions(
  combo: CatalogCombo,
  heldQuantities: Record<string, number>,
): ComboOption[] {
  return combo.components.flatMap((component) =>
    component.variants.map((variant) => ({
      key: `${component.id}:${variant.variantId}`,
      componentId: component.id,
      componentName: component.productName,
      variantId: variant.variantId,
      color: variant.color,
      sizeLabel: variant.sizeLabel,
      availableQuantity:
        variant.availableQuantity + (heldQuantities[variant.variantId] ?? 0),
    })),
  );
}

function getChoicesForSize(
  combo: CatalogCombo,
  options: readonly ComboOption[],
  size: string,
  previous: ReadonlyArray<ComboOption | undefined> = [],
): Array<string | null> {
  return Array.from({ length: combo.itemCount }, (_, slot) => {
    const component =
      combo.selectionMode === "fixed_combo"
        ? combo.components[slot]
        : undefined;
    const componentId = component?.id ?? previous[slot]?.componentId;
    const color = component?.fixedColor ?? previous[slot]?.color ?? "";
    return (
      options.find(
        (option) =>
          option.componentId === componentId &&
          sameText(option.color, color) &&
          sameText(option.sizeLabel, size),
      )?.key ?? null
    );
  });
}

function buildComboItem(
  combo: CatalogCombo,
  draft: OrderItemDraft,
  options: ReadonlyArray<ComboOption | undefined>,
  quantity: number,
  savedPriceBdt?: number,
): OrderComboItem | null {
  const chosen = options.filter((option) => option !== undefined);
  if (chosen.length !== combo.itemCount || getCapacity(chosen) < quantity) {
    return null;
  }
  return {
    lineId: draft.key,
    productId: draft.productId,
    comboRevision: combo.revision,
    quantity,
    selections: chosen.map(({ componentId, variantId }) => ({
      componentId,
      variantId,
    })),
    productName: draft.productName,
    unitPriceBdt: savedPriceBdt ?? combo.price.amountBdt,
  };
}

function getCapacity(chosen: ReadonlyArray<ComboOption | undefined>): number {
  const units = new Map<string, number>();
  for (const option of chosen) {
    if (option) {
      units.set(option.variantId, (units.get(option.variantId) ?? 0) + 1);
    }
  }
  return Math.min(
    MAX_CART_QUANTITY_PER_VARIANT,
    ...chosen.flatMap((option) =>
      option
        ? [
            Math.floor(
              Math.min(
                option.availableQuantity,
                MAX_CART_QUANTITY_PER_VARIANT,
              ) / units.get(option.variantId)!,
            ),
          ]
        : [],
    ),
  );
}

function getSharedSize(
  value: OrderItem,
  combo: CatalogCombo | null,
): string | undefined {
  if (!isOrderCombo(value)) return value.sizeLabel;
  const sizes = value.selections.map(
    ({ variantId }) =>
      combo?.components
        .flatMap(({ variants }) => variants)
        .find((variant) => variant.variantId === variantId)?.sizeLabel,
  );
  return sizes.every((size) => size && sameText(size, sizes[0] ?? ""))
    ? sizes[0]
    : undefined;
}

function uniqueSizes(options: readonly ComboOption[]): string[] {
  return options
    .map(({ sizeLabel }) => sizeLabel)
    .filter(
      (size, index, sizes) =>
        sizes.findIndex((candidate) => sameText(candidate, size)) === index,
    );
}

function sameText(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}
