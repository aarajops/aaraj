import type { ReactNode } from "react";
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";

function LoadingRegion({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div aria-busy="true" role="status">
      <span className="sr-only">Loading {label}…</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

function CheckoutStepSkeleton({
  children,
  step,
  title,
}: {
  children: ReactNode;
  step: number;
  title: string;
}) {
  return (
    <section className="grid content-start gap-5">
      <h2 className="flex items-center gap-3 text-xl font-semibold">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-primary-foreground">
          {step}
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function FieldSkeleton({ tall = false }: { tall?: boolean }) {
  return (
    <div className="grid gap-2">
      <Skeleton className="h-4 w-28" />
      <Skeleton
        className={`w-full rounded-lg border border-input bg-muted/50 ${tall ? "h-16" : "h-10"}`}
      />
    </div>
  );
}

function CheckoutFormSkeleton() {
  return (
    <div className="grid content-start gap-10">
      <CheckoutStepSkeleton step={1} title="Contact">
        <FieldSkeleton />
        <FieldSkeleton />
      </CheckoutStepSkeleton>
      <CheckoutStepSkeleton step={2} title="Delivery">
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldSkeleton />
          <FieldSkeleton />
        </div>
        <FieldSkeleton tall />
      </CheckoutStepSkeleton>
      <CheckoutStepSkeleton step={3} title="Payment">
        <Skeleton className="h-18 w-full rounded-lg" />
      </CheckoutStepSkeleton>
    </div>
  );
}

function CheckoutSummarySkeleton() {
  return (
    <aside className="border-t border-border pt-6 lg:sticky lg:top-6 lg:self-start lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
      <h2 className="text-xl font-semibold">Order summary</h2>
      <ul className="mt-4 divide-y divide-border">
        {[0, 1].map((line) => (
          <li className="flex gap-3 py-4" key={line}>
            <Skeleton className="size-16 shrink-0 rounded-md" />
            <div className="grid min-w-0 flex-1 content-start gap-2">
              <div className="flex justify-between gap-3">
                <Skeleton className="h-4 w-full max-w-40" />
                <Skeleton className="h-4 w-14" />
              </div>
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-28 rounded-lg" />
            </div>
          </li>
        ))}
      </ul>
      <dl className="grid gap-3 border-t border-border pt-4">
        {[0, 1].map((row) => (
          <div className="flex justify-between gap-4" key={row}>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-border pt-4">
          <Skeleton className="h-5 w-36 max-w-full" />
          <Skeleton className="h-5 w-20" />
        </div>
      </dl>
      <Skeleton className="mt-5 h-11 w-full rounded-lg" />
    </aside>
  );
}

export function CheckoutPageSkeleton() {
  return (
    <main className="bg-background px-5 py-8 text-foreground sm:py-12">
      <div className="mx-auto max-w-6xl">
        <div className="flex items-baseline justify-between gap-4">
          <h1 className="text-3xl font-semibold tracking-tight">Checkout</h1>
          <Link className="text-sm text-primary hover:underline" href="/shop">
            Continue shopping
          </Link>
        </div>
        <LoadingRegion label="checkout">
          <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)] lg:gap-12">
            <CheckoutFormSkeleton />
            <CheckoutSummarySkeleton />
          </div>
        </LoadingRegion>
      </div>
    </main>
  );
}

export function CustomerOrderDetailsSkeleton() {
  return (
    <LoadingRegion label="order details">
      <header className="border-b border-border pb-6">
        <Skeleton className="h-4 w-14" />
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Skeleton className="h-9 w-48 max-w-full" />
          <Skeleton className="h-6 w-24 rounded-full" />
        </div>
        <div className="mt-3 grid gap-2">
          <Skeleton className="h-4 w-full max-w-xl" />
          <Skeleton className="h-4 w-4/5 max-w-lg" />
        </div>
        <Skeleton className="mt-4 h-4 w-40" />
      </header>

      <section className="py-6">
        <Skeleton className="h-4 w-12" />
        <ul className="mt-3 divide-y divide-border border-y border-border">
          {[0, 1].map((line) => (
            <li
              className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 py-3"
              key={line}
            >
              <div className="grid gap-2">
                <Skeleton className="h-4 w-40 max-w-full" />
                <Skeleton className="h-3 w-32" />
              </div>
              <Skeleton className="h-4 w-16" />
            </li>
          ))}
        </ul>
      </section>

      <section className="border-t border-border py-6">
        <Skeleton className="h-4 w-16" />
        <div className="mt-3 grid gap-2">
          {[0, 1].map((row) => (
            <div className="flex justify-between gap-4" key={row}>
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-4 w-24" />
            </div>
          ))}
        </div>
        <div className="mt-3 flex justify-between gap-4 border-t border-border pt-3">
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-full max-w-sm" />
          </div>
          <Skeleton className="h-4 w-20" />
        </div>
      </section>

      <section className="border-t border-border py-6">
        <Skeleton className="h-4 w-28" />
        <div className="mt-3 grid gap-2">
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="h-4 w-full max-w-lg" />
          <Skeleton className="h-4 w-3/4 max-w-md" />
        </div>
      </section>

      <footer className="border-t border-border py-6">
        <Skeleton className="h-4 w-32" />
      </footer>
    </LoadingRegion>
  );
}
