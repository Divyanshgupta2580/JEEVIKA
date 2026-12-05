import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalDatabase } from "../backend/local/database";
import { migrateLocal } from "../backend/local/migrate";
import { demoPassword, seedDemo } from "../backend/local/seed";
import { generateTotpForStep, toBase64Url } from "../backend/src/auth-crypto";
import type { Env } from "../backend/src/context";
import { dataProtocol, dataSocketPath } from "../backend/src/data-socket";
import { app } from "../backend/src/index";
import {
  loginResponseSchema,
  mfaChallengeResponseSchema,
} from "../packages/shared/integration";

const encoder = new TextEncoder();

function encodeCborBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 24)
    return Uint8Array.from([0x40 | bytes.length, ...bytes]);
  return Uint8Array.from([0x58, bytes.length, ...bytes]);
}

function encodeCborInt(n: number): Uint8Array {
  if (n >= 0 && n < 24) return Uint8Array.from([n]);
  if (n < 0 && -1 - n < 24) return Uint8Array.from([0x20 | (-1 - n)]);
  throw new Error("Unsupported test CBOR int");
}

function encodeCborText(text: string): Uint8Array {
  const bytes = encoder.encode(text);
  return Uint8Array.from([0x60 | bytes.length, ...bytes]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const bin = atob(base64);
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

async function createSyntheticPasskey(
  rpId: string,
  options: { flags?: number; signCount?: number } = {},
) {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const x = base64UrlToBytes(jwk.x ?? "");
  const y = base64UrlToBytes(jwk.y ?? "");
  const credentialBytes = crypto.getRandomValues(new Uint8Array(16));
  const credentialId = toBase64Url(credentialBytes);
  const coseKey = concatBytes(
    Uint8Array.from([0xa5]), // map(5)
    encodeCborInt(1),
    encodeCborInt(2), // kty: EC2
    encodeCborInt(3),
    encodeCborInt(-7), // alg: -7 (ES256)
    encodeCborInt(-1),
    encodeCborInt(1), // crv: P-256
    encodeCborInt(-2),
    encodeCborBytes(x),
    encodeCborInt(-3),
    encodeCborBytes(y),
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(rpId)),
  );
  const initialFlags = options.flags ?? 0x45; // UP | UV | AT by default
  const initialCount = options.signCount ?? 1;
  const flagsAndCount = Uint8Array.from([
    initialFlags,
    (initialCount >>> 24) & 0xff,
    (initialCount >>> 16) & 0xff,
    (initialCount >>> 8) & 0xff,
    initialCount & 0xff,
  ]);
  const aaguid = new Uint8Array(16);
  const lenBytes = Uint8Array.from([
    (credentialBytes.length >> 8) & 0xff,
    credentialBytes.length & 0xff,
  ]);
  const authData = concatBytes(
    rpHash,
    flagsAndCount,
    aaguid,
    lenBytes,
    credentialBytes,
    coseKey,
  );
  const attestationObject = concatBytes(
    Uint8Array.from([0xa3]), // map(3)
    encodeCborText("fmt"),
    encodeCborText("none"),
    encodeCborText("authData"),
    encodeCborBytes(authData),
    encodeCborText("attStmt"),
    Uint8Array.from([0xa0]),
  );
  return {
    credentialId,
    attestationObject: toBase64Url(attestationObject),
    async signAssertion(
      challenge: string,
      origin: string,
      signCount: number,
      uv = true,
      flagsOverride?: number,
    ) {
      const clientDataJSON = toBase64Url(
        encoder.encode(
          JSON.stringify({
            type: "webauthn.get",
            challenge,
            origin,
            crossOrigin: false,
          }),
        ),
      );
      const flag = flagsOverride ?? (uv ? 0x05 : 0x01);
      const counter = new Uint8Array(4);
      new DataView(counter.buffer).setUint32(0, signCount, false);
      const authenticatorData = concatBytes(
        rpHash,
        Uint8Array.from([flag]),
        counter,
      );
      const clientHash = new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          Uint8Array.from(base64UrlToBytes(clientDataJSON)),
        ),
      );
      const sig = new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          pair.privateKey,
          Uint8Array.from(concatBytes(authenticatorData, clientHash)),
        ),
      );
      return {
        credentialId,
        clientDataJSON,
        authenticatorData: toBase64Url(authenticatorData),
        signature: toBase64Url(sig),
      };
    },
  };
}

