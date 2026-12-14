import {
  API_V1_BASE_PATH,
  CatalogPublishedProductPageSchema,
  type CatalogPublishedProductListQuery,
} from "@aaraj/contracts";

export function productParams(query: CatalogPublishedProductListQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, String(item));
    }
  }
  return params;
}

export function productPageHref(
  pathname: string,
  query: CatalogPublishedProductListQuery,
  offset: number,
) {
  const params = productParams({ ...query, offset });
  // Categories are already part of the path. Keep default sorts out of indexed URLs.
  if (pathname.startsWith("/shop/categories/")) params.delete("category");
  if (
    query.sort === (pathname === "/shop/new" ? "newest" : "updated-descending")
  ) {
    params.delete("sort");
  }
  if (!offset) params.delete("offset");
  return `${pathname}?${params}`;
}

export async function fetchPublishedProducts(
  query: CatalogPublishedProductListQuery,
  { origin = "", signal }: { origin?: string; signal?: AbortSignal } = {},
) {
  try {
    const response = await fetch(
      `${origin}${API_V1_BASE_PATH}/catalog/products?${productParams(query)}`,
      { cache: "no-store", signal },
    );
    if (!response.ok) return null;

    const result = CatalogPublishedProductPageSchema.safeParse(
      await response.json(),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
