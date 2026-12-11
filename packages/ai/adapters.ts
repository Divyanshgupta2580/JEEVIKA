import { z } from "zod";
import {
  AI_GUARDIAN_POLICY_VERSION,
  estimateSerializedTokens,
  validateModelOutputLocally,
} from "./guardian";
import {
  AI_MAX_OUTPUT_CHARS,
  AI_MAX_RESPONSE_BYTES,
  type AiAdapterInput,
  type AiAdapterOutput,
  type AiProviderAdapter,
  AiProviderError,
  type AiProviderId,
  DEFAULT_GEMINI_WORKER_MODEL,
  DEFAULT_GROQ_SUPERVISOR_MODEL,
  type GeminiWorkerModel,
  type GroqSupervisorModel,
  groqSupervisorModelSchema,
  isClinicalRestrictedTask,
  type SupervisorVerdict,
  supervisorVerdictSchema,
} from "./types";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

export async function boundedReadJson(
  response: Response,
  provider: AiProviderId,
  maxBytes = AI_MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new AiProviderError(
      "RESPONSE_TOO_LARGE",
      "Provider response exceeded byte limit",
      502,
      provider,
    );
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new AiProviderError(
        "RESPONSE_TOO_LARGE",
        "Provider response exceeded byte limit",
        502,
        provider,
      );
    }
    return JSON.parse(text) as unknown;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => {});
      throw new AiProviderError(
        "RESPONSE_TOO_LARGE",
        "Provider response exceeded byte limit",
        502,
        provider,
      );
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(merged)) as unknown;
  } catch {
    throw new AiProviderError(
      "INVALID_RESPONSE",
      "Provider returned malformed JSON",
      502,
      provider,
    );
  }
}

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().max(AI_MAX_OUTPUT_CHARS).optional(),
                }),
              )
              .optional(),
          })
          .optional(),
        finishReason: z.string().max(40).optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().int().nonnegative().optional(),
      candidatesTokenCount: z.number().int().nonnegative().optional(),
      totalTokenCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export class GeminiWorkerAdapter implements AiProviderAdapter {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini Worker";
  private readonly apiKey: string;
  private readonly model: GeminiWorkerModel;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey: string;
    model?: GeminiWorkerModel;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = options.apiKey.trim();
    this.model = options.model ?? DEFAULT_GEMINI_WORKER_MODEL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async generate(
    input: AiAdapterInput,
    signal: AbortSignal,
  ): Promise<AiAdapterOutput> {
    if (isClinicalRestrictedTask(input.task)) {
      throw new AiProviderError(
        "CLINICAL_RESTRICTED",
        "Gemini Developer API is prohibited for clinical practice or medical advice.",
        403,
        "gemini",
      );
    }
    if (!this.apiKey) {
      throw new AiProviderError(
        "PROVIDER_DISABLED",
        "Gemini worker API key is not configured.",
        503,
        "gemini",
      );
    }

    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(this.model)}:generateContent`;
    const body = JSON.stringify({
      ...(input.systemInstruction
        ? { systemInstruction: { parts: [{ text: input.systemInstruction }] } }
        : {}),
      contents: [{ role: "user", parts: [{ text: input.prompt }] }],
      generationConfig: {
        maxOutputTokens: Math.min(input.maxOutputTokens, 512),
        temperature: 0.1,
        thinkingConfig: { thinkingBudget: 0 },
        ...(input.responseSchema
          ? {
              responseMimeType: "application/json",
              responseJsonSchema: input.responseSchema,
            }
          : {}),
      },
    });
    if (estimateSerializedTokens(body) > 2048 + 512 + 256) {
      throw new AiProviderError(
        "POLICY_BLOCKED",
        "Serialized Gemini payload exceeds reserved input/system/schema budget.",
        403,
        "gemini",
      );
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body,
        signal,
        redirect: "manual",
      });
    } catch {
      if (signal.aborted) {
        throw new AiProviderError(
          "TIMEOUT",
          "Gemini worker timed out",
          504,
          "gemini",
        );
      }
      throw new AiProviderError(
        "UPSTREAM_ERROR",
        "Gemini worker request failed",
        502,
        "gemini",
      );
    }

    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "REDIRECT_BLOCKED",
        "Provider redirect blocked",
        502,
        "gemini",
      );
    }
    if (response.status === 429) {
      const retryReset = response.headers.get("retry-after") ?? undefined;
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "RATE_LIMITED",
        "Gemini worker rate limited",
        429,
        "gemini",
        retryReset,
      );
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "UPSTREAM_ERROR",
        `Gemini worker failed with HTTP ${response.status}`,
        502,
        "gemini",
      );
    }

    const parsed = geminiResponseSchema.safeParse(
      await boundedReadJson(response, "gemini"),
    );
    if (!parsed.success) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Gemini worker returned an unexpected payload",
        502,
        "gemini",
      );
    }

    const candidate = parsed.data.candidates?.[0];
    const finish = candidate?.finishReason;
    if (
      finish === "SAFETY" ||
      finish === "MAX_TOKENS" ||
      finish === "RECITATION"
    ) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        `Gemini worker terminated early: ${finish}`,
        502,
        "gemini",
      );
    }
    const text = candidate?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim();
    if (!text) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Gemini worker returned empty content",
        502,
        "gemini",
      );
    }

    const usage = parsed.data.usageMetadata;
    return {
      provider: "gemini",
      model: this.model,
      content: text,
      usage: usage
        ? {
            ...(usage.promptTokenCount !== undefined
              ? { promptTokens: usage.promptTokenCount }
              : {}),
            ...(usage.candidatesTokenCount !== undefined
              ? { completionTokens: usage.candidatesTokenCount }
              : {}),
            ...(usage.totalTokenCount !== undefined
              ? { totalTokens: usage.totalTokenCount }
              : {}),
          }
        : undefined,
    };
  }
}

const groqResponseSchema = z.object({
  model: z.string().max(120).optional(),
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string().trim().min(1).max(AI_MAX_OUTPUT_CHARS),
      }),
      finish_reason: z.string().max(40).optional(),
    }),
  ),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
      total_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export class GroqSupervisorAdapter implements AiProviderAdapter {
  readonly id = "groq" as const;
  readonly name = "Groq Output Supervisor";
  private readonly apiKey: string;
  private readonly model: GroqSupervisorModel;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey: string;
    model?: GroqSupervisorModel;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = options.apiKey.trim();
    this.model = options.model ?? DEFAULT_GROQ_SUPERVISOR_MODEL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async generate(
    input: AiAdapterInput,
    signal: AbortSignal,
  ): Promise<AiAdapterOutput> {
    if (isClinicalRestrictedTask(input.task)) {
      throw new AiProviderError(
        "CLINICAL_RESTRICTED",
        "Groq supervisor cannot be invoked for clinical-restricted tasks.",
        403,
        "groq",
      );
    }
    if (!this.apiKey) {
      throw new AiProviderError(
        "PROVIDER_DISABLED",
        "Groq supervisor API key is not configured.",
        503,
        "groq",
      );
    }

    if (!groqSupervisorModelSchema.safeParse(this.model).success) {
      throw new AiProviderError(
        "POLICY_BLOCKED",
        "Selected Groq supervisor model is deprecated or unapproved.",
        403,
        "groq",
      );
    }

    const body = JSON.stringify({
      model: this.model,
      stream: false,
      temperature: 0,
      reasoning_effort: "low",
      max_completion_tokens: Math.min(
        Math.max(input.maxOutputTokens, 512),
        768,
      ),
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "supervisor_verdict",
          strict: true,
          schema: {
            type: "object",
            properties: {
              verdict: {
                type: "string",
                enum: ["APPROVE", "REJECT", "REVIEW_REQUIRED"],
              },
              reason: { type: "string" },
              policyFlags: {
                type: "array",
                items: { type: "string" },
              },
            },
            required: ["verdict", "reason", "policyFlags"],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: "system",
          content:
            input.systemInstruction ??
            "You are a strict healthcare compliance supervisor. Inspect the sanitized candidate output for an administrative task. Return JSON with verdict APPROVE, REJECT, or REVIEW_REQUIRED. Reject any PHI, clinical advice, unsupported claims, unsafe instructions, or malformed content.",
        },
        { role: "user", content: input.prompt },
      ],
    });
    if (estimateSerializedTokens(body) > 512 + 384 + 256) {
      throw new AiProviderError(
        "POLICY_BLOCKED",
        "Serialized Groq payload exceeds reserved supervisor input/schema budget.",
        403,
        "groq",
      );
    }

    let response: Response;
    try {
      response = await this.fetchImpl(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body,
        signal,
        redirect: "manual",
      });
    } catch {
      if (signal.aborted) {
        throw new AiProviderError(
          "TIMEOUT",
          "Groq supervisor timed out",
          504,
          "groq",
        );
      }
      throw new AiProviderError(
        "UPSTREAM_ERROR",
        "Groq supervisor request failed",
        502,
        "groq",
      );
    }

    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "REDIRECT_BLOCKED",
        "Groq redirect blocked",
        502,
        "groq",
      );
    }
    if (response.status === 429) {
      const resetRaw =
        response.headers.get("retry-after") ??
        response.headers.get("x-ratelimit-reset-tokens") ??
        response.headers.get("x-ratelimit-reset-requests") ??
        undefined;
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "RATE_LIMITED",
        "Groq supervisor rate limited",
        429,
        "groq",
        resetRaw,
      );
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new AiProviderError(
        "UPSTREAM_ERROR",
        `Groq supervisor failed with HTTP ${response.status}`,
        502,
        "groq",
      );
    }

    const parsed = groqResponseSchema.safeParse(
      await boundedReadJson(response, "groq"),
    );
    if (!parsed.success) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Groq supervisor returned an unexpected payload",
        502,
        "groq",
      );
    }
    const choice = parsed.data.choices[0];
    if (
      !choice ||
      choice.finish_reason === "length" ||
      choice.finish_reason === "content_filter"
    ) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Groq supervisor response was incomplete",
        502,
        "groq",
      );
    }

    return {
      provider: "groq",
      model: parsed.data.model ?? this.model,
      content: choice.message.content,
      usage: parsed.data.usage
        ? {
            ...(parsed.data.usage.prompt_tokens !== undefined
              ? { promptTokens: parsed.data.usage.prompt_tokens }
              : {}),
            ...(parsed.data.usage.completion_tokens !== undefined
              ? { completionTokens: parsed.data.usage.completion_tokens }
              : {}),
            ...(parsed.data.usage.total_tokens !== undefined
              ? { totalTokens: parsed.data.usage.total_tokens }
              : {}),
          }
        : undefined,
    };
  }

  async superviseOutput(
    task: AiAdapterInput["task"],
    sanitizedOutput: string,
    signal: AbortSignal,
  ): Promise<{ verdict: SupervisorVerdict; model: string }> {
    const out = await this.generate(
      {
        task,
        prompt: JSON.stringify({
          task,
          policyVersion: AI_GUARDIAN_POLICY_VERSION,
          sanitizedOutput,
        }),
        maxOutputTokens: 256,
      },
      signal,
    );
    let json: unknown;
    try {
      json = JSON.parse(out.content);
    } catch {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Groq supervisor returned non-JSON verdict",
        502,
        "groq",
      );
    }
    const verdict = supervisorVerdictSchema.safeParse(json);
    if (
      !verdict.success ||
      !validateModelOutputLocally(verdict.data.reason).safe
    ) {
      throw new AiProviderError(
        "INVALID_RESPONSE",
        "Groq supervisor verdict failed schema or safety validation",
        502,
        "groq",
      );
    }
    return { verdict: verdict.data, model: out.model };
  }
}

export class LocalFallbackAdapter implements AiProviderAdapter {
  readonly id = "local" as const;
  readonly name = "Deterministic Local Fallback";

  async generate(
    input: AiAdapterInput,
    signal: AbortSignal,
  ): Promise<AiAdapterOutput> {
    signal.throwIfAborted();
    if (input.task === "admin_appointment_check") {
      return {
        provider: "local",
        model: "deterministic-admin-v1",
        content:
          "To confirm or reschedule a clinic appointment, use your clinic portal or contact the clinic desk with your appointment reference.",
      };
    }
    throw new AiProviderError(
      "PROVIDER_DISABLED",
      `No deterministic local fallback is defined for task ${input.task}.`,
      503,
      "local",
    );
  }
}

export type MockAiHandler = (
  input: AiAdapterInput,
  signal: AbortSignal,
) => Promise<AiAdapterOutput>;

export class MockAiAdapter implements AiProviderAdapter {
  readonly id = "mock" as const;
  readonly name = "Offline Mock Adapter";
  private readonly handler?: MockAiHandler;

  constructor(handler?: MockAiHandler) {
    this.handler = handler;
  }

  async generate(
    input: AiAdapterInput,
    signal: AbortSignal,
  ): Promise<AiAdapterOutput> {
    signal.throwIfAborted();
    if (this.handler) {
      return this.handler(input, signal);
    }
    return {
      provider: "mock",
      model: "mock-offline-v1",
      content: JSON.stringify({
        task: input.task,
        mocked: true,
        summary: "Offline mock response",
      }),
    };
  }
}
