import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { billingFeature, type BillingCheckout, type BillingSnapshot } from "../../../../packages/shared/billing";
import type { Env, IntegrationContext } from "../../context";
import { tenantDb, type ScopedStatement } from "../../database";
import { staffAccess, staffBody } from "../../staff-access";
import {
  orderId, paymentId, razorpay, sandboxCredentials, sandboxOrg, signature, verifyCheckoutSignature, verifySignature,
  type ProviderOrder, type ProviderPayment,
} from "./razorpay";

export const billingRouter = new Hono<IntegrationContext>();
const reader = staffAccess("HOSPITAL_ADMIN", "CLINIC_ADMIN", "SUPER_ADMIN", "OWNER");
const buyer = staffAccess("HOSPITAL_ADMIN");
const now = () => Math.floor(Date.now() / 1000);
const plan = {
  version: "sandbox-billing-history-v1", name: "Sandbox Billing History", amountPaise: 100,
  currency: "INR", termDays: 30, entitlements: [billingFeature], provenance: "synthetic",
} as const;

type Repo = ReturnType<typeof tenantDb>;
type Checkout = Omit<BillingCheckout, "state"> & {
  state: Exclude<BillingCheckout["state"], "expired">;
  providerOrder: string | null;
};
type Period = { planVersion: string; endsAt: number; cancelRequestedAt: number | null };
const checkoutFields = `id,state,amount_paise AS amountPaise,currency,plan_version AS planVersion,
  expires_at AS expiresAt,provider_order AS providerOrder`;
const missing = () => new HTTPException(404, { message: "Billing checkout unavailable" });
const mismatch = () => new HTTPException(409, { message: "Provider payment does not match this checkout" });
function configured(env: Env, orgId: string) {
  const credentials = sandboxCredentials(env, orgId);
  if (!credentials) throw new HTTPException(503, { message: "Sandbox checkout is unavailable" });
  return credentials;
}
function visibleCheckout({ providerOrder: _providerOrder, ...check }: Checkout): BillingCheckout {
  return { ...check, state: ["creating", "pending", "failed"].includes(check.state) && check.expiresAt <= now() ? "expired" : check.state };
}
async function checkout(db: Repo, id: string) {
  const row = await db.statement(
    `SELECT ${checkoutFields} FROM billing_checkouts WHERE org_id=:org AND id=?`, id,
  ).first<Checkout>();
  if (!row) throw missing();
  return row;
}
async function period(db: Repo) {
  return db.statement(
    "SELECT plan_version AS planVersion,ends_at AS endsAt,cancel_requested_at AS cancelRequestedAt FROM billing_subscriptions WHERE org_id=:org",
  ).first<Period>();
}
function matchesOrder(check: Checkout, order: ProviderOrder) {
  if (order.receipt !== check.id || order.amount !== check.amountPaise || order.currency !== check.currency ||
      (check.providerOrder !== null && order.id !== check.providerOrder)) throw mismatch();
}
function matchesPayment(check: Checkout, payment: ProviderPayment) {
  if (payment.amount !== check.amountPaise || payment.currency !== check.currency ||
      payment.order_id !== check.providerOrder) throw mismatch();
}

