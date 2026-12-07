import { z } from "zod";
import { MAX_CART_QUANTITY_PER_VARIANT } from "../cart/index.js";
import { QuoteIdSchema, type AuthoritativeQuote } from "../quote/index.js";
import { DeliveryZoneSchema } from "../delivery/index.js";
import { CURRENCY } from "../platform/system-config.js";
import {
  OffsetPaginationMetadataSchema,
  OffsetPaginationQuerySchema,
} from "../common/pagination.js";
import { OrderReferenceSchema } from "./order-reference.js";
import { CheckoutAddressInputSchema } from "./checkout-address.js";
export {
  ManualOrderCreateInputSchema,
  ManualOrderInputSchema,
  ManualOrderPreviewSchema,
} from "./manual-order.js";
export type {
  ManualOrderCreateInput,
  ManualOrderInput,
  ManualOrderPreview,
} from "./manual-order.js";
import {
  CatalogComboSchema,
  CatalogComboSelectionModeSchema,
  MAX_COMBO_COMPONENTS,
} from "../catalog/combos.js";

export { OrderReferenceSchema } from "./order-reference.js";
export { CheckoutAddressInputSchema } from "./checkout-address.js";
export type { CheckoutAddressInput } from "./checkout-address.js";

export const MAX_ORDER_LINES = 50;
export const MAX_ORDER_COMPONENT_LINES = MAX_ORDER_LINES * MAX_COMBO_COMPONENTS;

export const CreateOrderInputSchema = z.strictObject({
  quoteId: QuoteIdSchema,
  address: CheckoutAddressInputSchema,
});
export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

export const OrderIdSchema = z.uuid();
export const OrderIdempotencyKeySchema = z.uuid();
export const OrderStatusSchema = z.enum([
  "pending",
  "no_answer",
  "confirmed",
  "on_hold",
  "cancelled",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const OrderStatusActionSchema = OrderStatusSchema;
export type OrderStatusAction = OrderStatus;

export const OrderFulfillmentStatusSchema = z.enum([
  "not_started",
  "awaiting_dispatch",
  "dispatched",
  "partially_delivered",
  "delivered",
  "delivery_failed",
  "returned",
  "cancelled",
]);
const OptionalOrderSearchSchema = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(2).max(120).optional(),
);

export const OrderListQuerySchema = OffsetPaginationQuerySchema.extend({
  search: OptionalOrderSearchSchema,
  status: OrderStatusSchema.optional(),
  fulfillmentStatus: OrderFulfillmentStatusSchema.optional(),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
  createdBefore: z.iso.datetime({ offset: true }).optional(),
}).superRefine((query, context) => {
  if (Boolean(query.createdFrom) !== Boolean(query.createdBefore)) {
    context.addIssue({
      code: "custom",
      path: [query.createdFrom ? "createdBefore" : "createdFrom"],
      message: "Both order creation range boundaries are required.",
    });
    return;
  }

  if (
    query.createdFrom &&
    query.createdBefore &&
    Date.parse(query.createdFrom) >= Date.parse(query.createdBefore)
  ) {
    context.addIssue({
      code: "custom",
      path: ["createdBefore"],
      message: "The end of the order creation range must follow its start.",
    });
  }
});
export type OrderListQuery = z.infer<typeof OrderListQuerySchema>;

const OptionalOrderStatusReasonSchema = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .optional();
export const OrderStatusUpdateInputSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("pending"),
    reason: OptionalOrderStatusReasonSchema,
  }),
  z.strictObject({
    status: z.literal("confirmed"),
    reason: OptionalOrderStatusReasonSchema,
  }),
  z.strictObject({ status: z.literal("no_answer") }),
  z.strictObject({
    status: z.literal("on_hold"),
    reason: OptionalOrderStatusReasonSchema,
  }),
  z.strictObject({
    status: z.literal("cancelled"),
    reason: z.string().trim().min(3).max(500),
  }),
]);
export type OrderStatusUpdateInput = z.infer<
  typeof OrderStatusUpdateInputSchema
>;

export const OrderItemAddInputSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
  expectedQuantity: z.number().int().min(0).max(MAX_CART_QUANTITY_PER_VARIANT),
  expectedUnitPriceBdt: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER),
});
export type OrderItemAddInput = z.infer<typeof OrderItemAddInputSchema>;

export const OrderItemRemoveQuerySchema = z.strictObject({
  expectedQuantity: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_CART_QUANTITY_PER_VARIANT),
});
export type OrderItemRemoveQuery = z.infer<typeof OrderItemRemoveQuerySchema>;

export const OrderManualDiscountUpdateInputSchema = z.strictObject({
  manualDiscountBdt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  expectedManualDiscountBdt: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(3).max(500),
});
export type OrderManualDiscountUpdateInput = z.infer<
  typeof OrderManualDiscountUpdateInputSchema
>;

export const OrderDispatchCommandIdSchema = z.uuid();
export const OrderDispatchInputSchema = z.strictObject({
  deliveryProvider: z.enum(["manual", "pathao"]).default("manual"),
  deliveryOperator: z.string().trim().min(2).max(120),
  handoffReference: z.string().trim().min(1).max(160).optional(),
});
export type OrderDispatchInput = z.infer<typeof OrderDispatchInputSchema>;

