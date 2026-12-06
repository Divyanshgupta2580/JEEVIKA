import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { authService } from "../frontend/website/src/lib/authService";
import {
  loginResponseSchema,
  mfaChallengeResponseSchema,
  staffCookieResponseSchema,
} from "../packages/shared/integration";
import { integrationOpenapi } from "../packages/shared/integration-openapi";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("staff authentication tenant context", () => {
  const challenge = {
    mfaRequired: true as const,
    challengeId: "cc3d9418-2571-4c71-8db0-2d6d4a9de4f9",
    methods: ["totp"],
    expiresAt: "2027-01-01T00:00:00.000Z",
  };
  const email = "owner@demo.test";
  const password = "fixture-password";

  it("carries the sign-in route's organization into the MFA challenge and verification", async () => {
    vi.stubEnv("VITE_STAFF_ORG_ID", "");
    const fetchLogin = vi
      .fn()
      .mockResolvedValueOnce(Response.json(challenge))
      .mockResolvedValueOnce(Response.json(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchLogin);
    const pending = await authService.signIn(
      email,
      password,
      "?org=audit-tenant-a",
    );
    expect(pending).toEqual({ ...challenge, orgId: "audit-tenant-a", email });
    if (!("mfaRequired" in pending)) throw new Error("Expected MFA challenge");
    await expect(
      authService.verifyMfaSignIn(
        pending.orgId,
        pending.challengeId,
        "000000",
        pending.email,
      ),
    ).rejects.toThrow("Invalid or expired MFA code.");
    expect(
      fetchLogin.mock.calls.map(
        ([, request]) => JSON.parse(String(request.body)).orgId,
      ),
    ).toEqual(["audit-tenant-a", "audit-tenant-a"]);
  });

  it("uses the deployment organization for plain sign-in and rejects a conflicting or malformed link", async () => {
    vi.stubEnv("VITE_STAFF_ORG_ID", "deployment-org");
    const fetchLogin = vi
      .fn()
      .mockImplementation(async () => Response.json(challenge));
    vi.stubGlobal("fetch", fetchLogin);
    expect(await authService.signIn(email, password)).toMatchObject({
      orgId: "deployment-org",
    });
    expect(
      await authService.signIn(email, password, "?org=deployment-org"),
    ).toMatchObject({ orgId: "deployment-org" });
    for (const search of [
      "?org=other-org",
      "?org=",
      "?org=A/b",
      "?org=deployment-org&org=other",
    ]) {
      await expect(
        authService.signIn(email, password, search),
      ).rejects.toThrow();
    }
    expect(fetchLogin).toHaveBeenCalledTimes(2);
  });

  it("does not retry failed credentials against the default organization", async () => {
    vi.stubEnv("VITE_STAFF_ORG_ID", "");
    const fetchLogin = vi
      .fn()
      .mockResolvedValue(Response.json(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchLogin);
    await expect(
      authService.signIn(email, password, "?org=audit-tenant-a"),
    ).rejects.toThrow("Invalid email or password.");
    expect(fetchLogin).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(fetchLogin.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      orgId: "audit-tenant-a",
    });
  });

  it("uses the same explicit organization for passkey options and verification", async () => {
    vi.stubEnv("VITE_STAFF_ORG_ID", "");
    vi.stubGlobal("PublicKeyCredential", class {});
    const bytes = new Uint8Array([1]).buffer;
    vi.stubGlobal("navigator", {
      credentials: {
        get: async () => ({
          rawId: bytes,
          response: {
            clientDataJSON: bytes,
            authenticatorData: bytes,
            signature: bytes,
          },
        }),
      },
    });
    const fetchPasskey = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          challengeId: challenge.challengeId,
          options: {
            challenge: "AQ",
            rpId: "localhost",
            timeout: 60000,
            userVerification: "required",
            allowCredentials: [],
          },
        }),
      )
      .mockResolvedValueOnce(Response.json(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchPasskey);
    await expect(
      authService.signInWithPasskey(email, "?org=audit-tenant-a"),
    ).rejects.toThrow("Passkey verification failed.");
    expect(
      fetchPasskey.mock.calls.map(
        ([, request]) => JSON.parse(String(request.body)).orgId,
      ),
    ).toEqual(["audit-tenant-a", "audit-tenant-a"]);
  });
});

describe("staff login OpenAPI contract", () => {
  it("documents bearer, same-origin cookie, and incomplete MFA login as distinct outcomes", () => {
    const post = integrationOpenapi.paths["/api/v1/auth/login"].post;
    expect(post).toMatchObject({
      parameters: [
        {
          name: "X-Jeevika-Session",
          in: "header",
          schema: { const: "cookie" },
        },
      ],
      responses: {
        "200": {
          headers: { "Set-Cookie": { schema: { type: "string" } } },
          content: {
            "application/json": {
              schema: {
                oneOf: [
                  z.toJSONSchema(loginResponseSchema),
                  z.toJSONSchema(staffCookieResponseSchema),
                  z.toJSONSchema(mfaChallengeResponseSchema),
                ],
              },
            },
          },
        },
      },
    });
    expect(integrationOpenapi.components.securitySchemes).toMatchObject({
      staffCookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-jeevika-staff",
      },
    });
    expect(integrationOpenapi.paths["/api/v1/auth/me"].get.security).toEqual([
      { bearerAuth: [] },
      { staffCookieAuth: [] },
    ]);
    expect(integrationOpenapi.info.description).toContain(
      "Scoped prescription signing and dispensing are available when enabled.",
    );
  });
});
