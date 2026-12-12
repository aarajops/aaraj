import { z } from "zod";
import { CheckoutAddressInputSchema } from "./checkout-address.js";

const AmountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);

export const OrderDeliveryFeeInputSchema = CheckoutAddressInputSchema.pick({
  geographyVersion: true,
  divisionId: true,
  districtId: true,
  upazilaId: true,
});
export type OrderDeliveryFeeInput = z.infer<typeof OrderDeliveryFeeInputSchema>;

export const OrderDeliveryFeeSchema = z.strictObject({
  deliveryAmountBdt: AmountSchema,
});
export type OrderDeliveryFee = z.infer<typeof OrderDeliveryFeeSchema>;

export const OrderAddressUpdateInputSchema = z.strictObject({
  address: CheckoutAddressInputSchema,
  expectedDeliveryAmountBdt: AmountSchema,
  expectedUpdatedAt: z.iso.datetime().nullable(),
});
export type OrderAddressUpdateInput = z.infer<
  typeof OrderAddressUpdateInputSchema
>;

export const OrderRestockableItemSchema = z.strictObject({
  variantId: z.uuid(),
  productName: z.string(),
  color: z.string(),
  sizeLabel: z.string(),
  quantity: z.number().int().positive(),
  returnedQuantity: z.number().int().nonnegative(),
});
export type OrderRestockableItem = z.infer<typeof OrderRestockableItemSchema>;

export const OrderRestockInputSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        variantId: z.uuid(),
        quantity: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(500)
    .refine(
      (items) =>
        new Set(items.map(({ variantId }) => variantId)).size === items.length,
      { error: "List each item once." },
    ),
  expectedRestockedQuantity: z.number().int().nonnegative(),
});
export type OrderRestockInput = z.infer<typeof OrderRestockInputSchema>;

export const OrderFreeDeliveryInputSchema = z.strictObject({
  freeDelivery: z.boolean(),
  expectedUpdatedAt: z.iso.datetime().nullable(),
});
export type OrderFreeDeliveryInput = z.infer<
  typeof OrderFreeDeliveryInputSchema
>;

const CountSchema = z.number().int().nonnegative();

export const OrderCustomerHistorySchema = z.strictObject({
  deliveredCount: CountSchema,
  returnedCount: CountSchema,
  cancelledCount: CountSchema,
  openOrders: z.array(z.strictObject({ id: z.uuid(), reference: z.string() })),
});
export type OrderCustomerHistory = z.infer<typeof OrderCustomerHistorySchema>;
