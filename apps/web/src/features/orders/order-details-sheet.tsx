"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import Link from "next/link";
import { FileText, Pencil } from "lucide-react";
import type {
  OrderManagementDetail,
  OrderStatusUpdateInput,
} from "@aaraj/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { formatBdtPrice } from "@/lib/currency";
import { formatDateTime } from "@/lib/date-time";
import { cn } from "cn";
import { OrderAddressEditor } from "./order-address-editor";
import { CustomerHistoryNote } from "./customer-history-note";
import { OrderFreeDeliveryButton } from "./order-free-delivery-button";
import { OrderPaymentsPanel } from "./order-payments-panel";
import type { OrderItems } from "./order-item-card";
import { OrderItemsEditor } from "./order-items-editor";
import { OrderRestockPanel } from "./order-restock-panel";
import { OrderStatusMenu } from "./order-status-menu";
import {
  fetchManagedOrder,
  updateOrderItems,
  updateOrderManualDiscount,
  updateOrderStatus,
} from "./orders-client";
import {
  FulfillmentStatusBadge,
  OrderStatusBadge,
} from "./order-status-badges";
import { PathaoBookingPanel } from "./pathao-booking-panel";
import {
  formatItemStyle,
  getOrderAcceptedMerchandiseAmount,
  getAcceptedComboSelection,
  hasRecordedAcceptedQuantity,
  isOrderPaidInFull,
  getOrderComboBillableAmount,
  getOrderDeliveryAmount,
  getOrderDiscountForAcceptedMerchandise,
  getOrderLineAcceptedAmount,
  getOrderLineAcceptedQuantity,
} from "./orders-format";

type OrderDetailsSheetProps = {
  onFulfillmentUpdated: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  orderId: string | null;
};

export function OrderDetailsSheet(props: OrderDetailsSheetProps) {
  return (
    <Sheet onOpenChange={props.onOpenChange} open={props.open}>
      <SheetContent className="gap-0 overflow-hidden p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <OrderDetailsSheetContent key={props.orderId ?? "closed"} {...props} />
      </SheetContent>
    </Sheet>
  );
}

