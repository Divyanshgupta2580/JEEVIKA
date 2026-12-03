import { Hono } from "hono";
import type { IntegrationContext } from "../../context";
import { staffAccess } from "../../staff-access";

export const platformRouter = new Hono<IntegrationContext>();

platformRouter.post("/auth/login", (c) =>
  c.json({ error: "Use the verified staff sign-in" }, 410),
);

platformRouter.get("/audit/verify", staffAccess("SUPER_ADMIN"), (c) =>
  c.json({ error: "Cryptographic audit verification is unavailable" }, 501),
);
