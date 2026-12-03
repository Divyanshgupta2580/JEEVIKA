<div align="center">

<img src="frontend/website/public/assets/logo-jeevika.png" alt="JEEVIKA (जीविका) Logo" width="120" />

<h1>JEEVIKA (जीविका)</h1>
<h3>Care Stays Connected.</h3>

<p>
  <strong>Algorithms Decide. AI Translates. Humans Authorize. Decisions Stay Accountable.</strong>
</p>

<p>
  A multi-tenant healthcare operations platform uniting multilingual patient intake, doctor OPD consultations, inpatient &amp; casualty care, FEFO pharmacy dispensing, integer-paise accounting, and at-home recovery tracking in one consent-controlled Patient Thread.
</p>

<img src="docs/images/banner-jeevika.png" alt="JEEVIKA — Connected Clinical Care, Built to Endure" width="100%" />

<br />

[![Live Demo](https://img.shields.io/badge/Live%20Demo-jeevika--beta.vercel.app-047C61?logo=vercel&logoColor=white)](https://jeevika-beta.vercel.app/)
[![CI](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/ci.yml/badge.svg)](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/ci.yml)
[![Security](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/security.yml/badge.svg)](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/security.yml)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers%20%7C%20D1%20%7C%20Assets-F38020?logo=cloudflare&logoColor=white)](backend/wrangler.jsonc)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-Strict%20Mode-3178C6?logo=typescript&logoColor=white)](package.json)
[![React 18](https://img.shields.io/badge/Web-React%2018%20%2B%20Vite-149ECA?logo=react&logoColor=white)](frontend/website)
[![Flutter](https://img.shields.io/badge/Mobile-Flutter%20%2F%20Dart-02569B?logo=flutter&logoColor=white)](frontend/app)
[![Hono API](https://img.shields.io/badge/API-Hono%204%20%7C%20Node%20%3E%3D%2022.13-E36002?logo=hono&logoColor=white)](backend)

[Live Demo](https://jeevika-beta.vercel.app/) · [The Problem](#the-healthcare-problem) · [Product Overview](#product-overview) · [Visual Walkthrough](#visual-walkthrough) · [Algorithms](#mathematical-engineering) · [AI Governance](#ai-governance) · [Tech Stack](#technology-stack) · [Architecture](#system-architecture) · [Security](#security-and-privacy) · [Run Locally](#local-setup)

<br />

<img src="docs/images/continuity-loop.svg" alt="Care continuum: intake, consultation, emergency, inpatient, pharmacy, at home, review" width="100%" />

</div>

> [!IMPORTANT]
> **Project status: engineering, clinical governance, and operational prototype.** Screen data, telemetry, and benchmark fixtures use synthetic patients and measurements. Local development uses SQLite WAL; edge builds target Cloudflare Workers + D1. Research modules (CBC, BreathSense X) carry no diagnostic clearance. Do not upload real patient records or PHI. See [Current Progress](docs/PROGRESS.md) · [PRD](docs/PRD.md) · [Deployment Boundaries](docs/DEPLOYMENT.md).

---

<a id="the-healthcare-problem"></a>
## The healthcare problem

Healthcare delivery routinely fractures at four organizational handoffs, causing lost context, unsafe dispensing, and preventable deterioration:

| Broken Handoff | What Fails in Practice | How JEEVIKA Preserves Continuity |
|---|---|---|
| **1. Patient Intake → Doctor** | Walk-in patients face language barriers; unstructured intake notes fail to surface red-flag symptoms before consultation. | Multilingual audio-guided kiosk (`/#/kiosk`) + deterministic **Triage Sentinel** Bayesian questioning and immediate `STAT` red-flag escalation. |
| **2. Doctor → Pharmacy** | Prescriptions are written blind to real-time shelf stock, expiry dates, allergies, and generic bioequivalence. | **Rx-to-Shelf** constraint solver validates salt/strength/form, allergy blocks, 14-day post-course expiry margin, and **FEFO** batch picking. |
| **3. Pharmacy → Home** | Patients leave with paper slips, unclear dosing schedules, and no structured adherence or wellness guidance. | Consent-controlled **Patient Thread** (`/#/app/home/thread`) syncs active prescriptions, vernacular instructions, HER, and Vitalis toolkits. |
| **4. Home → Clinic** | Post-discharge warning signs go unnoticed until an acute emergency; clinics lack proactive refill and outreach queues. | **Drift Radar** (Median/MAD + one-sided CUSUM) and **ThreadPulse** surface deterioration and depletion risk directly to the **Nurse Call Queue**. |

---

<a id="product-overview"></a>
## Product overview

JEEVIKA is a unified, multi-tenant healthcare operating platform—not a standalone hospital dashboard or generative chatbot. Every role operates on shared, Zod-validated contracts (`packages/shared`) and deterministic engines (`packages/engine`), while AI models are strictly confined to translation, speech, and redacted formatting under clinician authorization.

### Value across every healthcare role

- **Patients:** Self-service 9-language kiosk check-in, QR triage tokens, longitudinal Health Thread, daily recovery check-ins, HER women's health, and Vitalis healthspan tracking.
- **Doctors:** Unified OPD Cockpit (`/#/app/doctor`), speech-to-SOAP scribe, clinical safety alerts, AYUSH integrative documentation (`/#/app/ayush`), and research-only CBC scoring.
- **Nurses:** Inpatient Ward (`/#/app/ipd`) bed census, Casualty & STAT triage (`/#/app/casualty`), bedside SOS Code Blue cascade, and outbound **Nurse Call Queue** (`/#/app/nurse-calls`).
- **Pharmacists:** Prescription-to-shelf **Pharmacy POS** (`/#/app/pos`), FEFO batch allocation (`/#/app/inventory`), Jan Aushadhi generic substitution, and Goods Receipt Notes (`/#/app/procurement`).
- **Hospital & Clinic Administrators:** Multi-clinic **Command Center** (`/#/app/command`), staff roster & equipment management, subscription billing, and double-entry integer-paise **CA Financial Suite** (`/#/app/ca`).
- **Healthcare Organizations:** Strict `org_id` tenant scoping, RBAC/contextual route guards, auditable provenance, and governed AI gateway controls (**PRUNE** & **MARITIME**).

### Connected patient journey

```mermaid
sequenceDiagram
  autonumber
  actor Patient as Walk-in / Home Patient
  participant Kiosk as 9-Language Kiosk
  participant Sentinel as Triage Sentinel (Engine)
  participant Doctor as Doctor OPD Cockpit
  participant Pharmacy as Pharmacy POS (FEFO)
  participant Home as Patient Thread & Drift Radar
  participant Nurse as Nurse Call Queue

  Patient->>Kiosk: Selects language & grants care consent
  Kiosk->>Sentinel: Evaluates symptom vector
  Sentinel-->>Kiosk: Adaptive questions / red-flag check
  Kiosk-->>Patient: Issues QR Triage Token (or STAT alert)
  Kiosk->>Doctor: Transfers structured intake & provenance
  Doctor->>Doctor: Reviews vitals, SOAP notes & safety alerts
  Doctor->>Pharmacy: Signs prescription (integer-paise / generic rules)
  Pharmacy->>Pharmacy: Rx-to-Shelf validates allergy, expiry & FEFO batch
  Pharmacy-->>Patient: Dispenses medication + balanced ledger receipt
  Patient->>Home: Logs daily recovery check-ins & vitals
  Home->>Home: Drift Radar (CUSUM) + ThreadPulse evaluate risk
  Home-->>Nurse: Flags deterioration or refill depletion for outreach
```

---

<a id="visual-walkthrough"></a>
## Complete visual product walkthrough

All screenshots below were captured directly from the running JEEVIKA web application at `1440×900` (desktop) and `390×844` (mobile) using synthetic patient and facility fixtures.

### 1. Public overview, onboarding & multilingual kiosk

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/02_public_landing_page.png">
        <img src="docs/screenshots/02_public_landing_page.png" alt="JEEVIKA Public Overview Landing Page" width="100%" />
      </a>
      <br />
      <strong>Public Clinical Overview (<code>/#/</code>)</strong><br />
      <sub>Editorial overview presenting JEEVIKA's 5 connected workspaces, 4 deterministic engines, and entry points for Patient Sign-In, Kiosk, and Staff Workspace.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/05_patient_kiosk.png">
        <img src="docs/screenshots/05_patient_kiosk.png" alt="9-Language Patient Intake Kiosk" width="100%" />
      </a>
      <br />
      <strong>9-Language Patient Kiosk (<code>/#/kiosk</code>)</strong><br />
      <sub>Audio-guided multilingual check-in supporting English and 8 Indic scripts with local Noto fonts, consent capture, and urgent escalation.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>More onboarding &amp; authentication screens (Splash, Staff Login, Patient OTP, Org Onboarding, QR Token)</strong></summary>
<br />
<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/01_startup_splash.png"><img src="docs/screenshots/01_startup_splash.png" alt="Startup Splash Screen" width="100%" /></a><br />
      <strong>Startup Splash Canvas</strong> — Chunk-aware botanical loading screen with pause-motion accessibility toggle.
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/06_patient_kiosk_token.png"><img src="docs/screenshots/06_patient_kiosk_token.png" alt="Kiosk Triage Token and QR Receipt" width="100%" /></a><br />
      <strong>Kiosk Triage Token &amp; QR Receipt</strong> — Priority classification badge, consent receipt ID, and scannable reception QR.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/03_staff_sign_in.png"><img src="docs/screenshots/03_staff_sign_in.png" alt="Staff Sign-In Gateway" width="100%" /></a><br />
      <strong>Staff Sign-In (<code>/#/login</code>)</strong> — Role-based credential gateway with 6 evaluator demo personas.
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/04_patient_sign_in.png"><img src="docs/screenshots/04_patient_sign_in.png" alt="Patient ABHA and Mobile OTP Sign-In" width="100%" /></a><br />
      <strong>Patient Sign-In (<code>/#/home/sign-in</code>)</strong> — 14-digit ABHA / mobile OTP and password authentication.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/25_org_registration.png"><img src="docs/screenshots/25_org_registration.png" alt="Organization Onboarding" width="100%" /></a><br />
      <strong>Organization Onboarding (<code>/#/register</code>)</strong> — Tenant-isolated staff and facility account provisioning.
    </td>
    <td width="50%" valign="top"></td>
  </tr>
</table>
</details>

### 2. Clinical operations (OPD, IPD, Casualty, AYUSH & Nursing)

<a href="docs/screenshots/07_clinician_opd_cockpit.png">
  <img src="docs/screenshots/07_clinician_opd_cockpit.png" alt="Doctor OPD Cockpit" width="100%" />
</a>
<p align="center"><strong>Doctor OPD Cockpit (<code>/#/app/doctor</code>)</strong> — Collapsible botanical sidebar, live patient intake queue, clinical safety alerts, SOAP documentation, generic substitution, and CBC research explorer.</p>

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/09_ipd_ward_careboard.png">
        <img src="docs/screenshots/09_ipd_ward_careboard.png" alt="Inpatient Ward Census and Admission Board" width="100%" />
      </a>
      <br />
      <strong>Inpatient Ward Management (<code>/#/app/ipd</code>)</strong><br />
      <sub>Ward bed census, admission queue, clinic bed provisioning, and bedside SOS escalation coordination.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/10_casualty_triage_board.png">
        <img src="docs/screenshots/10_casualty_triage_board.png" alt="Emergency and Casualty Triage Board" width="100%" />
      </a>
      <br />
      <strong>Casualty &amp; STAT Triage (<code>/#/app/casualty</code>)</strong><br />
      <sub>Emergency resuscitation bay availability, STAT referral routing, and high-acuity arrival alerts.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>More clinical screens (Clinical Alerts Console, AYUSH Portal, Nurse Call Queue)</strong></summary>
<br />
<table width="100%">
  <tr>
    <td width="33%" valign="top">
      <a href="docs/screenshots/08_clinician_alerts_console.png"><img src="docs/screenshots/08_clinician_alerts_console.png" alt="Clinical Alerts Console" width="100%" /></a><br />
      <strong>Clinical Alerts (<code>/#/app/alerts</code>)</strong> — Allergy, vitals, and STAT prescribing safety warnings.
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/11_ayush_clinical_support.png"><img src="docs/screenshots/11_ayush_clinical_support.png" alt="AYUSH Clinical Portal" width="100%" /></a><br />
      <strong>AYUSH Portal (<code>/#/app/ayush</code>)</strong> — Prakriti/Agni notes, NAMASTE/ICD-11 TM-2, herb–drug gates.
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/20_nurse_call_queue.png"><img src="docs/screenshots/20_nurse_call_queue.png" alt="Nurse Call Queue" width="100%" /></a><br />
      <strong>Nurse Call Queue (<code>/#/app/nurse-calls</code>)</strong> — Outbound follow-up queue for post-discharge outreach.
    </td>
  </tr>
</table>
</details>

### 3. Pharmacy, inventory, procurement & CA finance

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/14_pharmacy_pos_dispensing.png">
        <img src="docs/screenshots/14_pharmacy_pos_dispensing.png" alt="Pharmacy POS Dispensing" width="100%" />
      </a>
      <br />
      <strong>Pharmacy POS &amp; Dispensing (<code>/#/app/pos</code>)</strong><br />
      <sub>Signed prescription inflow, Rx-to-Shelf FEFO batch matching, refill requests, and integer-paise cash receipts.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/15_medicine_inventory_fefo.png">
        <img src="docs/screenshots/15_medicine_inventory_fefo.png" alt="Medicine Inventory and FEFO" width="100%" />
      </a>
      <br />
      <strong>Medicine Inventory &amp; FEFO (<code>/#/app/inventory</code>)</strong><br />
      <sub>Batch-level stock tracking, expiry monitoring, cross-clinic transfers, and catalog imports.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/17_procurement_grn.png">
        <img src="docs/screenshots/17_procurement_grn.png" alt="Procurement and Goods Receipt Notes" width="100%" />
      </a>
      <br />
      <strong>Procurement &amp; GRN (<code>/#/app/procurement</code>)</strong><br />
      <sub>Supplier orders, partial and full Goods Receipt Notes, and batch intake reconciliation.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/18_ca_financial_suite.png">
        <img src="docs/screenshots/18_ca_financial_suite.png" alt="CA Financial Suite" width="100%" />
      </a>
      <br />
      <strong>CA Financial Suite (<code>/#/app/ca</code>)</strong><br />
      <sub>Double-entry integer-paise ledger (<code>Σ Debits = Σ Credits</code>), P&amp;L, balance sheet, and audit trail.</sub>
    </td>
  </tr>
</table>

### 4. Hospital administration & headquarters

<a href="docs/screenshots/13_hospital_command_center.png">
  <img src="docs/screenshots/13_hospital_command_center.png" alt="Hospital Headquarters Command Center" width="100%" />
</a>
<p align="center"><strong>Headquarters Command Center (<code>/#/app/command</code>)</strong> — Multi-clinic network governance, bed census, integer-paise revenue analytics, and inter-branch stock transfers.</p>

<details>
<summary><strong>More administration screens (Subscription Billing, Staff Roster &amp; Equipment)</strong></summary>
<br />
<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/19_hospital_billing_subscription.png"><img src="docs/screenshots/19_hospital_billing_subscription.png" alt="Subscription Billing" width="100%" /></a><br />
      <strong>Subscription Billing (<code>/#/app/command/billing</code>)</strong> — Sandbox plan status, Razorpay webhook checkout, and billing history.
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/26_hospital_roster_equipment.png"><img src="docs/screenshots/26_hospital_roster_equipment.png" alt="Staff Roster and Shift Management" width="100%" /></a><br />
      <strong>Staff Roster (<code>/#/app/command/roster</code>)</strong> — Clinic shift scheduling and operational coverage.
    </td>
  </tr>
</table>
</details>

### 5. Patient recovery portal, HER & Vitalis

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/12_patient_recovery_portal.png">
        <img src="docs/screenshots/12_patient_recovery_portal.png" alt="Patient Health Thread" width="100%" />
      </a>
      <br />
      <strong>Patient Health Thread (<code>/#/app/home/thread</code>)</strong><br />
      <sub>Longitudinal care timeline linking clinic encounters with daily check-ins, prescriptions, and recovery milestones.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/24_patient_drift_radar.png">
        <img src="docs/screenshots/24_patient_drift_radar.png" alt="Patient Drift Radar" width="100%" />
      </a>
      <br />
      <strong>Drift Radar Monitoring (<code>/#/app/home/drift</code>)</strong><br />
      <sub>Baseline-adaptive CUSUM trend monitoring for blood pressure and home recovery vitals.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>Wellness companion views (HER Women's Health &amp; Vitalis Healthspan)</strong></summary>
<br />
<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/22_patient_her_wellness.png"><img src="docs/screenshots/22_patient_her_wellness.png" alt="HER Women's Wellness" width="100%" /></a><br />
      <strong>HER Wellness (<code>/#/app/home/her</code>)</strong> — Consent-gated cycle, symptom, and maternal safety rules (A0–A4).
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/23_patient_vitalis_healthspan.png"><img src="docs/screenshots/23_patient_vitalis_healthspan.png" alt="Vitalis Healthspan" width="100%" /></a><br />
      <strong>Vitalis Healthspan (<code>/#/app/home/vitalis</code>)</strong> — Modifiable lifestyle markers and preventive adherence (V0–V14).
    </td>
  </tr>
</table>
</details>

### 6. AI governance & clinical agent simulation

<table width="100%">
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/16_prune_ai_gateway.png">
        <img src="docs/screenshots/16_prune_ai_gateway.png" alt="Prune AI Gateway Console" width="100%" />
      </a>
      <br />
      <strong>Prune AI Gateway (<code>/#/app/prune</code>)</strong><br />
      <sub>Synthetic availability check, bounded cache telemetry, prompt firewall, and local PHI redaction preview.</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/21_maritime_swarm_mesh.png">
        <img src="docs/screenshots/21_maritime_swarm_mesh.png" alt="Maritime Agent Swarm Mesh" width="100%" />
      </a>
      <br />
      <strong>MARITIME Swarm Mesh (<code>/#/app/swarm</code>)</strong><br />
      <sub>Labelled synthetic clinical handoff simulations exercising replay protection and role verification.</sub>
    </td>
  </tr>
</table>

### 7. Mobile responsive web (`390×844`) & Flutter app

<table width="100%">
  <tr>
    <td width="33%" valign="top">
      <a href="docs/screenshots/27_mobile_landing.png"><img src="docs/screenshots/27_mobile_landing.png" alt="Mobile Landing Page" width="100%" /></a><br />
      <strong>Mobile Public Overview</strong><br />
      <sub>Responsive editorial hero and navigation at 390×844.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/28_mobile_doctor_opd.png"><img src="docs/screenshots/28_mobile_doctor_opd.png" alt="Mobile Doctor OPD Cockpit" width="100%" /></a><br />
      <strong>Mobile Doctor OPD</strong><br />
      <sub>Collapsible botanical drawer and clinical queue on mobile.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/29_mobile_patient_thread.png"><img src="docs/screenshots/29_mobile_patient_thread.png" alt="Mobile Patient Health Thread" width="100%" /></a><br />
      <strong>Mobile Patient Thread</strong><br />
      <sub>5-tab bottom/top patient portal navigation on mobile.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>Flutter native patient &amp; wellness companion previews (<code>frontend/app</code>)</strong></summary>
<br />
<table width="100%">
  <tr>
    <td width="33%" valign="top">
      <a href="docs/images/android-home.png"><img src="docs/images/android-home.png" alt="Flutter Patient Home" width="100%" /></a><br />
      <strong>Flutter Patient Home</strong>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/android-vitalis.png"><img src="docs/images/android-vitalis.png" alt="Flutter Vitalis Screen" width="100%" /></a><br />
      <strong>Flutter Vitalis Healthspan</strong>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/android-yoga.png"><img src="docs/images/android-yoga.png" alt="Flutter Gentle Yoga Screen" width="100%" /></a><br />
      <strong>Flutter Gentle Yoga</strong>
    </td>
  </tr>
</table>
</details>

---

<a id="mathematical-engineering"></a>
## Mathematical engineering

All clinical and operational decision engines are implemented as pure, deterministic TypeScript modules in [`packages/engine`](packages/engine). Generative models never assign triage priority, select drug batches, or override safety thresholds.

| Engine | Mathematical Foundation | Clinical or Operational Purpose | Source |
|---|---|---|---|
| **Triage Sentinel** | Bayesian information gain ($IG(q) = H(C) - \mathbb{E}[H(C \mid q)]$) with hard red-flag veto | Adaptive clinical questioning; unconditionally prioritizes chest pain, breathlessness, or fainting | [`packages/engine/index.ts`](packages/engine/index.ts) |
| **Rx-to-Shelf** | Integer linear constraint matching + FEFO ordering | Validates salt/strength/form, allergy blocks, $\text{expiry}_b \ge \text{courseEnd} + 14\text{d}$, and min-cost full-course fulfillment | [`packages/engine/dispensing.ts`](packages/engine/dispensing.ts) |
| **Drift Radar** | Median, MAD ($s = \max(3, 1.4826 \cdot \text{MAD})$), and one-sided CUSUM ($C_t$) | Detects sustained systolic BP upward drift ($C_t \ge 5$) alongside absolute emergency threshold ($x_t \ge 180\text{ mmHg}$) | [`packages/engine/index.ts`](packages/engine/index.ts) |
| **ThreadPulse** | Beta-Binomial / Poisson-Binomial depletion distribution | Models adherence uncertainty over time to prioritize outbound nurse follow-ups | [`packages/engine/index.ts`](packages/engine/index.ts) |
| **HER (A0–A4)** | Deterministic rule gates (cycle bounds, trimester contraindications) | Flags cycle irregularity, PCOS/iron-deficiency audit triggers, NSAID/Category-X pregnancy blocks | [`packages/engine/her/safety_gate.ts`](packages/engine/her/safety_gate.ts) |
| **Vitalis (V0–V14)** | Bounded rule scoring & data coverage auditing | Tracks cardiovascular, sleep consistency, and preventive adherence without speculative biological-age claims | [`packages/engine/vitalis/index.ts`](packages/engine/vitalis/index.ts) |
| **CBC Research** | Standardized logistic regression ($P = \frac{1}{1+e^{-z}}$, cutoff `0.626816175626443`) | **Research-only** on-device blood-count risk signal across 7 features (`WBC, Lym, Neu, Mon, RBC, NLR, LMR`); non-diagnostic | [`packages/engine/cbc/inference.ts`](packages/engine/cbc/inference.ts) |

> [!NOTE]
> These mathematical models are engineering and clinical-governance prototypes evaluated on synthetic datasets. They have not undergone prospective clinical trials or regulatory diagnostic clearance.

---

<a id="ai-governance"></a>
## AI governance and clinical agents

JEEVIKA enforces a strict boundary between deterministic safety logic and AI assistance:

- **PRUNE AI Gateway ([`backend/src/modules/prune/index.ts`](backend/src/modules/prune/index.ts)):**
  - **Provider Restrictions:** Restricts external provider traffic to a single fixed synthetic appointment check when configured; clinical free text stays outside the external provider path.
  - **Local Redaction & Prompt Firewall:** Strips identifiers locally and inspects prompts before any external dispatch.
  - **Cache Isolation & Single-Flight Coalescing:** Verified in local Workerd/D1 checks—5 simultaneous equivalent cold requests trigger 1 simulated provider call within an isolate, and warm repeats trigger 0 calls.
- **MARITIME Supervised Handoffs ([`backend/src/modules/maritime/index.ts`](backend/src/modules/maritime/index.ts)):**
  - Labelled synthetic clinical, language, and supply handoff simulations exercising replay protection, role checks, and human authorization gates.
- **Integration Boundaries (Live vs. Sandbox/Simulated):**
  - **Implemented & Verified Locally:** Core Hono API, SQLite WAL / D1 schema (24 migrations), deterministic engines, RBAC, integer-paise ledger, Kiosk, OPD/IPD/Casualty, POS, PRUNE gateway.
  - **Simulated / Sandbox:** Razorpay webhook & checkout ([`backend/src/modules/billing/razorpay.ts`](backend/src/modules/billing/razorpay.ts)), ABDM/ABHA verification, MARITIME agent swarm, and PRUNE external provider probe.

---

<a id="technology-stack"></a>
## Latest technology stack

| Layer | Technology | Status | Role in JEEVIKA |
|---|---|---|---|
| **Web Frontend** | React 18, Vite 8, TypeScript 7 (Strict), Tailwind CSS | **Current** | Clinical OS, Kiosk, OPD/IPD/Casualty, POS, HQ Command, Patient Portal |
| **Mobile App** | Flutter / Dart (`frontend/app`) | **Current** | Cross-platform patient companion, kiosk, HER, Vitalis, and yoga app |
| **Backend & API** | Hono 4, Node.js `>= 22.13`, Zod 4 | **Current** | Unified `/api/v1` router running identically on Node local & Cloudflare Workers |
| **Edge & Storage** | Cloudflare Workers, Cloudflare D1, SQLite (WAL) | **Current** | Multi-tenant edge SQL (`org_id` scoped) and local-first development DB |
| **Hosting & CI/CD** | Vercel (Frontend), Cloudflare Workers (API), GitHub Actions | **Current** | Automated lint, typecheck, Vitest, Playwright, Flutter, Gitleaks & OSV-Scanner |
| **Testing & Quality** | Vitest 4, Playwright 1.64, Biome 2.5 | **Current** | Unit/integration tests, browser E2E, strict formatting & linting |
| **PostgreSQL RLS** | PostgreSQL Row-Level Security (`infra/postgres-pilot/`) | **Local Pilot** | Verified local tenant-isolation & recovery pilot; not yet production DB |
| **Future Upgrades** | Neon, Drizzle, Better Auth, WebAuthn/MFA | **Planned** | Target architecture for production DB-enforced RLS and hardware MFA |

---

<a id="system-architecture"></a>
## System architecture

### 1. Overall system architecture

```mermaid
flowchart TB
  classDef client fill:#e9f6ef,stroke:#087f68,color:#123d35,stroke-width:2px
  classDef compute fill:#e9f2ff,stroke:#456dad,color:#1d355c,stroke-width:2px
  classDef data fill:#fff2de,stroke:#cb8528,color:#5e3a12,stroke-width:2px
  classDef agent fill:#f3ebfb,stroke:#8c66aa,color:#4b2c63,stroke-width:2px

  subgraph Clients["Presentation Tier (React 18 + Flutter)"]
    WEB["Web Clinical OS &amp; Kiosk<br/>(Vercel / Workers Assets)"]:::client
    MOBILE["Flutter Patient &amp; Kiosk App<br/>(Android / iOS / Web)"]:::client
  end

  subgraph Edge["Edge API &amp; Governance Tier (Hono /api/v1)"]
    ACCESS["apiAccess Middleware<br/>Headers · Body Bounds · RBAC"]:::compute
    API["Modular Hono Routers<br/>Clinical · Ops · Billing · Home"]:::compute
    PRUNE["PRUNE AI Gateway<br/>Redaction · Firewall · Cache"]:::agent
    MARITIME["MARITIME Mesh<br/>Labelled Handoff Audits"]:::agent
  end

  subgraph Core["Deterministic Core"]
    ENGINE["packages/engine<br/>Sentinel · Rx2Shelf · Drift · ThreadPulse · CBC"]:::compute
    SHARED["packages/shared<br/>Zod Contracts · FHIR R4 · Roles"]:::compute
  end

  subgraph Storage["Storage Tier"]
    D1[("Cloudflare D1 / SQLite WAL<br/>org_id Scoped Multi-Tenant DB")]:::data
    PG[("PostgreSQL RLS Pilot<br/>infra/postgres-pilot (Local Only)")]:::data
  end

  WEB & MOBILE -->|HTTPS / WebSocket| ACCESS
  ACCESS --> API
  API --> ENGINE & SHARED
  API <--> PRUNE & MARITIME
  API --> D1
  PG -.->|Local Verification Pilot| D1
```

### 2. Clinical engine & AI governance architecture

```mermaid
flowchart LR
  INPUT["Patient / Clinician Input"] --> ZOD["Zod Schema Validation"]
  ZOD --> DET["Deterministic Engine<br/>(Sentinel / Rx-to-Shelf / Drift Radar)"]
  DET -->|Veto / Safety Gate| HUMAN["Clinician / Pharmacist Authorization"]
  INPUT -.->|Optional Text / Speech| REDACT["Local PHI Redaction"]
  REDACT --> FW["PRUNE Prompt Firewall &amp; Cache"]
  FW -.->|Synthetic / Sanitized Only| LLM["External Provider (Bounded)"]
  LLM -.->|Formatted Draft Only| HUMAN
  HUMAN --> LEDGER["Auditable Clinical &amp; Paise Record"]
```

### 3. Multi-tenant security & authorization

```mermaid
flowchart TD
  REQ["Incoming /api/v1/* Request"] --> HDR["Secure Headers &amp; Origin Check"]
  HDR --> CLASS["apiAccess Route Classifier"]
  CLASS -->|Public / Kiosk| PUB["Rate-Limited Public Handler"]
  CLASS -->|Staff Route| STAFF["Staff Session + Revocation Check (0024)"]
  CLASS -->|Patient Route| PAT["Patient Session / OTP Check"]
  STAFF --> RBAC["RBAC &amp; Contextual Role Matrix"]
  RBAC --> TENANT["tenantDb(org_id) Scoped Query"]
  PAT --> TENANT
  TENANT --> DB[("D1 / SQLite WAL")]
```

### 4. Deployment architecture

```mermaid
flowchart LR
  DEV["Local Dev<br/>Node + SQLite WAL (8790)<br/>Vite HMR (5174)"] --> CI["GitHub Actions<br/>ci.yml · security.yml · android.yml"]
  CI -.->|Manual Promotion| VERCEL["Vercel Frontend<br/>jeevika-beta.vercel.app"]
  CI -.->|Manual Promotion| CF["Cloudflare Worker + D1<br/>jeevika-api.jeevika-health.workers.dev"]
  VERCEL -->|/api/v1 Proxy| CF
```

---

<a id="security-and-privacy"></a>
## Security and privacy

- **Explicit Route Classification ([`backend/src/api-access.ts`](backend/src/api-access.ts)):** Every `/api/v1/*` route is explicitly classified (`public`, `fixture`, `unavailable`, `demo`, `staff`, `patient`, `record`) with fail-closed defaults.
- **Session Management & Revocation:** Staff and patient sessions use hashed tokens, per-route rate limiting, and explicit credential/session revocation (`0024_credential_session_revocation.sql`). Flutter mobile sessions removed plaintext storage in favor of secure storage (`6cfb3a5`).
- **RBAC & Contextual Authorization:** Role-based access matrix ([`frontend/website/src/lib/rbac.ts`](frontend/website/src/lib/rbac.ts)) enforces `Full` vs `Read-only` permissions across 8+ staff roles and `PATIENT`, plus dedicated emergency access guards (`emergency-access.ts`).
- **Tenant Isolation:** Application-level `org_id` isolation is enforced via `tenantDb(ctx)` across D1/SQLite queries. Database-enforced PostgreSQL Row-Level Security (RLS) has been verified in a **local pilot** (`infra/postgres-pilot/`) and is not yet active in the hosted D1 database.
- **Consent, Provenance & Integrity:** Explicit kiosk consent and withdrawal tracking (`0015_kiosk_consent_withdrawals.sql`), Zod validation on all API boundaries, bounded request bodies and provider responses, callback replay checks, and integer-paise double-entry accounting (`Σ Debits = Σ Credits`).
- **Automated Security Scanning ([`.github/workflows/security.yml`](.github/workflows/security.yml)):** Runs Gitleaks secret scanning, OSV-Scanner dependency checks, and release checksums.
- **Compliance Boundary:** JEEVIKA is an engineering prototype and is **not** HIPAA-certified or cleared for live clinical/PHI workloads.

---

<a id="performance-and-verification"></a>
## Performance and engineering verification

All metrics below are from **local synthetic benchmarks and test runs** (see [`docs/benchmarks/RESULTS.md`](docs/benchmarks/RESULTS.md)); they do not represent hosted production capacity.

| Verification Suite | Scope & Environment | Observed Result |
|---|---|---|
| **Vitest Regression Suite** | Local Node (`tests/`) | **328 tests passed** across 43 files |
| **Algorithm Mechanism Benchmark** | `make bench` (Seed `26047`, 500 synthetic cases, Node `v20.20.1`) | **0 unsafe stock selections** (vs. 276 naive baseline); **250/250** injected BP ramps detected; mean call times: Sentinel `0.0061 ms`, Rx-to-Shelf `0.0133 ms`, Drift Radar `0.0314 ms`, ThreadPulse `0.0402 ms` |
| **Workerd / D1 Mixed Clinical Workload** | Local Miniflare/Workerd, 5-min run at 5 workflows/s | **1,500/1,500** workflows completed (including partial receipts); ordinary API **P95: 14.4 ms** |
| **Chrome Lab Mobile Performance** | Matched mobile conditions | Median landing **LCP 2.456 s** (`CLS 0`); warm doctor reload improved from `519.3 ms` to **`421.8 ms`** |
| **PRUNE Single-Flight Check** | Local Workerd/D1 fixed-prompt check | 5 simultaneous cold requests triggered **1** simulated provider call; warm repeats triggered **0** |
| **PostgreSQL RLS Pilot** | Local `infra/postgres-pilot/verify.sh` | Verified tenant isolation and synthetic recovery in local PostgreSQL pilot |

---

<a id="repository-structure"></a>
## Repository structure

```text
JEEVIKA/
├── apps/                        # Legacy/compatibility web & API entrypoints
├── backend/
│   ├── local/                   # Local SQLite WAL server & migration runner
│   ├── migrations/              # 24 SQL migrations (0001 through 0024)
│   ├── src/
│   │   ├── api-access.ts        # Explicit route access & tenant boundary middleware
│   │   ├── db/                  # tenantDb(org_id) wrapper
│   │   └── modules/             # ayush, billing, bridge, cbc, clinical_ops, clinical_records,
│   │                            # continuity, dispensing, her, home, intake, maritime, ops,
│   │                            # patient_auth, patient_experience, platform, prune, vitalis
│   └── wrangler.jsonc           # Cloudflare Worker + D1 + Assets configuration
├── frontend/
│   ├── website/                 # React 18 + Vite 8 + Tailwind Clinical OS & Patient Portal
│   └── app/                     # Flutter / Dart patient companion & kiosk app
├── packages/
│   ├── engine/                  # Deterministic Sentinel, Rx-to-Shelf, Drift Radar, ThreadPulse, CBC
│   ├── shared/                  # Zod schemas, FHIR R4 mappers, roles, billing & release metadata
│   ├── design/                  # Shared landing CSS tokens
│   └── i18n/                    # 9-language dictionaries & voice guidance strings
├── infra/
│   └── postgres-pilot/          # Local PostgreSQL RLS & recovery verification pilot
├── docs/
│   ├── algorithms/              # Mathematical specifications
│   ├── benchmarks/              # Raw synthetic benchmark outputs
│   ├── images/                  # Brand banners, continuity SVG, Flutter previews
│   └── screenshots/             # Live-captured desktop (1440×900) & mobile (390×844) gallery
├── scripts/                     # Build, migration, smoke-test & release metadata scripts
└── tests/                       # Vitest unit/integration suites & Playwright E2E specs
```

---

<a id="local-setup"></a>
## Local installation and setup

### Prerequisites
- **Node.js:** `>= 22.13` (per `engines.node` in [`package.json`](package.json))
- **npm:** `v10+`
- **Flutter SDK:** Optional (only required for `frontend/app`)

### 1. Install dependencies
```bash
git clone https://github.com/Divyanshgupta2580/JEEVIKA.git
cd JEEVIKA
npm ci
npm ci --prefix frontend/website --ignore-scripts
```

### 2. Run verification checks
```bash
npm run lint
npm run typecheck
npm test
```

### 3. Start the application locally

**Option A — Single-command local integration server (built web + SQLite WAL API on `:8790`):**
```bash
npm run integration:dev
```

**Option B — Two-terminal live HMR dev mode (API `:8790` + Vite `:5174`):**
```bash
# Terminal 1: Backend API + SQLite WAL
INTEGRATION_ENVIRONMENT=test node --import tsx backend/local/server.ts

# Terminal 2: Frontend Vite Dev Server (proxies /api -> 127.0.0.1:8790)
VITE_API_URL=/api/v1 npx vite --config frontend/website/vite.config.ts --port 5174
```

**Option C — Cloudflare Workers + local D1 emulator:**
```bash
npm run integration:worker:migrate
npm run integration:worker:dev
```

**Option D — Flutter app (`frontend/app`):**
```bash
cd frontend/app
flutter pub get
flutter test
flutter run
```

---

<a id="deployment-status"></a>
## Deployment and release status

- **Public Frontend (Vercel):** [`https://jeevika-beta.vercel.app/`](https://jeevika-beta.vercel.app/)
- **Backend API (Cloudflare Worker):** [`https://jeevika-api.jeevika-health.workers.dev/healthz`](https://jeevika-api.jeevika-health.workers.dev/healthz)
- **Deployment Boundaries:** Git auto-deploy is disabled in Vercel rewrite configs; hosted previews are blocked until a dedicated staging Worker, D1 database, and provider sandbox are provisioned.
- **Release Parity:** Local security hardening commits on `codex/controlled-release` (through `7b0e9d9` and migrations `0020`–`0024`) are **ahead of** the public hosted demo and require controlled promotion per [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Free-tier Cloudflare D1/Worker quotas and provider limits apply.

---

<a id="roadmap"></a>
## Product impact and roadmap

JEEVIKA demonstrates how deterministic clinical guardrails, integer-paise financial accounting, and multilingual patient engagement can eliminate fragmented healthcare handoffs while keeping every medical and operational decision auditable.

### Active engineering roadmap
- [ ] Promote **PostgreSQL Row-Level Security (RLS)** from `infra/postgres-pilot/` to hosted multi-tenant storage.
- [ ] Complete **Better Auth / WebAuthn MFA** and hardware-backed session hardening.
- [ ] Provision isolated **staging Worker + D1** environment for automated preview & migration rehearsal.
- [ ] Configure production **Android/iOS release signing** and real-device notification verification for `frontend/app`.
- [ ] Complete external clinical & regulatory review prior to any non-synthetic deployment.

---

<a id="contributors"></a>
## Contributors and project information

- **Author:** Jeevika Core Engineering Team (`engineering@jeevika.in`)
- **Repository:** [`github.com/Divyanshgupta2580/JEEVIKA`](https://github.com/Divyanshgupta2580/JEEVIKA)
- **Further Reading:** [Product Requirements (PRD)](docs/PRD.md) · [Progress Tracker](docs/PROGRESS.md) · [Deployment Runbook](docs/DEPLOYMENT.md) · [Algorithm Handbook](docs/algorithms) · [Benchmark Results](docs/benchmarks/RESULTS.md)

<br />

<div align="center">

---

**JEEVIKA · जीविका**<br />
*Care Stays Connected. Decisions Stay Accountable.*

<img src="frontend/website/public/assets/logo-jeevika.png" alt="JEEVIKA Logo" width="120" />

</div>
