import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app } from "../backend/src/index";
import {
  billingSnapshotSchema,
  checkoutSessionSchema,
} from "../packages/shared/billing";
import { phase4Fixture } from "./phase4-fixture";
import { syntheticRazorpay } from "./r08-provider-fixture";

let fixture: Awaited<ReturnType<typeof phase4Fixture>>;
let fake: ReturnType<typeof syntheticRazorpay>;
let buyer: string;
let manager: string;
let doctor: string;
let foreign: string;
const planVersion = "sandbox-billing-history-v1";

beforeEach(async () => {
  fixture = await phase4Fixture();
  fake = syntheticRazorpay();
  vi.stubGlobal("fetch", fake.fetcher);
  [buyer, manager, doctor, foreign] = await Promise.all([
    fixture.login("admin"),
    fixture.login("clinic-admin"),
    fixture.login("doctor"),
    fixture.login("admin", "other-org"),
  ]).then(
    (principals) =>
      principals.map(({ token }) => token) as [string, string, string, string],
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  fixture.db.close();
});

function bindings() {
  return {
    ENVIRONMENT: "test",
    DB: fixture.db,
    PLATFORM_SUPER_ADMINS: "",
    BILLING_TEST_ORG: "demo",
    RAZORPAY_TEST_KEY_ID: fake.secrets.keyId,
    RAZORPAY_TEST_KEY_SECRET: fake.secrets.secret,
    RAZORPAY_TEST_WEBHOOK_SECRET: fake.secrets.webhookSecret,
  };
}
function call(
  path: string,
  token = buyer,
  method = "GET",
  body?: object,
  key?: string,
) {
  return fixture.request(`/billing${path}`, {
    token,
    method,
    body,
    idempotencyKey: key,
    bindings: bindings(),
  });
}
async function snapshot(token = buyer) {
  const response = await call("", token);
  expect(response.status).toBe(200);
  return billingSnapshotSchema.parse(await response.json());
}
const start = (key?: string) =>
  call("/checkouts", buyer, "POST", { planVersion }, key);
async function open() {
  const response = await start();
  expect(response.status).toBe(201);
  const data = checkoutSessionSchema.parse(await response.json());
  expect(data.provider).not.toBeNull();
  return data;
}

it("rejects an oversized sandbox response before recording a provider order", async () => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
    init?.method === "GET"
      ? Response.json({ items: [], padding: "x".repeat(40000) })
      : fake.fetcher(url, init),
  );
  expect((await start()).status).toBe(503);
  expect(
    fixture.db.raw
      .prepare("SELECT COUNT(*) AS count FROM billing_payments")
      .get(),
  ).toEqual({ count: 0 });
  expect(
    fixture.db.raw
      .prepare("SELECT provider_order FROM billing_checkouts")
      .get(),
  ).toEqual({ provider_order: null });
});
async function notify(
  event: string,
  order: string,
  payment: string,
  eventId = crypto.randomUUID(),
  tamper = false,
) {
  const body = JSON.stringify(
    {
      event,
      payload: { payment: { entity: { id: payment, order_id: order } } },
    },
    null,
    2,
  );
  return app.request(
    "http://127.0.0.1/api/v1/billing/webhook/razorpay",
    {
      method: "POST",
      body: tamper ? body.trim().replaceAll("\n", "") : body,
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": fake.webhook(body),
        "X-Razorpay-Event-Id": eventId,
      },
    },
    bindings(),
  );
}
function verify(
  id: string,
  order: string,
  payment: string,
  signature = fake.signature(order, payment),
  token = buyer,
) {
  return call(`/checkouts/${id}/verify`, token, "POST", {
    orderId: order,
    paymentId: payment,
    signature,
  });
}

