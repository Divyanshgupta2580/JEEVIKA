import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getClinicalRedFlags } from "../../../../packages/engine/clinicalIntake";
import { checkHerbDrugInteractions } from "../../../../packages/engine/herbDrugInteractions";
import { rxToShelf } from "../../../../packages/engine";
import { demoPlan } from "../../../../packages/shared/demo";
import type { IntegrationContext } from "../../context";
import { tenantDb } from "../../database";
import { phase4Access, phase4Body } from "../phase4-access";

const agents = [
  {
    id: "agent-sentinel-01",
    name: "Clinical Safety Sentinel",
    description: "Prescription and herb–drug interaction monitoring",
  },
  {
    id: "agent-vernacular-02",
    name: "Vernacular Scribing Sentinel",
    description: "Indic transcript and clinical terminology monitoring",
  },
  {
    id: "agent-supply-03",
    name: "Supply Chain Sentinel",
    description: "Stock availability and batch expiry monitoring",
  },
] as const;

const simulationRequest = z.object({ mode: z.literal("simulation") }).strict();
type AgentId = (typeof agents)[number]["id"];
type Activity = {
  id: string;
  agent_id: AgentId;
  occurred_at: string;
  latency_ms: number;
  findings: number;
};

function runCheck(agentId: AgentId) {
  switch (agentId) {
    case "agent-sentinel-01":
      return checkHerbDrugInteractions(["Warfarin"], ["Guggulu"]).length;
    case "agent-vernacular-02":
      return getClinicalRedFlags(
        "Mujhe seene me dard ho raha hai aur paseena aa raha hai",
      ).length;
    case "agent-supply-03": {
      const result = rxToShelf(demoPlan());
      return result.rejected.length;
    }
  }
}

export const maritimeRouter = new Hono<IntegrationContext>();
maritimeRouter.use("*", phase4Access("platform"));

maritimeRouter.get("/status", async (c) => {
  const db = tenantDb({ db: c.env.DB, orgId: c.get("principal").orgId });
  const { results } = await db
    .statement(
      `SELECT agent_id, COUNT(*) AS runs, SUM(findings) AS findings, MAX(occurred_at) AS last_run
     FROM swarm_activity WHERE org_id = :org GROUP BY agent_id`,
    )
    .all<{
      agent_id: AgentId;
      runs: number;
      findings: number;
      last_run: string;
    }>();
  return c.json({
    provider: "Maritime Cloud",
    status: "UNAVAILABLE",
    remoteWorkflow: "UNAPPROVED",
    agents: agents.map((agent) => ({
      ...agent,
      status: "UNAVAILABLE",
      simulation: results.find((row) => row.agent_id === agent.id) ?? null,
    })),
  });
});

maritimeRouter.get("/telemetry", async (c) => {
  const { results } = await tenantDb({
    db: c.env.DB,
    orgId: c.get("principal").orgId,
  })
    .statement(
      "SELECT id, agent_id, occurred_at, latency_ms, findings FROM swarm_activity WHERE org_id = :org ORDER BY occurred_at DESC, id DESC LIMIT 50",
    )
    .all<Activity>();
  return c.json({ source: "SIMULATION", logs: results });
});

async function simulate(c: Context<IntegrationContext>, selected: readonly AgentId[]) {
  await phase4Body(c.req.raw, simulationRequest);
  const principal = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: principal.orgId });
  const header = c.req.header("Idempotency-Key");
  const key = header === undefined ? null : z.uuid().safeParse(header);
  if (key?.success === false)
    throw new HTTPException(400, { message: "Invalid simulation request key" });
  const scope = selected.join(",");
  const runs = selected.map((agentId) => {
    const start = performance.now();
    const findings = runCheck(agentId);
    return { agentId, findings, latencyMs: Math.round(performance.now() - start) };
  });
  const [first] = runs;
  const reply = runs.length === 1 && first
    ? { source: "SIMULATION", agentId: first.agentId, findings: first.findings }
    : { source: "SIMULATION", checksRun: runs.length };
  const findPrior = () => key?.success ? db.statement(
    "SELECT request_hash AS scope FROM command_receipts WHERE org_id=:org AND actor_id=? AND kind='maritime-simulation' AND key=?",
    principal.userId, key.data,
  ).first<{ scope: string }>() : null;
  const replay = (prior: { scope: string }) => {
    if (prior.scope !== scope) throw new HTTPException(409, { message: "Simulation key already used for a different check" });
    return c.json(reply);
  };
  const prior = await findPrior();
  if (prior) return replay(prior);
  const occurredAt = new Date().toISOString();
  const events = runs.map(({ agentId, findings, latencyMs }) => db.statement(
    "INSERT INTO swarm_activity (org_id, id, agent_id, occurred_at, latency_ms, findings) VALUES (:org, ?, ?, ?, ?, ?)",
    crypto.randomUUID(), agentId, occurredAt, latencyMs, findings,
  ));
  if (key?.success) events.push(db.statement(
    "INSERT INTO command_receipts(org_id,actor_id,kind,key,request_hash,result_id) VALUES(:org,?,'maritime-simulation',?,?,?)",
    principal.userId, key.data, scope, crypto.randomUUID(),
  ));
  try {
    await db.batch(events);
  } catch (error) {
    const stored = await findPrior();
    if (stored) return replay(stored);
    throw error;
  }
  return c.json(reply, 201);
}

maritimeRouter.post("/mesh/audit-all", (c) => simulate(c, agents.map(({ id }) => id)));

maritimeRouter.post("/agents/:agentId/run", (c) => {
  const agent = agents.find(({ id }) => id === c.req.param("agentId"));
  if (!agent) throw new HTTPException(404, { message: "Agent unavailable" });
  return simulate(c, [agent.id]);
});
