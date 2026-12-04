import { z } from "zod";
import {
  approvedPruneModelSchema,
  defaultPruneModel,
  type ApprovedPruneModel,
  type TokenUsage,
} from "../../../../packages/shared/prune-clinical";

export const providerBase = "https://api.withprune.com/v1";
export const providerUrl = `${providerBase}/chat/completions`;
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

export function isApprovedProviderBase(baseUrl: string | undefined): boolean {
  return (baseUrl ?? providerBase).trim().replace(/\/+$/, "") === providerBase;
}

export function resolvePruneModel(
  configured: string | undefined,
  allowDefault = false,
): ApprovedPruneModel | null {
  const value = configured?.trim();
  if (!value) return allowDefault ? defaultPruneModel : null;
  const parsed = approvedPruneModelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

export function requestProvider(
  apiKey: string,
  body: string,
  signal: AbortSignal,
  options: boolean | { uncached?: boolean; featureId?: string } = false,
) {
  const uncached = typeof options === "boolean" ? options : Boolean(options.uncached);
  const featureId = typeof options === "boolean" ? "fixed-ui-copy" : (options.featureId ?? "fixed-ui-copy");
  return fetch(providerUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(uncached ? { "X-Prune-Cache": "off", "X-Prune-Feature-Id": featureId } : {}),
    },
    signal,
    redirect: "manual",
    body,
  });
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
