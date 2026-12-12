import {
  BadRequestException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type {
  CatalogCombo,
  CatalogComboConfigurationInput,
  CatalogComboThumbnail,
} from "@aaraj/contracts";
import {
  API_V1_BASE_PATH,
  CatalogMediaDerivativesSchema,
  MAX_CART_QUANTITY_PER_VARIANT,
  MAX_CATALOG_PRODUCT_MEDIA,
} from "@aaraj/contracts";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AuditTransaction } from "../platform/audit/audit.types.js";
import {
  catalogCombo,
  catalogComboComponent,
  catalogProduct,
  catalogProductMedia,
  catalogProductVariant,
} from "./catalog-schema.js";
import { inventoryStockBalance } from "../inventory/inventory-schema.js";

export async function validateComboConfiguration(
  transaction: AuditTransaction,
  comboProductId: string,
  input: CatalogComboConfigurationInput,
): Promise<void> {
  if (
    input.selectionMode === "fixed_combo" &&
    input.itemCount !== input.components.length
  ) {
    throw new BadRequestException(
      "A fixed combo must include every listed item.",
    );
  }
  const productIds = input.components.map(({ productId }) => productId);
  const products = await transaction
    .select({
      id: catalogProduct.id,
      name: catalogProduct.name,
      productType: catalogProduct.productType,
    })
    .from(catalogProduct)
    .where(inArray(catalogProduct.id, productIds));
  const productById = new Map(products.map((product) => [product.id, product]));
  const variantsByProduct = await loadComponentVariantRows(
    transaction,
    productIds,
  );

  for (const [index, component] of input.components.entries()) {
    if (component.productId === comboProductId) {
      throw new BadRequestException("A combo cannot contain itself.");
    }
    const product = productById.get(component.productId);
    const variants = variantsByProduct.get(component.productId) ?? [];
    if (!product || product.productType !== "single") {
      throw new BadRequestException(
        `Component ${index + 1} must be an existing single product.`,
      );
    }
    if (variants.length === 0) {
      throw new BadRequestException(
        `${product.name} must have at least one active, priced variant.`,
      );
    }
    if (
      input.selectionMode === "fixed_combo" &&
      !variants.some(
        ({ color }) => normalize(color) === normalize(component.fixedColor!),
      )
    ) {
      throw new BadRequestException(
        `The fixed color for ${product.name} has no active variants.`,
      );
    }
  }

  if (input.selectionMode === "fixed_combo") {
    const sharedSizes = input.components.reduce<Set<string> | null>(
      (current, component) => {
        const variants = variantsByProduct
          .get(component.productId)!
          .filter(
            ({ color }) =>
              input.selectionMode !== "fixed_combo" ||
              normalize(color) === normalize(component.fixedColor!),
          );
        const sizes = new Set(
          variants.map(({ sizeLabel }) => normalize(sizeLabel)),
        );
        return current === null
          ? sizes
          : new Set([...current].filter((size) => sizes.has(size)));
      },
      null,
    );
    if (!sharedSizes?.size) {
      throw new BadRequestException(
        "Every fixed combo item must have at least one shared size.",
      );
    }
  }
}

export async function loadCombo(
  transaction: AuditTransaction,
  productId: string,
  includeThumbnails = false,
): Promise<CatalogCombo | null> {
  const combos = await loadCombos(transaction, [productId], includeThumbnails);
  return combos.get(productId) ?? null;
}

