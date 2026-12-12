"use client";

import { useEffect, useId, useState } from "react";
import { CatalogProductPageSchema } from "@aaraj/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetchManagedProducts } from "@/features/catalog/catalog-client";
import { formatBdtPrice } from "@/lib/currency";

export type ProductChoice = { id: string; name: string };

export function OrderProductSearch({
  autoFocus = false,
  excludedProductId,
  initialQuery = "",
  label,
  onCancel,
  onChoose,
}: {
  autoFocus?: boolean;
  excludedProductId?: string;
  initialQuery?: string;
  label: string;
  onCancel?: () => void;
  onChoose: (product: ProductChoice) => void;
}) {
  const searchId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<{
    query: string;
    products: Array<ProductChoice & { priceBdt: number | null }>;
    failed: boolean;
  } | null>(null);
  const search = query.trim();
  const current = results?.query === search ? results : null;
  const products =
    current?.products.filter(({ id }) => id !== excludedProductId) ?? [];

  useEffect(() => {
    if (search.length < 2) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void fetchManagedProducts(
        { limit: 20, offset: 0, search, status: "published" },
        controller.signal,
      )
        .then(async (response) => {
          if (!response.ok) throw new Error();
          const page = CatalogProductPageSchema.parse(await response.json());
          if (controller.signal.aborted) return;
          setResults({
            query: search,
            products: page.products.map(({ id, name, price }) => ({
              id,
              name,
              priceBdt: price?.amountBdt ?? null,
            })),
            failed: false,
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setResults({ query: search, products: [], failed: true });
          }
        });
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [search]);

  return (
    <div className="grid min-w-0 gap-2">
      <label className="text-sm font-medium" htmlFor={searchId}>
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          autoComplete="off"
          autoFocus={autoFocus}
          id={searchId}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search products"
          type="search"
          value={query}
        />
        {onCancel && (
          <Button onClick={onCancel} type="button" variant="ghost">
            Cancel
          </Button>
        )}
      </div>
      {search.length >= 2 &&
        (!current ? (
          <p className="text-sm text-muted-foreground" role="status">
            Searching…
          </p>
        ) : current.failed ? (
          <p className="text-sm text-destructive" role="alert">
            Product search failed. Try again.
          </p>
        ) : products.length === 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            No other products found.
          </p>
        ) : (
          <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border border-border">
            {products.map((product) => (
              <li key={product.id}>
                <button
                  className="flex min-h-11 w-full items-center justify-between gap-4 px-3 py-2 text-left text-sm hover:bg-muted"
                  onClick={() =>
                    onChoose({ id: product.id, name: product.name })
                  }
                  type="button"
                >
                  <span>{product.name}</span>
                  {product.priceBdt !== null && (
                    <span className="shrink-0 text-muted-foreground">
                      {formatBdtPrice({ amountBdt: product.priceBdt })}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
