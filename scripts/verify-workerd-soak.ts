import assert from "node:assert/strict";
import { Agent, request as httpRequest } from "node:http";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { migrationScripts, splitSqlScript } from "../backend/local/migrate";
import { seedDemo } from "../backend/local/seed";
import {
  type R06Request,
  r06Dispense,
  r06Patient,
  r06ReviewedVisit,
  r06Staff,
  r06Stock,
} from "../tests/r06-fixture";

const agent = new Agent({ keepAlive: true, maxSockets: 50 });
const worker = new Miniflare({
  ...convertV4MiniflareOptions({
    modules: true,
    scriptPath: "dist/integration-worker/index.js",
    compatibilityDate: "2026-10-17",
    d1Databases: ["DB"],
    bindings: { ENVIRONMENT: "test" },
    outboundService: () => {
      throw new Error("The synthetic soak has no outbound services");
    },
  }),
  host: "127.0.0.1",
  port: 0,
});

const interval = 500;
const lateLimit = 200;
const maximumInFlight = 10;
const percentile = (numbers: number[], fraction: number) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const value = sorted[Math.ceil(sorted.length * fraction) - 1];
  return value === undefined ? null : Number(value.toFixed(2));
};

try {
  const base = await worker.ready;
  assert.equal(base.hostname, "127.0.0.1");
  const db = await worker.getD1Database("DB");
  for (const script of migrationScripts()) {
    await db.batch(splitSqlScript(script).map((sql) => db.prepare(sql)));
  }
  await seedDemo(db);

  const request: R06Request = (path, options = {}) => {
    const body = options.body ? JSON.stringify(options.body) : undefined;
    return new Promise<Response>((resolve, reject) => {
      const connection = httpRequest(
        new URL(`/api/v1${path}`, base),
        {
          agent,
          method: options.method ?? "GET",
          signal: AbortSignal.timeout(2000),
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
            ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}),
            ...(options.token
              ? { Authorization: `Bearer ${options.token}` }
              : {}),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () => {
            const headers = new Headers();
            if (typeof response.headers["server-timing"] === "string") {
              headers.set("Server-Timing", response.headers["server-timing"]);
            }
            resolve(
              new Response(Buffer.concat(chunks), {
                status: response.statusCode,
                headers,
              }),
            );
          });
        },
      );
      connection.on("error", reject);
      connection.end(body);
    });
  };

  const fixtureRequest: R06Request = (path, options = {}) =>
    worker.dispatchFetch(`http://127.0.0.1/api/v1${path}`, {
      method: options.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });

  const [
    doctor,
    nurse,
    cashier,
    admin,
    eastDoctor,
    eastCashier,
    externalDoctor,
    externalCashier,
    patient,
  ] = await Promise.all([
    r06Staff(fixtureRequest, "doctor"),
    r06Staff(fixtureRequest, "nurse"),
    r06Staff(fixtureRequest, "cashier"),
    r06Staff(fixtureRequest, "admin"),
    r06Staff(fixtureRequest, "east-doctor"),
    r06Staff(fixtureRequest, "east-cashier"),
    r06Staff(fixtureRequest, "doctor", "other-org"),
    r06Staff(fixtureRequest, "cashier", "other-org"),
    r06Patient(fixtureRequest, "home"),
  ]);
  const { id: protectedEncounter } = await r06ReviewedVisit(
    request,
    doctor.token,
  );
  // Match the historical warm fixture with stock and a posted prescription sale.
  await r06Stock(fixtureRequest, admin.token, cashier.token);
  await r06Dispense(
    fixtureRequest,
    doctor.token,
    cashier.token,
    protectedEncounter,
  );
  const routes = [
    { path: "/home/companion/thread", weight: 25, tokens: [patient.token] },
    { path: "/kiosk/capabilities", weight: 15, tokens: [undefined] },
    {
      path: "/encounters",
      weight: 20,
      tokens: [
        doctor.token,
        eastDoctor.token,
        externalDoctor.token,
        doctor.token,
      ],
    },
    {
      path: "/clinical/pharmacy/inventory",
      weight: 15,
      tokens: [
        cashier.token,
        eastCashier.token,
        externalCashier.token,
        cashier.token,
      ],
    },
    { path: "/clinical/ipd/board", weight: 10, tokens: [nurse.token] },
    { path: "/clinical/command/hq/finance", weight: 10, tokens: [admin.token] },
    { path: "/home/companion/drift", weight: 5, tokens: [patient.token] },
  ];
  const wheel = routes.flatMap((route) =>
    Array.from({ length: route.weight }, () => route),
  );

  async function read(index: number): Promise<number | null> {
    const route = wheel[(index * 37) % wheel.length];
    assert(route);
    const token = route.tokens[Math.floor(index / 100) % route.tokens.length];
    const response = (await request(route.path, { token })) as Response;
    assert.equal(response.status, 200, route.path);
    const body: unknown = await response.json();
    if (route.path === "/encounters" && token !== doctor.token) {
      const queue = body as { encounters: { id: string }[] };
      assert(
        !queue.encounters.some(({ id }) => id === protectedEncounter),
        "Tenant queue escaped scope",
      );
    }
    const timing = response.headers
      .get("Server-Timing")
      ?.match(/\bdur=([0-9.]+)/)?.[1];
    return timing ? Number(timing) : null;
  }

  async function stage(offered: number) {
    let started = 0,
      completed = 0,
      lateDropped = 0,
      queueDropped = 0,
      errors = 0;
    const scheduledDelay: number[] = [],
      serverTiming: number[] = [],
      responseTiming: number[] = [];
    const active = new Set<Promise<void>>();
    const loopDelay = monitorEventLoopDelay({ resolution: 20 });
    const cpuStart = process.cpuUsage();
    const start = performance.now();
    const wallStart = Date.now();
    loopDelay.enable();
    try {
      for (let index = 0; index < offered && errors < 3; index++) {
        const deadline = start + index * interval;
        while (deadline > performance.now())
          await sleep(Math.ceil(deadline - performance.now()));
        const dispatched = performance.now();
        const lateness = dispatched - deadline;
        scheduledDelay.push(lateness);
        if (lateness > lateLimit) lateDropped++;
        else if (active.size >= maximumInFlight) queueDropped++;
        else {
          started++;
          const pending = read(index)
            .then((appDuration) => {
              completed++;
              if (appDuration !== null) serverTiming.push(appDuration);
              responseTiming.push(performance.now() - dispatched);
            })
            .catch((error: unknown) => {
              errors++;
              console.error(
                JSON.stringify({
                  type: "unexpected-read",
                  error: String(error),
                }),
              );
            });
          active.add(pending);
          void pending.finally(() => active.delete(pending));
        }
        if (index % 120 === 119) {
          console.log(
            JSON.stringify({
              type: "minute",
              offered: index + 1,
              started,
              completed,
              lateDropped,
              queueDropped,
              errors,
              monotonicMs: +(performance.now() - start).toFixed(2),
              wallMs: Date.now() - wallStart,
              eventLoopMaxMs: +(loopDelay.max / 1e6).toFixed(2),
              rssMiB: +(process.memoryUsage().rss / 2 ** 20).toFixed(1),
              cpu: process.cpuUsage(cpuStart),
            }),
          );
        }
      }
      await Promise.all(active);
      // Measure each stage over an exact 2-rps observation window.
      const remainder = start + offered * interval - performance.now();
      if (remainder > 0 && errors < 3) await sleep(Math.ceil(remainder));
    } finally {
      loopDelay.disable();
    }
    const result = {
      type: "stage",
      offered,
      started,
      completed,
      lateDropped,
      queueDropped,
      errors,
      monotonicMs: +(performance.now() - start).toFixed(2),
      wallMs: Date.now() - wallStart,
      dispatchDelayP95: percentile(scheduledDelay, 0.95),
      dispatchDelayMax: percentile(scheduledDelay, 1),
      responseP95: percentile(responseTiming, 0.95),
      serverP95: percentile(serverTiming, 0.95),
      eventLoopMaxMs: +(loopDelay.max / 1e6).toFixed(2),
      cpu: process.cpuUsage(cpuStart),
    };
    console.log(JSON.stringify(result));
    assert.deepEqual(
      [completed, lateDropped, queueDropped, errors],
      [offered, 0, 0, 0],
    );
  }

  await stage(120);
  if (process.argv.includes("--full")) await stage(3600);
} finally {
  agent.destroy();
  await worker.dispose();
}
