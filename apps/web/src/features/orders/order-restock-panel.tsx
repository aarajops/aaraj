"use client";

import { useState } from "react";
import type { OrderManagementDetail } from "@aaraj/contracts";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { restockOrderItems } from "./orders-client";
import { formatItemStyle } from "./orders-format";

export function OrderRestockPanel({
  onUpdated,
  order,
}: {
  onUpdated: (order: OrderManagementDetail) => void;
  order: OrderManagementDetail;
}) {
  const [quantities, setQuantities] = useState<Record<string, number> | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (order.restockableItems.length === 0 && order.restockedQuantity === 0) {
    return null;
  }

  const items = Object.entries(quantities ?? {})
    .filter(([, quantity]) => quantity > 0)
    .map(([variantId, quantity]) => ({ variantId, quantity }));
  const restockTotal = items.reduce((total, item) => total + item.quantity, 0);

  async function save() {
    if (items.length === 0 || pending) return;
    setPending(true);
    setError(null);
    try {
      onUpdated(
        await restockOrderItems(order.id, {
          items,
          expectedRestockedQuantity: order.restockedQuantity,
        }),
      );
      setQuantities(null);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The stock could not be updated.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="order-restock-heading" className="grid gap-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold" id="order-restock-heading">
            Returned items
          </h3>
          {order.restockedQuantity > 0 && (
            <p className="text-sm text-muted-foreground">
              {order.restockedQuantity} put back in stock
            </p>
          )}
        </div>
        {quantities === null && order.restockableItems.length > 0 && (
          <Button
            onClick={() => {
              setError(null);
              setQuantities(
                Object.fromEntries(
                  order.restockableItems.map((item) => [
                    item.variantId,
                    item.returnedQuantity,
                  ]),
                ),
              );
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Put back in stock
          </Button>
        )}
      </div>
      {quantities !== null && (
        <div className="grid gap-3 rounded-lg border border-border p-3">
          <ul className="grid gap-3 text-sm">
            {order.restockableItems.map((item) => {
              const name = formatItemStyle(
                item.productName,
                item.color,
                item.sizeLabel,
              );
              const quantity = quantities[item.variantId] ?? 0;
              const setQuantity = (next: number) =>
                setQuantities({ ...quantities, [item.variantId]: next });
              return (
                <li
                  className="flex items-center justify-between gap-3"
                  key={item.variantId}
                >
                  <span className="min-w-0">{name}</span>
                  <span className="flex shrink-0 items-center gap-2 tabular-nums">
                    <Button
                      aria-label={`Fewer ${name}`}
                      disabled={pending || quantity === 0}
                      onClick={() => setQuantity(quantity - 1)}
                      size="icon-sm"
                      type="button"
                      variant="outline"
                    >
                      <Minus aria-hidden="true" />
                    </Button>
                    <span className="min-w-10 text-center">
                      {quantity} / {item.quantity}
                    </span>
                    <Button
                      aria-label={`More ${name}`}
                      disabled={pending || quantity >= item.quantity}
                      onClick={() => setQuantity(quantity + 1)}
                      size="icon-sm"
                      type="button"
                      variant="outline"
                    >
                      <Plus aria-hidden="true" />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-end gap-2">
            <Button
              disabled={pending}
              onClick={() => setQuantities(null)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={pending || restockTotal === 0}
              onClick={() => void save()}
              type="button"
            >
              {pending ? "Saving…" : `Add ${restockTotal} to stock`}
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
