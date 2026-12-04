import { z } from "zod";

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
  provider: z.literal("mock"),
  model: z.literal("gpt-4o-mini"),
  promptVersion: z.string(),
  generatedAt: z.iso.datetime(),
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

export const clinicalTranslationResult = z.strictObject({
  original: z.string(),
  translation: z.string(),
  sourceLanguage: z.string(),
  targetLanguage: clinicalLanguage,
  reference,
  provenance,
  reviewStatus: z.literal("pending"),
  warnings: z.array(z.string()),
});

export const clinicalSoapResult = z.strictObject({
  subjective: quote.nullable(),
  objective: quote.nullable(),
  assessment: quote.nullable(),
  plan: quote.nullable(),
  provenance,
  reviewStatus: z.literal("pending"),
});

export type ClinicalTranslation = z.infer<typeof clinicalTranslationResult>;
export type ClinicalSoap = z.infer<typeof clinicalSoapResult>;
