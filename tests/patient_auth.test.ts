import { afterAll, describe, expect, it } from "vitest";
import { LocalDatabase } from "../backend/local/database";
import { migrateLocal } from "../backend/local/migrate";
import backendApp from "../backend/src/index";

const db = new LocalDatabase();
migrateLocal(db);
afterAll(() => db.close());
const env = { DB: db, ENVIRONMENT: "test", PATIENT_SIGNUP_ORG: "org_test" };
const request = (path: string, init: RequestInit) =>
  backendApp.request(path, init, env);

describe("Mobile Patient Auth & Profile Customization API", () => {
  const testPhone = "+919876543219";
  const testPassword = "Password123!";
  let sessionToken = "";
  let patientId = "";

  it("registers a new patient via /api/v1/auth/patient/signup", async () => {
    const res = await request("/api/v1/auth/patient/signup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "org_test",
      },
      body: JSON.stringify({
        phone: testPhone,
        password: testPassword,
        name: "Sunita Devi",
        dob: "1994-06-15",
        sex: "FEMALE",
        preferredLang: "hi",
        bloodGroup: "B+",
      }),
    });

    expect(res.status).toBe(201);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.token).toBeDefined();
    expect(data.patient.name).toBe("Sunita Devi");
    expect(data.patient.phone).toBe("+919876543219");
    expect(data.preferences.primaryFocus).toBe("longevity");

    sessionToken = data.token;
    patientId = data.patient.id;
  });

  it("rejects duplicate phone signup", async () => {
    const res = await request("/api/v1/auth/patient/signup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "org_test",
      },
      body: JSON.stringify({
        phone: testPhone,
        password: testPassword,
        name: "Sunita Devi Duplicate",
        dob: "1994-06-15",
        sex: "FEMALE",
      }),
    });

    expect(res.status).toBe(409);
    const data = (await res.json()) as any;
    expect(data.success).toBe(false);
  });

  it("authenticates via /api/v1/auth/patient/login with phone and password", async () => {
    const res = await request("/api/v1/auth/patient/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "org_test",
      },
      body: JSON.stringify({
        identifier: testPhone,
        password: testPassword,
      }),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.token).toBeDefined();
    expect(data.patient.id).toBe(patientId);
  });

  it("rejects invalid password", async () => {
    const res = await request("/api/v1/auth/patient/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Tenant-Id": "org_test",
      },
      body: JSON.stringify({
        identifier: testPhone,
        password: "WrongPassword!",
      }),
    });

    expect(res.status).toBe(401);
    const data = (await res.json()) as any;
    expect(data.success).toBe(false);
  });

  it("verifies session via /api/v1/auth/patient/me", async () => {
    const res = await request("/api/v1/auth/patient/me", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "X-Tenant-Id": "org_test",
      },
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.patient.id).toBe(patientId);
    expect(data.patient.name).toBe("Sunita Devi");
  });

  it("updates extended profile via /api/v1/patient/:id/profile", async () => {
    const res = await request(`/api/v1/patient/${patientId}/profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        bloodGroup: "B+",
        allergies: ["Peanuts", "Dust"],
        chronicConditions: ["PCOS"],
        emergencyContact: "+919876543210",
      }),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.patient.allergies).toContain("Peanuts");
    expect(data.patient.chronicConditions).toContain("PCOS");
  });

  it("updates app preferences via /api/v1/patient/:id/preferences", async () => {
    const res = await request(`/api/v1/patient/${patientId}/preferences`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        primaryFocus: "womens_health",
        primaryModules: ["her", "prescriptions", "yoga"],
        themeMode: "dark",
        colorAccent: "her_rose",
        language: "hi",
      }),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.preferences.primaryFocus).toBe("womens_health");
    expect(data.preferences.themeMode).toBe("dark");
  });

  it("saves and retrieves Ayurvedic Prakriti profile via /api/v1/patient/:id/ayurveda", async () => {
    const res = await request(`/api/v1/patient/${patientId}/ayurveda`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        primaryDosha: "PITTA_KAPHA",
        secondaryDosha: "VATA",
        prakritiSummary:
          "Pitta-dominant constitution with strong metabolic fire and steady stamina.",
        agniType: "TIKSHNAGNI",
        koshthaType: "MRIDU",
        dietaryGuidelines: [
          "Cooling foods",
          "Avoid excess chili",
          "Fresh coconut water",
        ],
        yogaRecommendations: [
          "Sheetali Pranayama",
          "Moon Salutations",
          "Sitali Breath",
        ],
      }),
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.ayurveda.primaryDosha).toBe("PITTA_KAPHA");

    const getRes = await request(`/api/v1/patient/${patientId}/ayurveda`, {
      method: "GET",
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as any;
    expect(getData.ayurveda.primaryDosha).toBe("PITTA_KAPHA");
  });

  it("logs out via /api/v1/auth/patient/logout", async () => {
    const res = await request("/api/v1/auth/patient/logout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "X-Tenant-Id": "org_test",
      },
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);

    // Verifying session after logout should fail
    const meRes = await request("/api/v1/auth/patient/me", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "X-Tenant-Id": "org_test",
      },
    });
    expect(meRes.status).toBe(401);
  });
});

it("keeps the exact-origin patient browser session out of JSON and revokes it on logout", async () => {
  const origin = "https://portal.example.test";
  const bindings = {
    ...env,
    PATIENT_COOKIE_AUTH: "true",
    PUBLIC_ORIGIN: origin,
  };
  const browser = (path: string, init: RequestInit = {}) =>
    backendApp.request(origin + "/api/v1/auth/patient" + path, init, bindings);
  const login = (requestOrigin: string) =>
    browser("/login", {
      method: "POST",
      headers: {
        Origin: requestOrigin,
        "Content-Type": "application/json",
        "X-Jeevika-Session": "patient-cookie",
        "X-Tenant-Id": "org_test",
      },
      body: JSON.stringify({
        identifier: "+919876543219",
        password: "Password123!",
      }),
    });
  expect((await login("https://other.example.test")).status).toBe(403);
  const response = await login(origin);
  expect(response.status).toBe(200);
  expect(await response.json()).not.toHaveProperty("token");
  const header = response.headers.get("Set-Cookie") ?? "";
  expect(header).toMatch(/^__Host-jeevika-patient=/);
  for (const attr of ["Secure", "HttpOnly", "SameSite=Strict", "Path=/"])
    expect(header).toContain(attr);
  const Cookie = header.split(";")[0] ?? "";
  expect((await browser("/me", { headers: { Cookie } })).status).toBe(200);
  expect(
    (
      await browser("/logout", {
        method: "POST",
        headers: { Cookie, Origin: "https://other.example.test" },
      })
    ).status,
  ).toBe(403);
  expect((await browser("/me", { headers: { Cookie } })).status).toBe(200);
  expect(
    (
      await browser("/logout", {
        method: "POST",
        headers: { Cookie, Origin: origin },
      })
    ).status,
  ).toBe(200);
  expect((await browser("/me", { headers: { Cookie } })).status).toBe(401);
});
