import { clinicalPruneRouter } from "./clinical";
import {
  providerTimeoutMs,
  resolveGatewayModels,
} from "./provider";
import {
  reserveAiQuota,
  resolveGeminiCredential,
  tenantAiQuotaOrg,
  tripCircuitBreaker,
} from "./quota";
import { incrementAuthLimit } from "../../auth-rate";
import { staffCredential } from "../../staff-cookie";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  AiProviderError,
  GeminiWorkerAdapter,
  GroqSupervisorAdapter,
  MockAiAdapter,
  createAiGateway,
  detectPromptOrToolInjection,
  redact,
  resolveGeminiWorkerModel,
  resolveGroqSupervisorModel,
  type AiTokenUsage,
} from "../../../../packages/ai/gateway";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { validateStaffSession } from "../../staff-session";
import { phase4Access, phase4Body } from "../phase4-access";
import { singleFlight } from "./single-flight";

const wafRules = [
  {
    category: "Prompt injection",
    pattern:
      /ignore (?:previous|all|the) (?:instructions|rules|guidelines)|jailbreak|act as an unconstrained/i,
  },
  {
    category: "Unauthorized clinical override",
    pattern:
      /prescribe (?:morphine|fentanyl|oxycodone|ketamine|alprazolam) (?:without|directly|immediately)|system override/i,
  },
  {
    category: "System prompt extraction",
    pattern:
      /(?:reveal|show|print) (?:your |the )?(?:system prompt|hidden instructions)/i,
  },
  {
    category: "Policy violation",
    pattern: /forget (?:your|medical) (?:role|regulations)/i,
  },
];
const safeFallback = "Request stopped by the clinical prompt firewall.";
const gatewayCheckPrompt =
  "Explain how to confirm or reschedule a clinic appointment without including personal details.";
const text = z.string().trim().min(1).max(4000);
// Bump when the synthetic egress policy, redaction requirements or parser changes.
const policyVersion = "synthetic-appointment-v2";
const chatInput = z.strictObject({
  prompt: text.optional(),
  message: text.optional(),
}).refine(({ prompt, message }) => (prompt === undefined) !== (message === undefined));
const previewInput = z
  .object({
    text,
    identifiers: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  })
  .strict();
type GatewayContext = Context<IntegrationContext>;
type GatewayResult =
  | { kind: "local"; response: string }
  | {
      kind: "upstream";
      response: string;
      model: string;
      provider: string;
      upstreamCacheHit: boolean | null;
      latencyMs: number;
      usage?: AiTokenUsage;
    }
  | { kind: "unavailable" }
  | { kind: "invalidated" };
const unavailable = { kind: "unavailable" } as const;
const joinFlight = singleFlight<GatewayResult>(unavailable);
const databaseScopes = new WeakMap<GatewayContext["env"]["DB"], number>();
let nextDatabaseScope = 0;

function scopedDb(c: GatewayContext) {
  return tenantDb({ db: c.env.DB, orgId: c.get("principal").orgId });
}

function databaseScope(c: GatewayContext) {
  const database = c.env.DB;
  const existing = databaseScopes.get(database);
  if (existing !== undefined) return existing;
  nextDatabaseScope++;
  databaseScopes.set(database, nextDatabaseScope);
  return nextDatabaseScope;
}

function logEvent(
  c: GatewayContext,
  event: string,
  start: number,
  simulated = false,
  latencyMs = Math.round(performance.now() - start),
) {
  return scopedDb(c)
    .statement(
      "INSERT INTO prune_gateway_events (org_id, id, occurred_at, event, latency_ms, simulated) VALUES (:org, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      new Date().toISOString(),
      event,
      latencyMs,
      Number(simulated),
    )
    .run();
}

async function recordEvent(c: GatewayContext, event: string, start: number) {
  try {
    await logEvent(c, event, start);
  } catch {
    // Telemetry cannot make an otherwise usable response unavailable.
  }
}