export const OrderFulfillmentOutcomeInputSchema = z.strictObject({
  outcome: z.enum([
    "partially_delivered",
    "delivered",
    "delivery_failed",
    "returned",
  ]),
  reason: z.string().trim().min(3).max(500),
  acceptedItems: z
    .array(
      z.strictObject({
        variantId: z.uuid(),
        quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
      }),
    )
    .max(MAX_ORDER_LINES)
    .optional(),
});
export type OrderFulfillmentOutcomeInput = z.infer<
  typeof OrderFulfillmentOutcomeInputSchema
>;

export const OrderComboAcceptedComponentSchema = z.strictObject({
  componentId: z.uuid(),
  selectionIndex: z.number().int().min(0).max(9).optional(),
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
});

export const OrderComboFulfillmentOutcomeInputSchema = z.strictObject({
  groupId: z.uuid(),
  outcome: z.enum([
    "complete",
    "incomplete",
    "redelivered_complete",
    "declined",
  ]),
  reason: z.string().trim().min(3).max(500),
  acceptedComponents: z
    .array(OrderComboAcceptedComponentSchema)
    .max(MAX_COMBO_COMPONENTS)
    .optional(),
});
export type OrderComboFulfillmentOutcomeInput = z.infer<
  typeof OrderComboFulfillmentOutcomeInputSchema
>;

const OrderComboSelectionChoiceSchema = z.strictObject({
  componentId: z.uuid(),
  variantId: z.uuid(),
});

export const OrderComboSelectionsUpdateInputSchema = z.strictObject({
  expectedVariantIds: z.array(z.uuid()).min(2).max(MAX_COMBO_COMPONENTS),
  selections: z
    .array(OrderComboSelectionChoiceSchema)
    .min(2)
    .max(MAX_COMBO_COMPONENTS),
});
export type OrderComboSelectionsUpdateInput = z.infer<
  typeof OrderComboSelectionsUpdateInputSchema
>;

/**
 * The combo's current options for swapping items in an existing Order group.
 * Availability already counts the units this group holds as free to reuse.
 */
export const OrderComboEditOptionsSchema = z.strictObject({
  groupId: z.uuid(),
  combo: CatalogComboSchema,
});
export type OrderComboEditOptions = z.infer<typeof OrderComboEditOptionsSchema>;

export const OrderCollectionInputSchema = z.strictObject({
  collectedAmountBdt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  reason: z.string().trim().min(3).max(500),
});
export type OrderCollectionInput = z.infer<typeof OrderCollectionInputSchema>;

const OrderCourierHandoffSchema = z.strictObject({
  deliveryProvider: z.enum(["manual", "pathao"]).nullable(),
  deliveryOperator: z.string().min(2).max(120),
  handoffReference: z.string().min(1).max(160).nullable(),
  pickedUpAt: z.iso.datetime(),
});

const OrderLineSchema = z.strictObject({
  variantId: z.uuid(),
  selectionIndex: z.number().int().min(0).max(9).optional(),
  comboGroupId: z.uuid().nullable().default(null),
  acceptedQuantity: z
    .number()
    .int()
    .min(0)
    .max(MAX_CART_QUANTITY_PER_VARIANT)
    .nullable()
    .optional(),
  productName: z.string().min(1).max(160),
  color: z.string().min(1).max(80),
  sizeLabel: z.string().min(1).max(40),
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
  unitPriceBdt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  compareAtPriceBdt: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable()
    .default(null),
  grossAmountBdt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export const OrderComboGroupSchema = z.strictObject({
  id: z.uuid(),
  productId: z.uuid(),
  comboRevision: z.number().int().positive(),
  comboName: z.string().min(1).max(160),
  selectionMode: CatalogComboSelectionModeSchema,
  quantity: z.number().int().min(1).max(MAX_CART_QUANTITY_PER_VARIANT),
  unitPriceBdt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  grossAmountBdt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  deliveryOutcome: z.enum([
    "pending",
    "complete",
    "incomplete",
    "redelivered_complete",
    "declined",
  ]),
  outcomeReason: z.string().min(3).max(500).nullable(),
  acceptedComponents: z
    .array(OrderComboAcceptedComponentSchema)
    .max(MAX_COMBO_COMPONENTS)
    .default([]),
  selections: z
    .array(
      z.strictObject({
        componentId: z.uuid(),
        selectionIndex: z.number().int().min(0).max(9).optional(),
        variantId: z.uuid(),
        productName: z.string().min(1).max(160),
        color: z.string().min(1).max(80),
        sizeLabel: z.string().min(1).max(40),
        unitPriceBdt: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER),
        compareAtPriceBdt: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER)
          .nullable(),
      }),
    )
    .min(2)
    .max(MAX_COMBO_COMPONENTS),
});

