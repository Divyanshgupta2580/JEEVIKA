import { z } from "zod";
import { ayushNoteSchema } from "./ayush";
import { billingSnapshotSchema, checkoutSessionSchema } from "./billing";
import {
  cbcCapabilitiesSchema,
  cbcConfirmSchema,
  cbcCreateSchema,
  cbcListSchema,
  cbcPredictSchema,
  cbcReportSchema,
} from "./cbc_contracts";
import { stockTransferBatchSchema } from "./hq-command";
import {
  capabilitySchema,
  encounterListSchema,
  encounterSchema,
  intakeSchema,
  loginResponseSchema,
  loginSchema,
  mfaChallengeResponseSchema,
  principalSchema,
  reviewSchema,
  staffCookieResponseSchema,
} from "./integration";
import {
  catalogSchema,
  checkoutSchema,
  genericCandidatesResponseSchema,
  inventorySchema,
  invoiceSchema,
  ledgerSchema,
  lockPeriodSchema,
  prescriptionQuoteSchema,
  prescriptionsSchema,
  savedPrescriptionDraftSchema,
  signPrescriptionSchema,
} from "./operations";
import { checkInSchema, kioskIntakeSchema } from "./patient-experience";
import {
  clinicalExplanationInput,
  clinicalRecoveryReview,
  clinicalSoapInput,
  clinicalSoapResult,
  clinicalTranslationInput,
  clinicalTranslationResult,
  clinicalTranslationReview,
  medicineSearchInput,
  medicineSearchResultSchema,
  rejectionExplanationInput,
} from "./prune-clinical";

const content = (schema: z.ZodType) => ({
  "application/json": { schema: z.toJSONSchema(schema) },
});
const errorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});
const standardErrors = Object.fromEntries(
  [400, 401, 403, 404, 409, 413, 422, 429, 503].map((code) => [
    String(code),
    {
      description: "Request denied or unavailable",
      content: content(errorSchema),
    },
  ]),
);

const staffSecurity = [
  { bearerAuth: [] as string[] },
  { staffCookieAuth: [] as string[] },
];
const patientSecurity = [
  { patientBearerAuth: [] as string[] },
  { patientCookieAuth: [] as string[] },
];
type SecurityMode = "public" | "staff" | "patient";

function operation<S extends boolean | SecurityMode = true>(
  summary: string,
  response: z.ZodType,
  request?: z.ZodType,
  secure?: S,
  status = "200",
  extraParams: Record<string, unknown>[] = [],
) {
  const mode: SecurityMode =
    secure === undefined || secure === true
      ? "staff"
      : secure === false
        ? "public"
        : secure;
  const security =
    mode === "staff"
      ? staffSecurity
      : mode === "patient"
        ? patientSecurity
        : ([] as Record<string, string[]>[]);
  return {
    summary,
    ...(mode === "public" ? {} : { security }),
    ...(extraParams.length > 0 ? { parameters: extraParams } : {}),
    ...(request
      ? { requestBody: { required: true, content: content(request) } }
      : {}),
    responses: {
      [status]: { description: "Success", content: content(response) },
      ...standardErrors,
    },
  } as S extends true | "staff" | undefined
    ? {
        summary: string;
        security: typeof staffSecurity;
        parameters?: Record<string, unknown>[];
        requestBody?: { required: true; content: ReturnType<typeof content> };
        responses: Record<string, unknown>;
      }
    : {
        summary: string;
        security?: typeof staffSecurity | typeof patientSecurity;
        parameters?: Record<string, unknown>[];
        requestBody?: { required: true; content: ReturnType<typeof content> };
        responses: Record<string, unknown>;
      };
}

function pathParam(name: string, format?: string) {
  return {
    name,
    in: "path",
    required: true,
    schema: format ? { type: "string", format } : { type: "string" },
  };
}

function headerParam(name: string, description: string, format?: string) {
  return {
    name,
    in: "header",
    required: true,
    description,
    schema: format ? { type: "string", format } : { type: "string" },
  };
}

const id = pathParam("id", "uuid");
const staffLogin = operation(
  "Synthetic staff login",
  loginResponseSchema,
  loginSchema,
  false,
);

