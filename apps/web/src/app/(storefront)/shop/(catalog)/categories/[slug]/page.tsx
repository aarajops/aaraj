import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CatalogCategorySlugSchema } from "@aaraj/contracts";
import { PublishedProductListing } from "@/app/(storefront)/_components/published-product-listing";
import {
  getStorefrontCategoryBySlug,
  catalogCanonical,
  parsePublishedCatalogPageQuery,
  type CatalogPageSearchParams,
} from "@/features/catalog/catalog-queries";
import {
  getStorefrontMetadataDefaults,
  getStorefrontShareImage,
} from "@/features/storefront/storefront-metadata";

type CategoryPageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<CatalogPageSearchParams>;
};

export async function generateMetadata({
  params,
  searchParams,
}: CategoryPageProps): Promise<Metadata> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const parsedSlug = CatalogCategorySlugSchema.safeParse(slug);
  if (!parsedSlug.success) notFound();

  const [result, defaults] = await Promise.all([
    getStorefrontCategoryBySlug(parsedSlug.data),
    getStorefrontMetadataDefaults(),
  ]);
  if (result.kind === "not-found") notFound();

  const category = result.kind === "found" ? result.category : null;
  const title = category
    ? `${category.name} | ${defaults.settings.siteName}`
    : `${slug.replaceAll("-", " ")} | ${defaults.settings.siteName}`;
  const description = category
    ? `Browse ${category.name} products from ${defaults.settings.siteName}.`
    : defaults.description;
  const canonical = catalogCanonical(
    `/shop/categories/${parsedSlug.data}`,
    query,
  );
  const image = category?.image
    ? {
        url: category.image.src,
        width: category.image.width,
        height: category.image.height,
        alt: `${category.name} category`,
      }
    : getStorefrontShareImage(defaults.settings);
  const hasFilters = [
    "audience",
    "category",
    "color",
    "size",
    "sort",
    "search",
    "minPriceBdt",
    "maxPriceBdt",
  ].some((key) => {
    const value = query[key as keyof CatalogPageSearchParams];
    return Array.isArray(value) ? value.some(Boolean) : Boolean(value);
  });
  const hasInvalidQuery = parsePublishedCatalogPageQuery(query) === null;

  return {
    title: { absolute: title },
    description,
    alternates: { canonical },
    ...(hasFilters ||
    hasInvalidQuery ||
    result.kind === "unavailable" ||
    result.publishedProductCount === 0
      ? { robots: { index: false, follow: true } }
      : {}),
    openGraph: {
      type: "website",
      siteName: defaults.settings.siteName,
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

export default async function StorefrontCategoryPage({
  params,
  searchParams,
}: CategoryPageProps) {
  const { slug } = await params;
  const parsedSlug = CatalogCategorySlugSchema.safeParse(slug);
  if (!parsedSlug.success) notFound();
  const category = await getStorefrontCategoryBySlug(parsedSlug.data);
  if (category.kind === "not-found") notFound();

  const name = slug.replaceAll("-", " ");

  return (
    <PublishedProductListing
      categorySlug={parsedSlug.data}
      pathname={`/shop/categories/${parsedSlug.data}`}
      resolvedCategory={category}
      searchParams={searchParams}
      title={name}
    />
  );
}
