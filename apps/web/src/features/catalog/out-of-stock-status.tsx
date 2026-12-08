export function OutOfStockStatus() {
  return (
    <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
      <span
        aria-hidden="true"
        className="size-2.5 rounded-full bg-destructive ring-4 ring-destructive/20"
      />
      Out of stock
    </span>
  );
}