export const OrderAddressSchema = z.object({
  recipientName: z.string().min(2).max(120),
  phone: z.string().regex(/^\+8801[3-9]\d{8}$/),
  geographyVersion: z.string().min(1).max(80),
  divisionId: z.uuid(),
  divisionName: z.string().min(1).max(120),
  districtId: z.uuid(),
  districtName: z.string().min(1).max(120),
  upazilaId: z.uuid().nullable(),
  upazilaName: z.string().min(1).max(120).nullable(),
  doorstepDetails: z.string().min(3).max(400),
  street: z.string().max(160).nullable(),
  house: z.string().max(120).nullable(),
  postalCode: z.string().max(20).nullable(),
  instructions: z.string().max(400).nullable(),
});
export type OrderAddress = z.infer<typeof OrderAddressSchema>;

export const OrderSchema = z.strictObject({
  id: OrderIdSchema,
  reference: OrderReferenceSchema,
  currency: z.literal(CURRENCY),
  status: OrderStatusSchema,
  paymentMethod: z.literal("cod"),
  collectionStatus: z.enum(["uncollected", "collected", "discrepancy"]),
  collectedAmountBdt: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable(),
  fulfillmentStatus: OrderFulfillmentStatusSchema,
  courierHandoff: OrderCourierHandoffSchema.nullable(),
  lines: z.array(OrderLineSchema).min(1).max(MAX_ORDER_COMPONENT_LINES),
  merchandiseGrossBdt: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER),
  manualDiscountBdt: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .default(0),
  delivery: z.strictObject({
    tariffVersion: z.string().min(1).max(80),
    effectiveFrom: z.iso.date(),
    zone: DeliveryZoneSchema.nullable().default(null),
    grossAmountBdt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }),
  totalBdt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  codAmountDueBdt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  comboGroups: z.array(OrderComboGroupSchema).max(MAX_ORDER_LINES).default([]),
  cancellationReason: z.literal("staff_cancelled").nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  address: OrderAddressSchema,
  createdAt: z.iso.datetime(),
  guestAccessExpiresAt: z.iso.datetime().nullable(),
});
export type Order = z.infer<typeof OrderSchema>;

export const OrderManagementDetailSchema = OrderSchema.extend({
  availableStatusActions: z.array(OrderStatusActionSchema),
  canEditItems: z.boolean().default(false),
  canEditDiscount: z.boolean().default(false),
  canEditCombos: z.boolean().default(false),
});
export type OrderManagementDetail = z.infer<typeof OrderManagementDetailSchema>;

export const OrderCreatedSchema = z.strictObject({
  id: OrderIdSchema,
  reference: OrderReferenceSchema,
  totalBdt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  codAmountDueBdt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: OrderStatusSchema,
  paymentMethod: z.literal("cod"),
  collectionStatus: z.enum(["uncollected", "collected", "discrepancy"]),
  fulfillmentStatus: z.enum([
    "not_started",
    "awaiting_dispatch",
    "dispatched",
    "partially_delivered",
    "delivered",
    "delivery_failed",
    "returned",
    "cancelled",
  ]),
  createdAt: z.iso.datetime(),
  guestAccessExpiresAt: z.iso.datetime().nullable(),
  replayed: z.boolean(),
});
export type OrderCreated = z.infer<typeof OrderCreatedSchema>;

export const OrderManagementListSchema = z.strictObject({
  rows: z.array(
    z.strictObject({
      id: OrderIdSchema,
      reference: OrderReferenceSchema,
      customerName: z.string().min(2).max(120),
      customerPhone: z.string().regex(/^\+8801[3-9]\d{8}$/),
      customerCompletedOrderCount: z
        .number()
        .int()
        .min(0)
        .max(Number.MAX_SAFE_INTEGER),
      deliveryZone: DeliveryZoneSchema.nullable(),
      items: z
        .array(
          z.strictObject({
            kind: z.enum(["single", "combo"]).default("single"),
            productName: z.string().min(1).max(160),
            color: z.string().max(80).nullable(),
            sizeLabel: z.string().max(80).nullable(),
            quantity: z
              .number()
              .int()
              .min(1)
              .max(MAX_CART_QUANTITY_PER_VARIANT),
          }),
        )
        .max(MAX_ORDER_COMPONENT_LINES),
      status: OrderStatusSchema,
      fulfillmentStatus: z.enum([
        "not_started",
        "awaiting_dispatch",
        "dispatched",
        "partially_delivered",
        "delivered",
        "delivery_failed",
        "returned",
        "cancelled",
      ]),
      collectionStatus: z.enum(["uncollected", "collected", "discrepancy"]),
      deliveryProvider: z.enum(["manual", "pathao"]).nullable(),
      codAmountDueBdt: z
        .number()
        .int()
        .nonnegative()
        .max(Number.MAX_SAFE_INTEGER),
      createdAt: z.iso.datetime(),
    }),
  ),
  ...OffsetPaginationMetadataSchema.shape,
});
export type OrderManagementList = z.infer<typeof OrderManagementListSchema>;

export type OrderQuoteSnapshot = AuthoritativeQuote;

export * from "./checkout-draft.js";
