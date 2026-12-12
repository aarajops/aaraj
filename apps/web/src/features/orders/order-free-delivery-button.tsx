"use client";

import { useState } from "react";
import type { OrderManagementDetail } from "@aaraj/contracts";
import { Button } from "@/components/ui/button";
import { formatBdtPrice } from "@/lib/currency";
import { updateOrderFreeDelivery } from "./orders-client";

export function OrderFreeDeliveryButton({
  disabled = false,
  onUpdated,
  order,
}: {
  disabled?: boolean;
  onUpdated: (order: OrderManagementDetail) => void;
  order: OrderManagementDetail;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isFree = order.delivery.grossAmountBdt === 0;

  if (!order.canEditAddress) return null;

  async function toggle() {
    setPending(true);
    setError(null);
    try {
      onUpdated(
        await updateOrderFreeDelivery(order.id, {
          freeDelivery: !isFree,
          expectedUpdatedAt: order.updatedAt,
        }),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The delivery charge could not be changed.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button
        disabled={disabled || pending}
        onClick={() => void toggle()}
        size="sm"
        type="button"
        variant="outline"
      >
        {isFree
          ? `Charge ${formatBdtPrice({ amountBdt: order.delivery.waivedAmountBdt ?? 0 })} delivery`
          : "Free delivery"}
      </Button>
      {error && (
        <p className="w-full text-right text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