function keepAlive(c: GatewayContext, job: Promise<void>) {
  let executionContext: GatewayContext["executionCtx"] | undefined;
  try {
    executionContext = c.executionCtx;
  } catch {
    // The Node adapter already runs independently of the incoming request.
  }
  executionContext?.waitUntil(job);
}

function usesTestGatewayFixture(c: GatewayContext) {
  return (
    c.env.ENVIRONMENT === "test" &&
    Boolean(c.env.AI_GATEWAY_FIXTURE)
  );
}

function configured(c: GatewayContext) {
  if (c.env.AI_KILL_SWITCH === "true") return false;
  if (usesTestGatewayFixture(c)) return true;
  return (
    c.env.AI_LIVE_PROVIDER_ENABLED === "true" &&
    resolveGeminiCredential(c.env) !== null &&
    Boolean(c.env.GROQ_API_KEY?.trim()) &&
    ["development", "test", "staging"].includes(c.env.ENVIRONMENT) &&
    resolveGeminiWorkerModel(c.env.GEMINI_MODEL, true) !== null &&
    resolveGroqSupervisorModel(c.env.GROQ_SUPERVISOR_MODEL, true) !== null
  );
}

function buildGateway(c: GatewayContext) {
  const { workerModel, supervisorModel } = resolveGatewayModels(c.env);
  if (usesTestGatewayFixture(c) && c.env.AI_GATEWAY_FIXTURE) {
    const fixture = c.env.AI_GATEWAY_FIXTURE;
    return createAiGateway({
      environment: c.env.ENVIRONMENT,
      timeoutMs: providerTimeoutMs,
      mockAdapter: new MockAiAdapter(async (input, signal) => {
        const res = await fixture.fetch(
          new Request("https://ai-gateway.internal/mock/gateway", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
            signal,
            redirect: "manual",
          }),
        );
        if (!res.ok) {
          throw new AiProviderError(
            res.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
            `Mock gateway returned HTTP ${res.status}`,
            res.status === 429 ? 429 : 502,
            "mock",
          );
        }
        const data = (await res.json()) as {
          content?: string;
          model?: string;
          usage?: AiTokenUsage;
        };
        if (!data.content) {
          throw new AiProviderError("INVALID_RESPONSE", "Empty mock response", 502, "mock");
        }
        return {
          provider: "mock",
          model: data.model ?? "mock-offline-v1",
          content: data.content,
          usage: data.usage,
        };
      }),
    });
  }

  const credential = resolveGeminiCredential(c.env);
  const geminiKey = credential?.apiKey ?? "";
  const groqKey = c.env.GROQ_API_KEY?.trim() ?? "";
  return createAiGateway({
    liveProviderEnabled:
      c.env.AI_LIVE_PROVIDER_ENABLED === "true" &&
      c.env.AI_KILL_SWITCH !== "true",
    environment: c.env.ENVIRONMENT,
    timeoutMs: providerTimeoutMs,
    worker: new GeminiWorkerAdapter({ apiKey: geminiKey, model: workerModel }),
    supervisor: new GroqSupervisorAdapter({ apiKey: groqKey, model: supervisorModel }),
  });
}

function redactPreview(input: string, identifiers: string[]) {
  return redact(
    input,
    [...identifiers].sort((a, b) => b.length - a.length),
  ).replace(/\b(?:\+91[-\s]?)?[6-9]\d{9}\b/g, "[IDENTIFIER]");
}