export async function loadCombos(
  transaction: AuditTransaction,
  productIds: readonly string[],
  includeThumbnails = false,
): Promise<Map<string, CatalogCombo>> {
  if (productIds.length === 0) return new Map();
  const combos = await transaction
    .select({
      productId: catalogCombo.productId,
      revision: catalogCombo.revision,
      selectionMode: catalogCombo.selectionMode,
      itemCount: catalogCombo.itemCount,
      priceBdt: catalogCombo.priceBdt,
      compareAtPriceBdt: catalogCombo.compareAtPriceBdt,
    })
    .from(catalogCombo)
    .innerJoin(catalogProduct, eq(catalogProduct.id, catalogCombo.productId))
    .where(inArray(catalogCombo.productId, [...productIds]));
  if (combos.length === 0) return new Map();

  const componentRows = await transaction
    .select({
      id: catalogComboComponent.id,
      comboProductId: catalogComboComponent.comboProductId,
      productId: catalogComboComponent.productId,
      productName: catalogProduct.name,
      fixedColor: catalogComboComponent.fixedColor,
      sortOrder: catalogComboComponent.sortOrder,
    })
    .from(catalogComboComponent)
    .innerJoin(
      catalogProduct,
      eq(catalogProduct.id, catalogComboComponent.productId),
    )
    .where(inArray(catalogComboComponent.comboProductId, [...productIds]))
    .orderBy(
      asc(catalogComboComponent.comboProductId),
      asc(catalogComboComponent.sortOrder),
    );
  const componentProductIds = [
    ...new Set(componentRows.map(({ productId }) => productId)),
  ];
  const variantsByProduct = await loadComponentVariantRows(
    transaction,
    componentProductIds,
  );
  const thumbnailsByProduct = includeThumbnails
    ? await loadComponentThumbnails(transaction, componentProductIds)
    : new Map<string, CatalogComboThumbnail[]>();
  const componentsByCombo = new Map<string, typeof componentRows>();
  for (const component of componentRows) {
    const rows = componentsByCombo.get(component.comboProductId) ?? [];
    rows.push(component);
    componentsByCombo.set(component.comboProductId, rows);
  }
  return new Map(
    combos.map((combo) => [
      combo.productId,
      {
        selectionMode: combo.selectionMode,
        itemCount: combo.itemCount,
        price: { amountBdt: combo.priceBdt },
        compareAtPrice:
          combo.compareAtPriceBdt === null
            ? null
            : { amountBdt: combo.compareAtPriceBdt },
        revision: combo.revision,
        components: (componentsByCombo.get(combo.productId) ?? []).map(
          (component) => ({
            id: component.id,
            productId: component.productId,
            productName: component.productName,
            fixedColor: component.fixedColor,
            ...(includeThumbnails
              ? {
                  thumbnails:
                    thumbnailsByProduct.get(component.productId) ?? [],
                }
              : {}),
            variants: (variantsByProduct.get(component.productId) ?? []).map(
              (variant) => ({
                variantId: variant.id,
                color: variant.color,
                sizeLabel: variant.sizeLabel,
                price: { amountBdt: variant.priceBdt },
                compareAtPrice:
                  variant.compareAtPriceBdt === null
                    ? null
                    : { amountBdt: variant.compareAtPriceBdt },
                inStock: variant.inStock,
                availableQuantity: variant.availableQuantity,
              }),
            ),
          }),
        ),
      },
    ]),
  );
}

export async function loadComponentThumbnails(
  transaction: Pick<AuditTransaction, "select">,
  productIds: readonly string[],
): Promise<Map<string, CatalogComboThumbnail[]>> {
  const thumbnailsByProduct = new Map<string, CatalogComboThumbnail[]>();
  if (productIds.length === 0) return thumbnailsByProduct;

  const rows = await transaction
    .select({
      id: catalogProductMedia.id,
      productId: catalogProductMedia.productId,
      variantId: catalogProductMedia.variantId,
      variantColor: catalogProductVariant.color,
      altText: catalogProductMedia.altText,
      derivatives: catalogProductMedia.derivatives,
    })
    .from(catalogProductMedia)
    .innerJoin(
      catalogProduct,
      eq(catalogProduct.id, catalogProductMedia.productId),
    )
    .leftJoin(
      catalogProductVariant,
      eq(catalogProductVariant.id, catalogProductMedia.variantId),
    )
    .where(
      and(
        inArray(catalogProductMedia.productId, [...productIds]),
        eq(catalogProductMedia.status, "ready"),
        eq(catalogProduct.isPublished, true),
        or(
          isNull(catalogProductMedia.variantId),
          eq(catalogProductVariant.isActive, true),
        ),
      ),
    )
    .orderBy(asc(catalogProductMedia.sortOrder), asc(catalogProductMedia.id));

  const seenColorsByProduct = new Map<string, Set<string>>();
  for (const row of rows) {
    const derivatives = CatalogMediaDerivativesSchema.safeParse(
      row.derivatives,
    );
    const card = derivatives.success
      ? derivatives.data.find(({ rendition }) => rendition === "card")
      : null;
    if (!card) continue;

    const color = row.variantId === null ? null : row.variantColor;
    const colorKey = color === null ? "\u0000" : normalize(color);
    const seenColors = seenColorsByProduct.get(row.productId) ?? new Set();
    if (seenColors.has(colorKey)) continue;

    const thumbnails = thumbnailsByProduct.get(row.productId) ?? [];
    if (thumbnails.length >= MAX_CATALOG_PRODUCT_MEDIA) continue;
    thumbnails.push({
      color,
      altText: row.altText,
      card: {
        src: `${API_V1_BASE_PATH}/catalog/media/${row.id}/card/${card.sha256}.webp`,
        width: card.width,
        height: card.height,
      },
    });
    seenColors.add(colorKey);
    seenColorsByProduct.set(row.productId, seenColors);
    thumbnailsByProduct.set(row.productId, thumbnails);
  }

  return thumbnailsByProduct;
}