async function applyPayment(
  db: Repo, check: Checkout, order: ProviderOrder, payment: ProviderPayment, receipt?: ScopedStatement,
) {
  matchesOrder(check, order);
  matchesPayment(check, payment);
  const statements: ScopedStatement[] = [];
  if (payment.status === "captured" && payment.captured && payment.amount_refunded === 0) {
    if (order.status !== "paid" || order.amount_paid !== check.amountPaise || order.amount_due !== 0)
      throw new HTTPException(503, { message: "Razorpay capture is awaiting reconciliation" });
    statements.push(db.statement(
      `INSERT INTO billing_payments(org_id,checkout_id,provider_payment,amount_paise,currency,verified_at)
       VALUES(:org,?,?,?,?,?) ON CONFLICT(org_id,checkout_id) DO NOTHING`,
      check.id, payment.id, payment.amount, payment.currency, now(),
    ));
  } else if (payment.status === "failed" && !payment.captured) {
    statements.push(db.statement(
      "UPDATE billing_checkouts SET state='failed' WHERE org_id=:org AND id=? AND state IN ('creating','pending')",
      check.id,
    ));
  }
  if (receipt) statements.push(receipt);
  if (statements.length) {
    try {
      await db.batch(statements);
    } catch (error) {
      if (error instanceof Error && /BILLING_EVENT_CONFLICT|UNIQUE constraint failed|BILLING_PAYMENT_MISMATCH/.test(error.message))
        throw mismatch();
      throw new HTTPException(503, { message: "Could not confirm billing state. Retry reconciliation." });
    }
  }
  return visibleCheckout(await checkout(db, check.id));
}

billingRouter.get("/", reader, async (c) => {
  const p = c.get("principal");
  const inSandbox = sandboxOrg(c.env) === p.orgId;
  const credentials = sandboxCredentials(c.env, p.orgId);
  const availability = !inSandbox ? "pricing-unapproved" : credentials ? "sandbox" : "provider-unavailable";
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const current = inSandbox ? await period(db) : null;
  const active = current !== null && current.endsAt > now();
  const { results } = inSandbox ? await db.statement(
    `SELECT ${checkoutFields} FROM billing_checkouts WHERE org_id=:org ORDER BY created_at DESC,id DESC LIMIT 20`,
  ).all<Checkout>() : { results: [] };
  const reply: BillingSnapshot = {
    availability, canPurchase: Boolean(credentials && p.role === "HOSPITAL_ADMIN"),
    plans: inSandbox ? [{ ...plan, entitlements: [...plan.entitlements] }] : [],
    subscription: current ? {
      planVersion: current.planVersion, termEndsAt: current.endsAt,
      state: active ? "active" : current.cancelRequestedAt ? "cancelled" : "expired",
      cancelScheduled: active && current.cancelRequestedAt !== null,
    } : null,
    entitlements: active && current.planVersion === plan.version ? [billingFeature] : [],
    checkouts: results.map(visibleCheckout),
  };
  return c.json(reply);
});

billingRouter.post("/checkouts", buyer, async (c) => {
  const p = c.get("principal");
  const credentials = configured(c.env, p.orgId);
  const { planVersion } = await staffBody(c.req.raw, z.strictObject({ planVersion: z.literal(plan.version) }));
  const key = z.uuid().safeParse(c.req.header("Idempotency-Key"));
  if (!key.success) throw new HTTPException(400, { message: "Checkout request key required" });
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const created = now();
  const saved = await db.statement(
    `INSERT INTO billing_checkouts(org_id,id,actor_id,request_key,plan_version,amount_paise,currency,term_seconds,state,created_at,expires_at)
     VALUES(:org,?,?,?,?,?,?,?,'creating',?,?) ON CONFLICT(org_id,actor_id,request_key) DO NOTHING
     RETURNING ${checkoutFields}`,
    crypto.randomUUID(), p.userId, key.data, planVersion, plan.amountPaise, plan.currency, plan.termDays * 86400, created, created + 900,
  ).first<Checkout>();
  const check = saved ?? await db.statement(
    `SELECT ${checkoutFields} FROM billing_checkouts WHERE org_id=:org AND actor_id=? AND request_key=?`, p.userId, key.data,
  ).first<Checkout>();
  if (!check) throw missing();
  if (check.planVersion !== planVersion) throw mismatch();
  return c.json(await openCheckout(db, check, credentials), saved ? 201 : 200);
});