it("shows only an explicitly configured synthetic catalogue and preserves tenant and purchaser role restrictions", async () => {
  const info = await snapshot();
  expect(info).toMatchObject({
    availability: "sandbox",
    canPurchase: true,
    entitlements: [],
    subscription: null,
  });
  expect(info.plans).toEqual([
    expect.objectContaining({
      version: planVersion,
      amountPaise: 100,
      provenance: "synthetic",
    }),
  ]);
  expect((await snapshot(manager)).canPurchase).toBe(false);
  expect((await snapshot(foreign)).plans).toEqual([]);
  expect((await call("", doctor)).status).toBe(403);
  expect(
    (await call("/checkouts", manager, "POST", { planVersion })).status,
  ).toBe(403);
  expect(
    (await call("/checkouts", foreign, "POST", { planVersion })).status,
  ).toBe(503);
  expect(
    (await call("/checkouts", buyer, "POST", { planVersion, amountPaise: 1 }))
      .status,
  ).toBe(400);
  expect((await call("/history/export")).status).toBe(403);
  const noPolicy = await fixture.request("/billing", {
    token: buyer,
    bindings: { ...bindings(), ENVIRONMENT: "production" },
  });
  expect(await noPolicy.json()).toMatchObject({
    availability: "pricing-unapproved",
    canPurchase: false,
    plans: [],
  });
  const unconfigured = await fixture.request("/billing", {
    token: buyer,
    bindings: { ...bindings(), RAZORPAY_TEST_KEY_ID: "rzp_live_fixture" },
  });
  expect(await unconfigured.json()).toMatchObject({
    availability: "provider-unavailable",
    canPurchase: false,
  });
  expect(fake.orders.size).toBe(0);
  expect(
    (await fixture.request("/clinical/ipd/board", { token: doctor })).status,
  ).toBe(200);
});

it("recovers order creation after a lost response and creates one checkout for concurrent retries", async () => {
  const key = crypto.randomUUID();
  fake.loseCreateResponse();
  const attempts = await Promise.all([start(key), start(key)]);
  expect(attempts.map((item) => item.status).sort()).toEqual([200, 201]);
  expect(await attempts[0]!.json()).toEqual(await attempts[1]!.json());
  expect(fake.orders.size).toBe(1);
  fake.unavailable();
  const lost = await start();
  expect(lost.status).toBe(503);
  const inProgress = (await snapshot()).checkouts.find(
    (item) => item.state === "creating",
  )!;
  fake.unavailable(false);
  const resumed = await call(
    `/checkouts/${inProgress.id}/resume`,
    buyer,
    "POST",
  );
  expect(resumed.status).toBe(200);
  expect(checkoutSessionSchema.parse(await resumed.json()).checkout.state).toBe(
    "pending",
  );
  expect(fake.orders.size).toBe(2);
});

it("grants one paid term on verified capture and safely consumes replayed or out-of-order notifications", async () => {
  const { checkout, provider } = await open();
  const order = provider!.orderId;
  const pending = fake.setPayment(order, "authorized");
  expect(
    (await verify(checkout.id, order, pending.id, "f".repeat(64))).status,
  ).toBe(400);
  expect(
    (
      await notify(
        "payment.authorized",
        order,
        pending.id,
        crypto.randomUUID(),
        true,
      )
    ).status,
  ).toBe(400);
  const eventId = crypto.randomUUID();
  expect(
    (await notify("payment.captured", order, pending.id, eventId)).status,
  ).toBe(503);
  expect((await verify(checkout.id, order, pending.id)).status).toBe(200);
  expect((await snapshot()).subscription).toBeNull();
  fake.setPayment(order, "captured", { id: pending.id });
  const raced = await Promise.all([
    verify(checkout.id, order, pending.id),
    notify("payment.captured", order, pending.id, eventId),
    notify("payment.captured", order, pending.id, eventId),
  ]);
  expect(raced.map(({ status }) => status)).toEqual([200, 200, 200]);
  expect(
    (await notify("payment.captured", "order_unknown", pending.id, eventId))
      .status,
  ).toBe(409);
  expect((await notify("payment.authorized", order, pending.id)).status).toBe(
    200,
  );
  expect(
    (await notify("payment.failed", order, pending.id, eventId)).status,
  ).toBe(409);
  const first = await snapshot((await fixture.login("admin")).token);
  expect(first.entitlements).toEqual(["billing_history_export"]);
  expect(first.subscription?.state).toBe("active");
  expect(first.checkouts).toMatchObject([{ id: checkout.id, state: "paid" }]);
  expect(
    fixture.db.raw.prepare("SELECT count(*) AS n FROM billing_payments").get(),
  ).toEqual({ n: 1 });
  const csv = await call("/history/export", manager);
  expect(await csv.text()).toContain(`${checkout.id},100,INR`);
  expect((await call("/history/export", foreign)).status).toBe(403);
  expect((await call("/subscription/cancel", manager, "POST")).status).toBe(
    403,
  );
});

