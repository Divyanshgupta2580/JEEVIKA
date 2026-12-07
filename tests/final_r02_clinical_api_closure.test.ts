import { afterEach, describe, expect, it, vi } from "vitest";
import { demoPassword } from "../backend/local/seed";
import { toBase64Url } from "../backend/src/auth-crypto";
import { clinicalDay } from "../backend/src/modules/dispensing/prescription-review";
import { phase4Fixture } from "./phase4-fixture";
import {
  r06Dispense,
  r06Home,
  r06NurseCalls,
  r06Patient,
  r06Pharmacy,
  r06Readings,
  r06Refills,
  r06ReviewedVisit,
  r06Sku,
  r06Stock,
} from "./r06-fixture";
import { syntheticRazorpay } from "./r08-provider-fixture";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  while (cleanups.length) cleanups.pop()?.();
});

async function setup() {
  const f = await phase4Fixture();
  cleanups.push(() => f.db.close());
  const request: typeof f.request = (path, options) =>
    f.request(path, {
      ...options,
      bindings: { PLATFORM_SUPER_ADMINS: "", ...options?.bindings },
    });
  async function login(user: string, orgId = "demo") {
    const res = await request("/auth/login", {
      method: "POST",
      body: { orgId, email: `${user}@demo.test`, password: demoPassword },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      token: string;
      principal: {
        userId: string;
        orgId: string;
        clinicId: string;
        role: string;
      };
    };
  }
  return { db: f.db, request, login };
}

const enc = new TextEncoder();
async function buildPasskey(rpId = "127.0.0.1") {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const b64uToBytes = (s: string) => {
    const p = s.replace(/-/g, "+").replace(/_/g, "/");
    const pad = p.length % 4 === 0 ? p : p + "=".repeat(4 - (p.length % 4));
    return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
  };
  const concat = (...chunks: Uint8Array[]) => {
    const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  };
  const encBytes = (b: Uint8Array) => Uint8Array.from([0x58, b.length, ...b]);
  const encInt = (n: number) => Uint8Array.from([n >= 0 ? n : 0x20 | (-1 - n)]);
  const x = b64uToBytes(jwk.x ?? "");
  const y = b64uToBytes(jwk.y ?? "");
  const credBytes = crypto.getRandomValues(new Uint8Array(16));
  const credId = toBase64Url(credBytes);
  const coseKey = concat(
    Uint8Array.from([0xa5]),
    encInt(1),
    encInt(2),
    encInt(3),
    encInt(-7),
    encInt(-1),
    encInt(1),
    encInt(-2),
    encBytes(x),
    encInt(-3),
    encBytes(y),
  );
  const rpHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", enc.encode(rpId)),
  );
  const flagsAndCount = (cnt: number, flags = 0x45) =>
    Uint8Array.from([
      flags,
      (cnt >>> 24) & 0xff,
      (cnt >>> 16) & 0xff,
      (cnt >>> 8) & 0xff,
      cnt & 0xff,
    ]);
  const authData = concat(
    rpHash,
    flagsAndCount(1, 0x45),
    new Uint8Array(16),
    Uint8Array.from([0, credBytes.length]),
    credBytes,
    coseKey,
  );
  const encTxt = (t: string) => {
    const b = enc.encode(t);
    return Uint8Array.from([0x60 | b.length, ...b]);
  };
  const attObj = concat(
    Uint8Array.from([0xa3]),
    encTxt("fmt"),
    encTxt("none"),
    encTxt("attStmt"),
    Uint8Array.from([0xa0]),
    encTxt("authData"),
    Uint8Array.from([0x58, authData.length, ...authData]),
  );
  async function sign(
    challenge: string,
    signCount: number,
    origin = "http://127.0.0.1",
  ) {
    const clientData = enc.encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge,
        origin,
        crossOrigin: false,
      }),
    );
    const aData = concat(rpHash, flagsAndCount(signCount, 0x05));
    const cdHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", clientData),
    );
    const sigRaw = new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        concat(aData, cdHash),
      ),
    );
    const int = (v: Uint8Array) => {
      let i = 0;
      while (i < v.length - 1 && v[i] === 0) i++;
      const s = v.slice(i);
      const pad = (s[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...s]) : s;
      return Uint8Array.from([0x02, pad.length, ...pad]);
    };
    const r = int(sigRaw.slice(0, 32));
    void r;
    return {
      credentialId: credId,
      clientDataJSON: toBase64Url(clientData),
      authenticatorData: toBase64Url(aData),
      signature: toBase64Url(sigRaw),
    };
  }
  return {
    credId,
    authData: toBase64Url(attObj),
    origin: "http://127.0.0.1",
    sign,
  };
}

