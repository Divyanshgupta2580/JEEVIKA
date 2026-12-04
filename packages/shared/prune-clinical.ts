import { z } from "zod";

export const defaultPruneModel = "gemini/gemini-3.5-flash-lite" as const;
export const approvedPruneModels = [
  "gemini/gemini-3.5-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini/gemini-2.5-flash-lite",
  "gemini-2.5-flash-lite",
] as const;
export const approvedPruneModelSchema = z.enum(approvedPruneModels);
export type ApprovedPruneModel = z.infer<typeof approvedPruneModelSchema>;

export const tokenUsageSchema = z.strictObject({
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export const clinicalLanguage = z.enum([
  "en-IN",
  "hi-IN",
  "pa-IN",
  "ta-IN",
  "te-IN",
]);
export const clinicalTranslationInput = z.strictObject({
  encounterId: z.uuid(),
  targetLanguage: clinicalLanguage,
});
export const clinicalExplanationInput = clinicalTranslationInput.extend({
  skuId: z.string().min(1).max(100),
});
export const clinicalSoapInput = z.strictObject({ encounterId: z.uuid() });

const provenance = z.strictObject({
  provider: z.enum(["mock", "prune"]),
  model: approvedPruneModelSchema,
  promptVersion: z.string(),
  generatedAt: z.iso.datetime(),
  usage: tokenUsageSchema.optional(),
});
const reference = z.strictObject({
  encounterId: z.uuid(),
  field: z.enum([
    "chiefComplaint",
    "reviewNote",
    "signedDirections",
    "medicineQuote",
  ]),
  version: z.string(),
});
const quote = z.strictObject({ text: z.string(), source: reference });

export const clinicalDraftReceipt = z.strictObject({
  id: z.uuid(),
  version: z.string().min(1).max(80),
  expiresAt: z.iso.datetime(),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
});

export const clinicalRecoveryReview = clinicalExplanationInput.extend({
  translation: z.string().min(1).max(4000),
  receipt: clinicalDraftReceipt,
});

export const clinicalTranslationReview = clinicalTranslationInput.extend({
  capability: z.enum(["translate-note", "translate-symptoms"]),
  translation: z.string().min(1).max(4000),
  receipt: clinicalDraftReceipt,
});

export const clinicalTranslationResult = z.strictObject({
  original: z.string(),
  translation: z.string(),
  sourceLanguage: z.string(),
  targetLanguage: clinicalLanguage,
  reference,
  provenance,
  reviewStatus: z.literal("pending"),
  warnings: z.array(z.string()),
  receipt: clinicalDraftReceipt.optional(),
});

export const clinicalSoapResult = z.strictObject({
  subjective: quote.nullable(),
  objective: quote.nullable(),
  assessment: quote.nullable(),
  plan: quote.nullable(),
  receipt: clinicalDraftReceipt,
  provenance,
  reviewStatus: z.literal("pending"),
});

export type ClinicalTranslation = z.infer<typeof clinicalTranslationResult>;
export type ClinicalSoap = z.infer<typeof clinicalSoapResult>;