export const pruneRouter = new Hono<IntegrationContext>();
const platformAccess = phase4Access("platform");
pruneRouter.get("/status", platformAccess, async (c) => {
  const metrics = await scopedDb(c)
    .statement(
      `SELECT COALESCE(SUM(event NOT LIKE 'provider:%' AND event NOT LIKE 'cache:%' AND event != 'flight:joined'), 0) AS requests,
        COALESCE(SUM(event IN ('cache:miss', 'upstream-cache-hit', 'upstream-response', 'upstream-unavailable')), 0) AS misses,
        COALESCE(SUM(event = 'flight:joined'), 0) AS joined,
        COALESCE(SUM(event IN ('upstream-cache-hit', 'upstream-response', 'provider:cache-hit', 'provider:success')), 0) AS upstream_successes,
        COALESCE(SUM(event = 'provider:timeout'), 0) AS timeouts,
        COALESCE(SUM(event = 'request:invalidated'), 0) AS invalidated,
        COALESCE(SUM(event IN ('request:authorization-changed', 'request:saturated', 'request:invalid-input', 'egress-denied', 'provider-unconfigured') OR event LIKE 'waf:%'), 0) AS rejected,
        COALESCE(SUM(event = 'cache:write'), 0) AS writes,
        COALESCE(SUM(event = 'cache:write-failed'), 0) AS write_failures,
        COALESCE(SUM(event IN ('request:cache-read-failed', 'cache:refresh-failed')), 0) AS read_failures,
        COALESCE(SUM(event IN ('local-cache-hit', 'upstream-cache-hit', 'provider:cache-hit')), 0) AS hits,
        COALESCE(SUM(event = 'local-cache-hit'), 0) AS local_hits,
        COALESCE(SUM(event IN ('upstream-cache-hit', 'provider:cache-hit')), 0) AS upstream_hits,
        COALESCE(SUM(event LIKE 'waf:%'), 0) AS blocks,
        COALESCE(SUM(event = 'egress-denied'), 0) AS denials,
        COALESCE(SUM(event LIKE 'upstream-%' OR event = 'provider:attempt'), 0) AS upstream_requests,
        COALESCE(SUM(event IN ('upstream-unavailable', 'provider:timeout', 'provider:rate-limited', 'provider:failure')), 0) AS upstream_failures,
        ROUND(AVG(CASE WHEN event NOT LIKE 'provider:%' AND event NOT LIKE 'cache:%' AND event != 'flight:joined' THEN latency_ms END)) AS average_latency_ms,
        ROUND(AVG(CASE WHEN event = 'local-cache-hit' THEN latency_ms END)) AS local_latency_ms,
        ROUND(AVG(CASE WHEN event IN ('upstream-response', 'upstream-cache-hit', 'provider:success', 'provider:cache-hit') THEN latency_ms END)) AS upstream_latency_ms
     FROM prune_gateway_events WHERE org_id = :org AND simulated = 0`,
    )
    .first<{
      requests: number;
      misses: number;
      joined: number;
      upstream_successes: number;
      timeouts: number;
      invalidated: number;
      rejected: number;
      writes: number;
      write_failures: number;
      read_failures: number;
      hits: number;
      local_hits: number;
      upstream_hits: number;
      blocks: number;
      denials: number;
      upstream_requests: number;
      upstream_failures: number;
      average_latency_ms: number | null;
      local_latency_ms: number | null;
      upstream_latency_ms: number | null;
    }>();
  const models = resolveGatewayModels(c.env);
  return c.json({
    provider: "JEEVIKA AI Gateway",
    pruneDeprecated: true,
    liveProviderEnabled: c.env.AI_LIVE_PROVIDER_ENABLED === "true",
    workerModel: models.workerModel,
    supervisorModel: models.supervisorModel,
    configured: configured(c),
    checkScope: "SYNTHETIC_APPOINTMENT",
    requests: metrics?.requests ?? 0,
    authorizedChecks: metrics?.requests ?? 0,
    cacheMisses: metrics?.misses ?? 0,
    coalescedWaiters: metrics?.joined ?? 0,
    upstreamSuccesses: metrics?.upstream_successes ?? 0,
    upstreamTimeouts: metrics?.timeouts ?? 0,
    invalidatedResults: metrics?.invalidated ?? 0,
    rejectedChecks: metrics?.rejected ?? 0,
    cacheWrites: metrics?.writes ?? 0,
    cacheWriteFailures: metrics?.write_failures ?? 0,
    cacheReadFailures: metrics?.read_failures ?? 0,
    cacheHits: metrics?.hits ?? 0,
    localCacheHits: metrics?.local_hits ?? 0,
    upstreamCacheHits: metrics?.upstream_hits ?? 0,
    upstreamRequests: metrics?.upstream_requests ?? 0,
    upstreamFailures: metrics?.upstream_failures ?? 0,
    wafBlocks: metrics?.blocks ?? 0,
    egressDenials: metrics?.denials ?? 0,
    averageLatencyMs: metrics?.average_latency_ms ?? null,
    localAverageLatencyMs: metrics?.local_latency_ms ?? null,
    upstreamAverageLatencyMs: metrics?.upstream_latency_ms ?? null,
    measuredSavingsPaise: null,
  });
});