export function comboHasAvailableSet(combo: CatalogCombo): boolean {
  if (combo.selectionMode === "fixed_combo") {
    const sharedSizes = new Set(
      combo.components[0]?.variants
        .filter(
          (variant) =>
            variant.availableQuantity > 0 &&
            normalize(variant.color) ===
              normalize(combo.components[0]!.fixedColor!),
        )
        .map(({ sizeLabel }) => normalize(sizeLabel)) ?? [],
    );
    return [...sharedSizes].some((size) =>
      hasAvailableFixedSetAtSize(combo, size),
    );
  }
  if (combo.selectionMode === "mix_sizes_and_colors") {
    return (
      combo.components.reduce(
        (total, component) =>
          total +
          component.variants.reduce(
            (sum, variant) => sum + variant.availableQuantity,
            0,
          ),
        0,
      ) >= combo.itemCount
    );
  }
  const availableBySize = new Map<string, number>();
  for (const component of combo.components) {
    for (const variant of component.variants) {
      const size = normalize(variant.sizeLabel);
      availableBySize.set(
        size,
        (availableBySize.get(size) ?? 0) + variant.availableQuantity,
      );
    }
  }
  return [...availableBySize.values()].some(
    (quantity) => quantity >= combo.itemCount,
  );
}

function hasAvailableFixedSetAtSize(
  combo: CatalogCombo,
  normalizedSize: string,
): boolean {
  const demandByVariant = new Map<
    string,
    { demand: number; availableQuantity: number }
  >();
  for (const component of combo.components) {
    const variant = component.variants.find(
      (candidate) =>
        normalize(candidate.sizeLabel) === normalizedSize &&
        normalize(candidate.color) === normalize(component.fixedColor ?? ""),
    );
    if (!variant) return false;
    const current = demandByVariant.get(variant.variantId);
    demandByVariant.set(variant.variantId, {
      demand: (current?.demand ?? 0) + 1,
      availableQuantity: variant.availableQuantity,
    });
  }
  return [...demandByVariant.values()].every(
    ({ demand, availableQuantity }) => demand <= availableQuantity,
  );
}

export function limitComboAvailabilityForStorefront(
  combo: CatalogCombo,
): CatalogCombo {
  return {
    ...combo,
    components: combo.components.map((component) => ({
      ...component,
      variants: component.variants.map((variant) => ({
        ...variant,
        availableQuantity: Math.min(variant.availableQuantity, combo.itemCount),
      })),
    })),
  };
}

