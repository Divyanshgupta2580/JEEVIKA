import {
  GeminiWorkerAdapter,
  type GroqSupervisorAdapter,
  LocalFallbackAdapter,
  type MockAiAdapter,
} from "./adapters";
import {
  AI_GUARDIAN_POLICY_VERSION,
  ALLOWED_LIVE_ADMIN_TASKS,
  buildTrustedEnvelope,
  classifySensitiveContent,
  detectPromptOrToolInjection,
  emitAuditMetadata,
  validateApprovedLiveInput,
  validateModelOutputLocally,
} from "./guardian";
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
export * from "./guardian";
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
  fallbackOnSupervisorFailure?: boolean;
};

export function createAiGateway(config: AiGatewayConfig = {}) {
  const liveEnabled =
    config.liveProviderEnabled === true && config.environment !== "production";
  const timeoutMs = config.timeoutMs ?? AI_DEFAULT_TIMEOUT_MS;
  const localFallback = config.localFallback ?? new LocalFallbackAdapter();

  async function tryLocalFallback(
    requestId: string,
    req: AiGatewayRequest,
    signal: AbortSignal,
    start: number,
    errorCategory?: string,
  ): Promise<AiGatewayResponse> {
    const fallbackOut = await localFallback.generate(
      {
        task: req.task,
        prompt: req.prompt,
        systemInstruction: req.systemInstruction,
        maxOutputTokens: req.maxOutputTokens,
      },
      signal,
    );
    emitAuditMetadata({
      requestId,
      task: req.task,
      policyVersion: AI_GUARDIAN_POLICY_VERSION,
      providerAlias: "local-fallback",
      decision: "FALLBACK",
      durationMs: Math.max(0, Math.round(performance.now() - start)),
      ...(errorCategory ? { errorCategory } : {}),
    });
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

  return {
    isLiveEnabled(): boolean {
      return liveEnabled;
    },

    async execute(
      rawInput: AiGatewayRequest | Record<string, unknown>,
      callerSignal?: AbortSignal,
    ): Promise<AiGatewayResponse> {
      const start = performance.now();
      const requestId = crypto.randomUUID();
      const parsed = aiGatewayRequestSchema.safeParse(rawInput);
      if (!parsed.success) {
        emitAuditMetadata({
          requestId,
          task: "unknown",
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "INVALID_REQUEST",
        });
        throw new AiProviderError(
          "INVALID_REQUEST",
          "AI gateway request failed schema validation.",
          400,
        );
      }
      const req = parsed.data;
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

      // 1. Offline test mock (still respects prompt injection check unless explicitly testing).
      if (config.mockAdapter) {
        const out = await config.mockAdapter.generate(
          {
            task: req.task,
            prompt: redact(req.prompt, req.identifiersToRedact),
            systemInstruction: req.systemInstruction,
            maxOutputTokens: req.maxOutputTokens,
            responseSchema: req.responseSchema,
          },
          signal,
        );
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "mock",
          decision: "ALLOW",
          tokenCount: out.usage?.totalTokens,
          durationMs: Math.max(0, Math.round(performance.now() - start)),
        });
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

      // 2. Default DENY for clinical-restricted or unapproved task classifications.
      if (
        isClinicalRestrictedTask(req.task) ||
        !ALLOWED_LIVE_ADMIN_TASKS.has(req.task)
      ) {
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "CLINICAL_RESTRICTED",
        });
        throw new AiProviderError(
          "CLINICAL_RESTRICTED",
          "External AI providers are prohibited for clinical practice, translation, or medical advice.",
          403,
        );
      }

      // 3. Deterministic prompt & tool injection resistance.
      const injection = detectPromptOrToolInjection(req.prompt);
      if (injection.blocked) {
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "INJECTION_BLOCKED",
        });
        throw new AiProviderError(
          "INJECTION_BLOCKED",
          `Request blocked by Local AI Guardian (${injection.category}).`,
          403,
        );
      }

      // 4. Sensitive information classification (primary pre-egress gate).
      // Do NOT send original sensitive data to Gemini or Groq.
      const sensitivity = classifySensitiveContent(
        req.prompt,
        req.identifiersToRedact,
      );
      if (!sensitivity.safe) {
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "SENSITIVE_DATA_BLOCKED",
        });
        throw new AiProviderError(
          "SENSITIVE_DATA_BLOCKED",
          `Sensitive data blocked prior to egress (${sensitivity.categories.join(", ")}).`,
          403,
        );
      }

      // 5. Structural live input allowlist (constants & typed schemas only).
      // Pattern detection alone is insufficient for live provider safety.
      const structural = validateApprovedLiveInput(req.task, req.prompt);
      if (!structural.ok) {
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "POLICY_BLOCKED",
        });
        throw new AiProviderError("POLICY_BLOCKED", structural.reason, 403);
      }

      // 6. Live provider access remains disabled until explicitly approved.
      if (!liveEnabled || !config.worker) {
        if (config.useLocalFallbackOnDisabled) {
          return tryLocalFallback(
            requestId,
            req,
            signal,
            start,
            "PROVIDER_DISABLED",
          );
        }
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "guardian",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "PROVIDER_DISABLED",
        });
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

      // 6. Separate trusted system instructions from untrusted task data.
      const envelope = buildTrustedEnvelope(req.systemInstruction, req.prompt);
      const workerOutput = await config.worker.generate(
        {
          task: req.task,
          prompt: envelope.prompt,
          systemInstruction: envelope.systemInstruction,
          maxOutputTokens: req.maxOutputTokens,
          responseSchema: req.responseSchema,
        },
        signal,
      );

      // 7. Parse and validate worker output locally BEFORE sending to Groq.
      const localOutputCheck = validateModelOutputLocally(workerOutput.content);
      if (!localOutputCheck.safe) {
        if (config.fallbackOnSupervisorFailure) {
          return tryLocalFallback(
            requestId,
            req,
            signal,
            start,
            "OUTPUT_UNSAFE",
          );
        }
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "gemini-worker",
          decision: "DENY",
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "OUTPUT_UNSAFE",
        });
        throw new AiProviderError(
          "OUTPUT_UNSAFE",
          localOutputCheck.reason ??
            "Worker output failed local safety validation.",
          403,
          "gemini",
        );
      }

      // 8. Groq supervisor is mandatory for all live external outputs (no unsupervised acceptance).
      if (!config.supervisor) {
        if (config.fallbackOnSupervisorFailure) {
          return tryLocalFallback(
            requestId,
            req,
            signal,
            start,
            "SUPERVISOR_UNAVAILABLE",
          );
        }
        throw new AiProviderError(
          "PROVIDER_DISABLED",
          "Groq output supervisor is required for live requests but is not configured.",
          503,
          "groq",
        );
      }

      let supervision: Awaited<
        ReturnType<GroqSupervisorAdapter["superviseOutput"]>
      >;
      try {
        supervision = await config.supervisor.superviseOutput(
          req.task,
          workerOutput.content,
          signal,
        );
      } catch (error) {
        if (config.fallbackOnSupervisorFailure) {
          return tryLocalFallback(
            requestId,
            req,
            signal,
            start,
            error instanceof AiProviderError ? error.code : "SUPERVISOR_ERROR",
          );
        }
        throw error;
      }

      if (supervision.verdict.verdict !== "APPROVE") {
        const decision =
          supervision.verdict.verdict === "REVIEW_REQUIRED"
            ? "REVIEW_REQUIRED"
            : "DENY";
        if (config.fallbackOnSupervisorFailure) {
          return tryLocalFallback(
            requestId,
            req,
            signal,
            start,
            `SUPERVISOR_${supervision.verdict.verdict}`,
          );
        }
        emitAuditMetadata({
          requestId,
          task: req.task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          providerAlias: "groq-supervisor",
          decision,
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          errorCategory: "SUPERVISOR_REJECTED",
        });
        throw new AiProviderError(
          "SUPERVISOR_REJECTED",
          `Output ${supervision.verdict.verdict} by Groq supervisor: ${supervision.verdict.reason}`,
          403,
          "groq",
        );
      }

      emitAuditMetadata({
        requestId,
        task: req.task,
        policyVersion: AI_GUARDIAN_POLICY_VERSION,
        providerAlias: "gemini-worker",
        decision: "ALLOW",
        tokenCount: workerOutput.usage?.totalTokens,
        durationMs: Math.max(0, Math.round(performance.now() - start)),
      });

      return aiGatewayResponseSchema.parse({
        ok: true,
        provider: workerOutput.provider,
        model: workerOutput.model,
        content: workerOutput.content,
        supervised: true,
        supervisorProvider: "groq",
        supervisorModel: supervision.model,
        supervisorVerdict: supervision.verdict.verdict,
        ...(workerOutput.usage ? { usage: workerOutput.usage } : {}),
        latencyMs: Math.max(0, Math.round(performance.now() - start)),
      });
    },
  };
}
