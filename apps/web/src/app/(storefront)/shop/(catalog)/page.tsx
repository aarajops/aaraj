import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { CatalogCategorySlugSchema } from "@aaraj/contracts";
import {
  catalogCanonical,
  parsePublishedCatalogPageQuery,
  type CatalogPageSearchParams,
} from "@/features/catalog/catalog-queries";
import { PublishedProductListing } from "@/app/(storefront)/_components/published-product-listing";
import { getStorefrontMetadataDefaults } from "@/features/storefront/storefront-metadata";

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<CatalogPageSearchParams>;
}): Promise<Metadata> {
  const [{ settings, image }, query] = await Promise.all([
    getStorefrontMetadataDefaults(),
    searchParams,
  ]);
  const canonical = catalogCanonical("/shop", query);
  const title = `${settings.siteName} | Products`;
  const description = `Explore products in the ${settings.siteName} catalog.`;

  return {
    title: { absolute: title },
    description,
    alternates: { canonical },
    openGraph: {
      type: "website",
      siteName: settings.siteName,
      title,
      description,
      url: canonical,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

export default async function Products({
  searchParams,
}: {
  searchParams: Promise<CatalogPageSearchParams>;
}) {
  const query = await searchParams;
  const parsedQuery = parsePublishedCatalogPageQuery(query);
  const category = CatalogCategorySlugSchema.safeParse(parsedQuery?.category);

  if (category.success) {
    const filters = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (key === "category" || value === undefined) continue;
      for (const entry of Array.isArray(value) ? value : [value]) {
        filters.append(key, entry);
      }
    }
    const search = filters.toString();
    const href = `/shop/categories/${category.data}`;
    permanentRedirect(search ? `${href}?${search}` : href);
  }

  return (
    <PublishedProductListing
      pathname="/shop"
      searchParams={searchParams}
      title="Products"
    />
  );
}
