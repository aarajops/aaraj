"use client";

import { useEffect, useId, useState } from "react";
import {
  CatalogManagedProductDetailSchema,
  CatalogProductPageSchema,
  MAX_CART_QUANTITY_PER_VARIANT,
  type CatalogCombo,
  type CatalogManagedProductDetail,
  type ManualOrderInput,
} from "@aaraj/contracts";
import { SearchableSelect } from "@/components/searchable-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBdtPrice } from "@/lib/currency";
import {
  fetchManagedProductDetail,
  fetchManagedProducts,
} from "@/features/catalog/catalog-client";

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
  itemLabels: string[];
};

export type OrderItem = OrderVariantItem | OrderComboItem;

export function isOrderCombo(item: OrderItem): item is OrderComboItem {
  return "lineId" in item;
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

type OrderItemPickerProps = {
  editing: OrderItem | null;
  heldQuantities?: Record<string, number>;
  lineLimitReached: boolean;
  onCancelEdit: () => void;
  onSubmit: (item: OrderItem) => void;
  variantQuantities: Record<string, number>;
};

export function OrderItemPicker({
  editing,
  heldQuantities,
  lineLimitReached,
  onCancelEdit,
  onSubmit,
  variantQuantities,
}: OrderItemPickerProps) {
  const [productId, setProductId] = useState(editing?.productId ?? null);
  const [product, setProduct] = useState<CatalogManagedProductDetail | null>(
    null,
  );
  const [productError, setProductError] = useState(false);

  useEffect(() => {
    if (!productId) return;
    const controller = new AbortController();
    void fetchManagedProductDetail(productId, controller.signal)
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const detail = CatalogManagedProductDetailSchema.parse(
          await response.json(),
        );
        if (!controller.signal.aborted) setProduct(detail);
      })
      .catch(() => {
        if (!controller.signal.aborted) setProductError(true);
      });
    return () => controller.abort();
  }, [productId]);

  function chooseProduct(nextProductId: string | null) {
    setProductId(nextProductId);
    setProduct(null);
    setProductError(false);
  }

  function submit(item: OrderItem) {
    chooseProduct(null);
    onSubmit(item);
  }

  const limitReached = lineLimitReached && !editing;

  return (
    <div className="grid min-w-0 gap-4">
      {!productId ? (
        <ProductSearch
          onCancel={editing ? onCancelEdit : undefined}
          onChoose={chooseProduct}
        />
      ) : (
        <div className="grid min-w-0 gap-4 rounded-lg border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="min-w-0 font-medium">
              {product?.name ??
                (productError ? editing?.productName : "Loading product…")}
            </h3>
            <div className="flex gap-1">
              <Button
                onClick={() => chooseProduct(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Change product
              </Button>
              {editing && (
                <Button
                  onClick={onCancelEdit}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Cancel edit
                </Button>
              )}
            </div>
          </div>
          {productError && (
            <p className="text-sm text-destructive" role="alert">
              Product details could not be loaded.
            </p>
          )}
          {product && !product.combo && (
            <VariantForm
              editing={editing && !isOrderCombo(editing) ? editing : null}
              isEditing={editing !== null}
              key={product.id}
              limitReached={limitReached}
              onSubmit={submit}
              product={product}
              variantQuantities={variantQuantities}
            />
          )}
          {product?.combo && (
            <ComboForm
              combo={product.combo}
              editing={editing && isOrderCombo(editing) ? editing : null}
              heldQuantities={heldQuantities}
              isEditing={editing !== null}
              key={product.id}
              limitReached={limitReached}
              onSubmit={submit}
              product={product}
            />
          )}
          {limitReached && (
            <p className="text-sm text-destructive" role="status">
              The Order item limit has been reached.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function ProductSearch({
  onCancel,
  onChoose,
}: {
  onCancel?: () => void;
  onChoose: (productId: string) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{
    query: string;
    products: Array<{ id: string; name: string; priceBdt: number | null }>;
    failed: boolean;
  } | null>(null);
  const search = query.trim();
  const current = results?.query === search ? results : null;

  useEffect(() => {
    if (search.length < 2) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void fetchManagedProducts(
        { limit: 10, offset: 0, search, status: "published" },
        controller.signal,
      )
        .then(async (response) => {
          if (!response.ok) throw new Error();
          const { products } = CatalogProductPageSchema.parse(
            await response.json(),
          );
          if (controller.signal.aborted) return;
          setResults({
            query: search,
            products: products.map(({ id, name, price }) => ({
              id,
              name,
              priceBdt: price?.amountBdt ?? null,
            })),
            failed: false,
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setResults({ query: search, products: [], failed: true });
          }
        });
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [search]);

  return (
    <div className="grid gap-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <label className="text-sm font-medium" htmlFor={searchId}>
          Search published products
        </label>
        {onCancel && (
          <Button onClick={onCancel} size="sm" type="button" variant="ghost">
            Cancel edit
          </Button>
        )}
      </div>
      <Input
        autoComplete="off"
        id={searchId}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Product name"
        type="search"
        value={query}
      />
      {search.length < 2 ? (
        <p className="text-sm text-muted-foreground">
          Enter at least 2 characters.
        </p>
      ) : !current ? (
        <p className="text-sm text-muted-foreground" role="status">
          Searching products…
        </p>
      ) : current.failed ? (
        <p className="text-sm text-destructive" role="alert">
          Product search failed. Try again.
        </p>
      ) : current.products.length === 0 ? (
        <p className="text-sm text-muted-foreground" role="status">
          No products found.
        </p>
      ) : (
        <div className="grid divide-y rounded-lg border border-border">
          {current.products.map((result) => (
            <button
              className="flex min-h-12 items-center justify-between gap-4 px-3 py-2 text-left text-sm hover:bg-muted"
              key={result.id}
              onClick={() => onChoose(result.id)}
              type="button"
            >
              <span className="font-medium">{result.name}</span>
              {result.priceBdt !== null && (
                <span className="shrink-0 text-muted-foreground">
                  {formatBdtPrice({ amountBdt: result.priceBdt })}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function VariantForm({
  editing,
  isEditing,
  limitReached,
  onSubmit,
  product,
  variantQuantities,
}: {
  editing: OrderVariantItem | null;
  isEditing: boolean;
  limitReached: boolean;
  onSubmit: (item: OrderItem) => void;
  product: CatalogManagedProductDetail;
  variantQuantities: Record<string, number>;
}) {
  const variantInputId = useId();
  const [variantId, setVariantId] = useState(editing?.variantId ?? null);
  const [quantity, setQuantity] = useState(editing?.quantity ?? 1);
  const options = product.variants.flatMap((variant) => {
    if (variant.id === editing?.variantId) {
      return [{ ...variant, unitPriceBdt: editing.unitPriceBdt }];
    }
    return variant.isActive && variant.price
      ? [{ ...variant, unitPriceBdt: variant.price.amountBdt }]
      : [];
  });
  const selected = options.find(({ id }) => id === variantId);
  const alreadyInOrder = selected
    ? (variantQuantities[selected.id] ?? 0) -
      (selected.id === editing?.variantId ? editing.quantity : 0)
    : 0;
  const maxQuantity = MAX_CART_QUANTITY_PER_VARIANT - alreadyInOrder;

  return (
    <div className="grid gap-3">
      <div className="grid gap-2 text-sm font-medium">
        <label htmlFor={variantInputId}>Color and size</label>
        <SearchableSelect
          className="h-9"
          id={variantInputId}
          onValueChange={setVariantId}
          options={options.map((variant) => ({
            value: variant.id,
            label: `${variant.color} · ${variant.sizeLabel} · ${formatBdtPrice({ amountBdt: variant.unitPriceBdt })}`,
          }))}
          placeholder="Choose a variant"
          searchPlaceholder="Search colors and sizes..."
          value={variantId}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <QuantityInput
          label="Quantity"
          max={Math.max(1, maxQuantity)}
          onChange={setQuantity}
          value={quantity}
        />
        <Button
          disabled={limitReached || !selected || maxQuantity < 1}
          onClick={() => {
            if (!selected) return;
            onSubmit({
              variantId: selected.id,
              productId: product.id,
              productName: product.name,
              color: selected.color,
              sizeLabel: selected.sizeLabel,
              unitPriceBdt: selected.unitPriceBdt,
              quantity: Math.min(quantity, maxQuantity),
            });
          }}
          type="button"
        >
          {isEditing ? "Update item" : "Add item"}
        </Button>
      </div>
      {selected && maxQuantity < 1 && (
        <p className="text-sm text-destructive" role="status">
          This variant has reached the order quantity limit.
        </p>
      )}
    </div>
  );
}

function ComboForm({
  combo,
  editing,
  heldQuantities = {},
  isEditing,
  limitReached,
  onSubmit,
  product,
}: {
  combo: CatalogCombo;
  editing: OrderComboItem | null;
  heldQuantities?: Record<string, number>;
  isEditing: boolean;
  limitReached: boolean;
  onSubmit: (item: OrderItem) => void;
  product: CatalogManagedProductDetail;
}) {
  const fieldId = useId();
  const options: ComboOption[] = combo.components.flatMap((component) =>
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
  const fixedCombo = combo.selectionMode === "fixed_combo";
  const oneSize = combo.selectionMode !== "mix_sizes_and_colors";
  const [choices, setChoices] = useState<Array<string | null>>(() =>
    Array.from({ length: combo.itemCount }, (_, slot) => {
      const selection =
        editing?.productId === product.id ? editing.selections[slot] : null;
      const option = options.find(
        ({ key }) =>
          key === `${selection?.componentId}:${selection?.variantId}`,
      );
      return option?.key ?? null;
    }),
  );
  const [size, setSize] = useState<string | null>(() =>
    oneSize
      ? (options.find(({ key }) => choices.includes(key))?.sizeLabel ?? null)
      : null,
  );
  const [quantity, setQuantity] = useState(editing?.quantity ?? 1);
  const resolved = choices.map(
    (choice) => options.find(({ key }) => key === choice) ?? null,
  );
  const unitsPerCombo = new Map<string, number>();
  for (const option of resolved) {
    if (option) {
      unitsPerCombo.set(
        option.variantId,
        (unitsPerCombo.get(option.variantId) ?? 0) + 1,
      );
    }
  }
  const complete = resolved.every((option) => option !== null);
  const inStock = resolved.every((option) => {
    if (!option) return true;
    const units = unitsPerCombo.get(option.variantId)! * quantity;
    return (
      units <= option.availableQuantity &&
      units <= MAX_CART_QUANTITY_PER_VARIANT
    );
  });

  function optionsForSlot(slot: number): ComboOption[] {
    return options.filter((option) => {
      if (oneSize && (size === null || !sameText(option.sizeLabel, size))) {
        return false;
      }
      const chosenElsewhere =
        (unitsPerCombo.get(option.variantId) ?? 0) -
        (resolved[slot]?.variantId === option.variantId ? 1 : 0);
      return (
        option.key === choices[slot] ||
        (chosenElsewhere + 1) * quantity <= option.availableQuantity
      );
    });
  }

  function changeSize(nextSize: string) {
    setSize(nextSize);
    setChoices(
      resolved.map((previous, slot) => {
        const component = fixedCombo ? combo.components[slot] : null;
        const componentId = component?.id ?? previous?.componentId;
        const color = component?.fixedColor ?? previous?.color;
        return (
          options.find(
            (option) =>
              sameText(option.sizeLabel, nextSize) &&
              option.componentId === componentId &&
              sameText(option.color, color ?? ""),
          )?.key ?? null
        );
      }),
    );
  }

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">
        {fixedCombo
          ? "Items and colors are fixed in this combo. Choose a size, or change the product for a different combo."
          : oneSize
            ? `Choose one size and select ${combo.itemCount} items.`
            : `Choose ${combo.itemCount} items across sizes and colors.`}
      </p>
      {oneSize && (
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${fieldId}-size`}>Size</label>
          <Select
            onValueChange={(value) => {
              if (value) changeSize(value);
            }}
            value={size}
          >
            <SelectTrigger className="h-9" id={`${fieldId}-size`}>
              <SelectValue placeholder="Choose a size" />
            </SelectTrigger>
            <SelectContent>
              {uniqueSizes(options).map((label) => (
                <SelectItem key={label} value={label}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid min-w-0 gap-3">
        {choices.map((choice, slot) =>
          fixedCombo ? (
            <div className="grid gap-1 text-sm" key={slot}>
              <p className="font-medium">Item {slot + 1}</p>
              <p className="text-muted-foreground">
                {combo.components[slot]?.productName} ·{" "}
                {combo.components[slot]?.fixedColor}
                {size !== null &&
                  (resolved[slot]
                    ? ` · ${resolved[slot].availableQuantity} left`
                    : " · Not made in this size")}
              </p>
            </div>
          ) : (
            <div className="grid min-w-0 gap-2 text-sm font-medium" key={slot}>
              <label htmlFor={`${fieldId}-${slot}`}>Item {slot + 1}</label>
              <SearchableSelect
                className="h-9"
                disabled={oneSize && size === null}
                emptyMessage="No items in stock match."
                id={`${fieldId}-${slot}`}
                onValueChange={(value) =>
                  setChoices((current) =>
                    current.map((key, index) => (index === slot ? value : key)),
                  )
                }
                options={optionsForSlot(slot).map((option) => ({
                  value: option.key,
                  label: optionLabel(option),
                  group: option.componentName,
                  content: (
                    <>
                      <span>
                        {option.color} · {option.sizeLabel}
                      </span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {option.availableQuantity} left
                      </span>
                    </>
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
          ),
        )}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <QuantityInput
          label="Combo quantity"
          max={MAX_CART_QUANTITY_PER_VARIANT}
          onChange={setQuantity}
          value={quantity}
        />
        <Button
          disabled={limitReached || !complete || !inStock}
          onClick={() => {
            const chosen = resolved.filter((option) => option !== null);
            onSubmit({
              lineId: editing?.lineId ?? window.crypto.randomUUID(),
              productId: product.id,
              comboRevision: combo.revision,
              quantity,
              selections: chosen.map(({ componentId, variantId }) => ({
                componentId,
                variantId,
              })),
              productName: product.name,
              unitPriceBdt: combo.price.amountBdt,
              itemLabels: chosen.map(optionLabel),
            });
          }}
          type="button"
        >
          {isEditing ? "Update combo" : "Add combo"}
        </Button>
      </div>
      {complete && !inStock && (
        <p className="text-sm text-destructive" role="status">
          The selected combo quantity exceeds available stock.
        </p>
      )}
    </div>
  );
}

function QuantityInput({
  label,
  max,
  onChange,
  value,
}: {
  label: string;
  max: number;
  onChange: (quantity: number) => void;
  value: number;
}) {
  return (
    <label className="grid w-32 gap-2 text-sm font-medium">
      {label}
      <Input
        max={max}
        min={1}
        onChange={(event) =>
          onChange(
            Math.min(
              max,
              Math.max(1, Math.trunc(Number(event.target.value))),
            ) || 1,
          )
        }
        type="number"
        value={Math.min(value, max)}
      />
    </label>
  );
}

function optionLabel(option: ComboOption): string {
  return `${option.componentName} · ${option.color} · ${option.sizeLabel}`;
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
