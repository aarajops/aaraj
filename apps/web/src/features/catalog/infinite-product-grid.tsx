"use client";

import Link from "next/link";
import { memo, useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  CatalogPublishedProductListQuery,
  CatalogPublishedProductPage,
} from "@aaraj/contracts";
import { buttonVariants } from "@/components/ui/button";
import { ProductCard } from "./product-card";
import { fetchPublishedProducts, productPageHref } from "./published-products";

const GridCard = memo(ProductCard);

// Back/forward reuses the original page object. Restore its height before
// Next scrolls, and let the router release the appended cards with that page.
const restoredPages = new WeakMap<
  CatalogPublishedProductPage,
  CatalogPublishedProductPage
>();

export function InfiniteProductGrid({
  page,
  query,
  pathname,
  className,
  label,
  headingLevel,
}: {
  page: CatalogPublishedProductPage;
  query: CatalogPublishedProductListQuery;
  pathname: string;
  className: string;
  label?: string;
  headingLevel?: "h2" | "h3";
}) {
  const [results, setResults] = useState(() => restoredPages.get(page) ?? page);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const request = useRef<AbortController | null>(null);
  const more = useRef<HTMLAnchorElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | null>(null);
  const { products, nextOffset, hasMore } = results;

  async function loadMore(manual: boolean) {
    if (nextOffset === null || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    const next = await fetchPublishedProducts(
      { ...query, offset: nextOffset },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    request.current = null;
    if (
      !next ||
      next.offset !== nextOffset ||
      (next.nextOffset !== null && next.nextOffset <= nextOffset)
    ) {
      setStatus("error");
      return;
    }

    // Catalog edits can move a product across an offset boundary.
    const seen = new Set(products.map((product) => product.id));
    const added = next.products.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (manual && added.length && document.activeElement === more.current) {
      focusIndex.current = products.length;
    }
    const updated = { ...next, products: [...products, ...added] };
    restoredPages.set(page, updated);
    setResults(updated);
    setStatus("idle");
  }

  useEffect(() => {
    if (focusIndex.current !== null) {
      list.current?.children[focusIndex.current]?.querySelector("a")?.focus();
      focusIndex.current = null;
    }
  }, [products]);

  const onApproach = useEffectEvent(() => {
    if (status === "idle" && document.activeElement !== more.current) {
      void loadMore(false);
    }
  });

  useEffect(() => {
    const link = more.current;
    if (!link || typeof IntersectionObserver === "undefined") return;
    // Observe once. Short pages must not keep requesting while the link stays visible.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onApproach();
      },
      { rootMargin: "0px 0px 400px" },
    );
    observer.observe(link);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  return (
    <>
      <ul
        ref={list}
        aria-label={label}
        aria-busy={status === "loading"}
        className={className}
      >
        {products.map((product) => (
          <li className="min-w-0" key={product.id}>
            <GridCard product={product} headingLevel={headingLevel} />
          </li>
        ))}
      </ul>
      <p
        role="status"
        className={
          status === "error" || (hasMore && nextOffset === null)
            ? "mt-5 text-center text-sm text-warning"
            : "sr-only"
        }
      >
        {status === "error"
          ? "Couldn’t load more products."
          : status === "loading"
            ? "Loading more products"
            : hasMore && nextOffset === null
              ? "More products are available. Narrow your search to see them."
              : `${products.length} products shown`}
      </p>
      {nextOffset !== null && (
        <div className="mt-8 text-center">
          <Link
            prefetch={false}
            ref={more}
            className={buttonVariants({ variant: "outline", size: "lg" })}
            rel="next"
            href={productPageHref(pathname, query, nextOffset)}
            aria-disabled={status === "loading"}
            onNavigate={(event) => {
              event.preventDefault();
              void loadMore(true);
            }}
          >
            {status === "loading"
              ? "Loading…"
              : status === "error"
                ? "Try again"
                : "Load more products"}
          </Link>
        </div>
      )}
    </>
  );
}
