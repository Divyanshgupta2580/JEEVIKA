import { z } from "zod";
import { patientSchema, sentinelInputSchema } from "./contracts";
import {
  approvedPruneModelSchema,
  clinicalDraftReceipt,
} from "./prune-clinical";
import { principalRoles } from "./roles";

export const roleSchema = z.enum(principalRoles);
export const principalSchema = z.object({
  userId: z.string(),
  orgId: z.string(),
  clinicId: z.string(),
  role: roleSchema,
});
export type Principal = z.infer<typeof principalSchema>;
export const loginSchema = z
  .object({
    orgId: z.string().regex(/^[a-z0-9-]{1,80}$/),
    email: z.email().max(160),
    password: z.string().min(1).max(200),
  })
  .strict();
export const loginResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.iso.datetime(),
  principal: principalSchema,
});
export const staffCookieResponseSchema = loginResponseSchema
  .omit({ token: true })
  .strict();
export const mfaChallengeResponseSchema = z.strictObject({
  mfaRequired: z.literal(true),
  challengeId: z.uuid(),
  methods: z.array(z.enum(["totp", "recovery", "webauthn"])).min(1),
  expiresAt: z.iso.datetime(),
});
export const staffCookieMarkerSchema = z.strictObject({
  key: z.uuid(),
  expiresAt: z.iso.datetime(),
});
export const intakeSchema = z
  .object({
    patient: patientSchema.omit({ id: true }),
    chiefComplaint: z.string().trim().min(3).max(2000),
    answers: sentinelInputSchema.shape.answers,
    careConsent: z.literal(true),
    synthetic: z.literal(true),
  })
  .strict()
  .superRefine((input, context) => {
    const danger = ["chestPain", "breathless", "fainting"] as const;
    if (
      !danger.some((key) => input.answers[key] === "yes") &&
      danger.some((key) => input.answers[key] === undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["answers"],
        message: "Complete the red-flag screen before routine intake",
      });
    }
  });
export const clinicalReviewDetailsSchema = z.strictObject({
  icd11: z
    .strictObject({
      code: z.string().trim().min(1).max(48),
      system: z.literal("ICD-11 MMS"),
      provenance: z.literal("clinician-entered"),
    })
    .optional(),
  guideline: z
    .strictObject({
      reference: z.string().trim().min(1).max(400),
      provenance: z.literal("clinician-entered"),
    })
    .optional(),
  history: z.string().trim().min(1).max(1000).optional(),
  vitals: z
    .strictObject({
      bloodPressure: z
        .string()
        .trim()
        .regex(/^[1-9][0-9]{1,2}\/[1-9][0-9]{1,2}$/)
        .optional(),
      pulse: z.number().int().positive().max(300).optional(),
      spo2: z.number().int().positive().max(100).optional(),
      temperatureF: z.number().min(70).max(120).optional(),
    })
    .optional(),
  allergies: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  complementaryMedicines: z
    .array(z.string().trim().min(1).max(120))
    .max(30)
    .optional(),
});
export const signedReviewDetailsSchema = clinicalReviewDetailsSchema.extend({
  intakeDraft: z
    .strictObject({
      id: z.uuid(),
      provider: z.enum(["mock", "prune"]),
      model: approvedPruneModelSchema,
      promptVersion: z.literal("draft-soap-v1"),
      sourceVersion: z.iso.datetime(),
    })
    .optional(),
});
export const encounterSchema = z.object({
  id: z.string(),
  patientId: z.string(),
  clinicId: z.string(),
  patientName: z.string(),
  chiefComplaint: z.string(),
  language: patientSchema.shape.language,
  status: z.enum(["waiting", "emergency", "reviewed"]),
  answers: sentinelInputSchema.shape.answers,
  redFlags: z.array(z.string()),
  nextQuestion: z.string().nullable(),
  createdAt: z.iso.datetime(),
  reviewedBy: z.string().nullable(),
  reviewedAt: z.iso.datetime().nullable(),
  reviewNote: z.string().nullable(),
  clinicalReview: signedReviewDetailsSchema
    .extend({ revision: z.number().int().positive() })
    .optional(),
  consentActive: z.boolean(),
  tokenNumber: z.string().optional(),
  documentReview: z.string().optional(),
  outreachReviewRequested: z.boolean().optional(),
  prescriptionStatus: z.enum(["signed", "dispensed"]).optional(),
});
export type Encounter = z.infer<typeof encounterSchema>;
export const encounterListSchema = z.object({
  encounters: z.array(encounterSchema),
});
export const reviewSchema = z
  .object({
    note: z.string().trim().min(3).max(4000),
    expectedRevision: z.number().int().positive().optional(),
    details: clinicalReviewDetailsSchema.optional(),
    mockSoapReceipt: clinicalDraftReceipt.optional(),
  })
  .strict();
export const capabilitySchema = z.object({
  mode: z.literal("synthetic-integration"),
  persistentStorage: z.literal(true),
  intake: z.literal(true),
  clinicianQueue: z.literal(true),
  dispensing: z.literal(false),
  externalClinicalAI: z.literal(false),
  liveUpstreams: z.literal(false),
});