async function openCheckout(db: Repo, initial: Checkout, credentials: ReturnType<typeof configured>) {
  let check = initial;
  if (!check.providerOrder && check.state === "creating" && check.expiresAt > now()) {
    const order = await razorpay(credentials).ensureOrder(check.id, check.amountPaise, check.currency);
    matchesOrder(check, order);
    const updated = await db.statement(
      `UPDATE billing_checkouts SET provider_order=?,state='pending'
       WHERE org_id=:org AND id=? AND state='creating' AND provider_order IS NULL RETURNING ${checkoutFields}`, order.id, check.id,
    ).first<Checkout>();
    check = updated ?? await checkout(db, check.id);
    matchesOrder(check, order);
  }
  const projected = visibleCheckout(check);
  return {
    checkout: projected,
    provider: check.providerOrder && (projected.state === "pending" || projected.state === "failed") && check.expiresAt > now()
      ? { keyId: credentials.keyId, orderId: check.providerOrder } : null,
  };
}

billingRouter.post("/checkouts/:id/resume", buyer, async (c) => {
  const p = c.get("principal");
  const credentials = configured(c.env, p.orgId);
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const check = await checkout(db, z.uuid().parse(c.req.param("id")));
  return c.json(await openCheckout(db, check, credentials));
});

billingRouter.post("/checkouts/:id/verify", buyer, async (c) => {
  const p = c.get("principal");
  const credentials = configured(c.env, p.orgId);
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const check = await checkout(db, z.uuid().parse(c.req.param("id")));
  const data = await staffBody(c.req.raw, z.strictObject({ orderId, paymentId, signature }));
  if (!check.providerOrder || data.orderId !== check.providerOrder ||
      !await verifyCheckoutSignature(credentials.secret, check.providerOrder, data.paymentId, data.signature))
    throw new HTTPException(400, { message: "Checkout signature could not be verified" });
  const provider = razorpay(credentials);
  const [order, payment] = await Promise.all([provider.order(check.providerOrder), provider.payment(data.paymentId)]);
  if (payment.id !== data.paymentId) throw mismatch();
  return c.json(await applyPayment(db, check, order, payment));
});

billingRouter.post("/checkouts/:id/reconcile", buyer, async (c) => {
  const p = c.get("principal");
  const credentials = configured(c.env, p.orgId);
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const check = await checkout(db, z.uuid().parse(c.req.param("id")));
  if (!check.providerOrder) return c.json(visibleCheckout(check));
  const provider = razorpay(credentials);
  const [order, payments] = await Promise.all([provider.order(check.providerOrder), provider.payments(check.providerOrder)]);
  matchesOrder(check, order);
  const captured = payments.filter((payment) => payment.status === "captured");
  if (captured.length > 1) throw mismatch();
  const payment = captured[0] ?? payments.find((item) => item.status === "failed");
  return c.json(payment ? await applyPayment(db, check, order, payment) : visibleCheckout(check));
});

billingRouter.post("/checkouts/:id/dismiss", buyer, async (c) => {
  const p = c.get("principal");
  if (sandboxOrg(c.env) !== p.orgId) throw missing();
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const id = z.uuid().parse(c.req.param("id"));
  await db.statement(
    "UPDATE billing_checkouts SET state='cancelled' WHERE org_id=:org AND id=? AND state IN ('pending','failed')", id,
  ).run();
  return c.json(visibleCheckout(await checkout(db, id)));
});

billingRouter.post("/subscription/cancel", buyer, async (c) => {
  const p = c.get("principal");
  if (sandboxOrg(c.env) !== p.orgId) throw missing();
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const stamp = now();
  const result = await db.statement(
    `UPDATE billing_subscriptions SET cancel_requested_at=COALESCE(cancel_requested_at,?),
       cancel_requested_by=COALESCE(cancel_requested_by,?) WHERE org_id=:org AND ends_at>?
     RETURNING ends_at AS termEndsAt`, stamp, p.userId, stamp,
  ).first<{ termEndsAt: number }>();
  if (!result) throw new HTTPException(404, { message: "No active subscription to cancel" });
  return c.json(result);
});

