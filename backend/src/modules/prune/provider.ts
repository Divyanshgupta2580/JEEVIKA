import { z } from "zod";
import {
  approvedPruneModelSchema,
  defaultPruneModel,
  type ApprovedPruneModel,
  type TokenUsage,
} from "../../../../packages/shared/prune-clinical";
import {
  DEFAULT_GEMINI_WORKER_MODEL,
  DEFAULT_GROQ_SUPERVISOR_MODEL,
  resolveGeminiWorkerModel,
  resolveGroqSupervisorModel,
} from "../../../../packages/ai/gateway";

export const providerTimeoutMs = 3800;
export const providerBodyLimit = 32_768;

export const pruneUsageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  total_tokens: z.number().int().nonnegative().optional(),
});

export const pruneMetadataSchema = z.object({
  cache_hit: z.boolean().optional(),
  tokens_saved: z.number().int().nonnegative().optional(),
});

export function resolvePruneModel(
  configured: string | undefined,
  allowDefault = false,
): ApprovedPruneModel | null {
  const value = configured?.trim();
  if (!value) return allowDefault ? defaultPruneModel : null;
  const parsed = approvedPruneModelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function resolveGatewayModels(env: {
  GEMINI_MODEL?: string;
  GROQ_SUPERVISOR_MODEL?: string;
}) {
  return {
    workerModel:
      resolveGeminiWorkerModel(env.GEMINI_MODEL, true) ??
      DEFAULT_GEMINI_WORKER_MODEL,
    supervisorModel:
      resolveGroqSupervisorModel(env.GROQ_SUPERVISOR_MODEL, true) ??
      DEFAULT_GROQ_SUPERVISOR_MODEL,
  };
}

export function minimumReasoningEffort(model: ApprovedPruneModel): "minimal" | "none" {
  // Gemini 3.x models require at least "minimal" (rejecting "none"), whereas 2.5 Flash-Lite disables thinking with "none".
  return model.includes("3.5") ? "minimal" : "none";
}

export function responseModelMatches(
  requested: ApprovedPruneModel,
  returned: string | undefined,
): returned is ApprovedPruneModel {
  if (!returned) return false;
  const canonical = requested.replace(/^gemini\//, "");
  return returned === requested || returned === canonical;
}

export function isTruncatedFinishReason(reason: string | undefined): boolean {
  return reason === "length" || reason === "content_filter";
}

export function extractTokenUsage(
  usage: z.infer<typeof pruneUsageSchema> | undefined,
): TokenUsage | undefined {
  if (!usage) return undefined;
  const normalized: TokenUsage = {
    ...(usage.prompt_tokens !== undefined ? { promptTokens: usage.prompt_tokens } : {}),
    ...(usage.completion_tokens !== undefined ? { completionTokens: usage.completion_tokens } : {}),
    ...(usage.total_tokens !== undefined ? { totalTokens: usage.total_tokens } : {}),
  };
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export async function untilProviderDeadline<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
