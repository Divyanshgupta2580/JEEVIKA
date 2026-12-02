import { z } from "zod";

export const billingFeature = "billing_history_export";
export const billingPlanSchema = z.object({
  version: z.string(),
  name: z.string(),
  amountPaise: z.number().int().positive(),
  currency: z.literal("INR"),
  termDays: z.number().int().positive(),
  entitlements: z.array(z.literal(billingFeature)),
  provenance: z.literal("synthetic"),
});
export const checkoutStateSchema = z.enum([
  "creating",
  "pending",
  "failed",
  "cancelled",
  "expired",
  "paid",
]);
export const billingCheckoutSchema = z.object({
  id: z.uuid(),
  state: checkoutStateSchema,
  amountPaise: z.number().int(),
  currency: z.literal("INR"),
  planVersion: z.string(),
  expiresAt: z.number().int(),
});
export const checkoutSessionSchema = z.object({
  checkout: billingCheckoutSchema,
  provider: z.object({ keyId: z.string(), orderId: z.string() }).nullable(),
});
export const billingSnapshotSchema = z.object({
  availability: z.enum([
    "pricing-unapproved",
    "provider-unavailable",
    "sandbox",
  ]),
  canPurchase: z.boolean(),
  plans: z.array(billingPlanSchema),
  subscription: z
    .object({
      planVersion: z.string(),
      state: z.enum(["active", "expired", "cancelled"]),
      termEndsAt: z.number().int(),
      cancelScheduled: z.boolean(),
    })
    .nullable(),
  entitlements: z.array(z.literal(billingFeature)),
  checkouts: z.array(billingCheckoutSchema),
});
export type BillingSnapshot = z.infer<typeof billingSnapshotSchema>;
export type BillingCheckout = z.infer<typeof billingCheckoutSchema>;
export type CheckoutSession = z.infer<typeof checkoutSessionSchema>;