it("rejects wrong amount, currency, payment or tenant and never grants access for a failed or dismissed checkout", async () => {
  const { checkout, provider } = await open();
  const order = provider!.orderId;
  const badCurrency = fake.setPayment(order, "captured", { currency: "USD" });
  const badAmount = fake.setPayment(order, "captured", { amount: 101 });
  const other = await open();
  const unrelated = fake.setPayment(other.provider!.orderId, "captured");
  expect((await verify(checkout.id, order, badCurrency.id)).status).toBe(409);
  expect((await verify(checkout.id, order, badAmount.id)).status).toBe(409);
  expect((await verify(checkout.id, order, unrelated.id)).status).toBe(409);
  expect(
    (await verify(checkout.id, order, badAmount.id, undefined, foreign)).status,
  ).toBe(503);
  expect((await notify("payment.captured", order, badAmount.id)).status).toBe(
    409,
  );
  const failed = fake.setPayment(order, "failed");
  expect((await notify("payment.failed", order, failed.id)).status).toBe(200);
  expect(
    (await snapshot()).checkouts.find((item) => item.id === checkout.id)?.state,
  ).toBe("failed");
  expect(
    await (
      await call(`/checkouts/${checkout.id}/dismiss`, buyer, "POST")
    ).json(),
  ).toMatchObject({ state: "cancelled" });
  expect((await snapshot()).entitlements).toEqual([]);
  expect((await call("/history/export")).status).toBe(403);
});

it("reconciles a delayed captured payment after local expiry and supports manual renewal and term-end cancellation", async () => {
  const original = await open();
  const originalId = original.checkout.id;
  fixture.db.raw
    .prepare(
      "UPDATE billing_checkouts SET created_at=0,expires_at=1 WHERE org_id='demo' AND id=?",
    )
    .run(originalId);
  expect((await snapshot()).checkouts).toMatchObject([
    { id: originalId, state: "expired" },
  ]);
  fake.setPayment(original.provider!.orderId, "captured");
  expect(
    await (
      await call(`/checkouts/${originalId}/reconcile`, buyer, "POST")
    ).json(),
  ).toMatchObject({ state: "paid" });
  const term = (await snapshot()).subscription!.termEndsAt;
  const renewed = await open();
  const order = renewed.provider!.orderId;
  const renewal = fake.setPayment(order, "captured");
  expect((await verify(renewed.checkout.id, order, renewal.id)).status).toBe(
    200,
  );
  expect((await verify(renewed.checkout.id, order, renewal.id)).status).toBe(
    200,
  );
  expect((await snapshot()).subscription!.termEndsAt).toBe(term + 30 * 86400);
  expect((await call("/subscription/cancel", buyer, "POST")).status).toBe(200);
  expect((await snapshot()).subscription).toMatchObject({
    cancelScheduled: true,
    state: "active",
  });
  expect((await call("/history/export")).status).toBe(200);
  fixture.db.raw.exec(
    "UPDATE billing_subscriptions SET starts_at=0,ends_at=1 WHERE org_id='demo'",
  );
  expect((await snapshot()).subscription).toMatchObject({
    state: "cancelled",
    cancelScheduled: false,
  });
  expect((await call("/history/export")).status).toBe(403);
  expect(
    fixture.db.raw
      .prepare("SELECT count(*) AS n FROM billing_subscriptions")
      .get(),
  ).toEqual({ n: 1 });
  fixture.db.raw.exec(
    "UPDATE billing_subscriptions SET cancel_requested_at=NULL,cancel_requested_by=NULL WHERE org_id='demo'",
  );
  expect((await snapshot()).subscription?.state).toBe("expired");
});
