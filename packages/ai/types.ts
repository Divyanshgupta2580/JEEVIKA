import { z } from "zod";

/**
 * Verified model catalogs (CLOSE-AI Patch 01):
 * - Gemini Developer API: https://ai.google.dev/gemini-api/docs/models
 *   Paid-tier data is not used for product improvement; Terms strictly prohibit
 *   clinical practice, medical advice, or regulated medical device use.
 * - Groq API: https://console.groq.com/docs/models & https://console.groq.com/docs/deprecations
 *   `llama-3.1-8b-instant` removed (retired Aug 16, 2026). Default is `openai/gpt-oss-20b`
 *   with strict `json_schema` constrained decoding and `reasoning_effort: "low"`.
 */
export const DEFAULT_GEMINI_WORKER_MODEL = "gemini-2.5-flash-lite" as const;
export const APPROVED_GEMINI_WORKER_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
] as const;

export const DEFAULT_GROQ_SUPERVISOR_MODEL = "openai/gpt-oss-20b" as const;
export const APPROVED_GROQ_SUPERVISOR_MODELS = ["openai/gpt-oss-20b"] as const;

export const geminiWorkerModelSchema = z.enum(APPROVED_GEMINI_WORKER_MODELS);
export type GeminiWorkerModel = z.infer<typeof geminiWorkerModelSchema>;

export const groqSupervisorModelSchema = z.enum(
  APPROVED_GROQ_SUPERVISOR_MODELS,
);
export type GroqSupervisorModel = z.infer<typeof groqSupervisorModelSchema>;

export const AI_MAX_INPUT_CHARS = 4000;
export const AI_MAX_SYSTEM_CHARS = 1000;
export const AI_MAX_OUTPUT_CHARS = 9000;
export const AI_MAX_RESPONSE_BYTES = 32_768;
export const AI_DEFAULT_TIMEOUT_MS = 3800;

export const aiTaskKindSchema = z.enum([
  "admin_appointment_check",
  "admin_ui_copy_translation",
  "synthetic_demo",
  "clinical_translate_symptoms",
  "clinical_translate_note",
  "clinical_draft_soap",
  "clinical_explain_recovery",
  "clinical_explain_medicine",
  "clinical_explain_rejection",
  "clinical_suggest_search",
]);
export type AiTaskKind = z.infer<typeof aiTaskKindSchema>;

const CLINICAL_RESTRICTED_TASKS = new Set<AiTaskKind>([
  "clinical_translate_symptoms",
  "clinical_translate_note",
  "clinical_draft_soap",
  "clinical_explain_recovery",
  "clinical_explain_medicine",
  "clinical_explain_rejection",
  "clinical_suggest_search",
]);

/**
 * Gemini Developer API and Groq must never be invoked for clinical practice,
 * medical advice, or patient-care text outside explicitly approved offline mocks.
 */
export function isClinicalRestrictedTask(task: AiTaskKind): boolean {
  return CLINICAL_RESTRICTED_TASKS.has(task);
}

export const aiProviderIdSchema = z.enum(["gemini", "groq", "local", "mock"]);
export type AiProviderId = z.infer<typeof aiProviderIdSchema>;

export const aiTokenUsageSchema = z.strictObject({
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
});
export type AiTokenUsage = z.infer<typeof aiTokenUsageSchema>;

export const aiGatewayRequestSchema = z.strictObject({
  task: aiTaskKindSchema,
  prompt: z.string().trim().min(1).max(AI_MAX_INPUT_CHARS),
  systemInstruction: z
    .string()
    .trim()
    .min(1)
    .max(AI_MAX_SYSTEM_CHARS)
    .optional(),
  maxOutputTokens: z.number().int().min(1).max(2048).default(256),
  responseSchema: z.record(z.string(), z.unknown()).optional(),
  requiresSupervision: z.boolean().default(true),
  identifiersToRedact: z
    .array(z.string().trim().min(1).max(200))
    .max(30)
    .default([]),
});
export type AiGatewayRequest = z.infer<typeof aiGatewayRequestSchema>;

export const supervisorVerdictSchema = z.strictObject({
  verdict: z.enum(["APPROVE", "REJECT", "REVIEW_REQUIRED"]),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[\p{L}\p{N}\s.,:;()/-]+$/u),
  policyFlags: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Z0-9_]{2,48}$/),
    )
    .max(10)
    .default([]),
});
export type SupervisorVerdict = z.infer<typeof supervisorVerdictSchema>;

export const aiGatewayResponseSchema = z.strictObject({
  ok: z.literal(true),
  provider: aiProviderIdSchema,
  model: z.string().min(1).max(120),
  content: z.string().min(1).max(AI_MAX_OUTPUT_CHARS),
  supervised: z.boolean(),
  supervisorProvider: aiProviderIdSchema.optional(),
  supervisorModel: z.string().min(1).max(120).optional(),
  supervisorVerdict: z.enum([
    "APPROVE",
    "REJECT",
    "REVIEW_REQUIRED",
    "skipped_local",
    "skipped_mock",
    "unsupervised_admin",
  ]),
  usage: aiTokenUsageSchema.optional(),
  latencyMs: z.number().int().nonnegative(),
});
export type AiGatewayResponse = z.infer<typeof aiGatewayResponseSchema>;

export type AiProviderErrorCode =
  | "PROVIDER_DISABLED"
  | "CLINICAL_RESTRICTED"
  | "POLICY_BLOCKED"
  | "SENSITIVE_DATA_BLOCKED"
  | "INJECTION_BLOCKED"
  | "OUTPUT_UNSAFE"
  | "INVALID_REQUEST"
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "REDIRECT_BLOCKED"
  | "RESPONSE_TOO_LARGE"
  | "INVALID_RESPONSE"
  | "SUPERVISOR_REJECTED"
  | "UPSTREAM_ERROR";

export class AiProviderError extends Error {
  readonly code: AiProviderErrorCode;
  readonly httpStatus: 400 | 403 | 429 | 502 | 503 | 504;
  readonly provider?: AiProviderId;
  readonly resetHeaderRaw?: string;

  constructor(
    code: AiProviderErrorCode,
    message: string,
    httpStatus: 400 | 403 | 429 | 502 | 503 | 504 = 503,
    provider?: AiProviderId,
    resetHeaderRaw?: string,
  ) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.provider = provider;
    this.resetHeaderRaw = resetHeaderRaw;
  }
}

export type AiAdapterInput = {
  task: AiTaskKind;
  prompt: string;
  systemInstruction?: string;
  maxOutputTokens: number;
  responseSchema?: Record<string, unknown>;
};

export type AiAdapterOutput = {
  provider: AiProviderId;
  model: string;
  content: string;
  usage?: AiTokenUsage;
};

export interface AiProviderAdapter {
  readonly id: AiProviderId;
  readonly name: string;
  generate(
    input: AiAdapterInput,
    signal: AbortSignal,
  ): Promise<AiAdapterOutput>;
}

export function resolveGeminiWorkerModel(
  configured: string | undefined,
  allowDefault = true,
): GeminiWorkerModel | null {
  const value = configured?.trim().replace(/^gemini\//, "");
  if (!value) return allowDefault ? DEFAULT_GEMINI_WORKER_MODEL : null;
  const parsed = geminiWorkerModelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function resolveGroqSupervisorModel(
  configured: string | undefined,
  allowDefault = true,
): GroqSupervisorModel | null {
  const value = configured?.trim();
  if (!value) return allowDefault ? DEFAULT_GROQ_SUPERVISOR_MODEL : null;
  const parsed = groqSupervisorModelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
