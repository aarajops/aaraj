"use client";

import Image from "next/image";
import { useMemo, useRef, useState } from "react";
import type {
  CatalogCombo,
  CatalogComboThumbnail,
  CatalogComboVariantOption,
  CatalogPrice,
  CatalogSizeGuide,
} from "@aaraj/contracts";
import {
  getComboRegularPrice,
  MAX_CART_QUANTITY_PER_VARIANT,
} from "@aaraj/contracts";
import { ArrowRight, Check, Package, ShoppingCart } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldDescription } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useCartSheet, useCartStore } from "@/features/cart/cart-provider";
import { ProductPrice } from "@/features/catalog/product-price";
import { SizeGuideTable } from "./size-guide-table";

type ComboComponent = CatalogCombo["components"][number];

/**
 * A product style shoppers choose from, such as "Full-Zip Jacket". When the
 * catalog stores each color as its own product ("Full-Zip Jacket - Black"),
 * those products are grouped into one style whose colors span all of them.
 */
type ComboStyle = { key: string; name: string; components: ComboComponent[] };

/** One item of a "mix sizes and colors" set: a style, color, and size. */
type ComboSlot = { styleKey: string; color: string; size: string };

export function ComboPurchase({
  productId,
  combo,
  initialCompareAtPrice,
  inStock,
  sizeGuide,
  initialSize,
}: {
  productId: string;
  combo: CatalogCombo;
  initialCompareAtPrice: CatalogPrice | null;
  inStock: boolean;
  sizeGuide: CatalogSizeGuide | null;
  initialSize?: string;
}) {
  const router = useRouter();
  const { setOpen: setCartSheetOpen } = useCartSheet();
  const cart = useCartStore((state) => state.cart);
  const isReady = useCartStore((state) => state.isReady);
  const isLoading = useCartStore((state) => state.isLoading);
  const isMutating = useCartStore((state) => state.isMutating);
  const error = useCartStore((state) => state.error);
  const addCombo = useCartStore((state) => state.addCombo);
  const refresh = useCartStore((state) => state.refresh);
  const [sharedSize, setSharedSize] = useState(initialSize ?? "");
  const [slots, setSlots] = useState<ComboSlot[]>(() =>
    createInitialSlots(combo, initialSize),
  );
  const [splitSizes, setSplitSizes] = useState(false);
  const slotListRef = useRef<HTMLDivElement>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<string | null>(null);

  const sizeOrder = useMemo(
    () => sizeGuide?.rows.map(({ sizeLabel }) => sizeLabel) ?? [],
    [sizeGuide],
  );
  const sizeOptions = useMemo(
    () =>
      orderedSizes(
        combo.components.flatMap((component) =>
          component.variants.map(({ sizeLabel }) => sizeLabel),
        ),
        sizeOrder,
      ),
    [combo.components, sizeOrder],
  );
  const fixedSizeOptions = useMemo(
    () => getFixedComboSizes(combo, sizeOrder),
    [combo, sizeOrder],
  );
  const sharedSizeOptions =
    combo.selectionMode === "fixed_combo" ? fixedSizeOptions : sizeOptions;
  const availableSharedSizes =
    combo.selectionMode === "fixed_combo"
      ? sharedSizeOptions.filter((size) => hasAvailableFixedSize(combo, size))
      : [];

  const selectedCount = Object.values(quantities).reduce(
    (total, quantity) => total + quantity,
    0,
  );
  const countAtSize = (size: string) =>
    combo.components.reduce(
      (total, component) =>
        total +
        component.variants.reduce(
          (subtotal, variant) =>
            subtotal +
            (sameOption(variant.sizeLabel, size)
              ? (quantities[variant.variantId] ?? 0)
              : 0),
          0,
        ),
      0,
    );
  const slotMode = combo.selectionMode === "mix_sizes_and_colors";
  const styles = useMemo(() => getComboStyles(combo), [combo]);
  // With one style per item (a jacket and a sweatshirt), each item keeps its style.
  const stylesLocked = styles.length === combo.itemCount;
  const slotItems = slotMode
    ? slots.map((slot) => {
        const style = styles.find(({ key }) => key === slot.styleKey);
        const match = style
          ? findStyleVariant(style, slot.color, slot.size)
          : undefined;
        return {
          slot,
          style,
          component: match?.component,
          variant: match?.variant,
        };
      })
    : [];
  /** Units of a variant already used by the other items in the set. */
  const demandFromOtherSlots = (variantId: string, slotIndex: number) =>
    slotItems.filter(
      ({ variant }, index) =>
        index !== slotIndex && variant?.variantId === variantId,
    ).length;
  const isSlotReady = (slotIndex: number) => {
    const variant = slotItems[slotIndex]?.variant;
    return Boolean(
      variant &&
      variant.availableQuantity >
        demandFromOtherSlots(variant.variantId, slotIndex),
    );
  };
  const firstIncompleteSlot = slotItems.findIndex(
    (_, index) => !isSlotReady(index),
  );
  const nextSlotStep =
    firstIncompleteSlot === -1
      ? null
      : getSlotStep(slotItems[firstIncompleteSlot]!);
  const nextStepHint =
    nextSlotStep === null
      ? null
      : nextSlotStep === "product"
        ? stylesLocked
          ? `Item ${firstIncompleteSlot + 1} is out of stock.`
          : `Choose another product for item ${firstIncompleteSlot + 1}.`
        : nextSlotStep === "size" && !splitSizes
          ? "Choose your size."
          : `Choose a ${nextSlotStep} for item ${firstIncompleteSlot + 1}.`;
  // One size for the whole set unless the shopper asks for different sizes.
  const sharedSlotSize = slots.every((slot) =>
    sameOption(slot.size, slots[0]?.size ?? ""),
  )
    ? (slots[0]?.size ?? "")
    : "";
  const sharedSlotSizes = orderedSizes(
    styles.flatMap(({ components }) =>
      components.flatMap(({ variants }) =>
        variants.map(({ sizeLabel }) => sizeLabel),
      ),
    ),
    sizeOrder,
  );
  const slotSummary =
    slotMode && slots.length > 0 && firstIncompleteSlot === -1
      ? slotItems
          .map(
            ({ slot, style }) =>
              `${style?.name} (${slot.color}${splitSizes ? `, ${slot.size}` : ""})`,
          )
          .join(" + ") + (splitSizes ? "" : ` · Size ${sharedSlotSize}`)
      : null;

  const selectedItems =
    combo.selectionMode === "fixed_combo"
      ? combo.components.flatMap((component) => {
          const variant = component.variants.find(
            (candidate) =>
              sameOption(candidate.color, component.fixedColor ?? "") &&
              sameOption(candidate.sizeLabel, sharedSize),
          );
          return variant ? [{ component, variant, quantity: 1 }] : [];
        })
      : slotMode
        ? // Keep the request in catalog component order, like the cart shows it.
          slotItems
            .flatMap(({ component, variant }) =>
              component && variant ? [{ component, variant, quantity: 1 }] : [],
            )
            .sort(
              (left, right) =>
                combo.components.indexOf(left.component) -
                combo.components.indexOf(right.component),
            )
        : combo.components.flatMap((component) =>
            component.variants.flatMap((variant) => {
              const quantity = quantities[variant.variantId] ?? 0;
              if (
                quantity < 1 ||
                (combo.selectionMode === "mix_colors_one_size" &&
                  !sameOption(variant.sizeLabel, sharedSize))
              ) {
                return [];
              }
              return [{ component, variant, quantity }];
            }),
          );
  const selectedTotal = selectedItems.reduce(
    (total, item) => total + item.quantity,
    0,
  );
  const complete =
    combo.selectionMode === "fixed_combo"
      ? selectedItems.length === combo.itemCount && Boolean(sharedSize)
      : slotMode
        ? slots.length === combo.itemCount && firstIncompleteSlot === -1
        : selectedTotal === combo.itemCount &&
          (combo.selectionMode !== "mix_colors_one_size" ||
            Boolean(sharedSize));
  const displayedCompareAtPrice = complete
    ? getComboRegularPrice(
        combo,
        selectedItems.flatMap(({ variant, quantity }) =>
          Array.from({ length: quantity }, () => variant.variantId),
        ),
      )
    : initialCompareAtPrice;
  function setVariantQuantity(
    variant: CatalogComboVariantOption,
    value: number,
  ) {
    const nextQuantity = Math.min(
      variant.availableQuantity,
      combo.itemCount,
      Math.max(0, value),
    );
    setQuantities((current) => {
      const next = { ...current };
      if (nextQuantity === 0) delete next[variant.variantId];
      else next[variant.variantId] = nextQuantity;
      return next;
    });
  }

  function changeSharedSize(size: string) {
    setSharedSize((current) => {
      const next = sameOption(current, size) ? "" : size;
      if (combo.selectionMode === "mix_colors_one_size" && next !== current) {
        setQuantities({});
      }
      return next;
    });
  }

  function chooseSlotStyle(slotIndex: number, styleKey: string) {
    const style = styles.find(({ key }) => key === styleKey);
    if (!style) return;
    setSlots((current) =>
      current.map((slot, index) => {
        if (index !== slotIndex) return slot;
        // Keep the chosen size when this style has it, then a color in that size.
        const size =
          slot.size && colorsInSize(style, slot.size).length > 0
            ? slot.size
            : "";
        const colors = size
          ? colorsInSize(style, size)
          : availableColors(style);
        const color = findOption(colors, slot.color) ?? colors[0] ?? "";
        return { styleKey, color, size };
      }),
    );
  }

  function chooseSlotColor(slotIndex: number, color: string) {
    setSlots((current) =>
      current.map((slot, index) => {
        if (index !== slotIndex) return slot;
        return index === slotIndex ? { ...slot, color } : slot;
      }),
    );
  }

  /** Sets the size for one item, or for every item when `slotIndex` is omitted. */
  function chooseSlotSize(size: string, slotIndex?: number) {
    setSlots((current) =>
      current.map((slot, index) => {
        if (slotIndex !== undefined && index !== slotIndex) return slot;
        const style = styles.find(({ key }) => key === slot.styleKey);
        if (!style) return slot;
        const colors = colorsInSize(style, size);
        // Keep the color when it comes in this size; otherwise ask again.
        const color =
          findOption(colors, slot.color) ??
          (colors.length === 1 ? colors[0]! : "");
        return { ...slot, size, color };
      }),
    );
  }

  /** Brings the first unfinished item into view and focuses its next step. */
  function showNextSlotStep() {
    if (firstIncompleteSlot === -1 || nextSlotStep === null) return;
    const card = slotListRef.current?.querySelector<HTMLElement>(
      nextSlotStep === "size" && !splitSizes
        ? "[data-shared-size]"
        : `[data-slot-index="${firstIncompleteSlot}"]`,
    );
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    card
      ?.querySelector<HTMLButtonElement>(
        nextSlotStep === "size" && !splitSizes
          ? "button:not(:disabled)"
          : `[data-slot-step="${nextSlotStep}"] button:not(:disabled)`,
      )
      ?.focus({ preventScroll: true });
  }

  async function addSelectedCombo(buyNow = false) {
    if (!inStock) return;
    if (!complete) {
      if (slotMode) showNextSlotStep();
      return;
    }
    setStatus(null);
    const selections = selectedItems.flatMap(
      ({ component, variant, quantity }) =>
        Array.from({ length: quantity }, () => ({
          componentId: component.id,
          variantId: variant.variantId,
        })),
    );
    const added = await addCombo({
      productId,
      comboRevision: combo.revision,
      selections,
      quantity: 1,
    });
    if (!added) return;
    if (buyNow) router.push("/checkout");
    else {
      setStatus("Combo added to your cart.");
      setCartSheetOpen(true);
    }
  }

  const alreadyInCart = cart.combos.some(
    (line) => line.productId === productId,
  );
  const quantityLimitReached =
    cart.combos
      .filter((line) => line.productId === productId)
      .reduce((quantity, line) => quantity + line.quantity, 0) >=
    MAX_CART_QUANTITY_PER_VARIANT;
  // Incomplete sets keep their buttons enabled so a tap can show the next step.
  const blocked =
    (!complete && !slotMode) ||
    !inStock ||
    quantityLimitReached ||
    isMutating ||
    isLoading;

  return (
    <div className="space-y-4">
      <div aria-live="polite" aria-atomic="true">
        <ProductPrice
          price={{ amountBdt: combo.price.amountBdt }}
          compareAtPrice={displayedCompareAtPrice}
          size="prominent"
        />
      </div>

      {combo.selectionMode === "fixed_combo" && (
        <p className="text-sm text-muted-foreground">
          Choose one size for every item in the set.
        </p>
      )}
      {combo.selectionMode === "mix_colors_one_size" && (
        <p className="text-sm text-muted-foreground">
          Choose one size, then select exactly {combo.itemCount} items from the
          available colors.
        </p>
      )}
      {slotMode && (
        <p className="text-sm text-muted-foreground">
          Choose your size, then a color for each of the {combo.itemCount}{" "}
          items.
        </p>
      )}
      {!inStock && (
        <p className="text-sm text-destructive" role="status">
          This combo is currently out of stock.
        </p>
      )}

      {combo.selectionMode === "fixed_combo" ? (
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium">
            Size for the whole set
          </legend>
          <div className="flex flex-wrap gap-2">
            {sharedSizeOptions.map((size) => {
              const selected = sameOption(sharedSize, size);
              const available = availableSharedSizes.some((option) =>
                sameOption(option, size),
              );
              return (
                <Button
                  key={size}
                  aria-label={`Choose size ${size}`}
                  aria-pressed={selected}
                  disabled={!available && !selected}
                  onClick={() => changeSharedSize(size)}
                  type="button"
                  variant={selected ? "default" : "outline"}
                >
                  {size}
                </Button>
              );
            })}
          </div>
          {sharedSizeOptions.length > availableSharedSizes.length && (
            <FieldDescription>
              Sizes without a complete set in stock cannot be selected.
            </FieldDescription>
          )}
        </fieldset>
      ) : combo.selectionMode === "mix_sizes_and_colors" ? (
        <div className="space-y-4" ref={slotListRef}>
          {!splitSizes && (
            <div className="space-y-2" data-shared-size>
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium" id="combo-shared-size-label">
                  Your size
                </p>
                {sizeGuide && (
                  <a
                    className="text-sm text-primary underline-offset-4 hover:underline"
                    href="#combo-size-guide"
                  >
                    Size chart
                  </a>
                )}
              </div>
              <div aria-labelledby="combo-shared-size-label" role="group">
                <SizeButtons
                  isAvailable={(size) =>
                    slotItems.every(
                      ({ style }) =>
                        style !== undefined &&
                        colorsInSize(style, size).length > 0,
                    )
                  }
                  onSelect={(size) => chooseSlotSize(size)}
                  selected={sharedSlotSize}
                  sizes={sharedSlotSizes}
                />
              </div>
            </div>
          )}
          {slotItems.map(({ slot, style }, slotIndex) => {
            if (!style) return null;
            const headingId = `combo-item-${slotIndex}`;
            const itemNumber = slotIndex + 1;
            // Sold-out colors are hidden; colors missing the chosen size are dimmed.
            const colors = availableColors(style);
            const sizes = orderedSizes(
              style.components.flatMap(({ variants }) =>
                variants.map(({ sizeLabel }) => sizeLabel),
              ),
              sizeOrder,
            );
            const swatches = getColorSwatches(style, colors);
            return (
              <section
                aria-labelledby={headingId}
                className="space-y-3 rounded-lg border border-border p-3"
                data-slot-index={slotIndex}
                key={slotIndex}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs text-muted-foreground" id={headingId}>
                    Item {itemNumber} of {combo.itemCount}
                  </h3>
                  {isSlotReady(slotIndex) && (
                    <span className="text-primary">
                      <Check aria-hidden="true" className="size-4" />
                      <span className="sr-only">Item {itemNumber} ready</span>
                    </span>
                  )}
                </div>
                {!stylesLocked && styles.length > 1 ? (
                  <div data-slot-step="product">
                    <Select
                      items={styles.map(({ key, name }) => ({
                        label: name,
                        value: key,
                      }))}
                      onValueChange={(value) => {
                        if (typeof value === "string")
                          chooseSlotStyle(slotIndex, value);
                      }}
                      value={style.key}
                    >
                      <SelectTrigger
                        aria-label={`Product for item ${itemNumber}`}
                        className="h-auto min-h-10 py-2 text-left font-medium"
                      >
                        <SelectValue className="line-clamp-2 whitespace-normal" />
                      </SelectTrigger>
                      <SelectContent
                        alignItemWithTrigger={false}
                        className="w-[var(--anchor-width)]"
                      >
                        {styles.map((option) => (
                          <SelectItem
                            className="[&>*]:whitespace-normal"
                            disabled={availableColors(option).length === 0}
                            key={option.key}
                            value={option.key}
                          >
                            {option.name}
                            {availableColors(option).length === 0 &&
                              " (Stock out)"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <p className="text-sm font-medium">
                    {style.name}
                    {slot.color && (
                      <span className="font-normal text-muted-foreground">
                        {` · ${slot.color}`}
                      </span>
                    )}
                  </p>
                )}
                <fieldset data-slot-step="color">
                  <legend className="sr-only">
                    Color for item {itemNumber}
                  </legend>
                  <div className="flex flex-wrap gap-2">
                    {colors.map((color, colorIndex) => {
                      const selected = sameOption(slot.color, color);
                      const available =
                        !slot.size ||
                        colorsInSize(style, slot.size).some((option) =>
                          sameOption(option, color),
                        );
                      const swatch = swatches?.[colorIndex];
                      return swatch ? (
                        <button
                          aria-label={color}
                          aria-pressed={selected}
                          className={`flex w-16 flex-col items-center gap-1 rounded-md p-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 ${selected ? "font-medium text-foreground" : "text-muted-foreground"}`}
                          disabled={!available && !selected}
                          key={color}
                          onClick={() => chooseSlotColor(slotIndex, color)}
                          type="button"
                        >
                          <span
                            className={`relative block size-14 overflow-hidden rounded-md border bg-muted/30 ${selected ? "border-primary ring-2 ring-primary" : "border-border"}`}
                          >
                            <Image
                              alt=""
                              className="object-contain"
                              fill
                              sizes="56px"
                              src={swatch.card.src}
                            />
                          </span>
                          <span className="max-w-full truncate">{color}</span>
                        </button>
                      ) : (
                        <Button
                          aria-pressed={selected}
                          className={
                            available || selected
                              ? undefined
                              : "relative border-border/50 text-muted-foreground/50 disabled:opacity-100"
                          }
                          disabled={!available && !selected}
                          key={color}
                          onClick={() => chooseSlotColor(slotIndex, color)}
                          type="button"
                          variant={selected ? "default" : "outline"}
                        >
                          {color}
                          {!available && !selected && <StrikeThrough />}
                        </Button>
                      );
                    })}
                  </div>
                </fieldset>
                {splitSizes && (
                  <fieldset className="space-y-2" data-slot-step="size">
                    <legend className="text-sm font-medium">
                      Size
                      <span className="sr-only"> for item {itemNumber}</span>
                    </legend>
                    <SizeButtons
                      // Any color in this size counts; choosing it moves the
                      // color if needed, so size and color never block each other.
                      isAvailable={(size) =>
                        colorsInSize(style, size).length > 0
                      }
                      onSelect={(size) => chooseSlotSize(size, slotIndex)}
                      selected={slot.size}
                      sizes={sizes}
                    />
                  </fieldset>
                )}
              </section>
            );
          })}
          {slots.length > 1 && (
            <button
              className="text-sm text-primary underline-offset-4 hover:underline"
              onClick={() => {
                if (splitSizes) chooseSlotSize(slots[0]?.size ?? "");
                setSplitSizes(!splitSizes);
              }}
              type="button"
            >
              {splitSizes
                ? "Use one size for all items"
                : "Different size for each item?"}
            </button>
          )}
        </div>
      ) : (
        <>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">
              One size for the whole set
            </legend>
            <div className="flex flex-wrap gap-2">
              {sizeOptions.map((size) => {
                const selected = sameOption(sharedSize, size);
                const count = countAtSize(size);
                const available =
                  availableAtSharedSize(combo, size) >= combo.itemCount;
                return (
                  <Button
                    key={size}
                    aria-label={`Choose size ${size}${count > 0 ? `, ${count} selected` : ""}`}
                    aria-pressed={selected}
                    disabled={!available && !selected}
                    onClick={() => changeSharedSize(size)}
                    type="button"
                    variant={selected ? "default" : "outline"}
                  >
                    {size}
                    {count > 0 ? ` · ${count}` : ""}
                  </Button>
                );
              })}
            </div>
          </fieldset>

          {sharedSize && (
            <p className="text-sm font-medium">
              Choose {combo.itemCount} items in {sharedSize}
              {selectedTotal > 0 ? ` · ${selectedTotal} selected` : ""}
            </p>
          )}
          {sharedSize && (
            <div className="space-y-6">
              {combo.components.map((component) => {
                const options = component.variants
                  .filter((variant) =>
                    sameOption(variant.sizeLabel, sharedSize),
                  )
                  .sort((left, right) =>
                    left.color.localeCompare(right.color, "en", {
                      sensitivity: "base",
                    }),
                  );
                return (
                  <section
                    aria-label={component.productName}
                    className="min-w-0"
                    key={component.id}
                  >
                    <Trace className="gap-3">
                      <TraceLine className="w-full text-foreground">
                        <TraceIcon>
                          <Package />
                        </TraceIcon>
                        <TraceTitle
                          className="font-semibold whitespace-normal"
                          title={component.productName}
                        >
                          {component.productName}
                        </TraceTitle>
                      </TraceLine>
                      <div className="ml-[7px] min-w-0 border-l border-border pl-4 text-foreground">
                        {options.length === 0 ? (
                          <p className="text-sm text-muted-foreground">
                            No options available in {sharedSize}.
                          </p>
                        ) : (
                          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,16rem),1fr))]">
                            {options.map((variant) => {
                              const quantity =
                                quantities[variant.variantId] ?? 0;
                              const canAdd =
                                variant.availableQuantity > quantity &&
                                selectedCount < combo.itemCount;
                              const optionLabel = (
                                <span
                                  className={`relative inline-block max-w-full truncate text-sm font-medium ${variant.availableQuantity === 0 && quantity === 0 ? "text-muted-foreground/50" : ""}`}
                                >
                                  {variant.color}
                                  {variant.availableQuantity === 0 &&
                                    quantity === 0 && (
                                      <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-muted-foreground/40"
                                      />
                                    )}
                                </span>
                              );

                              return quantity === 0 &&
                                variant.availableQuantity > 0 ? (
                                <Button
                                  aria-label={`Add one ${component.productName} ${variant.color} size ${variant.sizeLabel}`}
                                  className="h-auto min-h-10 w-full min-w-0 justify-between gap-3 border px-4 py-3 text-foreground shadow-none"
                                  disabled={!canAdd}
                                  key={variant.variantId}
                                  onClick={() => setVariantQuantity(variant, 1)}
                                  size="sm"
                                  type="button"
                                  variant="outline"
                                >
                                  <span className="min-w-0 flex-1 text-left">
                                    {optionLabel}
                                  </span>
                                  <span className="shrink-0 text-sm font-medium">
                                    Add
                                  </span>
                                </Button>
                              ) : (
                                <article
                                  aria-label={`${component.productName}, ${variant.color}, size ${variant.sizeLabel}${variant.availableQuantity === 0 && quantity === 0 ? ", unavailable" : ""}`}
                                  className={`flex min-w-0 items-center justify-between gap-3 rounded-md border px-4 py-3 ${quantity > 0 ? "border-primary bg-primary/5" : "border-border"}`}
                                  key={variant.variantId}
                                >
                                  <div className="min-w-0 flex-1">
                                    {optionLabel}
                                  </div>
                                  {quantity > 0 ? (
                                    <div className="flex shrink-0 items-center gap-1">
                                      <Button
                                        aria-label={`Remove one ${component.productName} ${variant.color} size ${variant.sizeLabel}`}
                                        onClick={() =>
                                          setVariantQuantity(
                                            variant,
                                            quantity - 1,
                                          )
                                        }
                                        className="size-8 p-0"
                                        size="sm"
                                        type="button"
                                        variant="ghost"
                                      >
                                        −
                                      </Button>
                                      <span
                                        aria-live="polite"
                                        className="min-w-5 text-center text-sm tabular-nums"
                                      >
                                        {quantity}
                                      </span>
                                      <Button
                                        aria-label={`Add one ${component.productName} ${variant.color} size ${variant.sizeLabel}`}
                                        disabled={!canAdd}
                                        onClick={() =>
                                          setVariantQuantity(
                                            variant,
                                            quantity + 1,
                                          )
                                        }
                                        className="size-8 p-0"
                                        size="sm"
                                        type="button"
                                        variant="ghost"
                                      >
                                        +
                                      </Button>
                                    </div>
                                  ) : null}
                                </article>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </Trace>
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {slotSummary && (
        <p aria-live="polite" className="text-sm">
          <span className="font-medium">Your combo:</span> {slotSummary}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Button
          className="w-full"
          disabled={blocked || Boolean(error)}
          onClick={() => void addSelectedCombo()}
          size="lg"
          type="button"
          variant="outline"
        >
          <ShoppingCart aria-hidden="true" />
          {quantityLimitReached
            ? "Limit reached"
            : alreadyInCart
              ? "Add another combo"
              : "Add to cart"}
        </Button>
        <Button
          className="w-full"
          disabled={blocked || Boolean(error)}
          onClick={() => void addSelectedCombo(true)}
          size="lg"
          type="button"
        >
          <ArrowRight aria-hidden="true" /> Buy now
        </Button>
      </div>
      {!complete && (
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {combo.selectionMode === "fixed_combo"
            ? "Choose an available shared size to continue."
            : slotMode
              ? nextStepHint
              : `Choose exactly ${combo.itemCount} available items to continue.`}
        </p>
      )}
      {status && (
        <p className="text-sm" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {!isReady && isLoading && !error && (
        <p
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <Spinner aria-hidden="true" />
          {isLoading ? "Loading your cart…" : "Preparing your cart…"}
        </p>
      )}
      {!isReady && error && (
        <Button
          className="w-full"
          disabled={isLoading}
          onClick={() => void refresh()}
          type="button"
          variant="outline"
        >
          {isLoading ? "Loading your cart…" : "Retry cart load"}
        </Button>
      )}
      {sizeGuide && (
        <div
          className="scroll-mt-24 border-t border-border pt-5"
          id="combo-size-guide"
        >
          <SizeGuideTable sizeGuide={sizeGuide} />
        </div>
      )}
      <div
        aria-label="Quick combo purchase"
        className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-border bg-card px-5 py-3 shadow-lg sm:hidden"
        role="group"
      >
        <div className="min-w-0">
          <ProductPrice
            price={{ amountBdt: combo.price.amountBdt }}
            compareAtPrice={displayedCompareAtPrice}
            size="prominent"
          />
          {slotMode && nextStepHint && (
            <p className="truncate text-xs text-muted-foreground">
              {nextStepHint}
            </p>
          )}
        </div>
        <Button
          className="w-auto shrink-0"
          disabled={blocked || Boolean(error)}
          onClick={() => void addSelectedCombo(true)}
          size="lg"
          type="button"
        >
          <ArrowRight aria-hidden="true" /> Buy now
        </Button>
      </div>
    </div>
  );
}

/**
 * Starts each item on a different style (one of each, wrapping when the set
 * has more items than styles) with its first in-stock color preselected.
 */
function createInitialSlots(
  combo: CatalogCombo,
  initialSize: string | undefined,
): ComboSlot[] {
  if (combo.selectionMode !== "mix_sizes_and_colors") return [];
  const styles = getComboStyles(combo);
  const inStock = styles.filter((style) => availableColors(style).length > 0);
  const choices =
    styles.length === combo.itemCount || inStock.length === 0
      ? styles
      : inStock;
  return Array.from({ length: combo.itemCount }, (_, index) => {
    const style = choices[index % choices.length]!;
    const color = availableColors(style)[0] ?? "";
    return {
      styleKey: style.key,
      color,
      size: nextSlotSize(style, color, initialSize ?? ""),
    };
  });
}

function getComboStyles(combo: CatalogCombo): ComboStyle[] {
  const styles: ComboStyle[] = [];
  for (const component of combo.components) {
    const name = getStyleName(component);
    const key = normalizeOption(name);
    const style = styles.find((candidate) => candidate.key === key);
    if (style) style.components.push(component);
    else styles.push({ key, name, components: [component] });
  }
  return styles;
}

/** "Full-Zip Jacket - Black" becomes "Full-Zip Jacket" for a Black-only product. */
function getStyleName(component: ComboComponent) {
  const name = component.productName.trim();
  const colors = uniqueOptions(component.variants.map(({ color }) => color));
  if (colors.length !== 1) return name;
  const color = colors[0]!.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const style = name
    .replace(
      new RegExp(`\\s*(?:[-–—|/:,]\\s*${color}|\\(\\s*${color}\\s*\\))$`, "i"),
      "",
    )
    .trim();
  return style || name;
}

/** Keeps the current size when the new color has it, like a normal product page. */
function nextSlotSize(style: ComboStyle, color: string, currentSize: string) {
  const sizes = style.components.flatMap((component) =>
    component.variants
      .filter(
        (variant) =>
          sameOption(variant.color, color) && variant.availableQuantity > 0,
      )
      .map(({ sizeLabel }) => sizeLabel),
  );
  return (
    findOption(sizes, currentSize) ?? (sizes.length === 1 ? sizes[0]! : "")
  );
}

function getSlotStep({
  slot,
  style,
}: {
  slot: ComboSlot;
  style: ComboStyle | undefined;
}): "product" | "color" | "size" {
  if (!style || availableColors(style).length === 0) return "product";
  return slot.size ? "color" : "size";
}

/** In-stock colors of a style that come in the given size. */
function colorsInSize(style: ComboStyle, size: string) {
  return availableColors(style).filter((color) =>
    style.components.some(({ variants }) =>
      variants.some(
        (variant) =>
          sameOption(variant.color, color) &&
          sameOption(variant.sizeLabel, size) &&
          variant.availableQuantity > 0,
      ),
    ),
  );
}

/**
 * Photo swatches for a style's colors, or null when the colors don't each have
 * their own photo (then plain color names are clearer).
 */
function getColorSwatches(style: ComboStyle, colors: string[]) {
  const swatches = colors.map((color) => {
    const component = style.components.find(({ variants }) =>
      variants.some((variant) => sameOption(variant.color, color)),
    );
    return component ? getComponentThumbnail(component, color) : undefined;
  });
  const sources = new Set(swatches.map((swatch) => swatch?.card.src));
  return swatches.every(Boolean) && sources.size === colors.length
    ? (swatches as CatalogComboThumbnail[])
    : null;
}

function SizeButtons({
  sizes,
  selected,
  isAvailable,
  onSelect,
}: {
  sizes: string[];
  selected: string;
  isAvailable: (size: string) => boolean;
  onSelect: (size: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {sizes.map((size) => {
        const pressed = sameOption(selected, size);
        const available = isAvailable(size);
        return (
          <Button
            aria-pressed={pressed}
            className={
              available || pressed
                ? undefined
                : "relative border-border/50 text-muted-foreground/50 disabled:opacity-100"
            }
            disabled={!available && !pressed}
            key={size}
            onClick={() => onSelect(size)}
            type="button"
            variant={pressed ? "default" : "outline"}
          >
            {size}
            {!available && !pressed && <StrikeThrough />}
          </Button>
        );
      })}
    </div>
  );
}

function styleColors(style: ComboStyle) {
  return uniqueOptions(
    style.components.flatMap(({ variants }) =>
      variants.map(({ color }) => color),
    ),
  ).sort((left, right) =>
    left.localeCompare(right, "en", { sensitivity: "base" }),
  );
}

function availableColors(style: ComboStyle) {
  return styleColors(style).filter((color) =>
    style.components.some(({ variants }) =>
      variants.some(
        (variant) =>
          sameOption(variant.color, color) && variant.availableQuantity > 0,
      ),
    ),
  );
}

/** Finds the source product and variant behind a style, color, and size. */
function findStyleVariant(style: ComboStyle, color: string, size: string) {
  if (!color || !size) return undefined;
  const matches = style.components.flatMap((component) =>
    component.variants
      .filter(
        (variant) =>
          sameOption(variant.color, color) &&
          sameOption(variant.sizeLabel, size),
      )
      .map((variant) => ({ component, variant })),
  );
  return (
    matches.find(({ variant }) => variant.availableQuantity > 0) ?? matches[0]
  );
}

function findOption(options: string[], value: string) {
  return value
    ? options.find((option) => sameOption(option, value))
    : undefined;
}

function StrikeThrough() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-muted-foreground/40"
    />
  );
}

function availableAtSharedSize(combo: CatalogCombo, size: string) {
  return combo.components.reduce(
    (total, component) =>
      total +
      component.variants.reduce(
        (subtotal, variant) =>
          subtotal +
          (sameOption(variant.sizeLabel, size) ? variant.availableQuantity : 0),
        0,
      ),
    0,
  );
}

function getComponentThumbnail(
  component: CatalogCombo["components"][number],
  color: string,
) {
  return (
    component.thumbnails?.find(
      (thumbnail) =>
        thumbnail.color !== null && sameOption(thumbnail.color, color),
    ) ??
    component.thumbnails?.find(
      ({ color: thumbnailColor }) => thumbnailColor === null,
    )
  );
}

function hasAvailableFixedSize(combo: CatalogCombo, size: string) {
  const demandByVariant = new Map<
    string,
    { demand: number; availableQuantity: number }
  >();
  for (const component of combo.components) {
    const variant = component.variants.find(
      (candidate) =>
        sameOption(candidate.sizeLabel, size) &&
        sameOption(candidate.color, component.fixedColor ?? ""),
    );
    if (!variant) return false;
    const current = demandByVariant.get(variant.variantId);
    demandByVariant.set(variant.variantId, {
      demand: (current?.demand ?? 0) + 1,
      availableQuantity: variant.availableQuantity,
    });
  }
  return [...demandByVariant.values()].every(
    ({ demand, availableQuantity }) => demand <= availableQuantity,
  );
}

function getFixedComboSizes(combo: CatalogCombo, sizeOrder: string[]) {
  let shared: string[] | null = null;
  for (const component of combo.components) {
    const sizes = uniqueOptions(
      component.variants
        .filter((variant) =>
          sameOption(variant.color, component.fixedColor ?? ""),
        )
        .map(({ sizeLabel }) => sizeLabel),
    );
    shared =
      shared === null
        ? sizes
        : shared.filter((size) =>
            sizes.some((option) => sameOption(option, size)),
          );
  }
  return orderedSizes(shared ?? [], sizeOrder);
}

/** Used when the combo has no size guide to order its sizes. */
const STANDARD_APPAREL_SIZES = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "3XL",
  "4XL",
  "5XL",
];

function orderedSizes(values: string[], sizeOrder: string[]) {
  const options = uniqueOptions(values);
  const order = new Map(
    (sizeOrder.length > 0 ? sizeOrder : STANDARD_APPAREL_SIZES).map(
      (label, index) => [normalizeOption(label), index],
    ),
  );
  return options.sort((left, right) => {
    const leftOrder = order.get(normalizeOption(left));
    const rightOrder = order.get(normalizeOption(right));
    if (leftOrder !== undefined && rightOrder !== undefined) {
      return leftOrder - rightOrder;
    }
    if (leftOrder !== undefined) return -1;
    if (rightOrder !== undefined) return 1;
    return left.localeCompare(right, "en", { numeric: true });
  });
}

function uniqueOptions(values: string[]) {
  return values.filter(
    (value, index) =>
      values.findIndex((candidate) => sameOption(candidate, value)) === index,
  );
}

function sameOption(left: string, right: string) {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

function normalizeOption(value: string) {
  return value.trim().toLocaleLowerCase("en-US");
}
