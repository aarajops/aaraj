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
import { AspectRatio } from "@/components/ui/aspect-ratio";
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

/** One item of a "mix sizes and colors" set: a product, color, and size. */
type ComboSlot = { componentId: string; color: string; size: string };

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
  const slotItems = slotMode
    ? slots.map((slot) => {
        const component = combo.components.find(
          ({ id }) => id === slot.componentId,
        );
        return {
          slot,
          component,
          variant: component
            ? findVariant(component, slot.color, slot.size)
            : undefined,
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
        ? `Choose another product for item ${firstIncompleteSlot + 1}.`
        : `Choose a ${nextSlotStep} for item ${firstIncompleteSlot + 1}.`;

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

  function chooseSlotProduct(slotIndex: number, componentId: string) {
    const component = combo.components.find(({ id }) => id === componentId);
    if (!component) return;
    setSlots((current) =>
      current.map((slot, index) => {
        if (index !== slotIndex) return slot;
        const color =
          findOption(availableColors(component), slot.color) ??
          availableColors(component)[0] ??
          "";
        return {
          componentId,
          color,
          size: nextSlotSize(component, color, slot.size),
        };
      }),
    );
  }

  function chooseSlotColor(slotIndex: number, color: string) {
    setSlots((current) =>
      current.map((slot, index) => {
        if (index !== slotIndex) return slot;
        const component = combo.components.find(
          ({ id }) => id === slot.componentId,
        );
        if (!component) return slot;
        return {
          ...slot,
          color,
          size: nextSlotSize(component, color, slot.size),
        };
      }),
    );
  }

  function chooseSlotSize(slotIndex: number, size: string) {
    setSlots((current) =>
      current.map((slot, index) =>
        index === slotIndex ? { ...slot, size } : slot,
      ),
    );
  }

  /** Brings the first unfinished item into view and focuses its next step. */
  function showNextSlotStep() {
    if (firstIncompleteSlot === -1 || nextSlotStep === null) return;
    const card = slotListRef.current?.querySelector<HTMLElement>(
      `[data-slot-index="${firstIncompleteSlot}"]`,
    );
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    card
      ?.querySelector<HTMLButtonElement>(
        `[data-slot-step="${nextSlotStep}"] button:not(:disabled)`,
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
          Choose a color and size for each of the {combo.itemCount} items.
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
        <div className="space-y-3" ref={slotListRef}>
          {slotItems.map(({ slot, component }, slotIndex) => {
            if (!component) return null;
            const headingId = `combo-item-${slotIndex}`;
            const itemNumber = slotIndex + 1;
            const colors = componentColors(component);
            const sizes = orderedSizes(
              component.variants
                .filter((variant) => sameOption(variant.color, slot.color))
                .map(({ sizeLabel }) => sizeLabel),
              sizeOrder,
            );
            const ready = isSlotReady(slotIndex);
            return (
              <section
                aria-labelledby={headingId}
                className="space-y-3 rounded-lg border border-border p-3"
                data-slot-index={slotIndex}
                key={slotIndex}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium" id={headingId}>
                    Item {itemNumber}{" "}
                    <span className="font-normal text-muted-foreground">
                      of {combo.itemCount}
                    </span>
                  </h3>
                  {ready && (
                    <span className="flex items-center gap-1 text-xs text-primary">
                      <Check aria-hidden="true" className="size-4" />
                      <span className="sr-only">Item {itemNumber} ready</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <ComboComponentThumbnail
                    thumbnail={getComponentThumbnail(component, slot.color)}
                  />
                  {combo.components.length > 1 ? (
                    <div className="min-w-0 flex-1" data-slot-step="product">
                      <Select
                        items={combo.components.map(({ id, productName }) => ({
                          label: productName,
                          value: id,
                        }))}
                        onValueChange={(value) => {
                          if (typeof value === "string")
                            chooseSlotProduct(slotIndex, value);
                        }}
                        value={component.id}
                      >
                        <SelectTrigger
                          aria-label={`Product for item ${itemNumber}`}
                          className="h-auto min-h-10 py-2 text-left font-medium"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {combo.components.map((option) => (
                            <SelectItem
                              disabled={availableColors(option).length === 0}
                              key={option.id}
                              value={option.id}
                            >
                              {option.productName}
                              {availableColors(option).length === 0 &&
                                " (Stock out)"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : (
                    <p className="min-w-0 flex-1 text-sm font-medium">
                      {component.productName}
                    </p>
                  )}
                </div>
                {colors.length === 1 ? (
                  <p className="text-sm">
                    <span className="font-medium">Color:</span> {colors[0]}
                  </p>
                ) : (
                  <fieldset className="space-y-2" data-slot-step="color">
                    <legend className="text-sm font-medium">
                      Color
                      <span className="sr-only"> for item {itemNumber}</span>
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {colors.map((color) => {
                        const selected = sameOption(slot.color, color);
                        const available = availableColors(component).some(
                          (option) => sameOption(option, color),
                        );
                        return (
                          <Button
                            aria-pressed={selected}
                            className={
                              available
                                ? undefined
                                : "relative border-border/50 text-muted-foreground/50 disabled:opacity-100"
                            }
                            disabled={!available}
                            key={color}
                            onClick={() => chooseSlotColor(slotIndex, color)}
                            type="button"
                            variant={selected ? "default" : "outline"}
                          >
                            {color}
                            {!available && <StrikeThrough />}
                          </Button>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
                {sizes.length > 0 && (
                  <fieldset className="space-y-2" data-slot-step="size">
                    <legend className="text-sm font-medium">
                      Size
                      <span className="sr-only"> for item {itemNumber}</span>
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {sizes.map((size) => {
                        const selected = sameOption(slot.size, size);
                        const variant = findVariant(
                          component,
                          slot.color,
                          size,
                        );
                        const available = Boolean(
                          variant &&
                          variant.availableQuantity >
                            demandFromOtherSlots(variant.variantId, slotIndex),
                        );
                        return (
                          <Button
                            aria-pressed={selected}
                            className={
                              available || selected
                                ? undefined
                                : "relative border-border/50 text-muted-foreground/50 disabled:opacity-100"
                            }
                            disabled={!available && !selected}
                            key={size}
                            onClick={() => chooseSlotSize(slotIndex, size)}
                            type="button"
                            variant={selected ? "default" : "outline"}
                          >
                            {size}
                            {!available && !selected && <StrikeThrough />}
                          </Button>
                        );
                      })}
                    </div>
                  </fieldset>
                )}
              </section>
            );
          })}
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
        <div className="border-t border-border pt-5">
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
 * Starts each item on a different product (one of each, wrapping when the set
 * has more items than products) with its first in-stock color preselected.
 */
function createInitialSlots(
  combo: CatalogCombo,
  initialSize: string | undefined,
): ComboSlot[] {
  if (combo.selectionMode !== "mix_sizes_and_colors") return [];
  const inStock = combo.components.filter(
    (component) => availableColors(component).length > 0,
  );
  const choices = inStock.length > 0 ? inStock : combo.components;
  return Array.from({ length: combo.itemCount }, (_, index) => {
    const component = choices[index % choices.length]!;
    const color = availableColors(component)[0] ?? "";
    return {
      componentId: component.id,
      color,
      size: nextSlotSize(component, color, initialSize ?? ""),
    };
  });
}

/** Keeps the current size when the new color has it, like a normal product page. */
function nextSlotSize(
  component: ComboComponent,
  color: string,
  currentSize: string,
) {
  const sizes = component.variants
    .filter(
      (variant) =>
        sameOption(variant.color, color) && variant.availableQuantity > 0,
    )
    .map(({ sizeLabel }) => sizeLabel);
  return (
    findOption(sizes, currentSize) ?? (sizes.length === 1 ? sizes[0]! : "")
  );
}

function getSlotStep({
  slot,
  component,
}: {
  slot: ComboSlot;
  component: ComboComponent | undefined;
}): "product" | "color" | "size" {
  if (!component || availableColors(component).length === 0) return "product";
  return slot.color ? "size" : "color";
}

function componentColors(component: ComboComponent) {
  return uniqueOptions(component.variants.map(({ color }) => color)).sort(
    (left, right) => left.localeCompare(right, "en", { sensitivity: "base" }),
  );
}

function availableColors(component: ComboComponent) {
  return componentColors(component).filter((color) =>
    component.variants.some(
      (variant) =>
        sameOption(variant.color, color) && variant.availableQuantity > 0,
    ),
  );
}

function findVariant(component: ComboComponent, color: string, size: string) {
  if (!color || !size) return undefined;
  return component.variants.find(
    (variant) =>
      sameOption(variant.color, color) && sameOption(variant.sizeLabel, size),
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

function ComboComponentThumbnail({
  thumbnail,
}: {
  thumbnail: CatalogComboThumbnail | undefined;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  return (
    <AspectRatio
      className="w-16 shrink-0 overflow-hidden rounded-md border border-border bg-muted/30 sm:w-18"
      ratio="square"
    >
      {thumbnail && thumbnail.card.src !== failedSrc ? (
        <Image
          alt=""
          className="object-contain"
          fill
          loading="lazy"
          onError={() => setFailedSrc(thumbnail.card.src)}
          sizes="(min-width: 640px) 72px, 64px"
          src={thumbnail.card.src}
        />
      ) : (
        <div className="flex h-full items-center justify-center text-muted-foreground">
          <Package aria-hidden="true" className="size-5" />
        </div>
      )}
    </AspectRatio>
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
