import Link from "next/link";
import type { OrderCustomerHistory } from "@aaraj/contracts";

export function CustomerHistoryNote({
  history,
}: {
  history: OrderCustomerHistory | null;
}) {
  if (!history) return null;
  const summary = [
    history.deliveredCount > 0 && `${history.deliveredCount} delivered`,
    history.returnedCount > 0 && `${history.returnedCount} returned or failed`,
    history.cancelledCount > 0 && `${history.cancelledCount} cancelled`,
  ].filter(Boolean);
  if (summary.length === 0 && history.openOrders.length === 0) return null;

  return (
    <div className="grid gap-1 text-sm">
      {summary.length > 0 && (
        <p
          className={
            history.returnedCount > 0
              ? "text-amber-800 dark:text-amber-200"
              : "text-muted-foreground"
          }
        >
          Earlier orders on this phone: {summary.join(" · ")}
        </p>
      )}
      {history.openOrders.length > 0 && (
        <p className="text-amber-800 dark:text-amber-200">
          Other open orders on this phone:{" "}
          {history.openOrders.slice(0, 5).map((order, index) => (
            <span key={order.id}>
              {index > 0 && ", "}
              <Link
                className="underline underline-offset-4"
                href={`/admin/orders/${order.id}`}
                target="_blank"
              >
                {order.reference}
              </Link>
            </span>
          ))}
          {history.openOrders.length > 5 &&
            ` and ${history.openOrders.length - 5} more`}
        </p>
      )}
    </div>
  );
}
