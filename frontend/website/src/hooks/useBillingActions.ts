import { useRef, useState } from "react";
import { z } from "zod";
import { billingCheckoutSchema, checkoutSessionSchema } from "../../../../packages/shared/billing";
import { staffApi } from "@/lib/staffApi";
import { authService } from "@/lib/authService";
import { CLOUDFLARE_API_BASE, staffAuthorization } from "@/lib/api";

const callback = z.object({
  razorpay_order_id: z.string(), razorpay_payment_id: z.string(), razorpay_signature: z.string(),
});
type CheckoutOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  handler: (value: unknown) => void;
  modal: { ondismiss: () => void };
  theme: { color: string };
};
type RazorpayInstance = { open(): void; on(event: "payment.failed", listener: () => void): void };
const razorpayWindow = window as Window & { Razorpay?: new (options: CheckoutOptions) => RazorpayInstance };
let scriptRequest: Promise<void> | undefined;
function loadRazorpay() {
  if (razorpayWindow.Razorpay) return Promise.resolve();
  scriptRequest ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve();
    script.onerror = () => {
      scriptRequest = undefined;
      script.remove();
      reject(new Error("Razorpay sandbox checkout could not load."));
    };
    document.head.append(script);
  });
  return scriptRequest;
}

const post = (path: string, body?: unknown, headers?: HeadersInit) =>
  staffApi<unknown>(`/billing${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers });

export function useBillingActions(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const newCheckout = useRef<{ planVersion: string; key: string }>();
  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Billing status could not be confirmed."); }
    finally { pending.current = false; setBusy(false); }
  }

  async function reconcile(path: string, result?: unknown) {
    const verified = billingCheckoutSchema.parse(result === undefined ? await post(path) : result);
    await refresh();
    setNotice(verified.state === "paid"
      ? "Sandbox payment verified. Billing access is active."
      : verified.state === "failed"
        ? "Razorpay reported a failed payment. Access has not changed."
        : "Payment is not confirmed. Check payment status again before retrying.");
  }

  const open = (planVersion: string, checkoutId?: string) => run(async () => {
    if (!checkoutId && newCheckout.current?.planVersion !== planVersion)
      newCheckout.current = { planVersion, key: crypto.randomUUID() };
    const path = checkoutId ? `/checkouts/${checkoutId}/resume` : "/checkouts";
    const { checkout, provider } = checkoutSessionSchema.parse(await post(
      path, checkoutId ? undefined : { planVersion },
      checkoutId ? undefined : { "Idempotency-Key": newCheckout.current!.key },
    ));
    await refresh();
    if (!provider) {
      newCheckout.current = undefined;
      setNotice("This checkout cannot be reopened. Review its payment status.");
      return;
    }
    const base = `/checkouts/${checkout.id}`;
    await loadRazorpay();
    const Checkout = razorpayWindow.Razorpay;
    if (!Checkout) throw new Error("Razorpay sandbox checkout could not load.");
    const result = await new Promise<{ outcome: "returned" | "dismissed"; value?: unknown }>((resolve) => {
      const hosted = new Checkout({
        key: provider.keyId, order_id: provider.orderId, amount: checkout.amountPaise,
        currency: checkout.currency, name: "Jeevika Sandbox", description: "Synthetic prepaid billing term",
        handler: (value) => resolve({ outcome: "returned", value }),
        modal: { ondismiss: () => resolve({ outcome: "dismissed" }) },
        theme: { color: "#087466" },
      });
      hosted.on("payment.failed", () => { setNotice("Razorpay reported a failed attempt. You can retry or close checkout."); });
      hosted.open();
    });
    newCheckout.current = undefined;
    if (result.outcome === "dismissed") {
      await post(`${base}/dismiss`);
      await refresh();
      setNotice("Checkout closed. Check payment status if a payment may have completed.");
      return;
    }
    const signed = callback.parse(result.value);
    await reconcile(`${base}/reconcile`, await post(`${base}/verify`, {
      orderId: signed.razorpay_order_id, paymentId: signed.razorpay_payment_id, signature: signed.razorpay_signature,
    }));
  });

  return {
    busy, notice, error, open,
    checkStatus: (id: string) => run(() => reconcile(`/checkouts/${id}/reconcile`)),
    cancel: () => run(async () => {
      await post("/subscription/cancel");
      await refresh();
      setNotice("Cancellation recorded. Access continues through the paid term.");
    }),
    exportHistory: () => run(async () => {
      const session = await authService.getSession();
      if (!session) throw new Error("Sign in again to continue.");
      const response = await fetch(`${CLOUDFLARE_API_BASE}/billing/history/export`, {
        headers: staffAuthorization(session.access_token), cache: "no-store",
      });
      if (!response.ok) throw new Error("Billing history export is unavailable for this session.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "sandbox-billing-history.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }),
  };
}