// Reusable lightweight contract schemas for supported operational, continuity, auth, and clinical routes
const okJson = z.object({ ok: z.boolean().optional() }).passthrough();
const itemListJson = z.object({ items: z.array(z.unknown()) }).passthrough();
const healthJson = z.object({
  status: z.string(),
  service: z.string(),
  schemaTarget: z.string().optional(),
  sourceRevision: z.string().optional(),
});
const mfaEnrollOutput = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
  recoveryCodes: z.array(z.string()).optional(),
});
const totpCodeInput = z.object({ code: z.string().min(6).max(16) });
const mfaVerifyInput = z.object({
  orgId: z.string(),
  challengeId: z.uuid(),
  code: z.string().min(6).max(64),
});
const stepUpInput = z.object({
  code: z.string().min(6).max(64),
  method: z.enum(["totp", "recovery"]).optional(),
});
const resetRequestInput = z.object({
  account: z.enum(["staff", "patient"]),
  orgId: z.string(),
  email: z.string().email(),
});
const resetConfirmInput = z.object({
  account: z.enum(["staff", "patient"]),
  orgId: z.string(),
  token: z.string(),
  password: z.string().min(12),
});
const patientSignupInput = z.object({
  phone: z.string().min(10).max(15),
  password: z.string().min(12).max(128),
  name: z.string().min(2),
  dob: z.string(),
  sex: z.enum(["MALE", "FEMALE", "OTHER"]).optional(),
  email: z.string().email().optional().nullable(),
  preferredLang: z.string().optional(),
});
const patientLoginInput = z.object({
  identifier: z.string().min(3),
  password: z.string().min(1),
});
const patientOtpStartInput = z.object({
  phone: z.string().optional(),
  abha: z.string().optional(),
  purpose: z.enum(["kiosk", "home"]).optional(),
});
const patientOtpVerifyInput = z.object({
  challengeId: z.string(),
  code: z.string(),
  purpose: z.enum(["kiosk", "home"]).optional(),
});
const webauthnOptionsAuthInput = z.object({
  orgId: z.string(),
  email: z.string().email(),
});
const webauthnVerifyInput = z.object({
  challengeId: z.string(),
  credential: z.unknown(),
});
const intakeTranslateInput = z.object({
  text: z.string().min(1).max(1000),
  sourceLanguageCode: z.string().optional(),
});
const intakeChatInput = z.object({
  encounter_id: z.string().optional(),
  current_input: z.string().min(1).max(1000),
  system_type: z.enum(["ALLOPATHY", "AYURVEDA", "COMBINED"]).optional(),
  language: z.string().optional(),
  step_index: z.number().int().min(0).max(10).optional(),
  turns: z
    .array(z.object({ question: z.string(), answer: z.string() }))
    .optional(),
});
const genericObjectInput = z.object({}).passthrough();

type SpecEntry = {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  summary: string;
  security: SecurityMode;
  status?: string;
  req?: z.ZodType;
  res?: z.ZodType;
  params?: Record<string, unknown>[];
};

const idempotencyHeader = headerParam(
  "Idempotency-Key",
  "Client-supplied UUID v4 for idempotent mutation retries",
  "uuid",
);