let db: LocalDatabase;
let env: Env;
const origin = "https://clinical.jeevika.test";

beforeEach(async () => {
  db = new LocalDatabase();
  migrateLocal(db);
  await seedDemo(db);
  env = {
    DB: db,
    ENVIRONMENT: "staging",
    AUTH_TOTP_ENCRYPTION_KEY: toBase64Url(
      crypto.getRandomValues(new Uint8Array(32)),
    ),
    DEMO_MODE: "true",
    PUBLIC_ORIGIN: origin,
    WEBAUTHN_RP_ID: "clinical.jeevika.test",
    STAFF_COOKIE_AUTH: "true",
    PATIENT_COOKIE_AUTH: "true",
    PLATFORM_SUPER_ADMINS: "demo/admin",
    PATIENT_SIGNUP_ORG: "org_default",
    CBC_ENABLED: "true",
  };
});

afterEach(() => db.close());

async function req(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    cookie?: string;
    origin?: string | null;
    headers?: Record<string, string>;
    envOverrides?: Partial<Env>;
  } = {},
) {
  const headers = new Headers(options.headers);
  if (options.body !== undefined)
    headers.set("Content-Type", "application/json");
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  if (options.cookie) headers.set("Cookie", options.cookie);
  if (options.origin !== null) {
    headers.set("Origin", options.origin ?? origin);
  }
  return app.request(
    `${options.origin ?? origin}/api/v1${path}`,
    {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    { ...env, ...options.envOverrides },
  );
}

describe("AG-05 authentication & credential security controls", () => {
  it("enforces privileged TOTP MFA, blocks MFA bypass via password/recovery, prevents TOTP/challenge replay, and expires step-up", async () => {
    const loginRes = await req("/auth/login", {
      body: { orgId: "demo", email: "admin@demo.test", password: demoPassword },
      headers: {
        "X-Jeevika-Device": "Admin Laptop",
        "X-Jeevika-Device-Id": "device-admin-1",
      },
    });
    expect(loginRes.status).toBe(200);
    const first = loginResponseSchema.parse(await loginRes.json());
    const siblingRes = await req("/auth/login", {
      body: { orgId: "demo", email: "admin@demo.test", password: demoPassword },
    });
    const sibling = loginResponseSchema.parse(await siblingRes.json());

    // Cannot enroll TOTP with wrong password.
    expect(
      (
        await req("/auth/mfa/totp/enroll", {
          token: first.token,
          body: { password: "wrong-password" },
        })
      ).status,
    ).toBe(403);

    // Enroll and confirm TOTP; older sibling session is revoked immediately.
    const enrolledRes = await req("/auth/mfa/totp/enroll", {
      token: first.token,
      body: { password: demoPassword },
    });
    expect(enrolledRes.status).toBe(200);
    const enrolled = (await enrolledRes.json()) as {
      secret: string;
      otpauthUri: string;
      recoveryCodes: string[];
    };
    expect(enrolled.recoveryCodes).toHaveLength(8);
    expect(enrolled.otpauthUri).toContain("otpauth://totp/");
    const storedFactor = db.raw
      .prepare(
        "SELECT secret_b32 FROM staff_mfa_factors WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .get();
    expect(storedFactor?.secret_b32).toMatch(/^v1\./);
    expect(storedFactor?.secret_b32).not.toContain(enrolled.secret);

    const step0 = Math.floor(Date.now() / 30_000);
    const code0 = await generateTotpForStep(enrolled.secret, step0);
    const confirmed = await req("/auth/mfa/totp/confirm", {
      token: first.token,
      body: { code: code0 },
    });
    expect(confirmed.status).toBe(200);
    expect((await req("/auth/me", { token: sibling.token })).status).toBe(401);

    // Password-only login now issues MFA challenge without minting a session.
    const challengedRes = await req("/auth/login", {
      body: { orgId: "demo", email: "admin@demo.test", password: demoPassword },
    });
    expect(challengedRes.status).toBe(200);
    const challenged = mfaChallengeResponseSchema.parse(
      await challengedRes.json(),
    );
    expect(challenged.methods).toContain("totp");

    // Same TOTP step cannot be replayed on /mfa/verify.
    expect(
      (
        await req("/auth/mfa/verify", {
          body: {
            orgId: "demo",
            challengeId: challenged.challengeId,
            code: code0,
          },
        })
      ).status,
    ).toBe(401);

    // Advance step and authenticate via MFA verify; second use of same challengeId fails.
    const nextCode = await generateTotpForStep(enrolled.secret, step0 + 1);
    db.raw
      .prepare(
        "UPDATE staff_mfa_factors SET last_step = ? WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .run(step0 - 1);
    const mfaLoginRes = await req("/auth/mfa/verify", {
      body: {
        orgId: "demo",
        challengeId: challenged.challengeId,
        code: await generateTotpForStep(enrolled.secret, step0),
      },
      headers: { "X-Jeevika-Device": "Verified YubiKey Desk" },
    });
    expect(mfaLoginRes.status).toBe(200);
    const mfaSession = loginResponseSchema.parse(await mfaLoginRes.json());
    expect(
      (
        await req("/auth/mfa/verify", {
          body: {
            orgId: "demo",
            challengeId: challenged.challengeId,
            code: nextCode,
          },
        })
      ).status,
    ).toBe(401);

    // Device inventory lists AMR and device label.
    const sessionsRes = await req("/auth/sessions", {
      token: mfaSession.token,
    });
    expect(sessionsRes.status).toBe(200);
    const { sessions } = (await sessionsRes.json()) as {
      sessions: {
        id: string;
        current: boolean;
        deviceLabel: string;
        amr: string[];
        stepUpActive: boolean;
      }[];
    };
    expect(sessions[0]?.deviceLabel).toContain("Verified YubiKey Desk");
    expect(sessions[0]?.amr).toEqual(["pwd", "totp"]);
    expect(sessions[0]?.stepUpActive).toBe(true);

    // Step-up cannot be spoofed with password alone when MFA is enrolled.
    expect(
      (
        await req("/auth/step-up", {
          token: mfaSession.token,
          body: { method: "password", password: demoPassword },
        })
      ).status,
    ).toBe(403);

    // Simulate step-up expiry; privileged ledger lock fails with 403 until step-up refreshed.
    db.raw
      .prepare(
        "UPDATE sessions SET step_up_until = ? WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .run(new Date(Date.now() - 10_000).toISOString());
    expect(
      (
        await req("/clinical/ledger/lock", {
          token: mfaSession.token,
          body: { lockDate: "2026-12-01" },
        })
      ).status,
    ).toBe(403);

    const otherSession = sessions.find(({ current }) => !current);
    expect(otherSession).toBeDefined();
    const currentTotpStep = Math.floor(Date.now() / 30_000);
    db.raw
      .prepare(
        "UPDATE staff_mfa_factors SET last_step = ? WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .run(currentTotpStep - 1);
    expect(
      (
        await req(`/auth/sessions/${otherSession?.id}/revoke`, {
          token: mfaSession.token,
          body: {
            totpCode: await generateTotpForStep(
              enrolled.secret,
              currentTotpStep,
            ),
          },
        })
      ).status,
    ).toBe(200);
    expect((await req("/auth/me", { token: first.token })).status).toBe(401);

    // Single-use recovery code works for step-up, cannot be reused, and unblocks ledger lock.
    const recCode = enrolled.recoveryCodes[0] ?? "";
    expect(
      (
        await req("/auth/step-up", {
          token: mfaSession.token,
          body: { method: "recovery", code: recCode },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req("/auth/step-up", {
          token: mfaSession.token,
          body: { method: "recovery", code: recCode },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req("/clinical/ledger/lock", {
          token: mfaSession.token,
          body: { lockDate: "2026-12-01" },
        })
      ).status,
    ).toBe(200);

    // Password recovery must preserve MFA enforcement (no bypass).
    db.raw
      .prepare(
        `INSERT INTO account_recovery_channels (org_id, account_kind, account_id, email, verified_at)
         VALUES ('demo', 'staff', 'admin', 'admin@demo.test', '2026-01-01T00:00:00Z')`,
      )
      .run();
    let deliveredReset = "";
    const recoveryEnv: Partial<Env> = {
      PASSWORD_RECOVERY: {
        async fetch(outbound) {
          const payload = (await outbound.json()) as { token: string };
          deliveredReset = payload.token;
          return new Response("ok", { status: 202 });
        },
      },
    };
    expect(
      (
        await req("/auth/password-reset/request", {
          body: { account: "staff", orgId: "demo", email: "admin@demo.test" },
          envOverrides: recoveryEnv,
        })
      ).status,
    ).toBe(202);
    const resetConfirm = await req("/auth/password-reset/confirm", {
      body: {
        account: "staff",
        orgId: "demo",
        token: deliveredReset,
        password: "NewStrongAdminPassword123!",
      },
      envOverrides: recoveryEnv,
    });
    expect(resetConfirm.status).toBe(200);
    expect(
      ((await resetConfirm.json()) as { mfaStillRequired?: boolean })
        .mfaStillRequired,
    ).toBe(true);
    expect((await req("/auth/me", { token: mfaSession.token })).status).toBe(
      401,
    );

    // Logging in with new password STILL enforces MFA challenge.
    const postResetLogin = await req("/auth/login", {
      body: {
        orgId: "demo",
        email: "admin@demo.test",
        password: "NewStrongAdminPassword123!",
      },
    });
    expect(
      mfaChallengeResponseSchema.safeParse(await postResetLogin.json()).success,
    ).toBe(true);

    const older = await req("/auth/login", {
      body: {
        orgId: "demo",
        email: "clinic-admin@demo.test",
        password: demoPassword,
      },
    });
    const olderToken = loginResponseSchema.parse(await older.json()).token;
    expect(
      (
        await req("/auth/me", {
          token: olderToken,
          envOverrides: { ENFORCE_PRIVILEGED_MFA: "true" },
        })
      ).status,
    ).toBe(401);

    // ENFORCE_PRIVILEGED_MFA blocks non-MFA privileged roles when enabled.
    const blockedPriv = await req("/auth/login", {
      body: {
        orgId: "demo",
        email: "clinic-admin@demo.test",
        password: demoPassword,
      },
      envOverrides: { ENFORCE_PRIVILEGED_MFA: "true" },
    });
    expect(blockedPriv.status).toBe(403);
  });

  it("enforces WebAuthn origin/RP policies, ECDSA P-256 registration & auth, counter replay protection, and passkey revocation", async () => {
    const loginRes = await req("/auth/login", {
      body: {
        orgId: "demo",
        email: "doctor@demo.test",
        password: demoPassword,
      },
    });
    const doc = loginResponseSchema.parse(await loginRes.json());

    // Unverified origin in production cannot enroll real passkeys.
    const unverifiedCaps = await req("/auth/webauthn/capabilities", {
      origin: "https://unconfigured.invalid",
      envOverrides: { ENVIRONMENT: "production" },
    });
    expect(unverifiedCaps.status).toBe(200);
    expect(
      ((await unverifiedCaps.json()) as { registrationAllowed: boolean })
        .registrationAllowed,
    ).toBe(false);
    expect(
      (
        await req("/auth/webauthn/register/options", {
          token: doc.token,
          origin: null,
          body: { password: demoPassword },
        })
      ).status,
    ).toBe(403);

    // Verified origin enrollment succeeds cleanly.
    const regOptsRes = await req("/auth/webauthn/register/options", {
      token: doc.token,
      body: { deviceLabel: "Doctor TouchID", password: demoPassword },
    });
    expect(regOptsRes.status).toBe(200);
    const regOpts = (await regOptsRes.json()) as {
      challengeId: string;
      options: { challenge: string; rp: { id: string } };
    };
    const key = await createSyntheticPasskey(regOpts.options.rp.id);
    const clientDataJSON = toBase64Url(
      encoder.encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge: regOpts.options.challenge,
          origin,
          crossOrigin: false,
        }),
      ),
    );
    const regVerify = await req("/auth/webauthn/register/verify", {
      token: doc.token,
      body: {
        challengeId: regOpts.challengeId,
        credentialId: key.credentialId,
        clientDataJSON,
        attestationObject: key.attestationObject,
        deviceLabel: "Doctor TouchID",
      },
    });
    expect(regVerify.status).toBe(201);

    // Passkey sign-in produces cookie/session with passkey + uv AMR.
    const authOptsRes = await req("/auth/webauthn/authenticate/options", {
      body: { orgId: "demo", email: "doctor@demo.test" },
    });
    expect(authOptsRes.status).toBe(200);
    const authOpts = (await authOptsRes.json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    const goodAssertion = await key.signAssertion(
      authOpts.options.challenge,
      origin,
      2,
      true,
    );
    const authVerify = await req("/auth/webauthn/authenticate/verify", {
      body: {
        orgId: "demo",
        challengeId: authOpts.challengeId,
        ...goodAssertion,
      },
      headers: { "X-Jeevika-Session": "cookie" },
    });
    expect(authVerify.status).toBe(200);
    const setCookie = authVerify.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-jeevika-staff=/);
    const cookie = setCookie.split(";")[0];

    // Replay of consumed challenge fails cleanly.
    expect(
      (
        await req("/auth/webauthn/authenticate/verify", {
          body: {
            orgId: "demo",
            challengeId: authOpts.challengeId,
            ...goodAssertion,
          },
        })
      ).status,
    ).toBe(401);

    // Stale signCount (<= stored 2) fails replay defense.
    const authOpts2 = (await (
      await req("/auth/webauthn/authenticate/options", {
        body: { orgId: "demo", email: "doctor@demo.test" },
      })
    ).json()) as { challengeId: string; options: { challenge: string } };
    const staleCounter = await key.signAssertion(
      authOpts2.options.challenge,
      origin,
      2,
      true,
    );
    expect(
      (
        await req("/auth/webauthn/authenticate/verify", {
          body: {
            orgId: "demo",
            challengeId: authOpts2.challengeId,
            ...staleCounter,
          },
        })
      ).status,
    ).toBe(401);

    // Wrong origin inside clientDataJSON is rejected.
    const wrongOrigin = await key.signAssertion(
      authOpts2.options.challenge,
      "https://phish.example",
      3,
      true,
    );
    expect(
      (
        await req("/auth/webauthn/authenticate/verify", {
          body: {
            orgId: "demo",
            challengeId: authOpts2.challengeId,
            ...wrongOrigin,
          },
        })
      ).status,
    ).toBe(401);

    // Revoking passkey requires active step-up, kills sibling sessions, and rejects further logins.
    expect(
      (
        await req(
          `/auth/webauthn/credentials/${encodeURIComponent(key.credentialId)}/revoke`,
          {
            cookie,
            body: {},
          },
        )
      ).status,
    ).toBe(200);
    expect((await req("/auth/me", { token: doc.token })).status).toBe(401);
    expect(
      (
        await req("/auth/webauthn/authenticate/options", {
          body: { orgId: "demo", email: "doctor@demo.test" },
        })
      ).status,
    ).toBe(404);
  });

  it("enforces CSRF protections, patient device session rotation/revocation, CBC socket teardown, and tenant/role isolation", async () => {
    // Sign up durable patient with cookie mode & Sec-Fetch-Site CSRF enforcement.
    const signupRes = await req("/auth/patient/signup", {
      headers: {
        "X-Tenant-Id": "org_default",
        "X-Jeevika-Session": "patient-cookie",
        "X-Jeevika-Device": "Patient Pixel",
      },
      envOverrides: { ENVIRONMENT: "test" },
      body: {
        phone: "+919876543999",
        password: "StrongPatientPassword123!",
        name: "Kavita Synthetic",
        dob: "1991-05-10",
        sex: "FEMALE",
      },
    });
    expect(signupRes.status).toBe(201);
    const patientCookie = (signupRes.headers.get("Set-Cookie") ?? "").split(
      ";",
    )[0];
    expect(patientCookie).toMatch(/^__Host-jeevika-patient=/);

    // Cross-site CSRF mutation rejected with 403.
    expect(
      (
        await req("/auth/patient/sessions/rotate", {
          cookie: patientCookie,
          headers: {
            "Sec-Fetch-Site": "cross-site",
            "X-Jeevika-Session": "patient-cookie",
          },
          body: {},
        })
      ).status,
    ).toBe(403);

    // Valid same-origin patient session rotation rotates token & invalidates old cookie.
    const rotated = await req("/auth/patient/sessions/rotate", {
      cookie: patientCookie,
      headers: {
        "Sec-Fetch-Site": "same-origin",
        "X-Jeevika-Session": "patient-cookie",
      },
      body: {},
    });
    expect(rotated.status).toBe(200);
    const newPatientCookie = (rotated.headers.get("Set-Cookie") ?? "").split(
      ";",
    )[0];
    expect(newPatientCookie).not.toBe(patientCookie);
    expect(
      (await req("/auth/patient/me", { cookie: patientCookie })).status,
    ).toBe(401);
    expect(
      (await req("/auth/patient/me", { cookie: newPatientCookie })).status,
    ).toBe(200);

    // Patient device list & revoke-all clears active cookie sessions.
    const listRes = await req("/auth/patient/sessions", {
      cookie: newPatientCookie,
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      sessions: { id: string; deviceName: string; current: boolean }[];
    };
    expect(listBody.sessions).toHaveLength(1);
    expect(listBody.sessions[0]?.deviceName).toContain("Patient Pixel");
    expect(
      (
        await req("/auth/patient/sessions/revoke-all", {
          cookie: newPatientCookie,
          headers: {
            "Sec-Fetch-Site": "same-origin",
            "X-Jeevika-Session": "patient-cookie",
          },
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (await req("/auth/patient/me", { cookie: newPatientCookie })).status,
    ).toBe(401);

    // Doctor login -> authorize CBC socket -> revoke-all -> verify CBC socket protocol path rejects revoked session & non-DOCTOR role denial.
    const doc = loginResponseSchema.parse(
      await (
        await req("/auth/login", {
          body: {
            orgId: "demo",
            email: "doctor@demo.test",
            password: demoPassword,
          },
        })
      ).json(),
    );
    const cashier = loginResponseSchema.parse(
      await (
        await req("/auth/login", {
          body: {
            orgId: "demo",
            email: "cashier@demo.test",
            password: demoPassword,
          },
        })
      ).json(),
    );
    expect((await req("/encounters", { token: cashier.token })).status).toBe(
      403,
    );
    expect(
      (
        await req("/clinical/ledger/lock", {
          token: cashier.token,
          body: { lockDate: "2026-12-01" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req("/auth/sessions/revoke-all", {
          token: doc.token,
          body: { password: demoPassword },
        })
      ).status,
    ).toBe(200);
    expect((await req("/auth/me", { token: doc.token })).status).toBe(401);
    const socketCheck = await app.request(
      `${origin}${dataSocketPath}`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          "Sec-WebSocket-Protocol": `${dataProtocol}, session.${doc.token}`,
        },
      },
      env,
    );
    expect(socketCheck.status).not.toBe(101);
  });

  it("supports TOTP encryption-key rotation, synchronized passkeys (BE/BS + signCount=0), and privileged MFA sole-factor retention", async () => {
    const key1 = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const key2 = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const adminLogin = loginResponseSchema.parse(
      await (
        await req("/auth/login", {
          body: {
            orgId: "demo",
            email: "admin@demo.test",
            password: demoPassword,
          },
          envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key1 },
        })
      ).json(),
    );

    const enrolled = (await (
      await req("/auth/mfa/totp/enroll", {
        token: adminLogin.token,
        body: { password: demoPassword },
        envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key1 },
      })
    ).json()) as { secret: string };
    const step0 = Math.floor(Date.now() / 30_000);
    expect(
      (
        await req("/auth/mfa/totp/confirm", {
          token: adminLogin.token,
          body: { code: await generateTotpForStep(enrolled.secret, step0) },
          envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key1 },
        })
      ).status,
    ).toBe(200);
    const beforeRotation = db.raw
      .prepare(
        "SELECT secret_b32 FROM staff_mfa_factors WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .get() as { secret_b32: string };

    // Privileged admin cannot disable sole MFA factor when ENFORCE_PRIVILEGED_MFA="true".
    expect(
      (
        await req("/auth/mfa/disable", {
          token: adminLogin.token,
          body: {},
          envOverrides: {
            AUTH_TOTP_ENCRYPTION_KEY: key1,
            ENFORCE_PRIVILEGED_MFA: "true",
          },
        })
      ).status,
    ).toBe(403);

    // Without previous key, rotated key2 alone rejects old v1 ciphertext (fail-closed 503).
    const mfaChal = mfaChallengeResponseSchema.parse(
      await (
        await req("/auth/login", {
          body: {
            orgId: "demo",
            email: "admin@demo.test",
            password: demoPassword,
          },
          envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key2 },
        })
      ).json(),
    );
    const step1 = step0 + 1;
    db.raw
      .prepare(
        "UPDATE staff_mfa_factors SET last_step = ? WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .run(step0 - 1);
    expect(
      (
        await req("/auth/mfa/verify", {
          body: {
            orgId: "demo",
            challengeId: mfaChal.challengeId,
            code: await generateTotpForStep(enrolled.secret, step0),
          },
          envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key2 },
        })
      ).status,
    ).toBe(503);

    // With AUTH_TOTP_ENCRYPTION_KEY_PREVIOUS=key1, verification succeeds and re-seals under key2.
    const rotatedLogin = await req("/auth/mfa/verify", {
      body: {
        orgId: "demo",
        challengeId: mfaChal.challengeId,
        code: await generateTotpForStep(enrolled.secret, step0),
      },
      envOverrides: {
        AUTH_TOTP_ENCRYPTION_KEY: key2,
        AUTH_TOTP_ENCRYPTION_KEY_PREVIOUS: key1,
      },
    });
    expect(rotatedLogin.status).toBe(200);
    const rotatedSession = loginResponseSchema.parse(await rotatedLogin.json());
    const afterRotation = db.raw
      .prepare(
        "SELECT secret_b32 FROM staff_mfa_factors WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .get() as { secret_b32: string };
    expect(afterRotation.secret_b32).toMatch(/^v1\./);
    expect(afterRotation.secret_b32).not.toBe(beforeRotation.secret_b32);

    // Subsequent step-up works using key2 alone once key1 is retired.
    db.raw
      .prepare(
        "UPDATE staff_mfa_factors SET last_step = ? WHERE org_id = 'demo' AND user_id = 'admin'",
      )
      .run(step0);
    expect(
      (
        await req("/auth/step-up", {
          token: rotatedSession.token,
          body: {
            method: "totp",
            code: await generateTotpForStep(enrolled.secret, step1),
          },
          envOverrides: { AUTH_TOTP_ENCRYPTION_KEY: key2 },
        })
      ).status,
    ).toBe(200);

    // Synchronized passkey compatibility: BE=1, BS=1, signCount=0 register/login/step-up; invalid BS=1, BE=0 rejected.
    const syncedRegOpts = (await (
      await req("/auth/webauthn/register/options", {
        token: rotatedSession.token,
        body: { deviceLabel: "iCloud Synced Passkey" },
      })
    ).json()) as {
      challengeId: string;
      options: { challenge: string; rp: { id: string } };
    };

    const invalidBackupFlags = await createSyntheticPasskey(
      syncedRegOpts.options.rp.id,
      {
        flags: 0x55, // UP|UV|BS|AT without BE (invalid per W3C WebAuthn)
        signCount: 0,
      },
    );
    expect(
      (
        await req("/auth/webauthn/register/verify", {
          token: rotatedSession.token,
          body: {
            challengeId: syncedRegOpts.challengeId,
            credentialId: invalidBackupFlags.credentialId,
            clientDataJSON: toBase64Url(
              encoder.encode(
                JSON.stringify({
                  type: "webauthn.create",
                  challenge: syncedRegOpts.options.challenge,
                  origin,
                  crossOrigin: false,
                }),
              ),
            ),
            attestationObject: invalidBackupFlags.attestationObject,
            deviceLabel: "Invalid Synced Key",
          },
        })
      ).status,
    ).toBe(400);

    const syncedKey = await createSyntheticPasskey(
      syncedRegOpts.options.rp.id,
      {
        flags: 0x5d, // UP | UV | BE | BS | AT, constant signCount = 0
        signCount: 0,
      },
    );
    expect(
      (
        await req("/auth/webauthn/register/verify", {
          token: rotatedSession.token,
          body: {
            challengeId: syncedRegOpts.challengeId,
            credentialId: syncedKey.credentialId,
            clientDataJSON: toBase64Url(
              encoder.encode(
                JSON.stringify({
                  type: "webauthn.create",
                  challenge: syncedRegOpts.options.challenge,
                  origin,
                  crossOrigin: false,
                }),
              ),
            ),
            attestationObject: syncedKey.attestationObject,
            deviceLabel: "iCloud Synced Passkey",
            transports: ["internal", "hybrid"],
          },
        })
      ).status,
    ).toBe(201);

    const syncedAuthOpts = (await (
      await req("/auth/webauthn/authenticate/options", {
        body: { orgId: "demo", email: "admin@demo.test" },
      })
    ).json()) as { challengeId: string; options: { challenge: string } };
    const syncedLogin = await req("/auth/webauthn/authenticate/verify", {
      body: {
        orgId: "demo",
        challengeId: syncedAuthOpts.challengeId,
        ...(await syncedKey.signAssertion(
          syncedAuthOpts.options.challenge,
          origin,
          0,
          true,
          0x1d, // UP | UV | BE | BS, signCount = 0
        )),
      },
    });
    expect(syncedLogin.status).toBe(200);
    const syncedSession = loginResponseSchema.parse(await syncedLogin.json());

    // Now disable TOTP (allowed because active passkey remains); trigger revokes existing sessions cleanly.
    expect(
      (
        await req("/auth/mfa/disable", {
          token: syncedSession.token,
          body: {},
          envOverrides: {
            AUTH_TOTP_ENCRYPTION_KEY: key2,
            ENFORCE_PRIVILEGED_MFA: "true",
          },
        })
      ).status,
    ).toBe(200);
    expect((await req("/auth/me", { token: syncedSession.token })).status).toBe(
      401,
    );

    // Re-authenticate with synced passkey, then verify sole remaining passkey cannot be revoked under ENFORCE_PRIVILEGED_MFA.
    const syncedAuthOpts2 = (await (
      await req("/auth/webauthn/authenticate/options", {
        body: { orgId: "demo", email: "admin@demo.test" },
      })
    ).json()) as { challengeId: string; options: { challenge: string } };
    const syncedLogin2 = await req("/auth/webauthn/authenticate/verify", {
      body: {
        orgId: "demo",
        challengeId: syncedAuthOpts2.challengeId,
        ...(await syncedKey.signAssertion(
          syncedAuthOpts2.options.challenge,
          origin,
          0,
          true,
          0x1d,
        )),
      },
      envOverrides: { ENFORCE_PRIVILEGED_MFA: "true" },
    });
    expect(syncedLogin2.status).toBe(200);
    const syncedSession2 = loginResponseSchema.parse(await syncedLogin2.json());
    expect(
      (
        await req(
          `/auth/webauthn/credentials/${encodeURIComponent(syncedKey.credentialId)}/revoke`,
          {
            token: syncedSession2.token,
            body: {},
            envOverrides: { ENFORCE_PRIVILEGED_MFA: "true" },
          },
        )
      ).status,
    ).toBe(403);
  });

  it("permits cross-site top-level document navigation with UTM params while blocking cross-site APIs, subresources, iframes, and mutations", async () => {
    const assetsEnv: Partial<Env> = {
      ENVIRONMENT: "staging",
      ASSETS: {
        fetch: async () =>
          new Response("<!doctype html><html><body>JEEVIKA SPA</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      },
    };

    for (const path of [
      "/?utm_source=chatgpt.com",
      "/app/doctor/queue?utm_source=github.com",
      "/login",
    ]) {
      const nav = await app.request(
        `${origin}${path}`,
        {
          method: "GET",
          headers: {
            "Sec-Fetch-Site": "cross-site",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Dest": "document",
          },
        },
        { ...env, ...assetsEnv },
      );
      expect(nav.status).toBe(200);
      expect(nav.headers.get("Content-Security-Policy")).toContain(
        "frame-ancestors 'none'",
      );
      expect(nav.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }

    // Cross-site iframe embedding remains blocked (Sec-Fetch-Dest != document).
    const iframeNav = await app.request(
      `${origin}/?utm_source=chatgpt.com`,
      {
        method: "GET",
        headers: {
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "iframe",
        },
      },
      { ...env, ...assetsEnv },
    );
    expect(iframeNav.status).toBe(403);

    // Cross-site API navigation and cross-origin CORS/XHR reads remain blocked.
    const crossSiteCapNav = await app.request(
      `${origin}/api/v1/capabilities`,
      {
        method: "GET",
        headers: {
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
        },
      },
      { ...env, ...assetsEnv },
    );
    expect(crossSiteCapNav.status).toBe(403);

    const crossSiteProtectedNav = await app.request(
      `${origin}/api/v1/encounters`,
      {
        method: "GET",
        headers: {
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
        },
      },
      { ...env, ...assetsEnv },
    );
    expect([401, 403]).toContain(crossSiteProtectedNav.status);

    const crossOriginFetch = await app.request(
      `${origin}/?utm_source=chatgpt.com`,
      {
        method: "GET",
        headers: {
          Origin: "https://chatgpt.com",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Dest": "empty",
        },
      },
      { ...env, ...assetsEnv },
    );
    expect(crossOriginFetch.status).toBe(403);

    const crossOriginPost = await app.request(
      `${origin}/api/v1/auth/login`,
      {
        method: "POST",
        headers: {
          Origin: "https://chatgpt.com",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orgId: "demo",
          email: "doctor@demo.test",
          password: demoPassword,
        }),
      },
      { ...env, ...assetsEnv },
    );
    expect(crossOriginPost.status).toBe(403);

    // Same-origin unauthenticated protected API still fails closed with 401.
    const unauthApi = await app.request(
      `${origin}/api/v1/auth/me`,
      {
        method: "GET",
        headers: { "Sec-Fetch-Site": "same-origin" },
      },
      { ...env, ...assetsEnv },
    );
    expect(unauthApi.status).toBe(401);
  });
});
