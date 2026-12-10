"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import Link from "next/link";
import { FileText, Pencil, Plus, Trash2 } from "lucide-react";
import {
  MAX_CART_QUANTITY_PER_VARIANT,
  MAX_ORDER_LINES,
  type OrderManagementDetail,
  type OrderStatusUpdateInput,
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
import {
  CatalogVariantSearch,
  type CatalogVariantSelection,
} from "../catalog/catalog-variant-search";
import { OrderComboEditor } from "./order-combo-editor";
import { OrderStatusMenu } from "./order-status-menu";
import {
  addOrderItem,
  fetchManagedOrder,
  removeOrderItem,
  updateOrderManualDiscount,
  updateOrderStatus,
} from "./orders-client";
import {
  FulfillmentStatusBadge,
  OrderStatusBadge,
} from "./order-status-badges";
import { PathaoBookingPanel } from "./pathao-booking-panel";
import {
  getOrderAcceptedMerchandiseAmount,
  getAcceptedComboSelection,
  hasRecordedAcceptedQuantity,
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
  const [itemEditorOpen, setItemEditorOpen] = useState(false);
  const [discountEditorOpen, setDiscountEditorOpen] = useState(false);
  const [discountAmountBdt, setDiscountAmountBdt] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [removeVariantId, setRemoveVariantId] = useState<string | null>(null);
  const [editingComboGroupId, setEditingComboGroupId] = useState<string | null>(
    null,
  );
  const [comboEditPending, setComboEditPending] = useState(false);
  const comboEditorOpen = editingComboGroupId !== null;
  const [orderEditPending, setOrderEditPending] = useState(false);
  const [orderEditError, setOrderEditError] = useState<string | null>(null);
  const [catalogSelection, setCatalogSelection] =
    useState<CatalogVariantSelection | null>(null);
  const [itemQuantity, setItemQuantity] = useState("1");
  const currentDetails =
    details?.orderId === orderId && details.requestVersion === requestVersion
      ? details
      : null;
  const order =
    currentDetails?.status === "success" ? currentDetails.order : null;
  const removeLine =
    order?.lines.find((line) => line.variantId === removeVariantId) ?? null;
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

  async function updateStatus(input: OrderStatusUpdateInput) {
    if (!order || statusPending || orderEditPending || discountEditorOpen)
      return;
    setStatusPending(true);
    setStatusError(null);
    try {
      const updatedOrder = await updateOrderStatus(order.id, input);
      setDetails((current) =>
        current?.status === "success" && current.orderId === updatedOrder.id
          ? { ...current, order: updatedOrder }
          : current,
      );
      setCancelFormOpen(false);
      setCancelReason("");
      onFulfillmentUpdated();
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

  async function addItem() {
    if (
      !order ||
      !catalogSelection ||
      statusPending ||
      orderEditPending ||
      discountEditorOpen
    )
      return;
    const quantity = Number(itemQuantity);
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity + catalogSelection.currentQuantity >
        MAX_CART_QUANTITY_PER_VARIANT
    ) {
      return;
    }

    setOrderEditPending(true);
    setOrderEditError(null);
    try {
      const updatedOrder = await addOrderItem(order.id, {
        variantId: catalogSelection.variantId,
        quantity,
        expectedQuantity: catalogSelection.currentQuantity,
        expectedUnitPriceBdt: catalogSelection.unitPriceBdt,
      });
      setDetails((current) =>
        current?.status === "success" && current.orderId === updatedOrder.id
          ? { ...current, order: updatedOrder }
          : current,
      );
      setItemEditorOpen(false);
      setCatalogSelection(null);
      setItemQuantity("1");
      onFulfillmentUpdated();
    } catch (reason) {
      setOrderEditError(
        reason instanceof Error
          ? reason.message
          : "The item could not be added to this order.",
      );
    } finally {
      setOrderEditPending(false);
    }
  }

  async function removeItem(variantId: string, quantity: number) {
    if (
      !order ||
      statusPending ||
      orderEditPending ||
      itemEditorOpen ||
      discountEditorOpen
    )
      return;

    setOrderEditPending(true);
    setOrderEditError(null);
    try {
      const updatedOrder = await removeOrderItem(order.id, variantId, quantity);
      setDetails((current) =>
        current?.status === "success" && current.orderId === updatedOrder.id
          ? { ...current, order: updatedOrder }
          : current,
      );
      setRemoveVariantId(null);
      onFulfillmentUpdated();
    } catch (reason) {
      setOrderEditError(
        reason instanceof Error
          ? reason.message
          : "The item could not be removed from this order.",
      );
    } finally {
      setOrderEditPending(false);
    }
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
      setDetails((current) =>
        current?.status === "success" && current.orderId === updatedOrder.id
          ? { ...current, order: updatedOrder }
          : current,
      );
      setDiscountEditorOpen(false);
      setDiscountReason("");
      onFulfillmentUpdated();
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
              {order ? `Order ${order.reference}` : "Order details"}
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

        {order && !loading && (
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
                    statusPending ||
                    orderEditPending ||
                    itemEditorOpen ||
                    removeVariantId !== null ||
                    discountEditorOpen ||
                    editingComboGroupId !== null ||
                    comboEditPending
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

            <section
              aria-labelledby="order-customer-heading"
              className="grid min-w-0 gap-2 border-t border-border pt-4"
            >
              <h3 className="font-semibold" id="order-customer-heading">
                Customer
              </h3>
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
                  !itemEditorOpen &&
                  !discountEditorOpen &&
                  removeVariantId === null &&
                  !cancelFormOpen && (
                    <Button
                      disabled={statusPending || orderEditPending}
                      onClick={() => {
                        setOrderEditError(null);
                        setRemoveVariantId(null);
                        setItemEditorOpen(true);
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <Plus aria-hidden="true" />
                      Add item
                    </Button>
                  )}
              </div>
              <ul className="min-w-0 divide-y divide-border border-y border-border">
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
                          {order.canEditItems &&
                            order.lines.length > 1 &&
                            !itemEditorOpen &&
                            !discountEditorOpen &&
                            !cancelFormOpen && (
                              <Button
                                aria-label={`Remove ${line.productName}, ${line.color}, ${line.sizeLabel} from order`}
                                title={`Remove ${line.productName}, ${line.color}, ${line.sizeLabel} from order`}
                                className="text-muted-foreground hover:text-destructive"
                                disabled={
                                  statusPending ||
                                  orderEditPending ||
                                  (removeVariantId !== null &&
                                    removeVariantId !== line.variantId)
                                }
                                onClick={() => {
                                  setOrderEditError(null);
                                  setRemoveVariantId(line.variantId);
                                }}
                                size="icon-sm"
                                type="button"
                                variant="ghost"
                              >
                                <Trash2 aria-hidden="true" />
                              </Button>
                            )}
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
                          Sold as a complete set. · Qty {group.quantity}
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
                        {order.canEditCombos &&
                          group.deliveryOutcome === "pending" &&
                          group.acceptedComponents.length === 0 &&
                          editingComboGroupId === null &&
                          !itemEditorOpen &&
                          !discountEditorOpen &&
                          removeVariantId === null &&
                          !cancelFormOpen && (
                            <Button
                              aria-label={`Change items in ${group.comboName}`}
                              title={`Change items in ${group.comboName}`}
                              className="text-muted-foreground"
                              disabled={statusPending || orderEditPending}
                              onClick={() => {
                                setOrderEditError(null);
                                setEditingComboGroupId(group.id);
                              }}
                              size="icon-sm"
                              type="button"
                              variant="ghost"
                            >
                              <Pencil aria-hidden="true" />
                            </Button>
                          )}
                      </span>
                    </div>
                    <ul className="ml-4 list-disc text-muted-foreground">
                      {group.selections.map((selection) => (
                        <li
                          key={
                            selection.selectionIndex ?? selection.componentId
                          }
                        >
                          {selection.productName} · {selection.color} ·{" "}
                          {selection.sizeLabel}
                        </li>
                      ))}
                    </ul>
                    <span className="text-xs text-muted-foreground">
                      Combo delivery:{" "}
                      {group.deliveryOutcome.replaceAll("_", " ")}
                    </span>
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
                    {editingComboGroupId === group.id &&
                      order.canEditCombos && (
                        <OrderComboEditor
                          disabled={statusPending || orderEditPending}
                          group={group}
                          onCancel={() => setEditingComboGroupId(null)}
                          onPendingChange={setComboEditPending}
                          onSaved={(updatedOrder) => {
                            setDetails((current) =>
                              current?.status === "success" &&
                              current.orderId === updatedOrder.id
                                ? { ...current, order: updatedOrder }
                                : current,
                            );
                            setEditingComboGroupId(null);
                            onFulfillmentUpdated();
                          }}
                          orderId={order.id}
                        />
                      )}
                  </li>
                ))}
              </ul>
              {itemEditorOpen && order.canEditItems && (
                <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
                  <CatalogVariantSearch
                    disabled={orderEditPending}
                    existingVariants={order.lines.map(
                      ({ variantId, quantity, unitPriceBdt }) => ({
                        variantId,
                        quantity,
                        unitPriceBdt,
                      }),
                    )}
                    lineLimitReached={order.lines.length >= MAX_ORDER_LINES}
                    onSelect={(selection) => {
                      setCatalogSelection(selection);
                      setItemQuantity("1");
                    }}
                  />
                  {catalogSelection && (
                    <>
                      <label className="grid gap-2 text-sm font-medium">
                        {catalogSelection.currentQuantity > 0
                          ? "Additional quantity"
                          : "Quantity"}
                        <Input
                          disabled={orderEditPending}
                          max={
                            MAX_CART_QUANTITY_PER_VARIANT -
                            catalogSelection.currentQuantity
                          }
                          min={1}
                          onChange={(event) =>
                            setItemQuantity(event.target.value)
                          }
                          type="number"
                          value={itemQuantity}
                        />
                      </label>
                      {catalogSelection.currentQuantity > 0 && (
                        <p className="text-sm text-muted-foreground">
                          Current quantity is {catalogSelection.currentQuantity}
                          . Added units use the order’s saved unit price.
                        </p>
                      )}
                      <p className="text-sm text-muted-foreground">
                        Estimated COD due:{" "}
                        {formatBdtPrice({
                          amountBdt:
                            order.codAmountDueBdt +
                            catalogSelection.unitPriceBdt *
                              (Number(itemQuantity) || 0),
                        })}
                      </p>
                    </>
                  )}
                  {orderEditError && (
                    <p className="text-sm text-destructive" role="alert">
                      {orderEditError}
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      disabled={orderEditPending}
                      onClick={() => {
                        setItemEditorOpen(false);
                        setCatalogSelection(null);
                        setItemQuantity("1");
                        setOrderEditError(null);
                      }}
                      type="button"
                      variant="outline"
                    >
                      Cancel
                    </Button>
                    <Button
                      disabled={
                        !catalogSelection ||
                        !Number.isInteger(Number(itemQuantity)) ||
                        Number(itemQuantity) < 1 ||
                        Number(itemQuantity) +
                          (catalogSelection?.currentQuantity ?? 0) >
                          MAX_CART_QUANTITY_PER_VARIANT ||
                        orderEditPending ||
                        statusPending
                      }
                      onClick={() => void addItem()}
                      type="button"
                    >
                      {orderEditPending
                        ? "Adding…"
                        : catalogSelection?.currentQuantity
                          ? "Add quantity"
                          : "Add to order"}
                    </Button>
                  </div>
                </div>
              )}
              <AlertDialog
                open={removeLine !== null}
                onOpenChange={(open) => {
                  if (!open && !orderEditPending) {
                    setRemoveVariantId(null);
                    setOrderEditError(null);
                  }
                }}
              >
                <AlertDialogContent size="sm">
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove item from order?</AlertDialogTitle>
                    {removeLine && (
                      <AlertDialogDescription>
                        Remove {removeLine.productName} ({removeLine.color} ·{" "}
                        {removeLine.sizeLabel}) × {removeLine.quantity}. COD due
                        will decrease by{" "}
                        {formatBdtPrice({
                          amountBdt: removeLine.grossAmountBdt,
                        })}
                        .
                      </AlertDialogDescription>
                    )}
                  </AlertDialogHeader>
                  {orderEditError && (
                    <p className="text-sm text-destructive" role="alert">
                      {orderEditError}
                    </p>
                  )}
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={orderEditPending}>
                      Keep item
                    </AlertDialogCancel>
                    <AlertDialogAction
                      disabled={
                        orderEditPending || statusPending || !removeLine
                      }
                      onClick={() => {
                        if (removeLine) {
                          void removeItem(
                            removeLine.variantId,
                            removeLine.quantity,
                          );
                        }
                      }}
                      variant="destructive"
                    >
                      {orderEditPending ? "Removing…" : "Remove item"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </section>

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
              <DetailRow
                className="border-t border-border pt-3 text-base font-semibold"
                label="COD due"
                value={formatBdtPrice({ amountBdt: order.codAmountDueBdt })}
              />
            </dl>

            {order.canEditDiscount && !itemEditorOpen && !comboEditorOpen && (
              <div className="grid gap-3">
                {!discountEditorOpen && removeVariantId === null && (
                  <div className="flex justify-end">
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
                              amountBdt:
                                order.merchandiseGrossBdt -
                                discountPreviewBdt +
                                order.delivery.grossAmountBdt,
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
            {pathaoBookingLocksChanges && !itemEditorOpen && (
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

            <PathaoBookingPanel
              onFulfillmentUpdated={onFulfillmentUpdated}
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

      {order && (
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
