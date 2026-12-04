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
export type ClinicalLanguage = z.infer<typeof clinicalLanguage>;

export const clinicalTranslationInput = z.strictObject({
  encounterId: z.uuid(),
  targetLanguage: clinicalLanguage,
});
export const clinicalExplanationInput = clinicalTranslationInput.extend({
  skuId: z.string().min(1).max(100),
});
export const clinicalSoapInput = z.strictObject({ encounterId: z.uuid() });

export const rejectionReasonCodeSchema = z.enum([
  "DIFFERENT_COMPOSITION",
  "WRONG_STRENGTH",
  "WRONG_FORM",
  "RELEASE_MISMATCH",
  "NTI_RESTRICTED",
  "SCHEDULE_MISMATCH",
  "ALLERGY_CONFLICT",
  "EXCIPIENT_ALLERGY",
  "UNVERIFIED_PAIR",
  "EVIDENCE_REVOKED",
  "INSUFFICIENT_STOCK",
  "EXPIRY_BEFORE_COURSE_BUFFER",
]);
export type RejectionReasonCodeValue = z.infer<
  typeof rejectionReasonCodeSchema
>;

export const medicineSearchInput = z.strictObject({
  query: z.string().trim().min(2).max(120),
});

export const medicineSearchMatchSchema = z.strictObject({
  id: z.string(),
  brand: z.string(),
  salt: z.string(),
  strengthMg: z.number().int().positive(),
  form: z.enum(["tablet", "capsule"]),
  nti: z.boolean(),
  scheduleH: z.boolean(),
  verifiedSubstituteCount: z.number().int().nonnegative(),
});

export const medicineSearchResultSchema = z.strictObject({
  query: z.string(),
  suggestedTerms: z.array(z.string()),
  matches: z.array(medicineSearchMatchSchema),
  provenance: z.strictObject({
    provider: z.enum(["mock", "prune", "local"]),
    model: approvedPruneModelSchema.optional(),
    promptVersion: z.string(),
    generatedAt: z.iso.datetime(),
    usage: tokenUsageSchema.optional(),
  }),
  disclaimer: z.string(),
});
export type MedicineSearchResult = z.infer<typeof medicineSearchResultSchema>;

export const rejectionExplanationInput = z.strictObject({
  encounterId: z.uuid().optional(),
  skuId: z.string().min(1).max(100),
  substituteSkuId: z.string().min(1).max(100).optional(),
  rejectionCode: rejectionReasonCodeSchema,
  targetLanguage: clinicalLanguage,
});