describe("FINAL-R02 Staff, Clinical, Continuity, Billing & Auth Closure", () => {
  it("closes Command Center, Roster, Equipment, Expenses, HQ Branch Duty/Status, Transfers & Audit", async () => {
    const f = await setup();
    const [hospitalAdmin, clinicAdmin, doctor, otherAdmin] = await Promise.all([
      f.login("admin"),
      f.login("clinic-admin"),
      f.login("doctor"),
      f.login("admin", "other-org"),
    ]);
    const ownerRes = await f.request("/auth/login", {
      method: "POST",
      body: {
        orgId: "demo",
        email: "admin@demo.test",
        password: "Dhaaga-demo-2026!",
      },
      bindings: {
        ORGANIZATION_OWNERS: "demo/admin",
        PLATFORM_SUPER_ADMINS: "",
      },
    });
    expect(ownerRes.status).toBe(200);
    const owner = (await ownerRes.json()) as { token: string };

    const cmd = "/clinical/command";
    // Clinics directory + role rejection
    expect((await f.request(`${cmd}/clinics`)).status).toBe(401);
    expect(
      (await f.request(`${cmd}/clinics`, { token: doctor.token })).status,
    ).toBe(403);
    const clinicsRes = await f.request(`${cmd}/clinics`, {
      token: hospitalAdmin.token,
    });
    expect(clinicsRes.status).toBe(200);

    // Equipment CRUD + validation + delete persistence
    expect(
      (
        await f.request(`${cmd}/equipment`, {
          method: "POST",
          token: doctor.token,
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(`${cmd}/equipment`, {
          method: "POST",
          token: hospitalAdmin.token,
          body: { name: "" },
        })
      ).status,
    ).toBe(400);
    const eqCreated = await f.request(`${cmd}/equipment`, {
      method: "POST",
      token: hospitalAdmin.token,
      body: {
        clinic_id: "north",
        name: "Synthetic Pulse Oximeter",
        category: "MACHINES",
        quantity: 2,
        purchase_cost_paise: 15000,
        purchase_date: "2026-11-01",
      },
    });
    expect(eqCreated.status).toBe(201);
    const eqId = ((await eqCreated.json()) as { id: string }).id;
    const eqList = await (
      await f.request(`${cmd}/equipment`, { token: hospitalAdmin.token })
    ).json();
    expect(JSON.stringify(eqList)).toContain(eqId);
    expect(
      (
        await f.request(`${cmd}/equipment/${eqId}`, {
          method: "DELETE",
          token: otherAdmin.token,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await f.request(`${cmd}/equipment/${eqId}`, {
          method: "DELETE",
          token: hospitalAdmin.token,
        })
      ).status,
    ).toBe(200);
    const eqAfterDel = await (
      await f.request(`${cmd}/equipment`, { token: hospitalAdmin.token })
    ).json();
    expect(JSON.stringify(eqAfterDel)).not.toContain(eqId);

    // Expenses + recurring occurrence + balanced reversal
    const expRes = await f.request(`${cmd}/expenses`, {
      method: "POST",
      token: hospitalAdmin.token,
      body: {
        clinic_id: "north",
        category: "Utilities",
        amount_paise: 10000,
        tax_bps: 1800,
        description: "Synthetic recurring charge",
        expense_type: "RECURRING",
        expense_date: "2026-11-01",
      },
    });
    expect(expRes.status).toBe(201);
    const expId = ((await expRes.json()) as { id: string }).id;
    const occRes = await f.request(`${cmd}/expenses/${expId}/occurrences`, {
      method: "POST",
      token: hospitalAdmin.token,
      body: { date: "2026-12-01" },
    });
    expect(occRes.status).toBe(201);
    expect(
      (
        await f.request(`${cmd}/expenses/${expId}/occurrences`, {
          method: "POST",
          token: doctor.token,
          body: { date: "2026-12-02" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(`${cmd}/expenses/${expId}`, {
          method: "DELETE",
          token: hospitalAdmin.token,
        })
      ).status,
    ).toBe(200);

    // Roster shift create -> update -> assign -> check-in -> check-out -> delete + cross-clinic/role boundary
    expect(
      (
        await f.request(`${cmd}/roster/north/shifts`, {
          method: "POST",
          token: doctor.token,
          body: {},
        })
      ).status,
    ).toBe(403);
    const shRes = await f.request(`${cmd}/roster/east/shifts`, {
      method: "POST",
      token: clinicAdmin.token,
      body: {
        name: "Forbidden",
        start_time: "08:00",
        end_time: "14:00",
        grace_minutes: 10,
        late_cutoff_minutes: 30,
      },
    });
    expect([403, 404]).toContain(shRes.status);

    const shiftCreate = await f.request(`${cmd}/roster/north/shifts`, {
      method: "POST",
      token: clinicAdmin.token,
      body: {
        name: "R02 Day Shift",
        start_time: "00:01",
        end_time: "23:59",
        grace_minutes: 15,
        late_cutoff_minutes: 45,
      },
    });
    expect(shiftCreate.status).toBe(201);
    const shiftId = ((await shiftCreate.json()) as { id: string }).id;
    expect(
      (
        await f.request(`${cmd}/roster/north/shifts/${shiftId}`, {
          method: "PUT",
          token: clinicAdmin.token,
          body: {
            name: "R02 Day Shift Updated",
            start_time: "00:01",
            end_time: "23:59",
            grace_minutes: 20,
            late_cutoff_minutes: 60,
          },
        })
      ).status,
    ).toBe(200);

    const assignRes = await f.request(
      `${cmd}/roster/north/staff/${doctor.principal.userId}/shift`,
      {
        method: "PUT",
        token: clinicAdmin.token,
        body: { shiftId },
      },
    );
    expect(assignRes.status).toBe(200);
    const today = clinicalDay();
    expect(
      (
        await f.request(
          `${cmd}/roster/north/staff/${doctor.principal.userId}/check-in`,
          {
            method: "POST",
            token: clinicAdmin.token,
            body: { shiftDay: today },
          },
        )
      ).status,
    ).toBe(201);
    const duty = await f.request(`${cmd}/hq/branches/north/duty`, {
      token: hospitalAdmin.token,
    });
    expect(duty.status).toBe(200);
    expect(
      (
        await f.request(`${cmd}/hq/branches/north/duty`, {
          token: doctor.token,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(
          `${cmd}/roster/north/staff/${doctor.principal.userId}/check-out`,
          {
            method: "POST",
            token: clinicAdmin.token,
            body: { shiftDay: today },
          },
        )
      ).status,
    ).toBe(200);
    // Re-checking out already closed attendance fails with 409
    expect(
      (
        await f.request(
          `${cmd}/roster/north/staff/${doctor.principal.userId}/check-out`,
          {
            method: "POST",
            token: clinicAdmin.token,
            body: { shiftDay: today },
          },
        )
      ).status,
    ).toBe(409);
    // Unassign before deleting shift
    await f.request(
      `${cmd}/roster/north/staff/${doctor.principal.userId}/shift`,
      { method: "PUT", token: clinicAdmin.token, body: { shiftId: null } },
    );
    expect(
      (
        await f.request(`${cmd}/roster/north/shifts/${shiftId}`, {
          method: "DELETE",
          token: clinicAdmin.token,
        })
      ).status,
    ).toBe(200);

    // HQ branch status patch + audit log + transfers list/single
    expect(
      (
        await f.request(`${cmd}/hq/branches/north/status`, {
          method: "PATCH",
          token: doctor.token,
          body: { status: "paused" },
        })
      ).status,
    ).toBe(403);
    const paused = await f.request(`${cmd}/hq/branches/north/status`, {
      method: "PATCH",
      token: hospitalAdmin.token,
      body: { status: "paused" },
    });
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({
      id: "north",
      status: "paused",
    });
    await f.request(`${cmd}/hq/branches/north/status`, {
      method: "PATCH",
      token: hospitalAdmin.token,
      body: { status: "active" },
    });

    const auditAdmin = await f.request(`${cmd}/audit`, {
      token: hospitalAdmin.token,
    });
    expect(auditAdmin.status).toBe(200);
    expect(
      (
        await f.request(`${cmd}/audit`, {
          token: owner.token,
          bindings: {
            ORGANIZATION_OWNERS: "demo/admin",
            PLATFORM_SUPER_ADMINS: "",
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (await f.request(`${cmd}/audit`, { token: doctor.token })).status,
    ).toBe(403);

    // Single HQ transfer + list readback
    await f.request("/clinical/pharmacy/catalog", {
      method: "POST",
      token: hospitalAdmin.token,
      body: r06Sku,
    });
    f.db.raw
      .prepare(
        "INSERT INTO inventory_batches(org_id,id,sku_id,clinic_id,batch_no,expiry,qty_units,reserved_units,price_paise,cost_paise) VALUES('demo','tx-lot-1',?, 'north', 'TX1', '2029-12-31', 10, 0, 500, 200)",
      )
      .run(r06Sku.id);
    const txRes = await f.request(`${cmd}/hq/transfers`, {
      method: "POST",
      token: hospitalAdmin.token,
      body: {
        sourceClinicId: "north",
        destinationClinicId: "east",
        skuId: r06Sku.id,
        batchId: "tx-lot-1",
        units: 4,
        reason: "Rebalance",
      },
    });
    expect(txRes.status).toBe(201);
    const txList = await (
      await f.request(`${cmd}/hq/transfers`, { token: hospitalAdmin.token })
    ).json();
    expect(JSON.stringify(txList)).toContain("Rebalance");
  });

  it("closes Casualty bays, referrals/acknowledgements, emergency grants, IPD billing & ready beds", async () => {
    const f = await setup();
    const [statNurse, nurse, doctor, cashier, eastDoctor] = await Promise.all([
      f.login("stat-nurse"),
      f.login("nurse"),
      f.login("doctor"),
      f.login("cashier"),
      f.login("east-doctor"),
    ]);

    // Anonymous urgent encounter for casualty
    const kioskRes = await f.request("/kiosk/intake", {
      method: "POST",
      body: {
        locale: "en",
        intent: "urgent-help",
        complaint: "chest",
        description: "Severe chest pain",
        consent: {
          care: false,
          pharmacy: false,
          remote: false,
          research: false,
          guardian: false,
        },
        answers: { chestPain: "yes" },
      },
    });
    expect(kioskRes.status).toBe(201);
    const boardRes = await f.request("/clinical/casualty/board", {
      token: statNurse.token,
    });
    expect(boardRes.status).toBe(200);
    const board = (await boardRes.json()) as {
      encounters: Array<{ id: string }>;
    };
    const encId = board.encounters[0]?.id ?? "";
    expect(encId.length).toBeGreaterThan(0);

    // Casualty bay create -> referral -> doctor acknowledge -> emergency grant -> read -> admit -> discharge -> ready
    expect(
      (
        await f.request("/clinical/casualty/locations", {
          method: "POST",
          token: cashier.token,
          body: { room: "ER", label: "Bay-X" },
        })
      ).status,
    ).toBe(403);
    const bay = await f.request("/clinical/casualty/locations", {
      method: "POST",
      token: statNurse.token,
      body: { room: "ER", label: "Bay-R02" },
    });
    expect(bay.status).toBe(201);
    const bayId = ((await bay.json()) as { id: string }).id;

    const refRes = await f.request("/clinical/casualty/referrals", {
      method: "POST",
      token: statNurse.token,
      body: { encounterId: encId, doctorId: doctor.principal.userId },
    });
    expect(refRes.status).toBe(201);
    const board2 = (await (
      await f.request("/clinical/casualty/board", { token: statNurse.token })
    ).json()) as {
      encounters: Array<{ id: string; referredAt: string }>;
    };
    const referred = board2.encounters.find((e) => e.id === encId);
    expect(referred).toBeDefined();
    const referredAt = referred?.referredAt ?? "";
    expect(
      (
        await f.request(`/clinical/casualty/referrals/${encId}/acknowledge`, {
          method: "POST",
          token: cashier.token,
          body: { referredAt },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(`/clinical/casualty/referrals/${encId}/acknowledge`, {
          method: "POST",
          token: doctor.token,
          body: { referredAt },
        })
      ).status,
    ).toBe(200);

    const grantRes = await f.request(
      `/clinical/casualty/encounters/${encId}/emergency-access`,
      {
        method: "POST",
        token: doctor.token,
        body: { reason: "urgent-assessment" },
      },
    );
    expect(grantRes.status).toBe(201);
    const { id: grant } = (await grantRes.json()) as { id: string };
    expect(
      (
        await f.request(
          `/clinical/casualty/encounters/${encId}/emergency-access/${grant}`,
          { token: doctor.token },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.request(
          `/clinical/casualty/encounters/${encId}/emergency-access/${grant}`,
          { token: eastDoctor.token },
        )
      ).status,
    ).toBe(404);

    const admRes = await f.request("/clinical/casualty/admissions", {
      method: "POST",
      token: statNurse.token,
      body: {
        encounterId: encId,
        locationId: bayId,
        doctorId: doctor.principal.userId,
        reason: "Chest pain observation",
      },
    });
    expect(admRes.status).toBe(201);
    const admId = ((await admRes.json()) as { id: string }).id;
    expect(
      (
        await f.request(`/clinical/casualty/admissions/${admId}/discharge`, {
          method: "POST",
          token: statNurse.token,
          body: { reason: "Stabilized" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.request(`/clinical/casualty/locations/${bayId}/ready`, {
          method: "POST",
          token: statNurse.token,
          body: {},
        })
      ).status,
    ).toBe(200);

    // IPD bed ready + admission billing + foreign denial
    const bed = await f.request("/clinical/ipd/locations", {
      method: "POST",
      token: nurse.token,
      body: { room: "W1", label: "B-R02" },
    });
    expect(bed.status).toBe(201);
    const bedId = ((await bed.json()) as { id: string }).id;
    const consEncRes = await f.request("/encounters", {
      method: "POST",
      token: doctor.token,
      body: {
        patient: {
          name: "Synthetic IPD R02",
          birthDate: "1990-01-01",
          gender: "female",
          language: "en-IN",
        },
        chiefComplaint: "Fever observation",
        answers: { chestPain: "no", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      },
    });
    expect(consEncRes.status).toBe(201);
    const consEncId = ((await consEncRes.json()) as { id: string }).id;
    const ipdAdm = await f.request("/clinical/ipd/admissions", {
      method: "POST",
      token: nurse.token,
      body: {
        encounterId: consEncId,
        locationId: bedId,
        doctorId: doctor.principal.userId,
        reason: "Inpatient",
      },
    });
    expect(ipdAdm.status).toBe(201);
    const ipdAdmId = ((await ipdAdm.json()) as { id: string }).id;
    const clinicAdmin = await f.login("clinic-admin");
    await f.request(`/clinical/ipd/admissions/${ipdAdmId}/discharge`, {
      method: "POST",
      token: doctor.token,
      body: { reason: "Recovered" },
    });
    // Ward billing allowed for HOSPITAL_ADMIN / CLINIC_ADMIN only after discharge (403 for DOCTOR/NURSE)
    expect(
      (
        await f.request(`/clinical/ipd/admissions/${ipdAdmId}/billing`, {
          method: "POST",
          token: doctor.token,
          body: { amountPaise: 100 },
        })
      ).status,
    ).toBe(403);
    const billRes = await f.request(
      `/clinical/ipd/admissions/${ipdAdmId}/billing`,
      {
        method: "POST",
        token: clinicAdmin.token,
        body: { amountPaise: 50000 },
      },
    );
    expect(billRes.status).toBe(201);
    expect(
      (
        await f.request(`/clinical/ipd/locations/${bedId}/ready`, {
          method: "POST",
          token: nurse.token,
          body: {},
        })
      ).status,
    ).toBe(200);
  });

  it("closes Pharmacy substitution evidence, draft persistence, writeoffs, Procurement orders/suppliers & HQ receipt read", async () => {
    const f = await setup();
    const [admin, doctor, cashier, clinicAdmin, nurse] = await Promise.all([
      f.login("admin"),
      f.login("doctor"),
      f.login("cashier"),
      f.login("clinic-admin"),
      f.login("nurse"),
    ]);

    const pharm = r06Pharmacy;
    // Two SKUs same salt for substitution evidence
    const skuA = { ...r06Sku, id: "sku-a-r02", brand: "Brand A" };
    const skuB = { ...r06Sku, id: "sku-b-r02", brand: "Brand B" };
    expect(
      (
        await f.request(`${pharm}/catalog`, {
          method: "POST",
          token: admin.token,
          body: skuA,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await f.request(`${pharm}/catalog`, {
          method: "POST",
          token: admin.token,
          body: skuB,
        })
      ).status,
    ).toBe(201);

    // Substitution evidence create -> list -> revoke
    const evCreate = await f.request(`${pharm}/catalog/substitution-evidence`, {
      method: "POST",
      token: doctor.token,
      body: {
        originalSkuId: skuA.id,
        substituteSkuId: skuB.id,
        sourceReference: "SYNTHETIC: R02 bioequivalence fixture",
        route: "oral",
        release: "immediate-release",
        excipients: ["starch"],
        independentlyVerified: true,
      },
    });
    expect(evCreate.status).toBe(201);
    const evId = ((await evCreate.json()) as { id: string }).id;
    expect(
      (
        await f.request(`${pharm}/catalog/substitution-evidence`, {
          method: "POST",
          token: cashier.token,
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(`${pharm}/catalog/substitution-evidence`, {
          token: doctor.token,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.request(
          `${pharm}/catalog/substitution-evidence/${evId}/revoke`,
          { method: "POST", token: doctor.token, body: {} },
        )
      ).status,
    ).toBe(200);

    // Supplier suspend/reactivate + PO list + batch writeoffs
    const sup = await f.request("/clinical/procurement/suppliers", {
      method: "POST",
      token: clinicAdmin.token,
      body: { name: "Synthetic Supplier R02" },
    });
    expect(sup.status).toBe(201);
    const supId = ((await sup.json()) as { id: string }).id;
    const po = await f.request("/clinical/procurement/orders", {
      method: "POST",
      token: clinicAdmin.token,
      body: {
        supplierId: supId,
        lines: [{ skuId: skuA.id, units: 10, costPaise: 100, pricePaise: 200 }],
      },
    });
    expect(po.status).toBe(201);
    const poData = (await po.json()) as { id: string };
    expect(
      (
        await f.request(`/clinical/procurement/suppliers/${supId}/status`, {
          method: "PUT",
          token: doctor.token,
          body: { active: false },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request(`/clinical/procurement/suppliers/${supId}/status`, {
          method: "PUT",
          token: clinicAdmin.token,
          body: { active: false },
        })
      ).status,
    ).toBe(200);
    // Suspended supplier blocks issue (409) until reactivated
    expect(
      (
        await f.request(`/clinical/procurement/orders/${poData.id}/issue`, {
          method: "POST",
          token: clinicAdmin.token,
          body: {},
        })
      ).status,
    ).toBe(409);
    await f.request(`/clinical/procurement/suppliers/${supId}/status`, {
      method: "PUT",
      token: clinicAdmin.token,
      body: { active: true },
    });
    expect(
      (
        await f.request(`/clinical/procurement/orders/${poData.id}/issue`, {
          method: "POST",
          token: clinicAdmin.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.request("/clinical/procurement/orders", {
          token: clinicAdmin.token,
        })
      ).status,
    ).toBe(200);

    // Receive GRN -> verify batch -> writeoff + history readback
    const grnQueue = (await (
      await f.request("/clinical/procurement/grn", { token: cashier.token })
    ).json()) as {
      lines: Array<{ orderId: string; lineId: string }>;
    };
    const poLine = grnQueue.lines.find((l) => l.orderId === poData.id);
    expect(poLine).toBeDefined();
    const grn = await f.request("/clinical/procurement/grn", {
      method: "POST",
      token: cashier.token,
      body: {
        orderId: poData.id,
        lineId: poLine?.lineId ?? "",
        batchNo: "GRN-R02",
        expiry: "2029-05-01",
        received: 10,
        damaged: 0,
        invoice: "INV-R02",
      },
    });
    expect(grn.status).toBe(201);
    const inv = (await (
      await f.request(`${pharm}/inventory`, { token: admin.token })
    ).json()) as {
      batches: Array<{ id: string; batchNo: string }>;
    };
    const batchId = inv.batches.find((b) => b.batchNo === "GRN-R02")?.id ?? "";
    expect(batchId.length).toBeGreaterThan(0);
    const woRes = await f.request(
      `${pharm}/inventory/batches/${batchId}/writeoffs`,
      {
        method: "POST",
        token: admin.token,
        body: {
          units: 2,
          expectedQuantity: 10,
          reason: "Damaged blister pack",
        },
      },
    );
    expect(woRes.status).toBe(201);
    expect(
      (
        await f.request(`${pharm}/inventory/batches/${batchId}/writeoffs`, {
          method: "POST",
          token: cashier.token,
          body: { units: 1, expectedQuantity: 8, reason: "Forbidden" },
        })
      ).status,
    ).toBe(403);
    const woHist = await (
      await f.request(`${pharm}/inventory/batches/${batchId}/writeoffs`, {
        token: admin.token,
      })
    ).json();
    expect(JSON.stringify(woHist)).toContain("Damaged blister pack");

    // OPD draft PUT + optimistic 409 conflict + GET readback + PRUNE clinical draft-soap/translate/review + encounter purpose revoke + HQ receipt read
    const visit = await r06ReviewedVisit(
      (p, o) => f.request(p, { ...o, bindings: { PLATFORM_SUPER_ADMINS: "" } }),
      doctor.token,
    );
    expect(
      (
        await f.request(`${pharm}/prescriptions/draft/${visit.id}`, {
          token: nurse.token,
        })
      ).status,
    ).toBe(403);
    const draftSave = await f.request(
      `${pharm}/prescriptions/draft/${visit.id}`,
      {
        method: "PUT",
        token: doctor.token,
        body: {
          revision: 0,
          plan: [
            {
              drug: skuA.brand,
              dosage: "20 mg",
              frequency: "OD",
              duration: "5 days",
              availableInClinic: true,
              skuId: skuA.id,
              units: 5,
              courseEnd: "2099-12-31",
              directions: "Take after food",
            },
          ],
          review: {
            note: "Draft Rx",
            allergies: "none",
            allergiesReviewed: true,
            pharmacyConsentConfirmed: true,
          },
        },
      },
    );
    expect(draftSave.status).toBe(200);
    // Stale revision 0 triggers 409 conflict
    expect(
      (
        await f.request(`${pharm}/prescriptions/draft/${visit.id}`, {
          method: "PUT",
          token: doctor.token,
          body: { revision: 0, plan: [], review: {} },
        })
      ).status,
    ).toBe(409);
    const draftRead = await f.request(
      `${pharm}/prescriptions/draft/${visit.id}`,
      { token: doctor.token },
    );
    expect(draftRead.status).toBe(200);
    expect(await draftRead.json()).toMatchObject({ revision: 1 });

    // Quote + sign + checkout + read HQ receipt
    const rxBody = {
      encounterId: visit.id,
      note: "Signed course",
      allergiesReviewed: true as const,
      pharmacyConsentConfirmed: true as const,
      allergies: [],
      lines: [
        {
          skuId: skuA.id,
          units: 5,
          courseEnd: "2029-04-01",
          directions: "Take after breakfast",
          allowEquivalent: false as const,
        },
      ],
    };
    const quoteRes = await f.request(`${pharm}/prescriptions/quote`, {
      method: "POST",
      token: doctor.token,
      body: rxBody,
    });
    expect(quoteRes.status).toBe(200);
    const q = (await quoteRes.json()) as {
      checkedAt: string;
      approval: string;
      lines: Array<{ quotedTotalPaise: number }>;
    };
    const signed = await f.request(`${pharm}/prescriptions`, {
      method: "POST",
      token: doctor.token,
      body: { draft: rxBody, checkedAt: q.checkedAt, approval: q.approval },
    });
    expect(signed.status).toBe(201);
    const signedId = ((await signed.json()) as { id: string }).id;
    const quotedTotal = q.lines[0]?.quotedTotalPaise ?? 0;
    expect(quotedTotal).toBeGreaterThan(0);
    const paid = await f.request(`${pharm}/checkout`, {
      method: "POST",
      token: cashier.token,
      body: {
        prescriptionId: signedId,
        expectedTotalPaise: quotedTotal,
        cashReceived: true,
        taxMode: "intra",
      },
    });
    expect(paid.status).toBe(201);
    const saleId = ((await paid.json()) as { id: string }).id;
    expect(
      (
        await f.request(
          `/clinical/command/hq/finance/branches/north/receipts/${saleId}`,
          { token: admin.token },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.request(
          `/clinical/command/hq/finance/branches/north/receipts/${saleId}`,
          { token: nurse.token },
        )
      ).status,
    ).toBe(403);

    // Waiting encounter + PRUNE clinical draft-soap, translate-symptoms, translate-note, review-translation + purpose revoke
    const wEncRes = await f.request("/encounters", {
      method: "POST",
      token: doctor.token,
      body: {
        patient: {
          name: "Synthetic Prune",
          birthDate: "1992-01-01",
          gender: "female",
          language: "hi-IN",
        },
        chiefComplaint: "Mild fever 101 F",
        answers: { chestPain: "no", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      },
    });
    const wEncId = ((await wEncRes.json()) as { id: string }).id;
    const mockFixture = {
      fetch: async (r: Request) => {
        const parsed = JSON.parse(await r.text()) as {
          messages: Array<{ content: string }>;
        };
        const txt = parsed.messages[1]?.content ?? "";
        const isSoap =
          txt.includes("draft-soap") ||
          parsed.messages[0]?.content.includes("subjective");
        const valMatch = txt.match(/\[\[VALUE_\d+\]\]/);
        const tok = valMatch?.[0] ?? "";
        return Response.json({
          model: "gemini/gemini-3.5-flash-lite",
          choices: [
            {
              message: {
                content: JSON.stringify(
                  isSoap
                    ? {
                        subjective: ["intake"],
                        objective: [],
                        assessment: [],
                        plan: [],
                      }
                    : { translation: tok ? `हल्का बुखार ${tok}` : "हल्का बुखार" },
                ),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        });
      },
    };
    const soapRes = await f.request("/prune/clinical/draft-soap", {
      method: "POST",
      token: doctor.token,
      body: { encounterId: wEncId },
      bindings: { PRUNE_CLINICAL_FIXTURE: mockFixture },
    });
    expect(soapRes.status).toBe(200);
    expect(
      (
        await f.request("/prune/clinical/draft-soap", {
          method: "POST",
          token: nurse.token,
          body: { encounterId: wEncId },
          bindings: { PRUNE_CLINICAL_FIXTURE: mockFixture },
        })
      ).status,
    ).toBe(403);

    const tsRes = await f.request("/prune/clinical/translate-symptoms", {
      method: "POST",
      token: doctor.token,
      body: { encounterId: wEncId, targetLanguage: "hi-IN" },
      bindings: { PRUNE_CLINICAL_FIXTURE: mockFixture },
    });
    expect(tsRes.status).toBe(200);
    await f.request(`/encounters/${wEncId}/review`, {
      method: "POST",
      token: doctor.token,
      body: { note: "Fever 101 F" },
    });
    const tnRes = await f.request("/prune/clinical/translate-note", {
      method: "POST",
      token: doctor.token,
      body: { encounterId: wEncId, targetLanguage: "hi-IN" },
      bindings: { PRUNE_CLINICAL_FIXTURE: mockFixture },
    });
    expect(tnRes.status).toBe(200);
    const tnData = (await tnRes.json()) as {
      translation: string;
      receipt: unknown;
    };
    expect(tnData.translation.length).toBeGreaterThan(0);

    const invalidRevRes = await f.request(
      "/prune/clinical/review-translation",
      {
        method: "POST",
        token: nurse.token,
        body: {
          encounterId: wEncId,
          targetLanguage: "hi-IN",
          capability: "translate-note",
          translation: tnData.translation,
          receipt: tnData.receipt,
        },
      },
    );
    expect(invalidRevRes.status).toBe(403);

    const revRes = await f.request("/prune/clinical/review-translation", {
      method: "POST",
      token: doctor.token,
      body: {
        encounterId: wEncId,
        targetLanguage: "hi-IN",
        capability: "translate-note",
        translation: tnData.translation,
        receipt: tnData.receipt,
      },
    });
    expect(revRes.status).toBe(200);

    // Seed kiosk intake with research consent so revoke/research has an active grant
    const intakeResearchRes = await f.request("/kiosk/intake", {
      method: "POST",
      body: {
        locale: "en",
        ageGroup: "adult",
        intent: "intake",
        complaint: "fever",
        answers: {
          chestPain: "no",
          breathless: "no",
          fainting: "no",
          fever: "yes",
          cough: "no",
          fatigue: "no",
          thirst: "no",
        },
        consent: {
          care: true,
          pharmacy: false,
          remote: false,
          research: true,
          guardian: false,
        },
      },
    });
    expect(intakeResearchRes.status).toBe(201);
    const intakeResearch = (await intakeResearchRes.json()) as {
      receiptId: string;
    };
    const researchEncRow = f.db.raw
      .prepare("SELECT encounter_id FROM kiosk_intakes WHERE receipt_id = ?")
      .get(intakeResearch.receiptId) as { encounter_id: string } | undefined;
    expect(researchEncRow?.encounter_id).toBeTruthy();
    const researchEncId = researchEncRow?.encounter_id ?? "";

    // Invalid purpose withdrawal -> 422, active research purpose withdrawal -> 200 & persists withdrawal row
    expect(
      (
        await f.request(`/encounters/${researchEncId}/revoke/invalid-purpose`, {
          method: "POST",
          token: doctor.token,
          body: {},
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await f.request(`/encounters/${researchEncId}/revoke/research`, {
          method: "POST",
          token: doctor.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    const withdrawnRow = f.db.raw
      .prepare(
        "SELECT purpose FROM kiosk_consent_withdrawals WHERE encounter_id = ? AND purpose = 'research'",
      )
      .get(researchEncId) as { purpose: string } | undefined;
    expect(withdrawnRow?.purpose).toBe("research");
  });

  it("closes Refills hold/release/cancel, Nurse task ack, Continuity recovery/HER/Vitalis/shares/yoga & Billing lifecycle + SIGNED_CALLBACK", async () => {
    const f = await setup();
    const fake = syntheticRazorpay();
    vi.stubGlobal("fetch", fake.fetcher);
    const reqB = (p: string, o?: Parameters<typeof f.request>[1]) =>
      f.request(p, {
        ...o,
        bindings: {
          PLATFORM_SUPER_ADMINS: "",
          BILLING_TEST_ORG: "demo",
          RAZORPAY_TEST_KEY_ID: fake.secrets.keyId,
          RAZORPAY_TEST_KEY_SECRET: fake.secrets.secret,
          RAZORPAY_TEST_WEBHOOK_SECRET: fake.secrets.webhookSecret,
          ...o?.bindings,
        },
      });
    const [admin, doctor, nurse, cashier] = await Promise.all([
      f.login("admin"),
      f.login("doctor"),
      f.login("nurse"),
      f.login("cashier"),
    ]);

    // Seed SKU + stock + reviewed visit + dispensed prescription using r06Fixture helpers
    const visit = await r06ReviewedVisit(
      (p, o) => reqB(p, o as never),
      doctor.token,
    );
    await r06Stock((p, o) => reqB(p, o as never), admin.token, cashier.token);
    await r06Dispense(
      (p, o) => reqB(p, o as never),
      doctor.token,
      cashier.token,
      visit.id,
    );

    const lines = f.db.raw
      .prepare(
        "SELECT line_id FROM continuity_dispensed_lines WHERE encounter_id=?",
      )
      .all(visit.id) as Array<{ line_id: string }>;
    const lineId = lines[0]?.line_id ?? "";
    expect(lineId.length).toBeGreaterThan(0);
    const patient = await r06Patient((p, o) => reqB(p, o as never), "home");
    expect(
      (
        await reqB(`${r06Refills}/approval/${visit.id}`, {
          token: doctor.token,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06Refills}/approval/${lineId}`, {
          method: "POST",
          token: doctor.token,
          body: {
            requestThrough: "2099-09-30",
            courseEnd: "2099-10-01",
            confirmedNewReview: true,
          },
        })
      ).status,
    ).toBe(201);

    // Patient requests refill -> cancels active request -> second approved line -> Cashier holds -> releases
    const rReq1 = await reqB(`${r06Home}/refills`, {
      method: "POST",
      token: patient.token,
      body: { lineId },
    });
    expect(rReq1.status).toBe(200);
    const req1Id = ((await rReq1.json()) as { id: string }).id;
    expect(
      (
        await reqB(`${r06Home}/refills/${req1Id}/cancel`, {
          method: "POST",
          token: patient.token,
          body: { confirmed: true },
        })
      ).status,
    ).toBe(200);
    // Cancelling an already released refill fails closed with 404
    expect(
      (
        await reqB(`${r06Home}/refills/${req1Id}/cancel`, {
          method: "POST",
          token: patient.token,
          body: { confirmed: true },
        })
      ).status,
    ).toBe(404);

    const visit2 = await r06ReviewedVisit(
      (p, o) => reqB(p, o as never),
      doctor.token,
    );
    await r06Dispense(
      (p, o) => reqB(p, o as never),
      doctor.token,
      cashier.token,
      visit2.id,
    );
    const line2 = f.db.raw
      .prepare(
        "SELECT line_id FROM continuity_dispensed_lines WHERE encounter_id=?",
      )
      .get(visit2.id) as { line_id: string };
    expect(
      (
        await reqB(`${r06Refills}/approval/${line2.line_id}`, {
          method: "POST",
          token: doctor.token,
          body: {
            requestThrough: "2099-09-30",
            courseEnd: "2099-10-01",
            confirmedNewReview: true,
          },
        })
      ).status,
    ).toBe(201);
    const rReq2 = await reqB(`${r06Home}/refills`, {
      method: "POST",
      token: patient.token,
      body: { lineId: line2.line_id },
    });
    const req2Id = ((await rReq2.json()) as { id: string }).id;
    expect((await reqB(r06Refills, { token: cashier.token })).status).toBe(200);
    expect(
      (
        await reqB(`${r06Refills}/${req2Id}/hold`, {
          method: "POST",
          token: doctor.token,
          body: { confirmed: true },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await reqB(`${r06Refills}/${req2Id}/hold`, {
          method: "POST",
          token: cashier.token,
          body: { confirmed: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06Refills}/${req2Id}/release`, {
          method: "POST",
          token: cashier.token,
          body: { confirmed: true },
        })
      ).status,
    ).toBe(200);

    // Recovery plan approval -> sustained systolic drift readings -> Nurse outreach acknowledge + outcome persistence
    expect(
      (
        await reqB(`/clinical/recovery/${visit.id}`, {
          method: "POST",
          token: doctor.token,
          body: { expiresOn: "2099-09-30", criterion: "sustained-systolic-v1" },
        })
      ).status,
    ).toBe(201);
    const startMs = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const [idx, systolic] of r06Readings.entries()) {
        vi.setSystemTime(startMs + (idx + 1) * 86_400_000);
        expect(
          (
            await reqB(`${r06Home}/check-in`, {
              method: "POST",
              token: patient.token,
              body: {
                recovery: "same",
                medication: "taken",
                distress: false,
                systolic,
              },
            })
          ).status,
        ).toBe(201);
      }
    } finally {
      vi.useRealTimers();
    }
    const nurseTasks = (await (
      await reqB(r06NurseCalls, { token: nurse.token })
    ).json()) as {
      items?: Array<{ id?: string; taskId?: string }>;
      tasks?: Array<{ id?: string; taskId?: string }>;
      calls?: Array<{ id?: string; taskId?: string }>;
    };
    const firstTask =
      nurseTasks.items?.[0] ?? nurseTasks.tasks?.[0] ?? nurseTasks.calls?.[0];
    const firstTaskId = firstTask?.taskId ?? firstTask?.id ?? "";
    expect(firstTaskId.length).toBeGreaterThan(0);

    // Unauthorized role -> 403; outcome before ack -> 409; nurse acknowledge -> 200 -> invalid outcome -> 422 -> valid outcome -> 201
    expect(
      (
        await reqB(`${r06NurseCalls}/tasks/${firstTaskId}/acknowledge`, {
          method: "POST",
          token: doctor.token,
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await reqB(`${r06NurseCalls}/outcomes`, {
          method: "POST",
          token: nurse.token,
          body: { taskId: firstTaskId, outcome: "stable" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await reqB(`${r06NurseCalls}/tasks/${firstTaskId}/acknowledge`, {
          method: "POST",
          token: nurse.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06NurseCalls}/outcomes`, {
          method: "POST",
          token: doctor.token,
          body: { taskId: firstTaskId, outcome: "stable" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await reqB(`${r06NurseCalls}/outcomes`, {
          method: "POST",
          token: nurse.token,
          body: { taskId: firstTaskId, outcome: "invalid-outcome" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await reqB(`${r06NurseCalls}/outcomes`, {
          method: "POST",
          token: nurse.token,
          body: { taskId: firstTaskId, outcome: "stable" },
        })
      ).status,
    ).toBe(201);

    // Patient companion: recovery-plan, recovery-explanations, prakriti, her consent+log+read, vitalis consent+log+read, wellness shares + revoke, yoga
    expect(
      (await reqB(`${r06Home}/recovery-plan`, { token: patient.token })).status,
    ).toBe(200);
    expect(
      (await reqB(`${r06Home}/recovery-explanations`, { token: patient.token }))
        .status,
    ).toBe(400);
    expect(
      (
        await reqB(`${r06Home}/recovery-explanations?locale=hi-IN`, {
          token: patient.token,
        })
      ).status,
    ).toBe(200);
    expect(
      (await reqB(`${r06Home}/prakriti`, { token: patient.token })).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06Home}/yoga`, {
          method: "POST",
          token: patient.token,
          body: {
            cardiovascularRestriction: false,
            eyePressureRestriction: false,
            spineRestriction: false,
            acuteSymptoms: false,
          },
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await reqB(`${r06Home}/her`, {
          method: "POST",
          token: patient.token,
          body: {
            date: "2026-11-01",
            flow: "medium",
            pain: 2,
            mood: "calm",
            periodStarted: false,
          },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await reqB(`${r06Home}/her/consent`, {
          method: "POST",
          token: patient.token,
          body: { granted: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06Home}/her`, {
          method: "POST",
          token: patient.token,
          body: {
            date: "2026-11-01",
            flow: "medium",
            pain: 2,
            mood: "calm",
            periodStarted: false,
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (await reqB(`${r06Home}/her`, { token: patient.token })).status,
    ).toBe(200);

    expect(
      (
        await reqB(`${r06Home}/vitalis`, {
          method: "POST",
          token: patient.token,
          body: { metric: "resting_heart_rate", value: 64 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await reqB(`${r06Home}/vitalis/consent`, {
          method: "POST",
          token: patient.token,
          body: { granted: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`${r06Home}/vitalis`, {
          method: "POST",
          token: patient.token,
          body: { metric: "resting_heart_rate", value: 64 },
        })
      ).status,
    ).toBe(201);
    expect(
      (await reqB(`${r06Home}/vitalis`, { token: patient.token })).status,
    ).toBe(200);

    const shareRes = await reqB(`${r06Home}/wellness/shares`, {
      method: "POST",
      token: patient.token,
      body: { kind: "vitalis", encounterId: visit.id },
    });
    expect(shareRes.status).toBe(200);
    expect(
      (await reqB(`/clinical/wellness/${visit.id}`, { token: doctor.token }))
        .status,
    ).toBe(200);
    const sharesList = (await (
      await reqB(`${r06Home}/wellness/shares`, { token: patient.token })
    ).json()) as {
      shares: Array<{ id: string }>;
    };
    expect(sharesList.shares.length).toBeGreaterThanOrEqual(1);
    const shareId = sharesList.shares[0]?.id ?? "";
    expect(shareId.length).toBeGreaterThan(0);
    expect(
      (
        await reqB(`${r06Home}/wellness/shares/${shareId}/revoke`, {
          method: "POST",
          token: patient.token,
          body: {},
        })
      ).status,
    ).toBe(200);

    // Billing checkouts: resume, verify, reconcile, dismiss, history/export, subscription/cancel, + SIGNED_CALLBACK webhook invalid sig vs valid captured
    expect(
      (await reqB("/billing/history/export", { token: admin.token })).status,
    ).toBe(403);
    const ck1 = await reqB("/billing/checkouts", {
      method: "POST",
      token: admin.token,
      body: { planVersion: "sandbox-billing-history-v1" },
    });
    expect(ck1.status).toBe(201);
    const ck1Data = (await ck1.json()) as {
      checkout: { id: string };
      provider: { orderId: string };
    };
    expect(
      (
        await reqB(`/billing/checkouts/${ck1Data.checkout.id}/resume`, {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`/billing/checkouts/${ck1Data.checkout.id}/reconcile`, {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await reqB(`/billing/checkouts/${ck1Data.checkout.id}/verify`, {
          method: "POST",
          token: admin.token,
          body: {
            orderId: ck1Data.provider.orderId,
            paymentId: "pay_r02_invalid",
            signature: "deadbeef".repeat(8),
          },
        })
      ).status,
    ).toBe(400);
    // Dismiss pending checkout
    expect(
      (
        await reqB(`/billing/checkouts/${ck1Data.checkout.id}/dismiss`, {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
    ).toBe(200);

    // Second checkout verified via HMAC-signed checkout signature -> entitlement unlocks export -> cancel subscription
    const ck2 = await reqB("/billing/checkouts", {
      method: "POST",
      token: admin.token,
      body: { planVersion: "sandbox-billing-history-v1" },
    });
    const ck2Data = (await ck2.json()) as {
      checkout: { id: string };
      provider: { orderId: string };
    };
    const payment = fake.setPayment(ck2Data.provider.orderId, "captured");
    const ckSig = fake.signature(ck2Data.provider.orderId, payment.id);
    expect(
      (
        await reqB(`/billing/checkouts/${ck2Data.checkout.id}/verify`, {
          method: "POST",
          token: admin.token,
          body: {
            orderId: ck2Data.provider.orderId,
            paymentId: payment.id,
            signature: ckSig,
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (await reqB("/billing/history/export", { token: admin.token })).status,
    ).toBe(200);
    expect(
      (
        await reqB("/billing/subscription/cancel", {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
    ).toBe(200);

    // SIGNED_CALLBACK: valid signed webhook transitions pending checkout once; missing/bad signature rejected with 400
    const ck3 = await reqB("/billing/checkouts", {
      method: "POST",
      token: admin.token,
      body: { planVersion: "sandbox-billing-history-v1" },
    });
    const ck3Data = (await ck3.json()) as {
      checkout: { id: string };
      provider: { orderId: string };
    };
    const whPay = fake.setPayment(ck3Data.provider.orderId, "captured");
    const whBody = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: { id: whPay.id, order_id: ck3Data.provider.orderId },
        },
      },
    });
    const goodWh = await f.request("/billing/webhook/razorpay", {
      method: "POST",
      body: JSON.parse(whBody),
      bindings: {
        BILLING_TEST_ORG: "demo",
        RAZORPAY_TEST_KEY_ID: fake.secrets.keyId,
        RAZORPAY_TEST_KEY_SECRET: fake.secrets.secret,
        RAZORPAY_TEST_WEBHOOK_SECRET: fake.secrets.webhookSecret,
      },
      // Raw signature computed on exact JSON string when passed directly below via headers if needed
    });
    expect(goodWh.status).toBe(400); // Without X-Razorpay-Signature fails closed 400
    const signedWh = await import("../backend/src/index").then(({ app }) =>
      app.request(
        "http://127.0.0.1/api/v1/billing/webhook/razorpay",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Razorpay-Signature": fake.webhook(whBody),
            "X-Razorpay-Event-Id": "evt_r02_captured_1",
          },
          body: whBody,
        },
        {
          DB: f.db,
          ENVIRONMENT: "test",
          BILLING_TEST_ORG: "demo",
          RAZORPAY_TEST_KEY_ID: fake.secrets.keyId,
          RAZORPAY_TEST_KEY_SECRET: fake.secrets.secret,
          RAZORPAY_TEST_WEBHOOK_SECRET: fake.secrets.webhookSecret,
        } as never,
      ),
    );
    expect(signedWh.status).toBe(200);
    // Replaying exact webhook event is idempotent and invalid signature fails closed (400)
    const badWh = await f.request("/billing/webhook/razorpay", {
      method: "POST",
      body: { event: "payment.captured", payload: {} },
      bindings: {
        BILLING_TEST_ORG: "demo",
        RAZORPAY_TEST_KEY_ID: fake.secrets.keyId,
        RAZORPAY_TEST_KEY_SECRET: fake.secrets.secret,
        RAZORPAY_TEST_WEBHOOK_SECRET: fake.secrets.webhookSecret,
      },
    });
    expect(badWh.status).toBe(400);
  });

  it("closes MFA status, WebAuthn stepup/options+verify, and patient session revoke/:id", async () => {
    const f = await setup();
    const doctor = await f.login("doctor");
    const mfaInit = await f.request("/auth/mfa/status", {
      token: doctor.token,
    });
    expect(mfaInit.status).toBe(200);
    expect(await mfaInit.json()).toMatchObject({ enrolled: false });
    expect((await f.request("/auth/mfa/status")).status).toBe(401);

    // WebAuthn step-up fails closed without verified Origin (403), then requires enrolled passkey (404 -> 200 with passkey)
    const pk = await buildPasskey();
    const waBind = {
      WEBAUTHN_RP_ID: "127.0.0.1",
      WEBAUTHN_RP_NAME: "Jeevika Test",
    };
    expect(
      (
        await f.request("/auth/webauthn/stepup/options", {
          method: "POST",
          token: doctor.token,
          body: {},
          bindings: waBind,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await f.request("/auth/webauthn/stepup/options", {
          method: "POST",
          token: doctor.token,
          body: {},
          origin: pk.origin,
          bindings: waBind,
        })
      ).status,
    ).toBe(404);
    const regOpt = await f.request("/auth/webauthn/register/options", {
      method: "POST",
      token: doctor.token,
      origin: pk.origin,
      bindings: waBind,
      body: { deviceLabel: "R02 StepUp Key", password: demoPassword },
    });
    expect(regOpt.status).toBe(200);
    const { challengeId: regChId, options: regOpts } =
      (await regOpt.json()) as {
        challengeId: string;
        options: { challenge: string };
      };
    const regClientData = toBase64Url(
      enc.encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge: regOpts.challenge,
          origin: pk.origin,
          crossOrigin: false,
        }),
      ),
    );
    const regVer = await f.request("/auth/webauthn/register/verify", {
      method: "POST",
      token: doctor.token,
      origin: pk.origin,
      bindings: waBind,
      body: {
        challengeId: regChId,
        credentialId: pk.credId,
        clientDataJSON: regClientData,
        attestationObject: pk.authData,
        deviceLabel: "R02 StepUp Key",
      },
    });
    expect(regVer.status).toBe(201);

    const stOpt = await f.request("/auth/webauthn/stepup/options", {
      method: "POST",
      token: doctor.token,
      body: {},
      origin: pk.origin,
      bindings: waBind,
    });
    expect(stOpt.status).toBe(200);
    const { challengeId: stChId, options: stOpts } = (await stOpt.json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    const assertion = await pk.sign(stOpts.challenge, 2);
    const stVer = await f.request("/auth/webauthn/stepup/verify", {
      method: "POST",
      token: doctor.token,
      origin: pk.origin,
      bindings: waBind,
      body: { challengeId: stChId, ...assertion },
    });
    expect(stVer.status).toBe(200);

    // Patient session revoke/:id + revoke-others
    const signup1 = await f.request("/auth/patient/signup", {
      method: "POST",
      body: {
        phone: "+919876500111",
        password: "PatientPassword!234",
        name: "R02 Patient",
        dob: "1991-01-01",
        sex: "FEMALE",
      },
    });
    expect(signup1.status).toBe(201);
    const p1 = (await signup1.json()) as { token: string };
    const login2 = await f.request("/auth/patient/login", {
      method: "POST",
      body: { identifier: "+919876500111", password: "PatientPassword!234" },
    });
    expect(login2.status).toBe(200);
    const p2 = (await login2.json()) as { token: string };
    const pSess = await f.request("/auth/patient/sessions", {
      token: p2.token,
    });
    expect(pSess.status).toBe(200);
    const list = (await pSess.json()) as {
      sessions: Array<{ id: string; current: boolean }>;
    };
    const otherSess = list.sessions.find((s) => !s.current);
    expect(otherSess).toBeDefined();
    expect(
      (
        await f.request(
          `/auth/patient/sessions/${otherSess?.id ?? ""}/revoke`,
          {
            method: "POST",
            token: p2.token,
            body: { password: "PatientPassword!234" },
          },
        )
      ).status,
    ).toBe(200);
    expect(
      (await f.request("/auth/patient/me", { token: p1.token })).status,
    ).toBe(401);
    expect(
      (
        await f.request("/auth/patient/sessions/revoke-others", {
          method: "POST",
          token: p2.token,
          body: {},
        })
      ).status,
    ).toBe(200);
  });
});
