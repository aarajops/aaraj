import type { Metadata } from "next";
import { PublishedProductListing } from "@/app/(storefront)/_components/published-product-listing";
import {
  catalogCanonical,
  type CatalogPageSearchParams,
} from "@/features/catalog/catalog-queries";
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
  const canonical = catalogCanonical("/shop/new", query);
  const title = `${settings.siteName} | New arrivals`;
  const description = `Discover the latest arrivals from ${settings.siteName}.`;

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

export default function NewArrivals({
  searchParams,
}: {
  searchParams: Promise<CatalogPageSearchParams>;
}) {
  return (
    <PublishedProductListing
      pathname="/shop/new"
      searchParams={searchParams}
      sort="newest"
      title="New arrivals"
    />
  );
}