const provenance = z.strictObject({
  provider: z.enum(["mock", "prune", "template"]),
  model: approvedPruneModelSchema,
  promptVersion: z.string(),
  generatedAt: z.iso.datetime(),
  usage: tokenUsageSchema.optional(),
});
const reference = z.strictObject({
  encounterId: z.uuid(),
  field: z.enum([
    "chiefComplaint",
    "triageAnswers",
    "clinicalVitals",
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

/**
 * Surfaces clinical safety reminders when source text contains negation, allergies,
 * timing/dosing schedules, diagnostic uncertainty, or urgent warning cues.
 */
export function buildClinicalTranslationWarnings(original: string): string[] {
  const warnings = [
    "Schema and token validation do not guarantee medical accuracy. Clinician review is required before clinical use.",
  ];
  if (
    /\b(?:no|not|never|denies|denied|without|absent|none)\b/i.test(original)
  ) {
    warnings.push(
      "Source contains negation — verify negative findings remain unchanged.",
    );
  }
  if (/\ballerg/i.test(original)) {
    warnings.push(
      "Source mentions allergy or sensitivity — verify allergen identity and status.",
    );
  }
  if (
    /\b(?:today|yesterday|days?|weeks?|months?|years?|hrs?|hours?|OD|BD|TID|QID|HS|SOS|PRN|STAT|PO|IV|IM|SC|SL)\b|\b[01]-[01]-[01]\b/i.test(
      original,
    )
  ) {
    warnings.push(
      "Source specifies duration, route, frequency, or schedule — verify timing details.",
    );
  }
  if (
    /\b(?:possible|suspected|likely|rule out|uncertain|maybe|probable)\b|\?/i.test(
      original,
    )
  ) {
    warnings.push(
      "Source contains diagnostic uncertainty — verify qualifier wording.",
    );
  }
  if (
    /\b(?:chest pain|breathless|shortness of breath|fainting|syncope|emergency|urgent|seek immediate)\b/i.test(
      original,
    )
  ) {
    warnings.push(
      "Source includes urgent warning signs — verify emergency guidance stays intact.",
    );
  }
  return warnings;
}

const recoveryTemplateByLanguage: Record<
  ClinicalLanguage,
  (medicineBrand: string, originalDirections: string) => string
> = {
  "en-IN": (brand, directions) =>
    `Reviewed guidance for ${brand}: follow the signed instructions strictly without changing dose, schedule, duration, or follow-up dates. Signed directions: ${directions}`,
  "hi-IN": (brand, directions) =>
    `${brand} के लिए समीक्षित मार्गदर्शन: खुराक, समय, अवधि या फॉलो-अप तिथि बदले बिना केवल हस्ताक्षरित निर्देशों का पालन करें। मूल निर्देश: ${directions}`,
  "pa-IN": (brand, directions) =>
    `${brand} ਲਈ ਸਮੀਖਿਆ ਕੀਤਾ ਮਾਰਗਦਰਸ਼ਨ: ਖੁਰਾਕ, ਸਮਾਂ, ਮਿਆਦ ਜਾਂ ਫਾਲੋ-ਅੱਪ ਮਿਤੀ ਬਦਲੇ ਬਿਨਾਂ ਦਸਤਖਤ ਕੀਤੇ ਨਿਰਦੇਸ਼ਾਂ ਦੀ ਪਾਲਣਾ ਕਰੋ। ਮੂਲ ਨਿਰਦੇਸ਼: ${directions}`,
  "ta-IN": (brand, directions) =>
    `${brand} குறித்த மதிப்பாய்வு வழிகாட்டுதல்: மருந்தளவு, நேரம், கால அளவு அல்லது பின்தொடர் தேதியை மாற்றாமல் கையொப்பமிட்ட வழிமுறைகளைப் பின்பற்றவும். அசல் வழிமுறைகள்: ${directions}`,
  "te-IN": (brand, directions) =>
    `${brand} కోసం సమీక్షించిన మార్గదర్శకం: మోతాదు, సమయం, వ్యవధి లేదా ఫాలో-అప్ తేదీని మార్చకుండా సంతకం చేసిన సూచనలను పాటించండి. అసలు సూచనలు: ${directions}`,
};

export function buildReviewedRecoveryTemplate(input: {
  medicineBrand: string;
  originalDirections: string;
  targetLanguage: ClinicalLanguage;
}): string {
  const builder = recoveryTemplateByLanguage[input.targetLanguage];
  return builder(input.medicineBrand, input.originalDirections);
}

const rejectionMessagesEn: Record<RejectionReasonCodeValue, string> = {
  DIFFERENT_COMPOSITION:
    "Active ingredient composition does not match the prescribed medicine.",
  WRONG_STRENGTH: "Strength in mg differs from the prescribed medicine.",
  WRONG_FORM: "Dosage form differs from the prescribed medicine.",
  RELEASE_MISMATCH:
    "Release characteristics (such as sustained/extended vs immediate release) do not match.",
  NTI_RESTRICTED:
    "Narrow Therapeutic Index (NTI) medicines cannot be automatically substituted.",
  SCHEDULE_MISMATCH: "Schedule H regulatory classification differs.",
  ALLERGY_CONFLICT:
    "Recorded patient allergy conflicts with this medicine or salt.",
  EXCIPIENT_ALLERGY:
    "Recorded patient allergy matches a verified excipient ingredient.",
  UNVERIFIED_PAIR:
    "No active reviewed catalogue substitution record exists for this brand pair.",
  EVIDENCE_REVOKED:
    "Catalogue substitution evidence for this brand pair has been revoked.",
  INSUFFICIENT_STOCK:
    "Insufficient clinic stock is available for the prescribed units.",
  EXPIRY_BEFORE_COURSE_BUFFER:
    "Available clinic stock expires before the course end plus 14-day safety buffer.",
};

const rejectionPrefixes: Record<
  ClinicalLanguage,
  (brand: string, detail: string) => string
> = {
  "en-IN": (brand, detail) =>
    `Verification block for ${brand}: ${detail} Clinician confirmation is required.`,
  "hi-IN": (brand, detail) =>
    `${brand} के लिए सत्यापन रोक: ${detail} चिकित्सक की पुष्टि आवश्यक है।`,
  "pa-IN": (brand, detail) =>
    `${brand} ਲਈ ਤਸਦੀਕ ਰੋਕ: ${detail} ਡਾਕਟਰ ਦੀ ਪੁਸ਼ਟੀ ਲੋੜੀਂਦੀ ਹੈ।`,
  "ta-IN": (brand, detail) =>
    `${brand} சரிபார்ப்புத் தடை: ${detail} மருத்துவர் உறுதிப்படுத்தல் அவசியம்.`,
  "te-IN": (brand, detail) =>
    `${brand} నిర్ధారణ నిరోధం: ${detail} వైద్యుల నిర్ధారణ అవసరం.`,
};

export function buildReviewedRejectionTemplate(input: {
  medicineBrand: string;
  composition: string;
  strengthMg: number;
  form: string;
  rejectionCode: RejectionReasonCodeValue;
  targetLanguage: ClinicalLanguage;
}): string {
  const summary = `${input.composition} ${input.strengthMg} mg ${input.form} — ${rejectionMessagesEn[input.rejectionCode]}`;
  return rejectionPrefixes[input.targetLanguage](input.medicineBrand, summary);
}
