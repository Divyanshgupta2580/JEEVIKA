import { describe, expect, it, vi } from "vitest";
import {
  AiProviderError,
  createAiGateway,
  GATEWAY_APPOINTMENT_CHECK_PROMPT,
  GATEWAY_SYNTHETIC_DEMO_PROMPT,
  GeminiWorkerAdapter,
  GroqSupervisorAdapter,
  LocalFallbackAdapter,
  MockAiAdapter,
  redact,
} from "../packages/ai/gateway";

describe("AI Gateway modular adapters & policy enforcement (AI-01)", () => {
  it("keeps live providers disabled by default until AI-02/AI-03 pass", async () => {
    const fetchSpy = vi.fn();
    const gateway = createAiGateway({
      environment: "staging",
      worker: new GeminiWorkerAdapter({
        apiKey: "gemini-key",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
      supervisor: new GroqSupervisorAdapter({
        apiKey: "groq-key",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    });

    expect(gateway.isLiveEnabled()).toBe(false);
    await expect(
      gateway.execute({
        task: "admin_appointment_check",
        prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
      }),
    ).rejects.toMatchObject({
      code: "PROVIDER_DISABLED",
      httpStatus: 503,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks clinical-restricted tasks from Gemini and Groq even when liveProviderEnabled=true", async () => {
    const fetchSpy = vi.fn();
    const gateway = createAiGateway({
      liveProviderEnabled: true,
      environment: "staging",
      worker: new GeminiWorkerAdapter({
        apiKey: "gemini-key",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
      supervisor: new GroqSupervisorAdapter({
        apiKey: "groq-key",
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    });

    for (const task of [
      "clinical_draft_soap",
      "clinical_translate_symptoms",
      "clinical_translate_note",
      "clinical_explain_recovery",
      "clinical_explain_medicine",
    ] as const) {
      await expect(
        gateway.execute({
          task,
          prompt: "Patient reports mild fever.",
        }),
      ).rejects.toMatchObject({
        code: "CLINICAL_RESTRICTED",
        httpStatus: 403,
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("runs Gemini worker + Groq supervisor for approved non-clinical tasks when enabled with mocked responses", async () => {
    const fetchMock = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = String(url);
        if (target.includes("generativelanguage.googleapis.com")) {
          expect(init?.headers).toMatchObject({
            "x-goog-api-key": "gemini-key",
          });
          expect(init?.redirect).toBe("manual");
          return Response.json({
            candidates: [
              {
                content: {
                  parts: [{ text: "Use the patient portal to reschedule." }],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 12,
              candidatesTokenCount: 8,
              totalTokenCount: 20,
            },
          });
        }
        expect(target).toBe("https://api.groq.com/openai/v1/chat/completions");
        expect(init?.redirect).toBe("manual");
        return Response.json({
          model: "llama-3.1-8b-instant",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: "APPROVE",
                  reason: "Administrative guidance only",
                  policyFlags: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
        });
      },
    );

    const gateway = createAiGateway({
      liveProviderEnabled: true,
      environment: "staging",
      worker: new GeminiWorkerAdapter({
        apiKey: "gemini-key",
        model: "gemini-2.5-flash-lite",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      supervisor: new GroqSupervisorAdapter({
        apiKey: "groq-key",
        model: "llama-3.1-8b-instant",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    });

    const result = await gateway.execute({
      task: "admin_appointment_check",
      prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
    });

    expect(result).toMatchObject({
      ok: true,
      provider: "gemini",
      model: "gemini-2.5-flash-lite",
      content: "Use the patient portal to reschedule.",
      supervised: true,
      supervisorProvider: "groq",
      supervisorModel: "llama-3.1-8b-instant",
      supervisorVerdict: "APPROVE",
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
    });
    expect(redact("Call Aarav Sharma at 9876543210", ["Aarav Sharma"])).toBe(
      "Call [NAME] at [IDENTIFIER]",
    );
  });

  it("blocks worker output when Groq supervisor flags PHI or clinical advice", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [{ text: "Clinic desk hours are 9 AM to 5 PM." }],
              },
              finishReason: "STOP",
            },
          ],
        });
      }
      return Response.json({
        model: "llama-3.1-8b-instant",
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdict: "REJECT",
                reason: "Contains policy violation.",
                policyFlags: ["UNSUPPORTED_CLAIM"],
              }),
            },
            finish_reason: "stop",
          },
        ],
      });
    });

    const gateway = createAiGateway({
      liveProviderEnabled: true,
      environment: "staging",
      worker: new GeminiWorkerAdapter({
        apiKey: "gemini-key",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
      supervisor: new GroqSupervisorAdapter({
        apiKey: "groq-key",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    });

    await expect(
      gateway.execute({
        task: "synthetic_demo",
        prompt: GATEWAY_SYNTHETIC_DEMO_PROMPT,
      }),
    ).rejects.toMatchObject({ code: "SUPERVISOR_REJECTED", httpStatus: 403 });
  });

  it("supports deterministic local fallback and offline mock adapters", async () => {
    const localGateway = createAiGateway({
      liveProviderEnabled: false,
      localFallback: new LocalFallbackAdapter(),
      useLocalFallbackOnDisabled: true,
    });
    const localRes = await localGateway.execute({
      task: "admin_appointment_check",
      prompt: GATEWAY_APPOINTMENT_CHECK_PROMPT,
    });
    expect(localRes).toMatchObject({
      ok: true,
      provider: "local",
      supervisorVerdict: "skipped_local",
    });

    const mockGateway = createAiGateway({
      mockAdapter: new MockAiAdapter(),
    });
    const mockRes = await mockGateway.execute({
      task: "synthetic_demo",
      prompt: "Test mock",
    });
    expect(mockRes).toMatchObject({
      ok: true,
      provider: "mock",
      model: "mock-offline-v1",
      supervisorVerdict: "skipped_mock",
    });
  });

  it("handles caller cancellation and oversized responses cleanly", async () => {
    const ac = new AbortController();
    ac.abort();
    const gateway = createAiGateway({ mockAdapter: new MockAiAdapter() });
    await expect(
      gateway.execute(
        { task: "synthetic_demo", prompt: "Abort test" },
        ac.signal,
      ),
    ).rejects.toBeInstanceOf(AiProviderError);

    const oversizedWorker = new GeminiWorkerAdapter({
      apiKey: "gemini-key",
      fetchImpl: (async () =>
        new Response("x".repeat(32_769), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    await expect(
      oversizedWorker.generate(
        { task: "admin_appointment_check", prompt: "hi", maxOutputTokens: 64 },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE", httpStatus: 502 });
  });
});
