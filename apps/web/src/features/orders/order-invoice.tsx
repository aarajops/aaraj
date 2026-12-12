import Link from "next/link";
import type { Order } from "@aaraj/contracts";
import { buttonVariants } from "@/components/ui/button";
import { formatBdtPrice } from "@/lib/currency";
import { formatDateTime } from "@/lib/date-time";
import { OrderInvoicePrintButton } from "./order-invoice-print-button";
import {
  formatOrderPaymentMethod,
  getOrderComboBillableRows,
  getOrderDeliveryAmount,
  getOrderDiscountForAcceptedMerchandise,
  getOrderLineAcceptedAmount,
  getOrderLineAcceptedQuantity,
} from "./orders-format";

export function OrderInvoice({
  order,
  autoPrint,
}: {
  order: Order;
  autoPrint: boolean;
}) {
  const deliveryAddress = [
    order.address.house,
    order.address.street,
    order.address.doorstepDetails,
    order.address.upazilaName,
    order.address.districtName,
    order.address.divisionName,
    order.address.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
  const postDispatch = [
    "partially_delivered",
    "delivered",
    "delivery_failed",
    "returned",
  ].includes(order.fulfillmentStatus);
  const standaloneLines = order.lines
    .filter((line) => line.comboGroupId === null)
    .map((line) => ({
      ...line,
      billedQuantity: getOrderLineAcceptedQuantity(order, line),
      billedAmountBdt: getOrderLineAcceptedAmount(order, line),
    }))
    .filter((line) => line.billedQuantity > 0);
  const comboRows = order.comboGroups.flatMap((group) =>
    getOrderComboBillableRows(order, group),
  );
  const invoiceSubtotal =
    standaloneLines.reduce((total, line) => total + line.billedAmountBdt, 0) +
    comboRows.reduce((total, line) => total + line.grossAmountBdt, 0);
  const invoiceDiscountBdt = getOrderDiscountForAcceptedMerchandise(
    order,
    invoiceSubtotal,
  );
  const invoiceDelivery = getOrderDeliveryAmount(order);
  const invoiceTotal = postDispatch ? order.amountPayableBdt : order.totalBdt;

  return (
    <>
      <article className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-6 sm:p-10 print:max-w-none print:rounded-none print:border-0 print:bg-white print:p-0">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3 print:hidden">
          <Link
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={`/admin/orders/${order.id}`}
          >
            Back to order
          </Link>
          <OrderInvoicePrintButton autoPrint={autoPrint} />
        </div>

        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-border pb-6 print:border-black">
          <div>
            <p className="text-lg font-bold tracking-widest text-primary print:text-black">
              AARAJ
            </p>
            <h1 className="mt-5 text-3xl font-semibold tracking-tight">
              Invoice
            </h1>
          </div>
          <dl className="grid gap-2 text-right text-sm">
            <div>
              <dt className="text-muted-foreground print:text-gray-600">
                Order number
              </dt>
              <dd className="font-semibold">{order.reference}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground print:text-gray-600">
                Order date
              </dt>
              <dd>{formatDateTime(order.createdAt)}</dd>
            </div>
          </dl>
        </header>

        <section className="grid gap-6 border-b border-border py-6 sm:grid-cols-2 print:border-black">
          <div>
            <h2 className="text-sm font-semibold">Bill to</h2>
            <p className="mt-2">{order.address.recipientName}</p>
            <p className="text-sm text-muted-foreground print:text-gray-700">
              {order.address.phone}
            </p>
          </div>
          <div>
            <h2 className="text-sm font-semibold">Ship to</h2>
            <p className="mt-2">{deliveryAddress}</p>
            {order.address.instructions && (
              <p className="mt-1 text-sm text-muted-foreground print:text-gray-700">
                Delivery instructions: {order.address.instructions}
              </p>
            )}
          </div>
        </section>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="break-inside-avoid border-b border-border print:border-black">
                <th className="py-3 pr-3 font-semibold" scope="col">
                  Item
                </th>
                <th className="px-3 py-3 text-right font-semibold" scope="col">
                  Qty
                </th>
                <th className="px-3 py-3 text-right font-semibold" scope="col">
                  Unit price
                </th>
                <th className="py-3 pl-3 text-right font-semibold" scope="col">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {standaloneLines.map((line) => (
                <tr
                  className="break-inside-avoid border-b border-border print:border-gray-300"
                  key={line.variantId}
                >
                  <td className="py-3 pr-3">
                    <span className="font-medium">{line.productName}</span>
                    <span className="block text-muted-foreground print:text-gray-700">
                      {line.color} · {line.sizeLabel}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    {line.billedQuantity}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    <span className="grid justify-items-end">
                      <span>
                        {formatBdtPrice({ amountBdt: line.unitPriceBdt })}
                      </span>
                      {line.compareAtPriceBdt !== null &&
                        line.compareAtPriceBdt > line.unitPriceBdt && (
                          <del className="text-xs text-muted-foreground print:text-gray-700">
                            {formatBdtPrice({
                              amountBdt:
                                line.compareAtPriceBdt * line.billedQuantity,
                            })}
                          </del>
                        )}
                    </span>
                  </td>
                  <td className="py-3 pl-3 text-right tabular-nums">
                    {formatBdtPrice({ amountBdt: line.billedAmountBdt })}
                  </td>
                </tr>
              ))}
              {comboRows.map((line) => (
                <tr
                  className="break-inside-avoid border-b border-border print:border-gray-300"
                  key={line.key}
                >
                  <td className="py-3 pr-3">
                    <span className="font-medium">{line.productName}</span>
                    <span className="block text-muted-foreground print:text-gray-700">
                      {line.description}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    {line.quantity}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">
                    {formatBdtPrice({ amountBdt: line.unitPriceBdt })}
                  </td>
                  <td className="py-3 pl-3 text-right tabular-nums">
                    {formatBdtPrice({ amountBdt: line.grossAmountBdt })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="ml-auto grid max-w-sm gap-2 pt-6 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground print:text-gray-700">
              Subtotal
            </dt>
            <dd className="tabular-nums">
              {formatBdtPrice({ amountBdt: invoiceSubtotal })}
            </dd>
          </div>
          {invoiceDiscountBdt > 0 && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground print:text-gray-700">
                Discount
              </dt>
              <dd className="tabular-nums">
                −{formatBdtPrice({ amountBdt: invoiceDiscountBdt })}
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground print:text-gray-700">
              Delivery
            </dt>
            <dd className="tabular-nums">
              {formatBdtPrice({ amountBdt: invoiceDelivery })}
            </dd>
          </div>
          <div className="flex justify-between gap-4 border-t border-border pt-3 text-base font-semibold print:border-black">
            <dt>
              {postDispatch && order.advancePaidBdt === 0
                ? "COD amount due"
                : "Order total"}
            </dt>
            <dd className="tabular-nums">
              {formatBdtPrice({ amountBdt: invoiceTotal })}
            </dd>
          </div>
          {order.advancePaidBdt > 0 && (
            <>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground print:text-gray-700">
                  Advance paid
                </dt>
                <dd className="tabular-nums">
                  −{formatBdtPrice({ amountBdt: order.advancePaidBdt })}
                </dd>
              </div>
              <div className="flex justify-between gap-4 text-base font-semibold">
                <dt>COD amount due</dt>
                <dd className="tabular-nums">
                  {formatBdtPrice({ amountBdt: order.codAmountDueBdt })}
                </dd>
              </div>
            </>
          )}
          {postDispatch && order.collectedAmountBdt !== null && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground print:text-gray-700">
                Amount collected
                {order.collectionStatus === "discrepancy"
                  ? " · under reconciliation"
                  : ""}
              </dt>
              <dd className="tabular-nums">
                {formatBdtPrice({ amountBdt: order.collectedAmountBdt })}
              </dd>
            </div>
          )}
        </dl>

        <p className="mt-8 border-t border-border pt-4 text-sm text-muted-foreground print:border-black print:text-gray-700">
          Payment method: {formatOrderPaymentMethod(order)}
        </p>
      </article>
    </>
  );
}
