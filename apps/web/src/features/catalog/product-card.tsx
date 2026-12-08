import Image from "next/image";
import Link from "next/link";
import { ImageOff } from "lucide-react";
import type { CatalogPublishedProductListItem } from "@aaraj/contracts";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { OutOfStockStatus } from "@/features/catalog/out-of-stock-status";
import { ProductLinkStatus } from "@/features/catalog/product-link-status";
import { ProductPrice } from "@/features/catalog/product-price";

const PRODUCT_CARD_IMAGE_RATIO = "square";

export function ProductCardSkeleton() {
  return (
    <article className="flex h-full flex-col">
      <AspectRatio
        className="overflow-hidden bg-muted/30"
        ratio={PRODUCT_CARD_IMAGE_RATIO}
      >
        <Skeleton className="size-full rounded-none" />
      </AspectRatio>
      <div className="pt-4">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="mt-1 h-4 w-1/3" />
      </div>
    </article>
  );
}

export function ProductCard({
  product,
  headingLevel = "h2",
}: {
  product: CatalogPublishedProductListItem;
  headingLevel?: "h2" | "h3";
}) {
  const href = `/shop/products/${product.slug}`;
  const primaryImage = product.images[0];
  const hoverImage = product.images[1];
  const Heading = headingLevel;
  const soldOutBar = !product.inStock && (
    <span className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 justify-center bg-background/90 py-2.5">
      <OutOfStockStatus />
    </span>
  );

  return (
    <article className="flex h-full flex-col">
      {primaryImage ? (
        <Link
          aria-label={`View ${product.name}${product.inStock ? "" : ", out of stock"}`}
          className="group/image block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          href={href}
        >
          <AspectRatio
            className="overflow-hidden bg-muted/30"
            ratio={PRODUCT_CARD_IMAGE_RATIO}
          >
            <div
              className={product.inStock ? "size-full" : "size-full opacity-60"}
            >
              <Image
                alt={primaryImage.altText}
                className={`h-full w-full object-cover ${hoverImage ? "transition-opacity duration-300 motion-reduce:transition-none group-hover/image:opacity-0 group-focus-visible/image:opacity-0" : ""}`}
                height={primaryImage.card.height}
                src={primaryImage.card.src}
                unoptimized
                width={primaryImage.card.width}
              />
              {hoverImage && (
                <Image
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full object-cover opacity-0 transition-opacity duration-300 motion-reduce:transition-none group-hover/image:opacity-100 group-focus-visible/image:opacity-100"
                  height={hoverImage.card.height}
                  src={hoverImage.card.src}
                  unoptimized
                  width={hoverImage.card.width}
                />
              )}
            </div>
            {soldOutBar}
          </AspectRatio>
        </Link>
      ) : (
        <AspectRatio
          aria-label={`${product.name}: image unavailable`}
          className="grid place-items-center bg-muted/30 text-muted-foreground"
          ratio={PRODUCT_CARD_IMAGE_RATIO}
          role="img"
        >
          <ImageOff aria-hidden="true" className="size-8" />
          {soldOutBar}
        </AspectRatio>
      )}
      <div className="pt-4">
        <Link
          className="group/link rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          href={href}
        >
          <Heading className="line-clamp-2 text-xs font-medium uppercase leading-5 tracking-wide text-foreground group-hover/link:text-primary">
            {product.name}
          </Heading>
          {product.productType === "combo" && (
            <Badge className="mt-2" variant="outline">
              Combo
            </Badge>
          )}
          {product.matchedVariantPrice && (
            <p className="mt-1">
              <ProductPrice
                compareAtPrice={product.matchedVariantCompareAtPrice}
                price={product.matchedVariantPrice}
                startingAt={product.priceVaries}
              />
            </p>
          )}
          <ProductLinkStatus />
        </Link>
      </div>
    </article>
  );
}