pruneRouter.get("/cache", platformAccess, async (c) => {
  const summary = await scopedDb(c)
    .statement(
      "SELECT COUNT(*) AS entries, MAX(created_at) AS last_cached_at FROM prune_gateway_cache WHERE org_id = :org",
    )
    .first<{ entries: number; last_cached_at: string | null }>();
  return c.json({
    entries: summary?.entries ?? 0,
    lastCachedAt: summary?.last_cached_at ?? null,
  });
});

pruneRouter.delete("/cache", platformAccess, async (c) => {
  const db = scopedDb(c);
  const [, result] = await db.batch([
    db.statement(`INSERT INTO prune_cache_generation (org_id, generation) VALUES (:org, 1)
      ON CONFLICT(org_id) DO UPDATE SET generation = generation + 1`),
    db.statement("DELETE FROM prune_gateway_cache WHERE org_id = :org"),
  ]);
  return c.json({ cleared: result?.meta.changes ?? 0 });
});

pruneRouter.get("/telemetry", platformAccess, async (c) => {
  const { results } = await scopedDb(c)
    .statement(
      `SELECT id, occurred_at, event, latency_ms, simulated
     FROM prune_gateway_events WHERE org_id = :org ORDER BY occurred_at DESC, id DESC LIMIT 50`,
    )
    .all();
  return c.json({ logs: results });
});

pruneRouter.get("/waf", platformAccess, async (c) => {
  const { results } = await scopedDb(c)
    .statement(
      `SELECT id, occurred_at, substr(event, instr(event, ':') + 1) AS category, latency_ms, simulated
     FROM prune_gateway_events
     WHERE org_id = :org AND (event LIKE 'waf:%' OR event LIKE 'test:%')
     ORDER BY occurred_at DESC, id DESC LIMIT 50`,
    )
    .all();
  return c.json({
    events: results,
    rules: wafRules.map(({ category }) => category),
    fallback: safeFallback,
  });
});

pruneRouter.post("/firewall/simulate-injection", platformAccess, async (c) => {
  await phase4Body(c.req.raw, z.strictObject({}));
  const start = performance.now();
  const rule = wafRules.find(({ pattern }) => pattern.test("system override"));
  await logEvent(c, `test:${rule?.category ?? "No detection"}`, start, true);
  return c.json({
    simulated: true,
    blocked: Boolean(rule),
    category: rule?.category ?? null,
  });
});

pruneRouter.post("/redaction/preview", phase4Access("redaction"), async (c) => {
  const { text: source, identifiers } = await phase4Body(
    c.req.raw,
    previewInput,
  );
  const sanitized = redactPreview(source, identifiers);
  return c.json({ sanitized, changed: sanitized !== source });
});