function OrderDetailsSheetContent({
  onFulfillmentUpdated,
  onOpenChange,
  open,
  orderId,
}: OrderDetailsSheetProps) {
  const [details, setDetails] = useState<
    | { orderId: string; requestVersion: number; status: "error" }
    | {
        orderId: string;
        requestVersion: number;
        status: "success";
        order: OrderManagementDetail;
      }
    | null
  >(null);
  const [requestVersion, setRequestVersion] = useState(0);
  const [statusPending, setStatusPending] = useState(false);
  const [statusError, setStatusError] = useState<{
    orderId: string;
    message: string;
  } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelFormOpen, setCancelFormOpen] = useState(false);
  const [itemsDraft, setItemsDraft] = useState<OrderItems | null>(null);
  const [itemsComplete, setItemsComplete] = useState(true);
  const [addressEditorOpen, setAddressEditorOpen] = useState(false);
  const [discountEditorOpen, setDiscountEditorOpen] = useState(false);
  const [discountAmountBdt, setDiscountAmountBdt] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [orderEditPending, setOrderEditPending] = useState(false);
  const [orderEditError, setOrderEditError] = useState<string | null>(null);
  const currentDetails =
    details?.orderId === orderId && details.requestVersion === requestVersion
      ? details
      : null;
  const order =
    currentDetails?.status === "success" ? currentDetails.order : null;
  const loading = open && orderId !== null && currentDetails === null;
  const error = currentDetails?.status === "error";
  const availableStatusActions = order?.availableStatusActions ?? [];
  const canCancelOrder = availableStatusActions.includes("cancelled");
  const pathaoBookingLocksChanges =
    order !== null &&
    order.status === "confirmed" &&
    order.fulfillmentStatus === "awaiting_dispatch" &&
    order.collectionStatus === "uncollected" &&
    order.collectedAmountBdt === null &&
    availableStatusActions.length === 0;

  function applyUpdatedOrder(updatedOrder: OrderManagementDetail) {
    setDetails((current) =>
      current?.status === "success" && current.orderId === updatedOrder.id
        ? { ...current, order: updatedOrder }
        : current,
    );
    onFulfillmentUpdated();
  }

  async function updateStatus(input: OrderStatusUpdateInput) {
    if (!order || statusPending || orderEditPending || discountEditorOpen)
      return;
    setStatusPending(true);
    setStatusError(null);
    try {
      const updatedOrder = await updateOrderStatus(order.id, input);
      applyUpdatedOrder(updatedOrder);
      setCancelFormOpen(false);
      setCancelReason("");
    } catch (reason) {
      setStatusError({
        orderId: order.id,
        message:
          reason instanceof Error
            ? reason.message
            : "The order status could not be updated.",
      });
    } finally {
      setStatusPending(false);
    }
  }

  async function saveItems() {
    if (!order || !itemsDraft || statusPending || orderEditPending) return;

    setOrderEditPending(true);
    setOrderEditError(null);
    try {
      const updatedOrder = await updateOrderItems(order.id, {
        lines: itemsDraft.lines.map(({ variantId, quantity }) => ({
          variantId,
          quantity,
        })),
        combos: itemsDraft.combos.map(
          ({ lineId, productId, comboRevision, quantity, selections }) => ({
            lineId,
            productId,
            comboRevision,
            quantity,
            selections,
          }),
        ),
        expectedUpdatedAt: order.updatedAt,
        expectedTotalBdt: draftTotalBdt,
      });
      applyUpdatedOrder(updatedOrder);
      closeItemsEditor();
    } catch (reason) {
      setOrderEditError(
        reason instanceof Error
          ? reason.message
          : "The order items could not be updated.",
      );
    } finally {
      setOrderEditPending(false);
    }
  }

  function closeItemsEditor() {
    setItemsDraft(null);
    setOrderEditError(null);
  }

  async function saveDiscount(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!order || statusPending || orderEditPending) return;

    const manualDiscountBdt = Number(discountAmountBdt);
    if (
      !Number.isSafeInteger(manualDiscountBdt) ||
      manualDiscountBdt < 0 ||
      manualDiscountBdt > order.merchandiseGrossBdt ||
      discountReason.trim().length < 3
    ) {
      return;
    }

    setOrderEditPending(true);
    setOrderEditError(null);
    try {
      const updatedOrder = await updateOrderManualDiscount(order.id, {
        manualDiscountBdt,
        expectedManualDiscountBdt: order.manualDiscountBdt,
        reason: discountReason.trim(),
      });
      applyUpdatedOrder(updatedOrder);
      setDiscountEditorOpen(false);
      setDiscountReason("");
    } catch (reason) {
      setOrderEditError(
        reason instanceof Error
          ? reason.message
          : "The order discount could not be updated.",
      );
    } finally {
      setOrderEditPending(false);
    }
  }

  useEffect(() => {
    if (!open || !orderId) return;

    let active = true;
    void fetchManagedOrder(orderId)
      .then((result) => {
        if (active) {
          setDetails({
            orderId,
            requestVersion,
            status: "success",
            order: result,
          });
        }
      })
      .catch(() => {
        if (active) setDetails({ orderId, requestVersion, status: "error" });
      });

    return () => {
      active = false;
    };
  }, [open, orderId, requestVersion]);

  const deliveryAddress = order
    ? [
        order.address.house,
        order.address.street,
        order.address.doorstepDetails,
        order.address.upazilaName,
        order.address.districtName,
        order.address.divisionName,
        order.address.postalCode,
      ]
        .filter((part): part is string => Boolean(part))
        .join(", ")
    : "";
  const draftMerchandiseBdt = [
    ...(itemsDraft?.lines ?? []),
    ...(itemsDraft?.combos ?? []),
  ].reduce((total, item) => total + item.unitPriceBdt * item.quantity, 0);
  const draftTotalBdt = order
    ? draftMerchandiseBdt +
      order.delivery.grossAmountBdt -
      order.manualDiscountBdt
    : 0;
  const draftCodDueBdt = order
    ? Math.max(0, draftTotalBdt - order.advancePaidBdt)
    : 0;
  const draftOverpaidBdt = order
    ? Math.max(0, order.advancePaidBdt - draftTotalBdt)
    : 0;
  const refundableBdt = order
    ? Math.max(0, order.advancePaidBdt - order.amountPayableBdt)
    : 0;
  const draftProblem =
    !order || !itemsDraft
      ? null
      : !itemsComplete
        ? "Choose a size or color for every item."
        : itemsDraft.lines.length + itemsDraft.combos.length === 0
          ? "Add at least one item, or cancel the order instead."
          : draftMerchandiseBdt < order.manualDiscountBdt
            ? "These items cost less than the discount. Reduce the discount first."
            : null;
  const discountPreviewBdt = Number(discountAmountBdt);
  const acceptedMerchandiseBdt = order
    ? getOrderAcceptedMerchandiseAmount(order)
    : 0;
  const acceptedDiscountBdt = order
    ? getOrderDiscountForAcceptedMerchandise(order, acceptedMerchandiseBdt)
    : 0;
  const discountInputValid =
    order !== null &&
    discountAmountBdt.trim() !== "" &&
    Number.isSafeInteger(discountPreviewBdt) &&
    discountPreviewBdt >= 0 &&
    discountPreviewBdt <= order.merchandiseGrossBdt;

  return (
    <div
      aria-busy={loading}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <SheetHeader className="border-b border-border pr-12">
        {loading ? (
          <>
            <SheetTitle className="sr-only">Loading order details</SheetTitle>
            <div aria-hidden="true" className="grid gap-1">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-52" />
            </div>
          </>
        ) : (
          <>
            <SheetTitle>
              {order
                ? `${itemsDraft ? "Edit items · " : "Order "}${order.reference}`
                : "Order details"}
            </SheetTitle>
            <SheetDescription>
              {order
                ? `Placed ${formatDateTime(order.createdAt)}`
                : "Customer, delivery, items, and payment summary."}
            </SheetDescription>
          </>
        )}
      </SheetHeader>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        {loading && <OrderDetailsSkeleton />}

        {error && !loading && (
          <div className="grid justify-items-start gap-3" role="alert">
            <p>Order details could not be loaded.</p>
            <Button
              onClick={() => setRequestVersion((version) => version + 1)}
              variant="outline"
            >
              Try again
            </Button>
          </div>
        )}

        {order && itemsDraft && (
          <section aria-label="Edit items" className="grid min-w-0 gap-4">
            <OrderItemsEditor
              heldQuantities={getOrderVariantQuantities(order)}
              initialItems={getEditableOrderItems(order)}
              onChange={(items, complete) => {
                setOrderEditError(null);
                setItemsDraft(items);
                setItemsComplete(complete);
              }}
            />
          </section>
        )}

        {order && !loading && !itemsDraft && (
          <div className="grid min-w-0 gap-5">
            <section aria-label="Order status" className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <OrderStatusBadge status={order.status} />
                  {!(
                    order.fulfillmentStatus === "dispatched" &&
                    order.courierHandoff?.deliveryProvider === "pathao"
                  ) && (
                    <FulfillmentStatusBadge status={order.fulfillmentStatus} />
                  )}
                </div>
                <OrderStatusMenu
                  actions={availableStatusActions}
                  currentStatus={order.status}
                  disabled={
                    statusPending || orderEditPending || discountEditorOpen
                  }
                  onSelect={(action) => {
                    if (action === "cancelled") {
                      setStatusError(null);
                      setCancelReason("");
                      setCancelFormOpen(true);
                    } else {
                      void updateStatus({ status: action });
                    }
                  }}
                />
              </div>
              <AlertDialog
                open={cancelFormOpen && canCancelOrder}
                onOpenChange={(open) => {
                  if (open) return;
                  if (statusPending) return;
                  setCancelFormOpen(false);
                  setCancelReason("");
                  setStatusError(null);
                }}
              >
                <AlertDialogContent size="sm">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Cancel this order?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Cancelling releases the reserved stock and closes the
                      order. Orders can only be cancelled before courier booking
                      or handoff.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <label className="grid gap-2 text-sm font-medium">
                    Cancellation reason
                    <Textarea
                      autoFocus
                      maxLength={500}
                      minLength={3}
                      required
                      value={cancelReason}
                      onChange={(event) => setCancelReason(event.target.value)}
                    />
                  </label>
                  {statusError?.orderId === order.id && (
                    <p className="text-sm text-destructive" role="alert">
                      {statusError.message}
                    </p>
                  )}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={statusPending}>
                      Keep order
                    </AlertDialogCancel>
                    <AlertDialogAction
                      disabled={statusPending || cancelReason.trim().length < 3}
                      onClick={() =>
                        void updateStatus({
                          status: "cancelled",
                          reason: cancelReason.trim(),
                        })
                      }
                      variant="destructive"
                    >
                      {statusPending ? "Cancelling…" : "Cancel order"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {pathaoBookingLocksChanges && (
                <p
                  className="text-sm text-muted-foreground"
                  id="pathao-booking-lock-note"
                >
                  Order status and price are locked while the Pathao booking is
                  active or unresolved. Resolve it in Pathao and sync here;
                  price edits unlock after cancellation is confirmed before
                  pickup.
                </p>
              )}
              {statusError?.orderId === order.id && !cancelFormOpen && (
                <p className="text-sm text-destructive" role="alert">
                  {statusError.message}
                </p>
              )}
              {order.collectedAmountBdt !== null && (
                <dl className="divide-y divide-border text-sm">
                  <DetailRow
                    label="Collected"
                    value={formatBdtPrice({
                      amountBdt: order.collectedAmountBdt,
                    })}
                  />
                </dl>
              )}
            </section>

            {addressEditorOpen && order.canEditAddress ? (
              <section
                aria-labelledby="order-address-editor-heading"
                className="grid gap-3 border-t border-border pt-4"
              >
                <h3 className="font-semibold" id="order-address-editor-heading">
                  Edit customer and address
                </h3>
                <OrderAddressEditor
                  key={order.updatedAt}
                  onClose={() => setAddressEditorOpen(false)}
                  onUpdated={applyUpdatedOrder}
                  order={order}
                />
              </section>
            ) : (
              <>
                <section
                  aria-labelledby="order-customer-heading"
                  className="grid min-w-0 gap-2 border-t border-border pt-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-semibold" id="order-customer-heading">
                      Customer
                    </h3>
                    {order.canEditAddress && (
                      <Button
                        disabled={statusPending || orderEditPending}
                        onClick={() => setAddressEditorOpen(true)}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <Pencil aria-hidden="true" />
                        Edit address
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="font-medium">{order.address.recipientName}</p>
                    <a
                      aria-label={`Call ${order.address.recipientName} at ${order.address.phone}`}
                      className="mt-1 inline-flex text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
                      href={`tel:${order.address.phone}`}
                    >
                      {order.address.phone}
                    </a>
                  </div>
                  <CustomerHistoryNote history={order.customerHistory} />
                </section>

                <section
                  aria-labelledby="order-delivery-heading"
                  className="grid gap-2 border-t border-border pt-4"
                >
                  <h3 className="font-semibold" id="order-delivery-heading">
                    Delivery address
                  </h3>
                  <p className="text-sm leading-relaxed">{deliveryAddress}</p>
                  {order.address.instructions && (
                    <p className="text-sm text-muted-foreground">
                      Instructions: {order.address.instructions}
                    </p>
                  )}
                </section>
              </>
            )}

            <section
              aria-labelledby="order-items-heading"
              className="grid min-w-0 gap-2 border-t border-border pt-4"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold" id="order-items-heading">
                  Items (
                  {order.lines.filter((line) => line.comboGroupId === null)
                    .length + order.comboGroups.length}
                  )
                </h3>
                {order.canEditItems &&
                  !discountEditorOpen &&
                  !cancelFormOpen && (
                    <Button
                      disabled={statusPending || orderEditPending}
                      onClick={() => {
                        setOrderEditError(null);
                        setItemsComplete(true);
                        setItemsDraft(getEditableOrderItems(order));
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Pencil aria-hidden="true" />
                      Edit items
                    </Button>
                  )}
              </div>
              <ul className="min-w-0 divide-y divide-border border-t border-border">
                {order.lines
                  .filter((line) => line.comboGroupId === null)
                  .map((line) => (
                    <li
                      className="grid gap-2 py-3 text-sm"
                      key={line.variantId}
                    >
                      <div className="flex min-w-0 items-start justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block font-medium">
                            {line.productName}
                          </span>
                          <span className="text-muted-foreground">
                            {line.color} · {line.sizeLabel} · Qty{" "}
                            {line.quantity}
                            {hasRecordedAcceptedQuantity(line)
                              ? ` · accepted ${line.acceptedQuantity}`
                              : ""}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span className="grid justify-items-end tabular-nums">
                            <span>
                              {formatBdtPrice({
                                amountBdt: getOrderLineAcceptedAmount(
                                  order,
                                  line,
                                ),
                              })}
                            </span>
                            {line.compareAtPriceBdt !== null &&
                              line.compareAtPriceBdt > line.unitPriceBdt &&
                              getOrderLineAcceptedQuantity(order, line) > 0 && (
                                <del className="text-xs text-muted-foreground">
                                  {formatBdtPrice({
                                    amountBdt:
                                      line.compareAtPriceBdt *
                                      getOrderLineAcceptedQuantity(order, line),
                                  })}
                                </del>
                              )}
                          </span>
                        </span>
                      </div>
                    </li>
                  ))}
                {order.comboGroups.map((group) => (
                  <li className="grid gap-2 py-3 text-sm" key={group.id}>
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <span>
                        <span className="block font-medium">
                          {group.comboName}
                        </span>
                        <span className="text-muted-foreground">
                          Combo · Qty {group.quantity}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <span className="font-medium">
                          {formatBdtPrice({
                            amountBdt: getOrderComboBillableAmount(
                              order,
                              group,
                            ),
                          })}
                        </span>
                      </span>
                    </div>
                    <ul className="ml-4 list-disc text-muted-foreground">
                      {group.selections.map((selection) => (
                        <li
                          key={
                            selection.selectionIndex ?? selection.componentId
                          }
                        >
                          {formatItemStyle(
                            selection.productName,
                            selection.color,
                            selection.sizeLabel,
                          )}
                        </li>
                      ))}
                    </ul>
                    {group.deliveryOutcome !== "pending" && (
                      <span className="text-xs text-muted-foreground">
                        Combo delivery:{" "}
                        {group.deliveryOutcome.replaceAll("_", " ")}
                      </span>
                    )}
                    {group.acceptedComponents.length > 0 && (
                      <span className="text-xs text-muted-foreground">
                        Received:{" "}
                        {group.acceptedComponents
                          .map((accepted) => {
                            const selection = getAcceptedComboSelection(
                              group,
                              accepted,
                            );
                            return selection
                              ? `${selection.productName} · ${selection.color} · ${selection.sizeLabel} × ${accepted.quantity}`
                              : null;
                          })
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>

            <OrderRestockPanel onUpdated={applyUpdatedOrder} order={order} />

            <dl className="grid gap-2 border-t border-border pt-4 text-sm">
              <DetailRow
                label="Subtotal"
                value={formatBdtPrice({
                  amountBdt: acceptedMerchandiseBdt,
                })}
              />
              {acceptedDiscountBdt > 0 && (
                <DetailRow
                  label="Discount"
                  value={`−${formatBdtPrice({ amountBdt: acceptedDiscountBdt })}`}
                />
              )}
              <DetailRow
                label="Delivery"
                value={formatBdtPrice({
                  amountBdt: getOrderDeliveryAmount(order),
                })}
              />
              {order.advancePaidBdt > 0 && (
                <DetailRow
                  label="Advance paid"
                  value={`−${formatBdtPrice({ amountBdt: order.advancePaidBdt })}`}
                />
              )}
              <DetailRow
                className="border-t border-border pt-3 text-base font-semibold"
                label="COD due"
                value={`${formatBdtPrice({ amountBdt: order.codAmountDueBdt })}${isOrderPaidInFull(order) ? " · Paid in full" : ""}`}
              />
              {refundableBdt > 0 && (
                <DetailRow
                  label="Refundable advance"
                  value={formatBdtPrice({ amountBdt: refundableBdt })}
                />
              )}
            </dl>

            {(order.canEditDiscount || order.canEditAddress) && (
              <div className="grid gap-3">
                {!discountEditorOpen && (
                  <div className="flex flex-wrap justify-end gap-2">
                    <OrderFreeDeliveryButton
                      disabled={statusPending || orderEditPending}
                      onUpdated={applyUpdatedOrder}
                      order={order}
                    />
                    {order.canEditDiscount && (
                      <Button
                        disabled={statusPending || orderEditPending}
                        onClick={() => {
                          setDiscountAmountBdt(String(order.manualDiscountBdt));
                          setDiscountReason("");
                          setOrderEditError(null);
                          setDiscountEditorOpen(true);
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {order.manualDiscountBdt > 0
                          ? "Edit discount"
                          : "Add discount"}
                      </Button>
                    )}
                  </div>
                )}
                {discountEditorOpen && (
                  <form
                    className="grid gap-3 rounded-lg border border-border p-3"
                    onSubmit={(event) => void saveDiscount(event)}
                  >
                    <label className="grid gap-2 text-sm font-medium">
                      Discount amount (BDT)
                      <Input
                        autoFocus
                        max={order.merchandiseGrossBdt}
                        min={0}
                        onChange={(event) => {
                          setDiscountAmountBdt(event.target.value);
                          setOrderEditError(null);
                        }}
                        required
                        step={1}
                        type="number"
                        value={discountAmountBdt}
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Applies to items. Delivery stays unchanged.
                    </p>
                    {discountAmountBdt.trim() !== "" && !discountInputValid && (
                      <p className="text-sm text-destructive" role="alert">
                        Enter a whole BDT amount up to the merchandise subtotal.
                      </p>
                    )}
                    <label className="grid gap-2 text-sm font-medium">
                      Reason
                      <Textarea
                        maxLength={500}
                        minLength={3}
                        onChange={(event) => {
                          setDiscountReason(event.target.value);
                          setOrderEditError(null);
                        }}
                        required
                        rows={2}
                        value={discountReason}
                      />
                    </label>
                    <div className="flex justify-between gap-3 border-t border-border pt-2 text-sm">
                      <span className="text-muted-foreground">
                        Updated COD due
                      </span>
                      <span className="text-right">
                        {discountInputValid
                          ? formatBdtPrice({
                              amountBdt: Math.max(
                                0,
                                order.merchandiseGrossBdt -
                                  discountPreviewBdt +
                                  order.delivery.grossAmountBdt -
                                  order.advancePaidBdt,
                              ),
                            })
                          : "—"}
                      </span>
                    </div>
                    {orderEditError && (
                      <p className="text-sm text-destructive" role="alert">
                        {orderEditError}
                      </p>
                    )}
                    <div className="flex justify-end gap-2">
                      <Button
                        disabled={orderEditPending}
                        onClick={() => {
                          setDiscountEditorOpen(false);
                          setDiscountReason("");
                          setOrderEditError(null);
                        }}
                        type="button"
                        variant="outline"
                      >
                        Cancel
                      </Button>
                      <Button
                        disabled={
                          statusPending ||
                          orderEditPending ||
                          !discountInputValid ||
                          discountPreviewBdt === order.manualDiscountBdt ||
                          discountReason.trim().length < 3
                        }
                        type="submit"
                      >
                        {orderEditPending
                          ? "Saving…"
                          : discountPreviewBdt === 0
                            ? "Remove discount"
                            : "Save discount"}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            )}
            {pathaoBookingLocksChanges && (
              <div className="grid gap-3">
                <div className="flex justify-end">
                  <Button
                    aria-describedby="pathao-booking-lock-note"
                    disabled
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {order.manualDiscountBdt > 0
                      ? "Edit discount"
                      : "Add discount"}
                  </Button>
                </div>
              </div>
            )}

            <OrderPaymentsPanel
              disabled={statusPending || orderEditPending || discountEditorOpen}
              locked={pathaoBookingLocksChanges}
              onUpdated={applyUpdatedOrder}
              order={order}
            />

            <PathaoBookingPanel
              onFulfillmentUpdated={() => {
                onFulfillmentUpdated();
                void fetchManagedOrder(order.id)
                  .then((updatedOrder) =>
                    setDetails((current) =>
                      current?.status === "success" &&
                      current.orderId === updatedOrder.id
                        ? { ...current, order: updatedOrder }
                        : current,
                    ),
                  )
                  .catch(() => undefined);
              }}
              order={order}
            />
          </div>
        )}
      </div>

      {loading && (
        <SheetFooter aria-hidden="true" className="border-t border-border">
          <Skeleton className="h-9 w-full rounded-lg" />
        </SheetFooter>
      )}

      {order && itemsDraft && (
        <SheetFooter className="gap-3 border-t border-border">
          {(orderEditError ?? draftProblem) && (
            <p
              className={cn(
                "text-sm",
                orderEditError ? "text-destructive" : "text-muted-foreground",
              )}
              role={orderEditError ? "alert" : "status"}
            >
              {orderEditError ?? draftProblem}
            </p>
          )}
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm">
              COD due
              <span className="block text-xs text-muted-foreground">
                Includes{" "}
                {formatBdtPrice({ amountBdt: order.delivery.grossAmountBdt })}{" "}
                delivery
                {order.manualDiscountBdt > 0 &&
                  `, −${formatBdtPrice({ amountBdt: order.manualDiscountBdt })} discount`}
                {order.advancePaidBdt > 0 &&
                  `, −${formatBdtPrice({ amountBdt: order.advancePaidBdt })} advance`}
                {!draftProblem && draftOverpaidBdt > 0 && (
                  <span className="block text-foreground">
                    Customer overpaid by{" "}
                    {formatBdtPrice({ amountBdt: draftOverpaidBdt })}
                  </span>
                )}
              </span>
            </span>
            <span className="font-semibold tabular-nums">
              {draftProblem ? (
                "—"
              ) : (
                <>
                  {draftCodDueBdt !== order.codAmountDueBdt && (
                    <del className="mr-2 text-sm font-normal text-muted-foreground">
                      {formatBdtPrice({ amountBdt: order.codAmountDueBdt })}
                    </del>
                  )}
                  {formatBdtPrice({ amountBdt: draftCodDueBdt })}
                </>
              )}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              disabled={orderEditPending}
              onClick={closeItemsEditor}
              size="lg"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={orderEditPending || draftProblem !== null}
              onClick={() => void saveItems()}
              size="lg"
              type="button"
            >
              {orderEditPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </SheetFooter>
      )}

      {order && !itemsDraft && (
        <SheetFooter className="border-t border-border">
          <Link
            className="inline-flex items-center justify-center gap-2 py-1 text-sm text-muted-foreground hover:text-foreground"
            href={`/admin/orders/${order.id}`}
            onClick={() => onOpenChange(false)}
          >
            <FileText aria-hidden="true" className="size-4" />
            Open full order review
          </Link>
        </SheetFooter>
      )}
    </div>
  );
}

function OrderDetailsSkeleton() {
  return (
    <div aria-label="Loading order details" role="status">
      <div aria-hidden="true" className="grid gap-5">
        <section className="grid gap-3">
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-24 rounded-full" />
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
        </section>

        <section className="grid gap-2 border-t border-border pt-4">
          <Skeleton className="h-5 w-20" />
          <div className="flex items-center justify-between gap-4">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-28" />
          </div>
        </section>

        <section className="grid gap-2 border-t border-border pt-4">
          <Skeleton className="h-5 w-28" />
          <div className="grid gap-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        </section>

        <section className="grid gap-2 border-t border-border pt-4">
          <Skeleton className="h-5 w-20" />
          <ul className="divide-y divide-border border-y border-border">
            {[0, 1].map((item) => (
              <li className="flex justify-between gap-4 py-3" key={item}>
                <div className="grid min-w-0 flex-1 gap-2">
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-2/5" />
                </div>
                <Skeleton className="h-4 w-16 shrink-0" />
              </li>
            ))}
          </ul>
        </section>

        <div className="grid gap-3 border-t border-border pt-4">
          {[0, 1, 2].map((row) => (
            <div className="flex justify-between gap-4" key={row}>
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-24" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DetailRow({
  className,
  label,
  value,
}: {
  className?: string;
  label: string;
  value: string;
}) {
  return (
    <div className={cn("flex justify-between gap-3 py-2", className)}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

function getEditableOrderItems(order: OrderManagementDetail): OrderItems {
  return {
    lines: order.lines
      .filter((line) => line.comboGroupId === null)
      .map((line) => ({
        variantId: line.variantId,
        productId: line.productId ?? "",
        productName: line.productName,
        color: line.color,
        sizeLabel: line.sizeLabel,
        unitPriceBdt: line.unitPriceBdt,
        quantity: line.quantity,
      })),
    combos: order.comboGroups.map((group) => ({
      lineId: group.id,
      productId: group.productId,
      comboRevision: group.comboRevision,
      quantity: group.quantity,
      selections: group.selections.map(({ componentId, variantId }) => ({
        componentId,
        variantId,
      })),
      productName: group.comboName,
      unitPriceBdt: group.unitPriceBdt,
    })),
  };
}

function getOrderVariantQuantities(
  order: OrderManagementDetail,
): Record<string, number> {
  const quantities: Record<string, number> = {};
  for (const { variantId, quantity } of order.lines) {
    quantities[variantId] = (quantities[variantId] ?? 0) + quantity;
  }
  return quantities;
}