billingRouter.get("/history/export", reader, async (c) => {
  const p = c.get("principal");
  const db = tenantDb({ db: c.env.DB, orgId: p.orgId });
  const { results } = await db.statement(
    `SELECT b.checkout_id AS checkoutId,b.amount_paise AS amountPaise,b.currency,b.verified_at AS verifiedAt
     FROM billing_subscriptions s LEFT JOIN billing_payments b ON b.org_id=s.org_id
     WHERE s.org_id=:org AND s.plan_version=? AND s.ends_at>? ORDER BY b.verified_at DESC,b.checkout_id`,
    plan.version, now(),
  ).all<{ checkoutId: string | null; amountPaise: number; currency: string; verifiedAt: number }>();
  if (sandboxOrg(c.env) !== p.orgId || !results.length)
    throw new HTTPException(403, { message: "An active billing history entitlement is required" });
  const rows = results.filter((item) => item.checkoutId);
  const csv = ["Checkout,Amount (paise),Currency,Verified at (UTC)",
    ...rows.map((item) => `${item.checkoutId},${item.amountPaise},${item.currency},${new Date(item.verifiedAt * 1000).toISOString()}`),
  ].join("\n");
  return c.text(csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="sandbox-billing-history.csv"' });
});

const paymentEvent = z.object({
  event: z.string(),
  payload: z.object({ payment: z.object({ entity: z.object({ id: paymentId, order_id: orderId.nullable() }) }).optional() }),
});
billingRouter.post("/webhook/razorpay", bodyLimit({ maxSize: 32000 }), async (c) => {
  const orgId = sandboxOrg(c.env);
  if (!orgId) throw missing();
  const credentials = configured(c.env, orgId);
  const bytes = await c.req.raw.arrayBuffer();
  if (!await verifySignature(credentials.webhookSecret, bytes, c.req.header("X-Razorpay-Signature") ?? ""))
    throw new HTTPException(400, { message: "Webhook signature could not be verified" });
  const id = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/).safeParse(c.req.header("x-razorpay-event-id"));
  if (!id.success) throw new HTTPException(400, { message: "Webhook event ID required" });
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new HTTPException(400, { message: "Invalid webhook JSON" }); }
  const event = paymentEvent.safeParse(raw);
  if (!event.success) throw new HTTPException(400, { message: "Invalid webhook envelope" });
  const entity = event.data.payload.payment?.entity;
  if (!["payment.captured", "payment.failed", "payment.authorized", "order.paid"].includes(event.data.event) || !entity?.order_id)
    return c.json({ received: true });
  const db = tenantDb({ db: c.env.DB, orgId });
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const previous = await db.statement(
    "SELECT payload_hash AS hash FROM billing_webhook_receipts WHERE org_id=:org AND event_id=?", id.data,
  ).first<{ hash: string }>();
  if (previous) {
    if (previous.hash !== hash) throw mismatch();
    return c.json({ received: true });
  }
  const check = await db.statement(
    `SELECT ${checkoutFields} FROM billing_checkouts WHERE org_id=:org AND provider_order=?`, entity.order_id,
  ).first<Checkout>();
  if (!check) return c.json({ received: true });
  const provider = razorpay(credentials);
  const [order, payment] = await Promise.all([provider.order(entity.order_id), provider.payment(entity.id)]);
  if (payment.id !== entity.id) throw mismatch();
  if ((event.data.event === "payment.captured" || event.data.event === "order.paid") &&
      (payment.status !== "captured" || !payment.captured))
    throw new HTTPException(503, { message: "Razorpay capture is awaiting reconciliation" });
  await applyPayment(db, check, order, payment, db.statement(
    `INSERT INTO billing_webhook_receipts(org_id,event_id,checkout_id,payload_hash,received_at)
     VALUES(:org,?,?,?,?) ON CONFLICT(org_id,event_id) DO UPDATE SET payload_hash=excluded.payload_hash,checkout_id=excluded.checkout_id`,
    id.data, check.id, hash, now(),
  ));
  return c.json({ received: true });
});
