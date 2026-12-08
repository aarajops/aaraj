import {
  CURRENCY,
  type CatalogPrice,
  type CatalogProductDetail,
} from "@aaraj/contracts";

// Field names and value formats follow Meta's catalog reference:
// https://developers.facebook.com/documentation/ads-commerce/catalog/reference
// Row ids must equal the item_id the storefront sends in ecommerce events,
// so Meta can match pixel and Conversions API events to catalog items.
const COLUMNS = [
  "id",
  "item_group_id",
  "title",
  "description",
  "availability",
  "condition",
  "price",
  "sale_price",
  "link",
  "image_link",
  "brand",
  "color",
  "size",
] as const;

type MetaCatalogRow = Record<(typeof COLUMNS)[number], string>;

/** Meta rejects catalog images smaller than 500 x 500 pixels. */
const MIN_IMAGE_SIZE = 500;

export function buildMetaCatalogCsv(
  products: readonly CatalogProductDetail[],
  options: { origin: string; brand: string },
): string {
  const rows = products.flatMap((product) => toRows(product, options));
  return `${[
    COLUMNS.join(","),
    ...rows.map((row) =>
      COLUMNS.map((column) => csvField(row[column])).join(","),
    ),
  ].join("\n")}\n`;
}

function toRows(
  product: CatalogProductDetail,
  { origin, brand }: { origin: string; brand: string },
): MetaCatalogRow[] {
  const productUrl = new URL(`/shop/products/${product.slug}`, origin);
  const shared = {
    title: product.name,
    description: collapseWhitespace(product.description ?? product.name),
    condition: "new",
    brand,
  };
  const images = product.images.filter(
    ({ detail }) =>
      detail.width >= MIN_IMAGE_SIZE && detail.height >= MIN_IMAGE_SIZE,
  );

  if (product.productType === "combo") {
    const image = images[0];
    if (!product.combo || !image) return [];
    return [
      {
        ...shared,
        id: product.id,
        item_group_id: "",
        availability: availability(product.inStock),
        ...prices(product.combo.price, product.compareAtPrice),
        link: productUrl.toString(),
        image_link: jpegImageUrl(image.detail.src, origin),
        color: "",
        size: "",
      },
    ];
  }

  // Same image fallback as the product page's structured data.
  const productWideImage =
    images.find(({ variantId }) => variantId === null) ?? images[0];
  return product.variants.flatMap((variant) => {
    const image =
      images.find(({ variantId }) => variantId === variant.id) ??
      productWideImage;
    if (!image) return [];
    const link = new URL(productUrl);
    link.searchParams.set("color", variant.color);
    link.searchParams.set("size", variant.sizeLabel);
    return [
      {
        ...shared,
        id: variant.id,
        item_group_id: product.id,
        availability: availability(variant.inStock),
        ...prices(variant.price, variant.compareAtPrice),
        link: link.toString(),
        image_link: jpegImageUrl(image.detail.src, origin),
        color: variant.color,
        size: sizeValue(variant.sizeLabel),
      },
    ];
  });
}

function availability(inStock: boolean): string {
  return inStock ? "in stock" : "out of stock";
}

/** Meta wants the full price in `price` and a strictly lower `sale_price`. */
function prices(price: CatalogPrice, regularPrice: CatalogPrice | null) {
  return regularPrice && regularPrice.amountBdt > price.amountBdt
    ? { price: money(regularPrice), sale_price: money(price) }
    : { price: money(price), sale_price: "" };
}

function money({ amountBdt }: CatalogPrice): string {
  return `${amountBdt.toFixed(2)} ${CURRENCY}`;
}

/** Meta accepts only JPEG or PNG; the media route serves a JPEG twin. */
function jpegImageUrl(webpPath: string, origin: string): string {
  return new URL(webpPath.replace(/\.webp$/, ".jpg"), origin).toString();
}

/** Meta asks not to include the word "size" in the size value. */
function sizeValue(sizeLabel: string): string {
  return collapseWhitespace(sizeLabel.replace(/\bsize\b/gi, "")) || sizeLabel;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function csvField(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
