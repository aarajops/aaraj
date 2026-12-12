import { z } from "zod";
import {
  MAX_CART_LINES,
  MAX_CART_QUANTITY_PER_VARIANT,
} from "../cart/index.js";
import { CatalogComboSelectionsSchema } from "../catalog/combos.js";
import { AuthoritativeQuoteSchema } from "../quote/index.js";
import { CheckoutAddressInputSchema } from "./checkout-address.js";
import { OrderCustomerHistorySchema } from "./order-edits.js";
import {
  OrderAdvanceInputSchema,
  OrderExchangeInputSchema,
} from "./order-payment.js";

const ManualOrderVariantSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
});

const ManualOrderComboSchema = z.strictObject({
  lineId: z.uuid(),
  productId: z.uuid(),
  comboRevision: z.number().int().positive(),
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
  selections: CatalogComboSelectionsSchema,
});

const orderItemsShape = {
  lines: z.array(ManualOrderVariantSchema).max(MAX_CART_LINES),
  combos: z.array(ManualOrderComboSchema).max(MAX_CART_LINES),
};

function checkOrderItems({
  value,
  issues,
}: z.core.ParsePayload<z.infer<z.ZodObject<typeof orderItemsShape>>>): void {
  if (value.lines.length + value.combos.length > MAX_CART_LINES) {
    issues.push({
      code: "custom",
      path: ["combos"],
      message: `An Order can contain at most ${MAX_CART_LINES} item groups.`,
      input: value.combos,
    });
  }
  if (
    new Set(value.lines.map(({ variantId }) => variantId)).size !==
    value.lines.length
  ) {
    issues.push({
      code: "custom",
      path: ["lines"],
      message: "Combine quantities for each variant into one Order line.",
      input: value.lines,
    });
  }
  if (
    new Set(value.combos.map(({ lineId }) => lineId)).size !==
    value.combos.length
  ) {
    issues.push({
      code: "custom",
      path: ["combos"],
      message: "Each combo Order line must have a unique ID.",
      input: value.combos,
    });
  }
}

export const ManualOrderInputSchema = z
  .strictObject({
    customerId: z.string().trim().min(1).max(128).nullable(),
    address: CheckoutAddressInputSchema,
    ...orderItemsShape,
    manualDiscountBdt: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .default(0),
    freeDelivery: z.boolean().default(false),
  })
  .check(checkOrderItems);
export type ManualOrderInput = z.infer<typeof ManualOrderInputSchema>;

export const OrderItemsUpdateInputSchema = z
  .strictObject({
    ...orderItemsShape,
    expectedUpdatedAt: z.iso.datetime().nullable(),
    expectedTotalBdt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .check(checkOrderItems);
export type OrderItemsUpdateInput = z.infer<typeof OrderItemsUpdateInputSchema>;

export const ManualOrderPreviewSchema = z.strictObject({
  lines: AuthoritativeQuoteSchema.shape.lines,
  comboGroups: AuthoritativeQuoteSchema.shape.comboGroups,
  merchandiseGrossBdt: z.number().int().nonnegative(),
  manualDiscountBdt: z.number().int().nonnegative(),
  deliveryAmountBdt: z.number().int().nonnegative(),
  totalBdt: z.number().int().positive(),
  customerHistory: OrderCustomerHistorySchema.nullable().default(null),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ManualOrderPreview = z.infer<typeof ManualOrderPreviewSchema>;

export const ManualOrderCreateInputSchema = ManualOrderInputSchema.extend({
  acceptedTotalBdt: z.number().int().positive(),
  previewFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  customerAgreed: z.literal(true),
  advance: OrderAdvanceInputSchema.nullable().default(null),
  exchange: OrderExchangeInputSchema.nullable().default(null),
});
export type ManualOrderCreateInput = z.infer<
  typeof ManualOrderCreateInputSchema
>;