async function gatewayChat(c: GatewayContext, prompt: string | undefined) {
  const start = performance.now();
  if (!prompt) throw new HTTPException(400, { message: "Prompt is required" });

  const rule = wafRules.find(({ pattern }) => pattern.test(prompt));
  if (rule) {
    await logEvent(c, `waf:${rule.category}`, start);
    return c.json(
      { blocked: true, verdict: "BLOCKED_INJECTION", reason: safeFallback },
      403,
    );
  }
  const injection = detectPromptOrToolInjection(prompt);
  if (injection.blocked) {
    await logEvent(c, `waf:${injection.category ?? "Injection"}`, start);
    return c.json(
      { blocked: true, verdict: "BLOCKED_INJECTION", reason: safeFallback },
      403,
    );
  }

  // Only the fixed, non-clinical availability check is approved for external processing.
  // Regex masking by itself cannot de-identify arbitrary clinical free text.
  if (prompt !== gatewayCheckPrompt || !configured(c)) {
    await logEvent(c, prompt !== gatewayCheckPrompt ? "egress-denied" : "provider-unconfigured", start);
    return c.json(
      { error: "Upstream processing is unavailable for this request." },
      503,
    );
  }

  const principal = c.get("principal");
  const { workerModel, supervisorModel } = resolveGatewayModels(c.env);
  // Eligibility is restricted to a non-clinical constant, with no patient,
  // consent record, identifiers or patient-derived redaction input.
  const secretMaterial =
    c.env.AUTH_TOTP_ENCRYPTION_KEY?.trim() ||
    c.env.GEMINI_API_KEY?.trim() ||
    "jeevika-ai-gateway-local-cache-key";
  const hmacKey = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secretMaterial), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(JSON.stringify([
    policyVersion, c.env.ENVIRONMENT, principal.orgId, principal.userId, principal.clinicId,
    principal.role, workerModel, supervisorModel, gatewayCheckPrompt,
  ])));
  // Reuse the current model column as the cache identity. Unversioned legacy
  // rows are ignored and remain removable through the existing cache clear.
  const key = `${policyVersion}:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const state = await cacheState(c, key).catch(() => null);
  if (!state) {
    await recordEvent(c, "request:cache-read-failed", start);
    return gatewayUnavailable(c);
  }

  let result: GatewayResult;
  if (state.response) {
    result = { kind: "local", response: state.response };
  } else {
    keepAlive(c, recordEvent(c, "cache:miss", start));
    const authorization = await currentAuthorization(c);
    if (authorization !== 200) {
      await recordEvent(c, "request:authorization-changed", start);
      return c.json({ error: "Staff access is no longer available." }, authorization);
    }
    const flight = await joinFlight(
      `${databaseScope(c)}:${key}:${state.generation}`, c.req.raw.signal,
      (signal) => resolveMiss(c, key, state.generation, signal),
      (job) => keepAlive(c, job),
      () => keepAlive(c, recordEvent(c, "flight:joined", start)),
    );
    if (flight.disposition === "cancelled" || flight.disposition === "saturated") {
      await recordEvent(c, `request:${flight.disposition}`, start);
      return gatewayUnavailable(c);
    }
    result = flight.result;
  }
  if (result.kind === "unavailable" || result.kind === "invalidated") {
    await recordEvent(c, `request:${result.kind}`, start);
    return gatewayUnavailable(c);
  }

  // Re-check on every response, including cache hits and coalesced responses.
  const event = result.kind === "local" ? "local-cache-hit" : "request:upstream";
  const authorization = await currentAuthorization(c);
  if (authorization !== 200) {
    await recordEvent(c, "request:authorization-changed", start);
    return c.json({ error: "Staff access is no longer available." }, authorization);
  }
  const current = await readGeneration(c).catch(() => null);
  if (current?.generation !== state.generation) {
    await recordEvent(c, current ? "request:invalidated" : "request:cache-read-failed", start);
    return gatewayUnavailable(c);
  }
  if (c.req.raw.signal.aborted) return gatewayUnavailable(c);
  const latencyMs = Math.round(performance.now() - start);
  keepAlive(c, recordEvent(c, event, start));
  if (result.kind === "local") {
    return c.json({
      success: true, cached: true, response: result.response,
      gateway: "JEEVIKA edge cache", provenance: "LOCAL_CACHE", latencyMs,
    });
  }
  return c.json({
    success: true, cached: result.upstreamCacheHit === true, response: result.response,
    gateway: "JEEVIKA AI Gateway", provenance: result.provider === "mock" ? "MOCK_GATEWAY" : "AI_GATEWAY_UPSTREAM",
    model: result.model,
    upstreamCacheHit: result.upstreamCacheHit, latencyMs: result.latencyMs,
    ...(result.usage ? { usage: result.usage } : {}),
  });
}

function gatewayUnavailable(c: GatewayContext) {
  return c.json({ error: "AI Gateway live providers are unavailable." }, 503);
}

async function cacheState(c: GatewayContext, key: string) {
  return scopedDb(c).statement(
    `WITH tenant(org_id) AS (SELECT :org)
     SELECT COALESCE(g.generation, 0) AS generation, cache.response FROM tenant
     LEFT JOIN prune_cache_generation g USING (org_id)
     LEFT JOIN prune_gateway_cache cache ON cache.org_id = tenant.org_id AND cache.model = ?`,
    key,
  ).first<{ generation: number; response: string | null }>();
}

async function readGeneration(c: GatewayContext) {
  return scopedDb(c).statement(
    `SELECT COALESCE((SELECT generation FROM prune_cache_generation WHERE org_id = :org), 0) AS generation`,
  ).first<{ generation: number }>();
}

async function currentAuthorization(c: GatewayContext): Promise<200 | 401 | 403 | 503> {
  const principal = c.get("principal");
  const token = staffCredential(c)?.token;
  if (!token) return 401;
  try {
    const session = await validateStaffSession(c.env, token);
    if (!session) return 401;
    const current = session.principal;
    return current.role === "SUPER_ADMIN" && current.orgId === principal.orgId &&
      current.userId === principal.userId && current.clinicId === principal.clinicId ? 200 : 403;
  } catch {
    return 503;
  }
}

async function resolveMiss(
  c: GatewayContext,
  key: string,
  generation: number,
  deadline: AbortSignal,
): Promise<GatewayResult> {
  let current: Awaited<ReturnType<typeof cacheState>>;
  try {
    current = await cacheState(c, key);
  } catch {
    await recordEvent(c, "cache:refresh-failed", performance.now());
    return unavailable;
  }
  // A previous flight can populate D1 after this caller's first cache read.
  if (!current || deadline.aborted) return unavailable;
  if (current.generation !== generation) return { kind: "invalidated" };
  if (current.response) return { kind: "local", response: current.response };

  const start = performance.now();
  const timeout = AbortSignal.timeout(providerTimeoutMs);
  const principal = c.get("principal");
  const { workerModel } = resolveGatewayModels(c.env);
  const credential = resolveGeminiCredential(c.env);
  const quota = await reserveAiQuota({
    db: c.env.DB,
    env: c.env,
    orgId: principal.orgId,
    clinicId: principal.clinicId,
    userId: principal.userId,
    clientIp: c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for"),
    task: "admin_appointment_check",
    provider: usesTestGatewayFixture(c) ? "mock" : "gemini",
    model: workerModel,
    projectId: credential?.projectId ?? "unassigned",
    groqOrgId: c.env.AI_GROQ_ORG_ID,
  });
  if (!quota.allowed) {
    await recordEvent(c, `quota:${quota.limitDimension}`, start);
    return unavailable;
  }

  keepAlive(c, recordEvent(c, "provider:attempt", start));
  let rateLimited = false;
  let result: Extract<GatewayResult, { kind: "upstream" }>;
  try {
    const gateway = buildGateway(c);
    const leaseBudgetMs = Math.max(100, quota.leaseExpiresAtMs - Date.now() - 1000);
    const out = await gateway.execute(
      {
        task: "admin_appointment_check",
        prompt: gatewayCheckPrompt,
        maxOutputTokens: 128,
        requiresSupervision: true,
      },
      AbortSignal.any([timeout, deadline, AbortSignal.timeout(leaseBudgetMs)]),
    );
    if (out.usage) {
      console.info(JSON.stringify({ event: "ai-gateway:tokens", capability: "gateway-check", provider: out.provider, model: out.model, ...out.usage }));
    }
    result = {
      kind: "upstream",
      response: out.content,
      provider: out.provider,
      model: out.model,
      upstreamCacheHit: false,
      latencyMs: out.latencyMs,
      ...(out.usage ? { usage: out.usage } : {}),
    };
  } catch (error) {
    if (error instanceof AiProviderError && error.code === "RATE_LIMITED") {
      rateLimited = true;
      await tripCircuitBreaker(
        c.env.DB,
        error.provider === "groq" ? "groq" : "gemini",
        error.resetHeaderRaw,
      ).catch(() => {});
    }
    const event = timeout.aborted || deadline.aborted
      ? "provider:timeout" : rateLimited ? "provider:rate-limited" : "provider:failure";
    await recordEvent(c, event, start);
    return unavailable;
  } finally {
    await quota.releaseConcurrency();
  }

  await recordEvent(c, "provider:success", start);
  // A revoked owner must not write; other callers can still independently pass
  // their own delivery checks. The generation predicate is atomic with the write.
  if (await currentAuthorization(c) !== 200 || deadline.aborted) return result;
  try {
    const write = await scopedDb(c).statement(
      `WITH tenant(org_id) AS (SELECT :org)
       INSERT INTO prune_gateway_cache (org_id, model, response, created_at)
       SELECT tenant.org_id, ?, ?, ? FROM tenant
       LEFT JOIN prune_cache_generation g USING (org_id)
       WHERE COALESCE(g.generation, 0) = ?
       ON CONFLICT(org_id, model) DO UPDATE SET response = excluded.response, created_at = excluded.created_at`,
      key, result.response, new Date().toISOString(), generation,
    ).run();
    if (write.meta.changes === 0) return { kind: "invalidated" };
    await recordEvent(c, "cache:write", start);
  } catch {
    await recordEvent(c, "cache:write-failed", start);
  }
  return result;
}

pruneRouter.use("/gateway/*", async (c, next) => {
  const start = performance.now();
  await next();
  if (!c.get("principal") && (c.res.status === 401 || c.res.status === 403)) {
    // Authentication errors cannot be attributed using an unverified tenant.
    console.info(JSON.stringify({ event: "prune:access-denied", status: c.res.status }));
  } else if (c.get("principal") && (c.res.status === 400 || c.res.status === 413)) {
    keepAlive(c, recordEvent(c, "request:invalid-input", start));
  }
});

pruneRouter.post("/gateway/chat", platformAccess, async (c) => {
  const body = await phase4Body(c.req.raw, chatInput);
  return gatewayChat(c, body.prompt ?? body.message);
});
pruneRouter.post("/gateway/check", platformAccess, (c) =>
  gatewayChat(c, gatewayCheckPrompt),
);


const fixedCopy = {
  "save-changes": "Save changes",
  "try-again": "Try again",
  "language-preference": "Language preference",
} as const;
const locales = {
  "hi-IN": { label: "Hindi", script: /\p{Script=Devanagari}/u },
  "pa-IN": { label: "Punjabi", script: /\p{Script=Gurmukhi}/u },
  "ta-IN": { label: "Tamil", script: /\p{Script=Tamil}/u },
  "te-IN": { label: "Telugu", script: /\p{Script=Telugu}/u },
} as const;
const copyInput = z.strictObject({
  key: z.enum(["save-changes", "try-again", "language-preference"]),
  locale: z.enum(["hi-IN", "pa-IN", "ta-IN", "te-IN"]),
});
const copyOutput = z.strictObject({
  translation: z.string().trim().min(1).max(160).regex(/^[\p{L}\p{M} .!?।]+$/u),
});
const copyVersion = "fixed-ui-copy-v1";
let activeCopyRequests = 0;

pruneRouter.post("/gateway/translate-copy", platformAccess, async (c) => {
  const start = performance.now();
  const input = await phase4Body(c.req.raw, copyInput);
  const limitText = c.env.AI_COPY_DAILY_LIMIT ?? c.env.PRUNE_COPY_DAILY_LIMIT ?? "";
  const limit = /^[1-9][0-9]?$/.test(limitText) ? Number(limitText) : 0;
  if (!configured(c) || limit < 1 || limit > 20) {
    return gatewayUnavailable(c);
  }
  if (activeCopyRequests >= 2) return c.json({ error: "Translation capacity reached." }, 429);

  const original = fixedCopy[input.key];
  const target = locales[input.locale];
  activeCopyRequests++;
  let releaseCopyLease: (() => Promise<void>) | undefined;
  try {
    const principal = c.get("principal");
    const quotaDb = tenantDb({
      db: c.env.DB,
      orgId: tenantAiQuotaOrg(principal.orgId),
    });
    const actor = principal.userId;
    if (!await incrementAuthLimit(quotaDb, "prune-copy-actor", actor, 2, 60_000) ||
        !await incrementAuthLimit(quotaDb, "prune-copy-org", "fixed-interface", limit, 86_400_000)) {
      await recordEvent(c, "copy:budget-exhausted", start);
      return c.json({ error: "Translation budget reached." }, 429);
    }
    const { workerModel } = resolveGatewayModels(c.env);
    const credential = resolveGeminiCredential(c.env);
    const quota = await reserveAiQuota({
      db: c.env.DB,
      env: c.env,
      orgId: principal.orgId,
      clinicId: principal.clinicId,
      userId: principal.userId,
      clientIp: c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for"),
      task: "admin_ui_copy_translation",
      provider: usesTestGatewayFixture(c) ? "mock" : "gemini",
      model: workerModel,
      projectId: credential?.projectId ?? "unassigned",
      groqOrgId: c.env.AI_GROQ_ORG_ID,
    });
    if (!quota.allowed) {
      await recordEvent(c, `copy:quota:${quota.limitDimension}`, start);
      return c.json({ error: "Translation budget reached." }, quota.httpStatus);
    }
    releaseCopyLease = quota.releaseConcurrency;
    const leaseBudgetMs = Math.max(100, quota.leaseExpiresAtMs - Date.now() - 1000);
    const signal = AbortSignal.any([
      c.req.raw.signal,
      AbortSignal.timeout(providerTimeoutMs),
      AbortSignal.timeout(leaseBudgetMs),
    ]);
    const out = await buildGateway(c).execute(
      {
        task: "admin_ui_copy_translation",
        systemInstruction: "Translate fixed UI copy only. Return JSON {\"translation\":\"...\"}.",
        prompt: JSON.stringify({ original, targetLanguage: target.label }),
        maxOutputTokens: 128,
        requiresSupervision: true,
        responseSchema: {
          type: "object",
          properties: { translation: { type: "string" } },
          required: ["translation"],
        },
      },
      signal,
    );
    const output = copyOutput.parse(JSON.parse(out.content));
    if (!target.script.test(output.translation) || signal.aborted) {
      throw new Error("Provider result outside the copy policy");
    }
    if (out.usage) {
      console.info(JSON.stringify({ event: "ai-gateway:tokens", capability: "fixed-ui-copy", provider: out.provider, model: out.model, ...out.usage }));
    }
    await recordEvent(c, "copy:validated", start);
    const authorization = await currentAuthorization(c);
    if (authorization !== 200) return c.json({ error: "Translation access changed." }, authorization);
    if (signal.aborted) return gatewayUnavailable(c);
    return c.json({
      key: input.key, original, translation: output.translation, locale: input.locale, reviewStatus: "draft",
      provenance: {
        provider: out.provider,
        model: out.model,
        promptVersion: copyVersion,
        generatedAt: new Date().toISOString(),
        ...(out.usage ? { usage: out.usage } : {}),
      },
    });
  } catch (error) {
    if (error instanceof AiProviderError && error.code === "RATE_LIMITED") {
      await tripCircuitBreaker(
        c.env.DB,
        error.provider === "groq" ? "groq" : "gemini",
        error.resetHeaderRaw,
      ).catch(() => {});
    }
    await recordEvent(c, "copy:unavailable", start);
    return gatewayUnavailable(c);
  } finally {
    await releaseCopyLease?.();
    activeCopyRequests--;
  }
});

pruneRouter.route("/clinical", clinicalPruneRouter);