const supportedEndpoints: SpecEntry[] = [
  // Readiness & Discovery (Public)
  {
    method: "get",
    path: "/healthz",
    summary: "Runtime readiness and active clinical schema target",
    security: "public",
    res: healthJson,
  },
  {
    method: "get",
    path: "/api/v1/capabilities",
    summary:
      "Runtime workflow capability flags (dynamically reflects active dispensing & AI config)",
    security: "public",
    res: capabilitySchema,
  },
  {
    method: "get",
    path: "/api/v1/auth/clinical",
    summary: "Clinical CBC workspace availability flag",
    security: "public",
    res: z.object({ enabled: z.boolean() }),
  },
  {
    method: "get",
    path: "/api/v1/auth/password-reset/capabilities",
    summary: "Staff and patient password reset provider availability",
    security: "public",
    res: z.object({ available: z.boolean() }),
  },
  {
    method: "get",
    path: "/api/v1/auth/webauthn/capabilities",
    summary: "Passkey WebAuthn relying-party configuration capabilities",
    security: "public",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/auth/patient/otp/capabilities",
    summary: "Patient OTP verification channel capabilities",
    security: "public",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/kiosk/capabilities",
    summary: "Kiosk intake supported languages and speech capabilities",
    security: "public",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/kiosk/speech/{locale}/{prompt}",
    summary: "Multilingual audio prompt synthesis for kiosk onboarding",
    security: "public",
    params: [pathParam("locale"), pathParam("prompt")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/kiosk/intake",
    summary:
      "Submit consented synthetic patient kiosk intake and create encounter",
    security: "public",
    status: "201",
    req: kioskIntakeSchema,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "post",
    path: "/api/v1/intake/translate",
    summary: "Redacted clinical-lexicon wording translation preview",
    security: "public",
    req: intakeTranslateInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/intake/chat",
    summary: "Multilingual kiosk conversational triage turn",
    security: "public",
    req: intakeChatInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/algorithms/{name}",
    summary:
      "Evaluate pure TypeScript deterministic clinical & operational algorithms",
    security: "public",
    params: [
      {
        name: "name",
        in: "path",
        required: true,
        schema: {
          type: "string",
          enum: [
            "sentinel",
            "rx-to-shelf",
            "drift-radar",
            "threadpulse",
            "dispensing-plan",
            "savings-meter",
            "double-entry-ledger",
            "refill-warning",
          ],
        },
      },
    ],
    req: genericObjectInput,
    res: okJson,
  },

  // Staff Authentication, MFA, Passkeys, Password Reset & Sessions
  {
    method: "post",
    path: "/api/v1/auth/password-reset/request",
    summary: "Initiate anti-enumeration password recovery request",
    security: "public",
    status: "202",
    req: resetRequestInput,
    res: z.object({ message: z.string() }),
  },
  {
    method: "post",
    path: "/api/v1/auth/password-reset/confirm",
    summary: "Complete password reset and revoke all active sessions",
    security: "public",
    req: resetConfirmInput,
    res: z.object({ reset: z.literal(true) }),
  },
  {
    method: "post",
    path: "/api/v1/auth/mfa/verify",
    summary:
      "Complete second-factor login challenge with TOTP or recovery code",
    security: "public",
    req: mfaVerifyInput,
    res: loginResponseSchema,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/authenticate/options",
    summary: "Begin WebAuthn passkey authentication assertion",
    security: "public",
    req: webauthnOptionsAuthInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/authenticate/verify",
    summary: "Verify WebAuthn passkey signature and establish staff session",
    security: "public",
    req: webauthnVerifyInput,
    res: loginResponseSchema,
  },
  {
    method: "get",
    path: "/api/v1/auth/mfa/status",
    summary: "Read current staff MFA enrollment and passkey status",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/mfa/totp/enroll",
    summary: "Generate TOTP enrollment secret and recovery codes",
    security: "staff",
    res: mfaEnrollOutput,
  },
  {
    method: "post",
    path: "/api/v1/auth/mfa/totp/confirm",
    summary: "Verify first TOTP code to activate MFA factor",
    security: "staff",
    req: totpCodeInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/mfa/disable",
    summary: "Disable staff TOTP MFA factor with recent step-up",
    security: "staff",
    req: stepUpInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/step-up",
    summary: "Satisfy high-privilege step-up authentication window",
    security: "staff",
    req: stepUpInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/auth/webauthn/credentials",
    summary: "List registered passkey credentials for staff account",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/register/options",
    summary: "Create WebAuthn attestation options for new passkey",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/register/verify",
    summary: "Verify and persist WebAuthn passkey credential",
    security: "staff",
    req: webauthnVerifyInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/stepup/options",
    summary: "Create WebAuthn assertion challenge for step-up auth",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/stepup/verify",
    summary: "Verify WebAuthn step-up assertion",
    security: "staff",
    req: webauthnVerifyInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/webauthn/credentials/{id}/revoke",
    summary: "Revoke a registered passkey credential",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/auth/sessions",
    summary: "List active staff sessions for current principal",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/sessions/rotate",
    summary: "Rotate current opaque staff session token",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/sessions/revoke-others",
    summary: "Revoke all other staff sessions for current user",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/sessions/revoke-all",
    summary: "Revoke all staff sessions including current token",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/sessions/{id}/revoke",
    summary: "Revoke a specific staff session by hashed token id",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },

  // Patient Auth, OTP, Profile & Continuity Companion
  {
    method: "post",
    path: "/api/v1/auth/patient/signup",
    summary: "Register durable synthetic patient credential and issue session",
    security: "public",
    status: "201",
    req: patientSignupInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/login",
    summary: "Authenticate patient via phone/email/ABHA and password",
    security: "public",
    req: patientLoginInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/logout",
    summary: "Revoke active patient bearer or cookie session",
    security: "public",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/otp/start",
    summary: "Start synthetic patient OTP verification challenge",
    security: "public",
    req: patientOtpStartInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/otp/verify",
    summary:
      "Verify patient OTP and optionally establish patient Health Thread session",
    security: "public",
    req: patientOtpVerifyInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/auth/patient/me",
    summary: "Current authenticated patient identity",
    security: "patient",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/auth/patient/sessions",
    summary: "List active sessions for authenticated patient",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/sessions/rotate",
    summary: "Rotate patient session token",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/sessions/revoke-others",
    summary: "Revoke other active patient sessions",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/sessions/revoke-all",
    summary: "Revoke all active patient sessions",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/auth/patient/sessions/{id}/revoke",
    summary: "Revoke specific patient session (requires password confirmation)",
    security: "patient",
    params: [pathParam("id")],
    req: z.strictObject({ password: z.string().min(1).max(200) }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/patient/{id}/profile",
    summary: "Read patient profile (self or clinic-scoped staff)",
    security: "patient",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/patient/{id}/profile",
    summary: "Update authenticated patient profile",
    security: "patient",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/patient/{id}/preferences",
    summary: "Read authenticated patient UI/reminder preferences",
    security: "patient",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/patient/{id}/preferences",
    summary: "Update authenticated patient preferences",
    security: "patient",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/patient/{id}/ayurveda",
    summary: "Read patient Ayurvedic prakriti profile",
    security: "patient",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/patient/{id}/ayurveda",
    summary: "Update patient Ayurvedic prakriti profile",
    security: "patient",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/thread",
    summary: "Keyset-paginated consented Patient Health Thread projection",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/check-in",
    summary:
      "Record consented post-visit home check-in and evaluate Drift Radar",
    security: "patient",
    status: "201",
    req: checkInSchema,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "get",
    path: "/api/v1/home/companion/drift",
    summary: "Patient home monitoring vitals & Drift Radar alerts",
    security: "patient",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/recovery-plan",
    summary: "Published clinician recovery plan visible to patient",
    security: "patient",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/recovery-explanations",
    summary: "Patient-visible clinician-approved recovery explanations",
    security: "patient",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/prescriptions",
    summary: "Consented prescriptions linked to patient account",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/refills",
    summary: "Submit approved medicine refill request",
    security: "patient",
    req: z.strictObject({ lineId: z.uuid() }),
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/refills/{id}/cancel",
    summary: "Cancel active refill request",
    security: "patient",
    params: [id],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/her",
    summary: "Read consented HER wellness logs",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/her",
    summary: "Record consented HER cycle or symptom entry",
    security: "patient",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/her/consent",
    summary: "Grant or revoke HER tracking consent",
    security: "patient",
    req: z.strictObject({ granted: z.boolean() }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/vitalis",
    summary: "Read consented Vitalis wellness metrics",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/vitalis",
    summary: "Record consented Vitalis wellness check-in",
    security: "patient",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/vitalis/consent",
    summary: "Grant or revoke Vitalis tracking consent",
    security: "patient",
    req: z.strictObject({ granted: z.boolean() }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/wellness/shares",
    summary: "List active patient wellness shares to clinicians",
    security: "patient",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/wellness/shares",
    summary: "Create scoped wellness summary share for clinician",
    security: "patient",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/wellness/shares/{id}/revoke",
    summary: "Revoke patient wellness share",
    security: "patient",
    params: [id],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/home/companion/prakriti",
    summary: "Read authenticated patient companion Prakriti summary",
    security: "patient",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/home/companion/yoga",
    summary: "Record patient yoga practice session",
    security: "patient",
    req: genericObjectInput,
    res: okJson,
  },

  // Encounters / Purpose Withdrawals / AYUSH / Clinical PRUNE
  {
    method: "post",
    path: "/api/v1/encounters/{id}/revoke/{purpose}",
    summary:
      "Withdraw purpose-specific optional kiosk consent (pharmacy, remote, or research)",
    security: "staff",
    params: [
      id,
      {
        name: "purpose",
        in: "path",
        required: true,
        schema: { type: "string", enum: ["pharmacy", "remote", "research"] },
      },
    ],
    res: z.object({ revoked: z.literal(true), purpose: z.string() }),
  },
  {
    method: "get",
    path: "/api/v1/ayush/cases/{id}",
    summary:
      "Read clinician AYUSH Dashavidha examination & concurrent prescriptions",
    security: "staff",
    params: [id],
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/ayush/cases/{id}",
    summary: "Optimistic-locked save of AYUSH clinical note",
    security: "staff",
    params: [id],
    req: z.strictObject({
      version: z.number().int().min(0),
      note: ayushNoteSchema,
    }),
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/draft-soap",
    summary: "Doctor-only redacted clinical SOAP draft with signed receipt",
    security: "staff",
    req: clinicalSoapInput,
    res: clinicalSoapResult,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/translate-symptoms",
    summary: "Doctor-only local/PRUNE symptom wording translation",
    security: "staff",
    req: clinicalTranslationInput,
    res: clinicalTranslationResult,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/translate-note",
    summary: "Doctor-only signed clinical note patient translation",
    security: "staff",
    req: clinicalTranslationInput,
    res: clinicalTranslationResult,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/review-translation",
    summary: "Doctor-only verification of reviewed clinical translation",
    security: "staff",
    req: clinicalTranslationReview,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/explain-recovery",
    summary: "Doctor-only generation of recovery plan explanation draft",
    security: "staff",
    req: clinicalExplanationInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/fallback-recovery",
    summary: "Doctor-only deterministic template recovery explanation",
    security: "staff",
    req: clinicalExplanationInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/publish-recovery",
    summary:
      "Doctor-only publish verified recovery explanation to Patient Thread",
    security: "staff",
    req: clinicalRecoveryReview,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/explain-medicine",
    summary: "Doctor-only plain-language medication instruction draft",
    security: "staff",
    req: clinicalExplanationInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/explain-rejection",
    summary:
      "Doctor-only deterministic reason formatting for Rx equivalence rejection",
    security: "staff",
    req: rejectionExplanationInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/prune/clinical/suggest-search",
    summary: "Doctor-only bounded formulary SKU search suggestions",
    security: "staff",
    req: medicineSearchInput,
    res: medicineSearchResultSchema,
  },

  // Clinical Pharmacy, Dispensing, Procurement & Ledger
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/catalog",
    summary: "List clinic-scoped formulary SKUs",
    security: "staff",
    res: catalogSchema,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/catalog",
    summary: "Register formulary SKU in clinic organization",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/catalog/substitution-evidence",
    summary: "List therapeutic equivalence substitution evidence records",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/catalog/substitution-evidence",
    summary: "Add documented generic substitution evidence",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/catalog/substitution-evidence/{id}/revoke",
    summary: "Revoke substitution evidence record",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/generic-candidates",
    summary: "List allergy-safe eligible generic substitutes & stock units",
    security: "staff",
    res: genericCandidatesResponseSchema,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/inventory",
    summary: "Paginated clinic FEFO batch inventory overview",
    security: "staff",
    res: inventorySchema,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/inventory/batches/{id}/writeoffs",
    summary: "List batch stock write-offs for audit trail",
    security: "staff",
    params: [pathParam("id")],
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/inventory/batches/{id}/writeoffs",
    summary: "Record atomic batch write-off and adjustment journal",
    security: "staff",
    params: [pathParam("id"), idempotencyHeader],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/prescriptions/draft/{id}",
    summary: "Load saved OPD prescription draft for encounter",
    security: "staff",
    params: [id],
    res: savedPrescriptionDraftSchema,
  },
  {
    method: "put",
    path: "/api/v1/clinical/pharmacy/prescriptions/draft/{id}",
    summary: "Save OPD prescription draft with optimistic revision check",
    security: "staff",
    params: [id],
    req: savedPrescriptionDraftSchema,
    res: savedPrescriptionDraftSchema,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/prescriptions/quote",
    summary:
      "Deterministic FEFO availability and pricing quote with HMAC approval token",
    security: "staff",
    req: signPrescriptionSchema,
    res: prescriptionQuoteSchema,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/prescriptions",
    summary: "Sign approved prescription and reserve FEFO stock lots",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/prescriptions/encounter/{id}",
    summary: "List signed prescriptions for encounter",
    security: "staff",
    params: [id],
    res: prescriptionsSchema,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/inflow",
    summary: "Cashier pharmacy dispensing queue",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/inflow/{id}/quote",
    summary: "Re-quote reserved inflow prescription prior to POS checkout",
    security: "staff",
    params: [id],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/pharmacy/checkout",
    summary: "Idempotent atomic POS FEFO checkout and double-entry ledger post",
    security: "staff",
    status: "201",
    req: checkoutSchema,
    res: invoiceSchema,
    params: [idempotencyHeader],
  },
  {
    method: "get",
    path: "/api/v1/clinical/pharmacy/receipts/{id}",
    summary: "Read persisted pharmacy sale receipt",
    security: "staff",
    params: [pathParam("id")],
    res: invoiceSchema,
  },
  {
    method: "get",
    path: "/api/v1/clinical/procurement/suppliers",
    summary: "List registered pharmaceutical suppliers",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/procurement/suppliers",
    summary: "Register active supplier",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/clinical/procurement/suppliers/{id}/status",
    summary: "Activate or suspend supplier",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/procurement/orders",
    summary: "List purchase orders in clinic",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/procurement/orders",
    summary: "Create draft purchase order",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "post",
    path: "/api/v1/clinical/procurement/orders/{id}/issue",
    summary: "Issue purchase order to active supplier",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/procurement/grn",
    summary: "List goods receipt notes (GRNs)",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/procurement/grn",
    summary: "Post GRN, mint FEFO batch lots & credit payable journal",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "get",
    path: "/api/v1/clinical/ledger",
    summary: "Read balanced integer-paise general ledger & entries",
    security: "staff",
    res: ledgerSchema,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ledger/lock",
    summary: "Advance accounting lock date for period close (requires step-up)",
    security: "staff",
    req: lockPeriodSchema,
    res: okJson,
  },

  // Clinical IPD, Casualty, Nurse Calls & Continuity Staff Actions
  {
    method: "get",
    path: "/api/v1/clinical/ipd/board",
    summary: "Read clinic IPD beds, admissions and active distress alerts",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/locations",
    summary: "Create IPD ward/bed location",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/locations/{id}/maintenance",
    summary: "Place IPD bed in maintenance status",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/locations/{id}/ready",
    summary: "Mark IPD bed clean/ready",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/admissions",
    summary: "Admit consented encounter to ready IPD bed",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/admissions/{id}/transfer",
    summary: "Atomically transfer IPD patient between ready beds",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/admissions/{id}/discharge",
    summary: "Discharge IPD patient with balanced billing check",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/ipd/billing",
    summary: "List IPD admission charges & settlements",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/admissions/{id}/billing",
    summary: "Post IPD charge or settlement entry",
    security: "staff",
    params: [pathParam("id"), idempotencyHeader],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/beds/{bedId}/distress",
    summary: "Raise bed Code Blue / urgent distress alert",
    security: "staff",
    status: "201",
    params: [pathParam("bedId")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/ipd/distress/active",
    summary: "List active IPD distress alerts",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/distress/{id}/acknowledge",
    summary: "Clinician acknowledges active IPD distress alert",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/ipd/distress/{id}/resolve",
    summary: "Resolve IPD distress alert",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/casualty/board",
    summary: "Read casualty bays, admissions and active referrals",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/locations",
    summary: "Create casualty observation bay",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/locations/{id}/ready",
    summary: "Mark casualty bay clean/ready",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/admissions",
    summary: "Admit encounter into casualty bay",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/admissions/{id}/discharge",
    summary: "Discharge casualty admission",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/referrals",
    summary: "Create nurse-to-doctor or casualty referral",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/referrals/{id}/acknowledge",
    summary: "Doctor acknowledges casualty referral",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/casualty/encounters/{id}/emergency-access",
    summary: "Grant audited break-glass emergency encounter access",
    security: "staff",
    status: "201",
    params: [id],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/casualty/encounters/{id}/emergency-access/{grant}",
    summary: "Read encounter under active audited emergency grant",
    security: "staff",
    params: [id, pathParam("grant")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/nurse-calls",
    summary: "List prioritized Drift Radar & inpatient nurse outreach tasks",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/nurse-calls/tasks/{id}/acknowledge",
    summary: "Acknowledge nurse outreach task",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/nurse-calls/outcomes",
    summary: "Record nurse outreach follow-up outcome",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/recovery/{encounter}",
    summary: "Doctor-scoped consented remote recovery summary & check-ins",
    security: "staff",
    params: [pathParam("encounter")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/recovery/{encounter}",
    summary: "Save clinician recovery instructions for encounter",
    security: "staff",
    params: [pathParam("encounter")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/refills/approval/{encounter}",
    summary: "Read doctor refill authorizations for encounter lines",
    security: "staff",
    params: [pathParam("encounter")],
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/refills/approval/{line}",
    summary: "Approve dispense line for future patient refill requests",
    security: "staff",
    params: [pathParam("line")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/refills",
    summary: "Cashier queue of active patient refill requests",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/refills/{id}/hold",
    summary: "Place FEFO stock hold on approved refill request",
    security: "staff",
    params: [id],
    req: z.strictObject({ confirmed: z.literal(true) }),
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/refills/{id}/release",
    summary: "Release refill stock hold back to clinic inventory",
    security: "staff",
    params: [id],
    req: z.strictObject({ confirmed: z.literal(true) }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/wellness/{encounter}",
    summary: "Doctor read of patient-shared wellness summaries for encounter",
    security: "staff",
    params: [pathParam("encounter")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/bridge/threadpulse/hazard",
    summary:
      "Admin continuity cohort refill demand forecast (no per-patient inference)",
    security: "staff",
    res: okJson,
  },

  // Command Center, HQ Fleet, Attendance/Roster, Audit & Billing
  {
    method: "get",
    path: "/api/v1/clinical/command/clinics",
    summary: "List clinics in staff organization",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/expenses",
    summary: "List clinic operating expenses & recurring series",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/expenses",
    summary: "Record clinic expense & double-entry journal",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/expenses/{id}/occurrences",
    summary: "Generate recurring expense posting",
    security: "staff",
    params: [pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "delete",
    path: "/api/v1/clinical/command/expenses/{id}",
    summary: "Reverse posted clinic expense with offsetting journal",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/equipment",
    summary: "List biomedical equipment registry for clinic",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/equipment",
    summary: "Register biomedical equipment asset",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "delete",
    path: "/api/v1/clinical/command/equipment/{id}",
    summary: "Decommission biomedical equipment asset",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/roster/{clinic}",
    summary: "Read clinic staff shift roster & check-in state",
    security: "staff",
    params: [pathParam("clinic")],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/roster/{clinic}/shifts",
    summary: "Create clinic shift template",
    security: "staff",
    status: "201",
    params: [pathParam("clinic")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/clinical/command/roster/{clinic}/shifts/{id}",
    summary: "Update clinic shift template",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "delete",
    path: "/api/v1/clinical/command/roster/{clinic}/shifts/{id}",
    summary: "Remove clinic shift template",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    res: okJson,
  },
  {
    method: "put",
    path: "/api/v1/clinical/command/roster/{clinic}/staff/{id}/shift",
    summary: "Assign staff member to clinic shift",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/roster/{clinic}/staff/{id}/check-in",
    summary: "Record staff shift check-in",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/roster/{clinic}/staff/{id}/check-out",
    summary: "Record staff shift check-out",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/audit",
    summary: "Scoped audit event log (requires ADMIN/OWNER role)",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/notifications",
    summary: "List clinic-scoped staff notifications",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/notifications/read",
    summary: "Mark scoped notification as read",
    security: "staff",
    req: z.strictObject({ id: z.string().min(1) }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/fleet",
    summary: "Organization HQ fleet overview and clinic metrics",
    security: "staff",
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/hq/organization",
    summary: "Register organization settings during HQ setup",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/hq/branches",
    summary: "Provision clinic branch & clinic manager account",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/branches/{id}",
    summary: "Read HQ branch detail & staff directory",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/branches/{id}/duty",
    summary: "Read HQ branch on-duty shift schedule",
    security: "staff",
    params: [pathParam("id")],
    res: okJson,
  },
  {
    method: "patch",
    path: "/api/v1/clinical/command/hq/branches/{id}/status",
    summary: "Activate or pause clinic branch",
    security: "staff",
    params: [pathParam("id")],
    req: z.strictObject({ status: z.enum(["active", "paused"]) }),
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/stock",
    summary: "Organization-wide HQ batch stock overview",
    security: "staff",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/transfers",
    summary: "List inter-branch stock transfers",
    security: "staff",
    res: itemListJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/hq/transfers",
    summary: "Execute single-lot atomic inter-branch stock transfer",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/clinical/command/hq/transfers/batch",
    summary: "Execute atomic multi-line inter-branch stock transfer",
    security: "staff",
    status: "201",
    req: stockTransferBatchSchema,
    res: okJson,
    params: [idempotencyHeader],
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/finance",
    summary: "Aggregated integer-paise HQ finance summary",
    security: "staff",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/clinical/command/hq/finance/branches/{clinic}/receipts/{id}",
    summary: "Read branch receipt from HQ finance view",
    security: "staff",
    params: [pathParam("clinic"), pathParam("id")],
    res: invoiceSchema,
  },
  {
    method: "get",
    path: "/api/v1/billing",
    summary:
      "Read tenant subscription state, sandbox availability, and checkouts",
    security: "staff",
    res: billingSnapshotSchema,
  },
  {
    method: "post",
    path: "/api/v1/billing/checkouts",
    summary: "Create idempotent subscription checkout attempt",
    security: "staff",
    status: "201",
    req: genericObjectInput,
    res: checkoutSessionSchema,
    params: [idempotencyHeader],
  },
  {
    method: "post",
    path: "/api/v1/billing/checkouts/{id}/resume",
    summary: "Resume pending subscription checkout session",
    security: "staff",
    params: [id],
    res: checkoutSessionSchema,
  },
  {
    method: "post",
    path: "/api/v1/billing/checkouts/{id}/verify",
    summary: "Verify checkout completion against sandbox/provider order",
    security: "staff",
    params: [id],
    req: genericObjectInput,
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/billing/checkouts/{id}/reconcile",
    summary: "Reconcile stuck pending checkout with provider query",
    security: "staff",
    params: [id],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/billing/checkouts/{id}/dismiss",
    summary: "Dismiss expired or cancelled checkout notice",
    security: "staff",
    params: [id],
    res: okJson,
  },
  {
    method: "post",
    path: "/api/v1/billing/subscription/cancel",
    summary: "Schedule cancellation at end of current billing period",
    security: "staff",
    res: okJson,
  },
  {
    method: "get",
    path: "/api/v1/billing/history/export",
    summary: "Export tenant billing history (requires active entitlement)",
    security: "staff",
    res: okJson,
  },
];

const dynamicPaths: Record<string, Record<string, unknown>> = {};
for (const entry of supportedEndpoints) {
  let pathItem = dynamicPaths[entry.path];
  if (!pathItem) {
    pathItem = {};
    dynamicPaths[entry.path] = pathItem;
  }
  pathItem[entry.method] = operation(
    entry.summary,
    entry.res ?? okJson,
    entry.req,
    entry.security,
    entry.status ?? "200",
    entry.params ?? [],
  );
}

export const integrationOpenapi = {
  openapi: "3.1.0",
  info: {
    title: "Dhaaga persistent synthetic intake API",
    version: "0.2.0",
    description:
      "Synthetic staff-assisted intake, clinician review, patient continuity companion, and clinic ERP operations. Scoped prescription signing and dispensing are available when enabled. Private internal, compatibility, fixture, and disabled interfaces are classified out-of-band rather than exposed here.",
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description:
          "Opaque persisted one-hour staff session; no JWT claims accepted from the client",
      },
      staffCookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-jeevika-staff",
        description:
          "Opaque staff session for the configured same-origin HTTPS deployment.",
      },
      patientBearerAuth: {
        type: "http",
        scheme: "bearer",
        description: "Opaque persisted patient companion session token.",
      },
      patientCookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-jeevika-patient",
        description:
          "Opaque patient session for the configured same-origin HTTPS deployment.",
      },
    },
  },
  paths: {
    ...dynamicPaths,
    "/api/v1/cbc/capabilities": {
      get: operation(
        "CBC synthetic workspace availability",
        cbcCapabilitiesSchema,
        undefined,
        false,
      ),
    },
    "/api/v1/cbc/reports": {
      get: {
        ...operation(
          "Doctor-only CBC reports for a consented encounter",
          cbcListSchema,
        ),
        parameters: [
          {
            name: "encounterId",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "cursor",
            in: "query",
            required: false,
            schema: { type: "string" },
          },
        ],
      },
      post: {
        ...operation(
          "Create a synthetic CBC draft with recorded processing permission",
          cbcReportSchema,
          cbcCreateSchema,
          true,
          "201",
        ),
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
      },
    },
    "/api/v1/cbc/reports/{id}": {
      parameters: [id],
      get: operation(
        "Read report revisions and research results",
        cbcReportSchema,
      ),
      delete: operation(
        "Delete measurements and private source",
        z.object({ deleted: z.boolean() }),
      ),
    },
    "/api/v1/cbc/reports/{id}/confirm": {
      parameters: [id],
      post: {
        ...operation(
          "Confirm an immutable normalized measurement revision",
          cbcReportSchema,
          cbcConfirmSchema,
        ),
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
      },
    },
    "/api/v1/cbc/reports/{id}/predict": {
      parameters: [id],
      post: {
        ...operation(
          "Execute frozen research model on a saved revision",
          cbcReportSchema,
          cbcPredictSchema,
        ),
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
      },
    },
    "/api/v1/cbc/reports/{id}/document": {
      parameters: [id],
      put: {
        summary:
          "Retain a bounded original in private R2 with explicit source permission",
        security: staffSecurity,
        parameters: [
          {
            name: "X-Source-Retention-Consent",
            in: "header",
            required: true,
            schema: { type: "string", const: "true" },
          },
        ],
        requestBody: {
          required: true,
          content: Object.fromEntries(
            ["application/pdf", "image/png", "image/jpeg"].map((type) => [
              type,
              {
                schema: {
                  type: "string",
                  format: "binary",
                  maxLength: 10485760,
                },
              },
            ]),
          ),
        },
        responses: {
          "200": {
            description: "Original retained",
            content: content(cbcReportSchema),
          },
        },
      },
      get: {
        summary: "Download an authorized private original",
        security: staffSecurity,
        responses: { "200": { description: "Private no-store binary source" } },
      },
    },
    "/api/v1/auth/login": {
      post: {
        ...staffLogin,
        parameters: [
          {
            name: "X-Jeevika-Session",
            in: "header",
            description:
              "Request a cookie session on an enabled same-origin HTTPS deployment.",
            schema: { type: "string", const: "cookie" },
          },
        ],
        responses: {
          ...staffLogin.responses,
          "200": {
            description:
              "Established staff session or a challenge requiring MFA before session creation.",
            headers: {
              "Set-Cookie": {
                description:
                  "Present on successful cookie-mode sign-in. The session cookie is Secure, HttpOnly, and SameSite=Strict.",
                schema: { type: "string" },
              },
            },
            content: {
              "application/json": {
                schema: {
                  oneOf: [
                    z.toJSONSchema(loginResponseSchema),
                    z.toJSONSchema(staffCookieResponseSchema),
                    z.toJSONSchema(mfaChallengeResponseSchema),
                  ],
                },
              },
            },
          },
        },
      },
    },
    "/api/v1/auth/me": {
      get: operation(
        "Current server-authorized role and clinic",
        principalSchema,
      ),
    },
    "/api/v1/auth/logout": {
      post: operation(
        "Revoke current session",
        z.object({ loggedOut: z.literal(true) }),
      ),
    },
    "/api/v1/encounters": {
      get: operation(
        "Latest 100 consented encounters in the staff clinic",
        encounterListSchema,
      ),
      post: {
        ...operation(
          "Create consented intake atomically",
          encounterSchema,
          intakeSchema,
          true,
          "201",
        ),
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", format: "uuid" },
            description:
              "Reuse with the same payload for safe retry; replay returns 200",
          },
        ],
      },
    },
    "/api/v1/encounters/{id}": {
      parameters: [id],
      get: operation(
        "Read a consented encounter in the staff clinic",
        encounterSchema,
      ),
    },
    "/api/v1/encounters/{id}/review": {
      parameters: [id],
      post: operation(
        "Doctor-only routine review; cannot downgrade emergency",
        z.object({ reviewed: z.literal(true) }),
        reviewSchema,
      ),
    },
    "/api/v1/encounters/{id}/revoke": {
      parameters: [id],
      post: operation(
        "Staff records withdrawal of care consent",
        z.object({ revoked: z.literal(true) }),
      ),
    },
  },
};
