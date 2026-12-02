import { expect, it } from "vitest";
import { phase4Fixture } from "./phase4-fixture";
import { r06Sku } from "./r06-fixture";

it("finds and receives a specific order beyond 200 open lines without losing the remaining balance", async () => {
  const fixture = await phase4Fixture();
  try {
    const [admin, cashier, east, foreign] = await Promise.all([
      fixture.login("admin"),
      fixture.login("cashier"),
      fixture.login("east-cashier"),
      fixture.login("cashier", "other-org"),
    ]);
    const path = "/clinical/procurement";
    const call = (
      route: string,
      token: string,
      body?: object,
      idempotencyKey?: string,
    ) =>
      fixture.request(route, {
        token,
        method: body ? "POST" : "GET",
        body,
        idempotencyKey,
        bindings: { PLATFORM_SUPER_ADMINS: "" },
      });
    expect(
      (await call("/clinical/pharmacy/catalog", admin.token, r06Sku)).status,
    ).toBe(201);
    const orderIds: string[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await call(`${path}/orders`, admin.token, {
        supplierReference: `Synthetic supplier ${i}`,
        lines: Array.from({ length: 20 }, () => ({
          skuId: r06Sku.id,
          units: 4,
          costPaise: 101,
          pricePaise: 245,
        })),
      });
      expect(response.status).toBe(201);
      const { id } = await response.json<{ id: string }>();
      orderIds.push(id);
      expect(
        (await call(`${path}/orders/${id}/issue`, admin.token, {})).status,
      ).toBe(200);
    }
    type Line = { orderId: string; lineId: string; outstanding: number };
    type Page = { lines: Line[]; nextCursor: string | null };
    const list = async (query = "", token = cashier.token) => {
      const response = await call(`${path}/grn${query}`, token);
      expect(response.status).toBe(200);
      return response.json<Page>();
    };
    const first = await list();
    expect(first.lines).toHaveLength(200);
    expect(first.nextCursor).toBeTypeOf("string");
    const last = await list(`?after=${first.nextCursor}`);
    expect(last.lines).toHaveLength(20);
    expect(last.nextCursor).toBeNull();
    const lineIds = [...first.lines, ...last.lines].map(({ lineId }) => lineId);
    expect(new Set(lineIds).size).toBe(220);
    const orderId = last.lines[0]?.orderId;
    expect(orderIds).toContain(orderId);
    const exact = `?orderId=${orderId}`;
    const { lines } = await list(exact);
    expect(lines).toHaveLength(20);
    expect((await list(exact, east.token)).lines).toEqual([]);
    expect((await list(exact, foreign.token)).lines).toEqual([]);
    expect(
      (await call(`${path}/grn?after=invalid`, cashier.token)).status,
    ).toBe(400);
    const lineId = last.lines[0]?.lineId;
    const receipt = {
      orderId,
      lineId,
      batchNo: "SC-GRN-BACKLOG",
      expiry: "2099-12-31",
      received: 2,
      damaged: 1,
      invoice: "Synthetic partial receipt",
    };
    const key = crypto.randomUUID();
    const posted = await call(`${path}/grn`, cashier.token, receipt, key);
    expect(posted.status).toBe(201);
    expect(await posted.json()).toMatchObject({ accepted: 1 });
    expect(
      (await call(`${path}/grn`, cashier.token, receipt, key)).status,
    ).toBe(200);
    expect(
      (await list(exact)).lines.find((line) => line.lineId === lineId)
        ?.outstanding,
    ).toBe(3);
  } finally {
    fixture.db.close();
  }
});
