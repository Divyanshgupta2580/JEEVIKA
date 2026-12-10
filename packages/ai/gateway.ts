import {
  GeminiWorkerAdapter,
  type GroqSupervisorAdapter,
  LocalFallbackAdapter,
  type MockAiAdapter,
} from "./adapters";
import {
  AI_DEFAULT_TIMEOUT_MS,
  type AiGatewayRequest,
  type AiGatewayResponse,
  type AiProviderAdapter,
  AiProviderError,
  aiGatewayRequestSchema,
  aiGatewayResponseSchema,
  isClinicalRestrictedTask,
} from "./types";

export * from "./adapters";
export * from "./types";

/**
 * Regex redaction is defense in depth, NOT a guarantee of de-identification.
 * Never send arbitrary clinical free text through an external provider.
 */
export function redact(text: string, names: string[] = []) {
  let result = text;
  const sorted = [...names].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    result = result.replaceAll(name, "[NAME]");
  }
  return result
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[EMAIL]")
    .replace(/\b(?:\+91[-\s]?)?[6-9]\d{9}\b/g, "[IDENTIFIER]")
    .replace(/\b\d[\d\s-]{8,}\d\b/g, "[IDENTIFIER]");
}

export function sourceSummary(sources: { id: string; text: string }[]) {
  return {
    provider: "local-template",
    externalCalls: 0,
    lines: sources.map((s) => ({ text: s.text, citations: [s.id] })),
    requiresClinicianReview: true,
  };
}

export type AiGatewayConfig = {
  /** Must stay false until AI-02 and AI-03 verification passes. */
  liveProviderEnabled?: boolean;
  environment?: string;
  timeoutMs?: number;
  worker?: AiProviderAdapter;
  supervisor?: GroqSupervisorAdapter;
  localFallback?: LocalFallbackAdapter;
  mockAdapter?: MockAiAdapter;
  useLocalFallbackOnDisabled?: boolean;
};

export function createAiGateway(config: AiGatewayConfig = {}) {
  const liveEnabled =
    config.liveProviderEnabled === true && config.environment !== "production";
  const timeoutMs = config.timeoutMs ?? AI_DEFAULT_TIMEOUT_MS;
  const localFallback = config.localFallback ?? new LocalFallbackAdapter();

  return {
    isLiveEnabled(): boolean {
      return liveEnabled;
    },

    async execute(
      rawInput: AiGatewayRequest | Record<string, unknown>,
      callerSignal?: AbortSignal,
    ): Promise<AiGatewayResponse> {
      const start = performance.now();
      const parsed = aiGatewayRequestSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new AiProviderError(
          "INVALID_REQUEST",
          "AI gateway request failed schema validation.",
          400,
        );
      }
      const req = parsed.data;
      const sanitizedPrompt = redact(req.prompt, req.identifiersToRedact);
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);

      if (signal.aborted) {
        throw new AiProviderError(
          "TIMEOUT",
          "Request aborted before execution",
          504,
        );
      }

      // Offline test mock takes precedence only when explicitly injected.
      if (config.mockAdapter) {
        const out = await config.mockAdapter.generate(
          {
            task: req.task,
            prompt: sanitizedPrompt,
            systemInstruction: req.systemInstruction,
            maxOutputTokens: req.maxOutputTokens,
            responseSchema: req.responseSchema,
          },
          signal,
        );
        return aiGatewayResponseSchema.parse({
          ok: true,
          provider: out.provider,
          model: out.model,
          content: out.content,
          supervised: false,
          supervisorVerdict: "skipped_mock",
          ...(out.usage ? { usage: out.usage } : {}),
          latencyMs: Math.max(0, Math.round(performance.now() - start)),
        });
      }

      // Clinical-restricted tasks may NEVER call live external providers (Gemini/Groq).
      if (isClinicalRestrictedTask(req.task)) {
        throw new AiProviderError(
          "CLINICAL_RESTRICTED",
          "External AI providers are prohibited for clinical practice, translation, or medical advice.",
          403,
        );
      }

      // Live provider access remains disabled until AI-02 and AI-03 pass.
      if (!liveEnabled || !config.worker) {
        if (config.useLocalFallbackOnDisabled) {
          const fallbackOut = await localFallback.generate(
            {
              task: req.task,
              prompt: sanitizedPrompt,
              systemInstruction: req.systemInstruction,
              maxOutputTokens: req.maxOutputTokens,
            },
            signal,
          );
          return aiGatewayResponseSchema.parse({
            ok: true,
            provider: "local",
            model: fallbackOut.model,
            content: fallbackOut.content,
            supervised: false,
            supervisorVerdict: "skipped_local",
            latencyMs: Math.max(0, Math.round(performance.now() - start)),
          });
        }
        throw new AiProviderError(
          "PROVIDER_DISABLED",
          "Live AI providers are disabled pending AI-02/AI-03 verification.",
          503,
        );
      }

      if (
        config.worker instanceof GeminiWorkerAdapter &&
        isClinicalRestrictedTask(req.task)
      ) {
        throw new AiProviderError(
          "CLINICAL_RESTRICTED",
          "Gemini worker cannot execute clinical tasks.",
          403,
          "gemini",
        );
      }

      const workerOutput = await config.worker.generate(
        {
          task: req.task,
          prompt: sanitizedPrompt,
          systemInstruction: req.systemInstruction,
          maxOutputTokens: req.maxOutputTokens,
          responseSchema: req.responseSchema,
        },
        signal,
      );

      if (req.requiresSupervision) {
        if (!config.supervisor) {
          throw new AiProviderError(
            "PROVIDER_DISABLED",
            "Groq output supervisor is required for live requests but is not configured.",
            503,
            "groq",
          );
        }
        const supervision = await config.supervisor.superviseOutput(
          req.task,
          workerOutput.content,
          signal,
        );
        if (
          !supervision.verdict.approved ||
          supervision.verdict.containsPhiOrClinicalAdvice
        ) {
          throw new AiProviderError(
            "SUPERVISOR_REJECTED",
            `Output blocked by Groq supervisor: ${supervision.verdict.reason}`,
            403,
            "groq",
          );
        }
        return aiGatewayResponseSchema.parse({
          ok: true,
          provider: workerOutput.provider,
          model: workerOutput.model,
          content: workerOutput.content,
          supervised: true,
          supervisorProvider: "groq",
          supervisorModel: supervision.model,
          supervisorVerdict: "approved",
          ...(workerOutput.usage ? { usage: workerOutput.usage } : {}),
          latencyMs: Math.max(0, Math.round(performance.now() - start)),
        });
      }

      return aiGatewayResponseSchema.parse({
        ok: true,
        provider: workerOutput.provider,
        model: workerOutput.model,
        content: workerOutput.content,
        supervised: false,
        supervisorVerdict: "unsupervised_admin",
        ...(workerOutput.usage ? { usage: workerOutput.usage } : {}),
        latencyMs: Math.max(0, Math.round(performance.now() - start)),
      });
    },
  };
}
