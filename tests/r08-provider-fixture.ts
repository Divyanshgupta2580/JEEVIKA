import { createHmac, randomUUID } from "node:crypto";

export function syntheticRazorpay(
  secrets = {
    keyId: "rzp_test_" + randomUUID().replaceAll("-", ""),
    secret: randomUUID(),
    webhookSecret: randomUUID(),
  },
) {
  type Order = {
    id: string;
    receipt: string;
    amount: number;
    currency: string;
    amount_paid: number;
    amount_due: number;
    status: string;
  };
  type Payment = {
    id: string;
    order_id: string;
    amount: number;
    currency: string;
    status: string;
    captured: boolean;
    amount_refunded: number;
  };
  const orders = new Map<string, Order>();
  const payments = new Map<string, Payment>();
  let offline = false;
  let lostResponse = false;
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (init?.redirect !== undefined && init.redirect !== "manual")
      throw new Error("Synthetic provider must not follow redirects");
    if (url.origin !== "https://api.razorpay.com")
      throw new Error("Unexpected synthetic provider origin");
    if (offline) return new Response(null, { status: 503 });
    if (
      request.headers.get("Authorization") !==
      `Basic ${btoa(`${secrets.keyId}:${secrets.secret}`)}`
    )
      return new Response(null, { status: 401 });
    const json = (value: unknown) => Response.json(value);
    if (url.pathname === "/v1/orders" && request.method === "POST") {
      const { receipt, amount, currency } = (await request.json()) as Pick<
        Order,
        "receipt" | "amount" | "currency"
      >;
      if ([...orders.values()].some((item) => item.receipt === receipt))
        return new Response(null, { status: 400 });
      const order = {
        id: "order_" + receipt.replaceAll("-", ""),
        receipt,
        amount,
        currency,
        amount_paid: 0,
        amount_due: amount,
        status: "created",
      };
      orders.set(order.id, order);
      if (lostResponse) {
        lostResponse = false;
        throw new Error(
          "Synthetic provider response lost after accepting order",
        );
      }
      return json(order);
    }
    if (url.pathname === "/v1/orders") {
      const items = [...orders.values()].filter(
        ({ receipt }) => receipt === url.searchParams.get("receipt"),
      );
      return json({ items });
    }
    const [, , kind, id, listing] = url.pathname.split("/");
    if (kind === "orders" && id && listing === "payments")
      return json({
        items: [...payments.values()].filter(
          (payment) => payment.order_id === id,
        ),
      });
    const entity = id
      ? (kind === "orders" ? orders : payments).get(id)
      : undefined;
    return entity ? json(entity) : new Response(null, { status: 404 });
  };
  const hmac = (key: string, message: string) =>
    createHmac("sha256", key).update(message).digest("hex");

  return {
    secrets,
    fetcher,
    orders,
    payments,
    unavailable: (disabled = true) => {
      offline = disabled;
    },
    loseCreateResponse: () => {
      lostResponse = true;
    },
    setPayment(
      orderId: string,
      status: "captured" | "authorized" | "failed",
      overrides: Partial<Payment> = {},
    ) {
      const order = orders.get(orderId)!;
      const payment = {
        id: "pay_" + randomUUID().replaceAll("-", ""),
        order_id: orderId,
        amount: order.amount,
        currency: order.currency,
        status,
        captured: status === "captured",
        amount_refunded: 0,
        ...overrides,
      };
      payments.set(payment.id, payment);
      if (status === "captured") {
        order.amount_paid = order.amount;
        order.amount_due = 0;
        order.status = "paid";
      }
      return payment;
    },
    signature: (orderId: string, paymentId: string) =>
      hmac(secrets.secret, `${orderId}|${paymentId}`),
    webhook: (body: string) => hmac(secrets.webhookSecret, body),
  };
}
