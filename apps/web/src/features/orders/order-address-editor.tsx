"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import type { OrderManagementDetail } from "@aaraj/contracts";
import { Button } from "@/components/ui/button";
import { formatBdtPrice } from "@/lib/currency";
import {
  OrderAddressFields,
  orderAddressDraftSchema,
  toCheckoutAddressInput,
  toOrderAddressDraft,
  useBangladeshGeography,
} from "./order-address-fields";
import { fetchOrderDeliveryFee, updateOrderAddress } from "./orders-client";

export function OrderAddressEditor({
  onClose,
  onUpdated,
  order,
}: {
  onClose: () => void;
  onUpdated: (order: OrderManagementDetail) => void;
  order: OrderManagementDetail;
}) {
  const { geography, geographyError } = useBangladeshGeography();
  const [draft, setDraft] = useState(() => toOrderAddressDraft(order.address));
  const [fee, setFee] = useState<{ area: string; amountBdt: number } | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = orderAddressDraftSchema.safeParse(draft);
  const area = `${draft.districtId}:${draft.upazilaId}`;
  const savedArea = `${order.address.districtId}:${order.address.upazilaId ?? ""}`;
  const deliveryAmountBdt =
    area === savedArea
      ? order.delivery.grossAmountBdt
      : fee?.area === area
        ? fee.amountBdt
        : null;
  const { divisionId, districtId, upazilaId } = draft;

  useEffect(() => {
    if (!geography || !districtId || area === savedArea) return;
    const controller = new AbortController();
    void fetchOrderDeliveryFee(
      order.id,
      {
        geographyVersion: geography.datasetVersion,
        divisionId,
        districtId,
        ...(upazilaId ? { upazilaId } : {}),
      },
      controller.signal,
    )
      .then((result) => setFee({ area, amountBdt: result.deliveryAmountBdt }))
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "The delivery charge could not be loaded.",
        );
      });
    return () => controller.abort();
  }, [area, districtId, divisionId, geography, order.id, savedArea, upazilaId]);

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!geography || !parsed.success || deliveryAmountBdt === null || pending)
      return;
    setPending(true);
    setError(null);
    try {
      onUpdated(
        await updateOrderAddress(order.id, {
          address: {
            ...toCheckoutAddressInput(parsed.data, geography),
            ...(order.address.postalCode
              ? { postalCode: order.address.postalCode }
              : {}),
            ...(order.address.instructions
              ? { instructions: order.address.instructions }
              : {}),
          },
          expectedDeliveryAmountBdt: deliveryAmountBdt,
          expectedUpdatedAt: order.updatedAt,
        }),
      );
      onClose();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The address could not be saved.",
      );
      setPending(false);
    }
  }

  return (
    <form
      aria-label="Edit customer and address"
      className="grid gap-4"
      onSubmit={(event) => void save(event)}
    >
      <OrderAddressFields
        geography={geography}
        geographyError={geographyError}
        onChange={(changes) => {
          setDraft((current) => ({ ...current, ...changes }));
          setError(null);
        }}
        value={draft}
      />
      <dl className="grid gap-2 border-t border-border pt-3 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Delivery</dt>
          <dd className="tabular-nums">
            {deliveryAmountBdt === null ? (
              "—"
            ) : (
              <>
                {deliveryAmountBdt !== order.delivery.grossAmountBdt && (
                  <del className="mr-2 text-muted-foreground">
                    {formatBdtPrice({
                      amountBdt: order.delivery.grossAmountBdt,
                    })}
                  </del>
                )}
                {formatBdtPrice({ amountBdt: deliveryAmountBdt })}
              </>
            )}
          </dd>
        </div>
        <div className="flex justify-between gap-3 font-semibold">
          <dt>COD due</dt>
          <dd className="tabular-nums">
            {deliveryAmountBdt === null
              ? "—"
              : formatBdtPrice({
                  amountBdt: Math.max(
                    0,
                    order.merchandiseGrossBdt +
                      deliveryAmountBdt -
                      order.manualDiscountBdt -
                      order.advancePaidBdt,
                  ),
                })}
          </dd>
        </div>
      </dl>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          disabled={pending}
          onClick={onClose}
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button
          disabled={
            pending ||
            !geography ||
            !parsed.success ||
            deliveryAmountBdt === null
          }
          type="submit"
        >
          {pending ? "Saving…" : "Save address"}
        </Button>
      </div>
    </form>
  );
}