export function assertComboSelections(
  combo: CatalogCombo,
  selections: readonly { componentId: string; variantId: string }[],
  comboQuantity = 1,
): Array<{ componentId: string; selectionIndex: number; variantId: string }> {
  if (selections.length !== combo.itemCount) {
    throw new UnprocessableEntityException(
      `Choose exactly ${combo.itemCount} items for this combo.`,
      { errorCode: "COMBO_SELECTION_INCOMPLETE" },
    );
  }
  const selectedPerComponent = new Map<string, number>();
  const selected = selections.map((selection, selectionIndex) => {
    const component = combo.components.find(
      ({ id }) => id === selection.componentId,
    );
    if (!component) {
      throw new UnprocessableEntityException(
        "Choose products that are included in this combo.",
        { errorCode: "COMBO_SELECTION_INVALID" },
      );
    }
    const variant = component.variants.find(
      (candidate) => candidate.variantId === selection.variantId,
    );
    if (!variant) {
      throw new UnprocessableEntityException(
        "A selected combo variant is no longer available.",
        { errorCode: "COMBO_VARIANT_UNAVAILABLE" },
      );
    }
    selectedPerComponent.set(
      component.id,
      (selectedPerComponent.get(component.id) ?? 0) + 1,
    );
    if (
      combo.selectionMode === "fixed_combo" &&
      normalize(variant.color) !== normalize(component.fixedColor!)
    ) {
      throw new UnprocessableEntityException(
        "This combo component has a fixed color.",
        { errorCode: "COMBO_SELECTION_INVALID" },
      );
    }
    return { component, variant, selectionIndex };
  });
  if (combo.selectionMode === "fixed_combo") {
    if (
      selectedPerComponent.size !== combo.components.length ||
      combo.components.some(
        (component) => selectedPerComponent.get(component.id) !== 1,
      )
    ) {
      throw new UnprocessableEntityException(
        "Choose each fixed combo item exactly once.",
        { errorCode: "COMBO_SELECTION_INVALID" },
      );
    }
  }
  const selectedQuantityByVariant = new Map<
    string,
    { quantity: number; availableQuantity: number }
  >();
  for (const { variant } of selected) {
    const current = selectedQuantityByVariant.get(variant.variantId);
    selectedQuantityByVariant.set(variant.variantId, {
      quantity: (current?.quantity ?? 0) + 1,
      availableQuantity: variant.availableQuantity,
    });
  }
  if (
    [...selectedQuantityByVariant.values()].some(
      ({ quantity, availableQuantity }) =>
        quantity * comboQuantity > MAX_CART_QUANTITY_PER_VARIANT ||
        quantity * comboQuantity > availableQuantity,
    )
  ) {
    throw new UnprocessableEntityException(
      "The selected quantities exceed available stock.",
      { errorCode: "COMBO_VARIANT_UNAVAILABLE" },
    );
  }
  if (combo.selectionMode !== "mix_sizes_and_colors") {
    const sizes = new Set(
      selected.map(({ variant }) => normalize(variant.sizeLabel)),
    );
    if (sizes.size !== 1) {
      throw new UnprocessableEntityException(
        "Choose the same size for every combo component.",
        { errorCode: "COMBO_SIZE_MISMATCH" },
      );
    }
  }
  return selected.map(({ component, variant, selectionIndex }) => ({
    componentId: component.id,
    selectionIndex,
    variantId: variant.variantId,
  }));
}

export function allocateComboUnitPrices(
  comboPriceBdt: number,
  itemCount: number,
): number[] {
  const share = Math.floor(comboPriceBdt / itemCount);
  return Array.from({ length: itemCount }, (_, index) =>
    index === itemCount - 1 ? comboPriceBdt - share * (itemCount - 1) : share,
  );
}

async function loadComponentVariantRows(
  transaction: AuditTransaction,
  productIds: string[],
) {
  if (productIds.length === 0) return new Map<string, ComponentVariantRow[]>();
  const rows = await transaction
    .select({
      id: catalogProductVariant.id,
      productId: catalogProductVariant.productId,
      color: catalogProductVariant.color,
      sizeLabel: catalogProductVariant.sizeLabel,
      priceBdt: catalogProductVariant.priceBdt,
      compareAtPriceBdt: catalogProductVariant.compareAtPriceBdt,
      availableQuantity: sql<number>`greatest(coalesce(${inventoryStockBalance.quantityOnHand}, 0) - coalesce(${inventoryStockBalance.quantityReserved}, 0), 0)`,
    })
    .from(catalogProductVariant)
    .leftJoin(
      inventoryStockBalance,
      eq(inventoryStockBalance.variantId, catalogProductVariant.id),
    )
    .where(
      and(
        inArray(catalogProductVariant.productId, productIds),
        eq(catalogProductVariant.isActive, true),
        sql`${catalogProductVariant.priceBdt} is not null`,
      ),
    )
    .orderBy(
      asc(catalogProductVariant.productId),
      asc(catalogProductVariant.id),
    );
  const byProduct = new Map<string, ComponentVariantRow[]>();
  for (const row of rows) {
    const variants = byProduct.get(row.productId) ?? [];
    variants.push({
      ...row,
      priceBdt: row.priceBdt!,
      inStock: row.availableQuantity > 0,
    });
    byProduct.set(row.productId, variants);
  }
  return byProduct;
}

type ComponentVariantRow = {
  id: string;
  productId: string;
  color: string;
  sizeLabel: string;
  priceBdt: number;
  compareAtPriceBdt: number | null;
  inStock: boolean;
  availableQuantity: number;
};

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}
