import { z } from "zod";

const PaymentAmountSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);

export const OrderPaymentKindSchema = z.enum(["advance", "refund"]);
export type OrderPaymentKind = z.infer<typeof OrderPaymentKindSchema>;

export const OrderPaymentMethodSchema = z.enum([
  "bkash",
  "nagad",
  "rocket",
  "bank",
  "cash",
  "other",
]);
export type OrderPaymentMethod = z.infer<typeof OrderPaymentMethodSchema>;

export const OrderAdvanceInputSchema = z.strictObject({
  amountBdt: PaymentAmountSchema,
  method: OrderPaymentMethodSchema,
  reference: z.string().trim().min(1).max(64).nullable().default(null),
});
export type OrderAdvanceInput = z.infer<typeof OrderAdvanceInputSchema>;

export const OrderPaymentInputSchema = OrderAdvanceInputSchema.extend({
  kind: OrderPaymentKindSchema,
  expectedPaymentCount: z.number().int().nonnegative(),
});
export type OrderPaymentInput = z.infer<typeof OrderPaymentInputSchema>;

export const OrderPaymentSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum([...OrderPaymentKindSchema.options, "return_refund"]),
  amountBdt: PaymentAmountSchema,
  method: z.enum([...OrderPaymentMethodSchema.options, "exchange"]),
  reference: z.string().nullable(),
  canRemove: z.boolean().default(false),
  createdAt: z.iso.datetime(),
});
export type OrderPayment = z.infer<typeof OrderPaymentSchema>;

export const OrderExchangeInputSchema = z.strictObject({
  orderId: z.uuid(),
  creditBdt: PaymentAmountSchema,
});
export type OrderExchangeInput = z.infer<typeof OrderExchangeInputSchema>;
