import type { Metadata } from "next";
import Link from "next/link";
import {
  AdminPageHeader,
  adminPageLinkClassName,
} from "@/components/admin/admin-page-header";
import { OrderIdSchema } from "@aaraj/contracts";
import { ManualOrderForm } from "@/features/orders/manual-order-form";
import { getManagedOrder } from "@/features/orders/orders-queries";
import {
  getInitialAccess,
  getInitialSession,
} from "@/features/auth/auth-session";

export const metadata: Metadata = {
  title: "Create Order",
  description: "Create a confirmed COD Order from the admin panel.",
};

export default async function AdminCreateOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ exchange?: string | string[] }>;
}) {
  const [session, access, { exchange }] = await Promise.all([
    getInitialSession(),
    getInitialAccess(),
    searchParams,
  ]);
  const canManageOrders =
    access?.permissions.includes("orders.manage") ?? false;
  const exchangeId = OrderIdSchema.safeParse(exchange);
  const exchangeResult =
    canManageOrders && exchangeId.success
      ? await getManagedOrder(exchangeId.data)
      : null;
  const exchangeFrom =
    exchangeResult && "value" in exchangeResult ? exchangeResult.value : null;
  const exchangeUnavailable =
    canManageOrders &&
    exchange !== undefined &&
    (exchangeFrom?.exchangeableBdt ?? 0) === 0;
  const title = exchangeUnavailable
    ? "This order cannot be exchanged"
    : canManageOrders
      ? null
      : session
        ? "Order management access required"
        : "Sign in to continue";

  return (
    <div>
      <AdminPageHeader
        title={
          exchangeFrom
            ? `Exchange for ${exchangeFrom.reference}`
            : "Create Order"
        }
        description="Create a confirmed cash on delivery Order for a customer or guest. Current catalog prices and delivery charges are checked before confirmation."
        backLink={
          <Link className={adminPageLinkClassName} href="/admin/orders">
            ← Orders
          </Link>
        }
      />
      {title ? (
        <section
          className="mt-6 rounded-xl border border-border p-5"
          role="alert"
        >
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {!session
              ? "Sign in with an Aaraj staff account to create Orders."
              : exchangeUnavailable
                ? "Only a delivered order with a paid amount left can be exchanged."
                : "Your account cannot create customer Orders."}
          </p>
        </section>
      ) : (
        <div className="mt-6">
          <ManualOrderForm exchangeFrom={exchangeFrom} />
        </div>
      )}
    </div>
  );
}
