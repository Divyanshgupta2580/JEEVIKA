import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Env } from "../../context";
import { readProviderJson } from "../../http";

export const orderId = z.string().regex(/^order_[a-zA-Z0-9]{1,40}$/);
export const paymentId = z.string().regex(/^pay_[a-zA-Z0-9]{1,40}$/);
export const signature = z.string().regex(/^[a-f0-9]{64}$/i);
const orderSchema = z.object({
  id: orderId, receipt: z.string(), amount: z.number().int(), currency: z.string(),
  amount_paid: z.number().int(), amount_due: z.number().int(),
  status: z.enum(["created", "attempted", "paid"]),
});
const paymentSchema = z.object({
  id: paymentId, order_id: orderId.nullable(), amount: z.number().int(), currency: z.string(),
  status: z.enum(["created", "authorized", "captured", "refunded", "failed"]),
  captured: z.boolean(), amount_refunded: z.number().int().nonnegative(),
});
export type ProviderOrder = z.infer<typeof orderSchema>;
export type ProviderPayment = z.infer<typeof paymentSchema>;

export function sandboxOrg(env: Env) {
  return ["test", "development"].includes(env.ENVIRONMENT)
    ? env.BILLING_TEST_ORG
    : undefined;
}
export function sandboxCredentials(env: Env, orgId: string) {
  const keyId = env.RAZORPAY_TEST_KEY_ID;
  const secret = env.RAZORPAY_TEST_KEY_SECRET;
  const webhookSecret = env.RAZORPAY_TEST_WEBHOOK_SECRET;
  if (sandboxOrg(env) !== orgId || !/^rzp_test_[a-zA-Z0-9]+$/.test(keyId ?? "") || !secret || !webhookSecret) return null;
  return { keyId: keyId!, secret, webhookSecret };
}
const encoder = new TextEncoder();
export async function verifySignature(secret: string, bytes: ArrayBuffer, hex: string) {
  if (!signature.safeParse(hex).success) return false;
  const digest = Uint8Array.from(hex.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, digest, bytes);
}
export function verifyCheckoutSignature(secret: string, storedOrder: string, payment: string, hex: string) {
  return verifySignature(secret, Uint8Array.from(encoder.encode(`${storedOrder}|${payment}`)).buffer, hex);
}

export function razorpay(credentials: NonNullable<ReturnType<typeof sandboxCredentials>>) {
  async function request<T>(path: string, schema: z.ZodType<T>, data?: object): Promise<T> {
    try {
      const response = await fetch(`https://api.razorpay.com/v1${path}`, {
        method: data ? "POST" : "GET",
        headers: {
          "Cache-Control": "no-store",
          Authorization: `Basic ${btoa(`${credentials.keyId}:${credentials.secret}`)}`,
          ...(data ? { "Content-Type": "application/json" } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(4500),
      });
      if (response.ok) return schema.parse(await readProviderJson(response, 32_768));
      void response.body?.cancel().catch(() => {});
    } catch {
      // Do not echo potentially identifying provider responses or credentials.
    }
    throw new HTTPException(503, { message: "Razorpay test gateway unavailable. Recheck the same checkout." });
  }

  async function ensureOrder(receipt: string, amount: number, currency: "INR") {
    const collection = z.object({ items: z.array(orderSchema).max(2) });
    const find = async () => {
      const { items } = await request(`/orders?receipt=${encodeURIComponent(receipt)}&count=2`, collection);
      if (items.length > 1 || items.some((order) => order.receipt !== receipt))
        throw new HTTPException(409, { message: "Provider receipt did not uniquely match the checkout" });
      return items[0];
    };
    const existing = await find();
    if (existing) return existing;
    try {
      return await request("/orders", orderSchema, { receipt, amount, currency, partial_payment: false });
    } catch (error) {
      const recovered = await find();
      if (recovered) return recovered;
      throw error;
    }
  }
  return {
    ensureOrder,
    order: (id: string) => request(`/orders/${orderId.parse(id)}`, orderSchema),
    payment: (id: string) => request(`/payments/${paymentId.parse(id)}`, paymentSchema),
    payments: async (id: string) => (await request(
      `/orders/${orderId.parse(id)}/payments`, z.object({ items: z.array(paymentSchema) }),
    )).items,
  };
}
