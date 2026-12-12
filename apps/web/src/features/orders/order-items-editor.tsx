"use client";

import { useState } from "react";
import {
  MAX_CART_LINES,
  MAX_CART_QUANTITY_PER_VARIANT,
} from "@aaraj/contracts";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBdtPrice } from "@/lib/currency";
import {
  isOrderCombo,
  OrderItemPicker,
  type OrderComboItem,
  type OrderItem,
  type OrderVariantItem,
} from "./order-item-picker";

export type OrderItems = {
  lines: OrderVariantItem[];
  combos: OrderComboItem[];
};

export function OrderItemsEditor({
  heldQuantities,
  items,
  onChange,
  onEditingChange,
}: {
  heldQuantities?: Record<string, number>;
  items: OrderItems;
  onChange: (items: OrderItems) => void;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [editing, setEditingItem] = useState<OrderItem | null>(null);

  function setEditing(item: OrderItem | null) {
    setEditingItem(item);
    onEditingChange?.(item !== null);
  }

  function submit(item: OrderItem) {
    onChange(replaceOrderItem(items, editing, item));
    setEditing(null);
  }

  function remove(item: OrderItem) {
    onChange(replaceOrderItem(items, item, null));
    if (editing && itemKey(editing) === itemKey(item)) setEditing(null);
  }

  const orderItems: OrderItem[] = [...items.lines, ...items.combos];

  return (
    <>
      <OrderItemPicker
        editing={editing}
        heldQuantities={heldQuantities}
        key={editing ? itemKey(editing) : "add"}
        lineLimitReached={orderItems.length >= MAX_CART_LINES}
        onCancelEdit={() => setEditing(null)}
        onSubmit={submit}
        variantQuantities={Object.fromEntries(
          items.lines.map(({ variantId, quantity }) => [variantId, quantity]),
        )}
      />
      {orderItems.length > 0 && (
        <ul className="divide-y rounded-lg border border-border">
          {orderItems.map((item) => {
            const name = isOrderCombo(item)
              ? `${item.productName} combo`
              : `${item.productName} ${item.color} ${item.sizeLabel}`;
            return (
              <li
                className="flex items-center justify-between gap-3 p-3"
                key={itemKey(item)}
              >
                <div className="min-w-0 text-sm">
                  <p className="font-medium">{item.productName}</p>
                  <p className="text-muted-foreground">
                    {isOrderCombo(item)
                      ? `Combo · Qty ${item.quantity}`
                      : `${item.color} · ${item.sizeLabel} · Qty ${item.quantity}`}
                  </p>
                  {isOrderCombo(item) && (
                    <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                      {item.itemLabels.map((label, index) => (
                        <li key={index}>{label}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm font-medium">
                    {formatBdtPrice({
                      amountBdt: item.unitPriceBdt * item.quantity,
                    })}
                  </span>
                  <Button
                    aria-label={`Edit ${name}`}
                    onClick={() => setEditing(item)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Edit
                  </Button>
                  <Button
                    aria-label={`Remove ${name}`}
                    onClick={() => remove(item)}
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function itemKey(item: OrderItem): string {
  return isOrderCombo(item) ? item.lineId : item.variantId;
}

function replaceOrderItem(
  items: OrderItems,
  previous: OrderItem | null,
  next: OrderItem | null,
): OrderItems {
  const lines = [...items.lines];
  const combos = [...items.combos];
  const lineIndex =
    previous && !isOrderCombo(previous)
      ? lines.findIndex(({ variantId }) => variantId === previous.variantId)
      : -1;
  const comboIndex =
    previous && isOrderCombo(previous)
      ? combos.findIndex(({ lineId }) => lineId === previous.lineId)
      : -1;
  if (lineIndex >= 0) lines.splice(lineIndex, 1);
  if (comboIndex >= 0) combos.splice(comboIndex, 1);
  if (!next) return { lines, combos };

  if (isOrderCombo(next)) {
    combos.splice(comboIndex >= 0 ? comboIndex : combos.length, 0, next);
    return { lines, combos };
  }
  const existingIndex = lines.findIndex(
    ({ variantId }) => variantId === next.variantId,
  );
  const existing = lines[existingIndex];
  if (existing) {
    lines[existingIndex] = {
      ...existing,
      quantity: Math.min(
        MAX_CART_QUANTITY_PER_VARIANT,
        existing.quantity + next.quantity,
      ),
    };
  } else {
    lines.splice(lineIndex >= 0 ? lineIndex : lines.length, 0, next);
  }
  return { lines, combos };
}
