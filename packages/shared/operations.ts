import { z } from "zod";

export const paiseSchema = z.number().int().min(0).max(100000000000);
const id = z.string().min(1).max(100);
export const skuSchema = z.object({
  id,
  brand: z.string(),
  salt: z.string(),
  strengthMg: z.number().int().positive(),
  form: z.enum(["tablet", "capsule"]),
  nti: z.boolean(),
  scheduleH: z.boolean(),
  gstBps: z.number().int().min(0).max(10000),
});
export const catalogSchema = z.object({ items: z.array(skuSchema) });
export const signPrescriptionSchema = z
  .object({
    encounterId: z.uuid(),
    note: z.string().trim().min(3).max(4000),
    allergiesReviewed: z.literal(true),
    pharmacyConsentConfirmed: z.literal(true),
    allergies: z.array(z.string().trim().min(1).max(100)).max(30),
    unavailableReason: z.string().trim().min(10).max(1000).optional(),
    lines: z
      .array(
        z
          .object({
            skuId: id,
            units: z.number().int().min(1).max(1000),
            courseEnd: z.iso.date(),
            directions: z.string().trim().min(3).max(1000),
            allowEquivalent: z.literal(false),
            approvedSubstituteSkuId: id.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export type PrescriptionDraft = z.infer<typeof signPrescriptionSchema>;
const draftText = z.string().max(1000);
export const savedPrescriptionDraftSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  plan: z
    .array(
      z.object({
        drug: draftText,
        dosage: draftText,
        frequency: draftText,
        duration: draftText,
        availableInClinic: z.boolean(),
        instructions: draftText.optional(),
        skuId: id.optional(),
        approvedSubstituteSkuId: id.optional(),
        units: z.number().int().min(1).max(1000).optional(),
        courseEnd: z.union([z.literal(""), z.iso.date()]).optional(),
        directions: draftText.optional(),
      }),
    )
    .max(20),
  review: z.strictObject({
    note: z.string().max(4000).optional(),
    allergies: draftText.optional(),
    allergiesReviewed: z.boolean().optional(),
    pharmacyConsentConfirmed: z.boolean().optional(),
    unavailableReason: draftText.optional(),
  }),
});
export type SavedPrescriptionDraft = z.infer<
  typeof savedPrescriptionDraftSchema
>;
export const prescriptionApprovalSchema = z.strictObject({
  draft: signPrescriptionSchema,
  checkedAt: z.iso.datetime(),
  approval: z.string().regex(/^[0-9a-f]{64}$/),
});
export const prescriptionQuoteSchema = z.object({
  checkedAt: z.iso.datetime(),
  approval: z.string().nullable(),
  allergies: z.array(z.string()),
  warnings: z.array(z.string()),
  lines: z.array(
    z.object({
      prescribedSku: skuSchema,
      finalSku: skuSchema,
      substitutionEvidenceId: id.optional(),
      units: z.number().int().positive(),
      eligibleUnits: z.number().int().nonnegative(),
      reason: z.string().nullable(),
      blocked: z.boolean(),
      quotedTotalPaise: paiseSchema.nullable(),
      originalTotalPaise: paiseSchema.nullable(),
    }),
  ),
});
export type PrescriptionQuote = z.infer<typeof prescriptionQuoteSchema>;
export const prescriptionLineSchema = z.object({
  id: z.uuid(),
  skuId: id,
  brand: z.string(),
  salt: z.string(),
  strengthMg: z.number().int(),
  form: z.enum(["tablet", "capsule"]),
  units: z.number().int(),
  courseEnd: z.iso.date(),
  directions: z.string(),
  allowEquivalent: z.boolean(),
  nti: z.boolean(),
  scheduleH: z.boolean(),
});
export const prescriptionSchema = z.object({
  id: z.uuid(),
  encounterId: z.uuid(),
  patientId: z.uuid(),
  patientName: z.string(),
  clinicId: id,
  signedBy: id,
  signedAt: z.iso.datetime(),
  signatureHash: z.string(),
  note: z.string(),
  allergies: z.array(z.string()),
  lines: z.array(prescriptionLineSchema),
  reservationId: z.uuid().nullable(),
  reservationExpiresAt: z.iso.datetime().nullable(),
  saleId: z.uuid().nullable(),
});
export type Prescription = z.infer<typeof prescriptionSchema>;
export const prescriptionsSchema = z.object({
  prescriptions: z.array(prescriptionSchema),
});
export const inventorySchema = z.object({
  batches: z.array(
    z.object({
      id,
      skuId: id,
      brand: z.string(),
      salt: z.string(),
      strengthMg: z.number().int(),
      form: z.enum(["tablet", "capsule"]),
      clinicId: id,
      batchNo: z.string(),
      expiry: z.iso.date(),
      quantity: z.number().int().nonnegative(),
      reserved: z.number().int().nonnegative(),
      available: z.number().int().nonnegative(),
      pricePaise: paiseSchema,
      costPaise: paiseSchema,
    }),
  ),
});
export type Inventory = z.infer<typeof inventorySchema>;
export const allocationSchema = z.object({
  lineId: z.uuid(),
  batchId: id,
  brand: z.string(),
  units: z.number().int().positive(),
  unitPricePaise: paiseSchema,
  costPaise: paiseSchema,
  expiry: z.iso.date(),
});
export const stockLineSummarySchema = z.object({
  prescribedSku: skuSchema,
  finalSku: skuSchema,
  substitutionEvidenceId: id.optional(),
  units: z.number().int().positive(),
  originalTotalPaise: paiseSchema.nullable(),
  quotedTotalPaise: paiseSchema.nullable(),
  savingsPaise: paiseSchema,
  signedAt: z.iso.datetime(),
});
export const stockPlanSchema = z.object({
  prescriptionId: z.uuid(),
  complete: z.boolean(),
  totalPaise: paiseSchema,
  allocation: z.array(allocationSchema),
  issues: z.array(z.object({ lineId: z.uuid(), reason: z.string() })),
  policy: z.string(),
  linesSummary: z.array(stockLineSummarySchema).optional(),
});
export type StockPlan = z.infer<typeof stockPlanSchema>;
export const reserveSchema = z
  .object({
    prescriptionId: z.uuid(),
    pharmacistConfirmed: z.literal(true),
    expectedTotalPaise: paiseSchema,
  })
  .strict();
export const reservationSchema = z.object({
  id: z.uuid(),
  prescriptionId: z.uuid(),
  expiresAt: z.iso.datetime(),
  totalPaise: paiseSchema,
  status: z.enum(["held", "released", "dispensed"]),
});
export const checkoutSchema = z
  .object({
    reservationId: z.uuid(),
    pharmacistConfirmed: z.literal(true),
    payments: z
      .array(
        z
          .object({
            method: z.enum(["cash", "upi", "card", "credit"]),
            amountPaise: paiseSchema,
          })
          .strict(),
      )
      .min(1)
      .max(4),
    taxMode: z.enum(["intra", "inter"]),
  })
  .strict();
export const invoiceSchema = z.object({
  id: z.uuid(),
  prescriptionId: z.uuid(),
  encounterId: z.uuid(),
  patientName: z.string(),
  createdAt: z.iso.datetime(),
  totalPaise: paiseSchema,
  netPaise: paiseSchema,
  taxPaise: paiseSchema,
  cgstPaise: paiseSchema,
  sgstPaise: paiseSchema,
  igstPaise: paiseSchema,
  costPaise: paiseSchema,
  paymentStatus: z.literal("simulated"),
  payments: z.array(z.object({ method: z.string(), amountPaise: paiseSchema })),
  lines: z.array(
    z.object({
      brand: z.string(),
      salt: z.string(),
      strengthMg: z.number().int(),
      batchNo: z.string(),
      expiry: z.iso.date(),
      units: z.number().int(),
      unitPricePaise: paiseSchema,
      grossPaise: paiseSchema,
    }),
  ),
});
export type Invoice = z.infer<typeof invoiceSchema>;
export const ledgerSchema = z.object({
  revenuePaise: paiseSchema,
  cogsPaise: paiseSchema,
  taxPayablePaise: paiseSchema,
  profitPaise: z.number().int(),
  debitPaise: paiseSchema,
  creditPaise: paiseSchema,
  balanced: z.boolean(),
  lockDate: z.iso.date().nullable(),
  journals: z.array(
    z.object({
      id: z.uuid(),
      referenceId: z.uuid(),
      date: z.iso.date(),
      debitPaise: paiseSchema,
      creditPaise: paiseSchema,
    }),
  ),
});
export type Ledger = z.infer<typeof ledgerSchema>;
export const lockPeriodSchema = z.object({ lockDate: z.iso.date() }).strict();

export const substitutionEvidenceItemSchema = z.object({
  id: z.string(),
  originalSkuId: id,
  substituteSkuId: id,
  originalBrand: z.string().optional(),
  substituteBrand: z.string().optional(),
  sourceReference: z.string(),
  route: z.string(),
  release: z.string(),
  excipients: z.array(z.string()),
  reviewedBy: z.string(),
  reviewedAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
});
export type SubstitutionEvidenceItem = z.infer<
  typeof substitutionEvidenceItemSchema
>;

export const genericCandidateSchema = z.object({
  sku: skuSchema,
  verified: z.boolean(),
  eligible: z.boolean(),
  evidenceId: z.string().nullable(),
  route: z.string().nullable(),
  release: z.string(),
  excipients: z.array(z.string()),
  eligibleUnits: z.number().int().nonnegative(),
  earliestExpiry: z.iso.date().nullable(),
  totalCoursePaise: paiseSchema.nullable(),
  savingsPaise: z.number().int().nullable(),
  rejectionCode: z.string().nullable(),
  rejectionReason: z.string().nullable(),
});
export const genericCandidatesResponseSchema = z.object({
  original: genericCandidateSchema,
  candidates: z.array(genericCandidateSchema),
  catalogueLimitations: z.string(),
});
export type GenericCandidatesResponse = z.infer<
  typeof genericCandidatesResponseSchema
>;

/** Integer half-up division; used only with nonnegative paise operands. */
export function roundDivide(numerator: bigint, denominator: bigint): number {
  if (numerator < 0n || denominator <= 0n)
    throw new Error("Invalid monetary operands");
  const result = Number((numerator + denominator / 2n) / denominator);
  if (!Number.isSafeInteger(result))
    throw new Error("Money exceeds safe integer range");
  return result;
}
