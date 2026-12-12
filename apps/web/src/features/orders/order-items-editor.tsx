"use client";

import { useState } from "react";
import { MAX_CART_LINES } from "@aaraj/contracts";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  isOrderCombo,
  OrderItemCard,
  type OrderItemDraft,
  type OrderItems,
  type OrderVariantItem,
} from "./order-item-card";
import { OrderProductSearch, type ProductChoice } from "./order-product-search";

const noItems: OrderItems = { lines: [], combos: [] };

export function OrderItemsEditor({
  heldQuantities = {},
  initialItems = noItems,
  onChange,
}: {
  heldQuantities?: Record<string, number>;
  initialItems?: OrderItems;
  onChange: (items: OrderItems, complete: boolean) => void;
}) {
  const [drafts, setDrafts] = useState<OrderItemDraft[]>(() => [
    ...initialItems.lines.map((value) => ({
      key: value.variantId,
      productId: value.productId,
      productName: value.productName,
      value,
    })),
    ...initialItems.combos.map((value) => ({
      key: value.lineId,
      productId: value.productId,
      productName: value.productName,
      value,
    })),
  ]);
  const [adding, setAdding] = useState(false);

  function update(next: OrderItemDraft[]) {
    setDrafts(next);
    const values = next.flatMap(({ value }) => (value ? [value] : []));
    onChange(
      {
        lines: values.filter(
          (value): value is OrderVariantItem => !isOrderCombo(value),
        ),
        combos: values.filter(isOrderCombo),
      },
      values.length === next.length,
    );
  }

  function replace(key: string, changes: Partial<OrderItemDraft>) {
    update(
      drafts.map((draft) =>
        draft.key === key ? { ...draft, ...changes } : draft,
      ),
    );
  }

  function add(product: ProductChoice) {
    setAdding(false);
    update([
      ...drafts,
      {
        key: window.crypto.randomUUID(),
        productId: product.id,
        productName: product.name,
        value: null,
      },
    ]);
  }

  return (
    <div className="grid min-w-0 gap-3">
      {drafts.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {drafts.map((draft) => (
            <OrderItemCard
              draft={draft}
              heldQuantities={heldQuantities}
              initialItems={initialItems}
              key={`${draft.key}:${draft.productId}`}
              onChange={(value) => replace(draft.key, { value })}
              onChangeProduct={(product, preferred) =>
                replace(draft.key, {
                  preferred,
                  productId: product.id,
                  productName: product.name,
                  value: null,
                })
              }
              onRemove={() =>
                update(drafts.filter(({ key }) => key !== draft.key))
              }
              usedVariantIds={drafts.flatMap(({ key, value }) =>
                key !== draft.key && value && !isOrderCombo(value)
                  ? [value.variantId]
                  : [],
              )}
            />
          ))}
        </ul>
      )}
      {adding || drafts.length === 0 ? (
        <OrderProductSearch
          autoFocus={adding}
          label="Add an item"
          onCancel={adding ? () => setAdding(false) : undefined}
          onChoose={add}
        />
      ) : (
        <Button
          className="justify-self-start"
          disabled={drafts.length >= MAX_CART_LINES}
          onClick={() => setAdding(true)}
          size="sm"
          type="button"
          variant="outline"
        >
          <Plus aria-hidden="true" />
          Add item
        </Button>
      )}
    </div>
  );
}
