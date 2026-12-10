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

[![Synthetic Staging](https://img.shields.io/badge/Synthetic%20Staging-Workers%20%2B%20D1-047C61?logo=cloudflare&logoColor=white)](https://jeevika-synthetic-staging.jeevika-health.workers.dev/)
[![Reference Showcase](https://img.shields.io/badge/Showcase-jeevika--beta.vercel.app-0F766E?logo=vercel&logoColor=white)](https://jeevika-beta.vercel.app/)
[![CI](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/ci.yml/badge.svg)](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/ci.yml)
[![Security](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/security.yml/badge.svg)](https://github.com/Divyanshgupta2580/JEEVIKA/actions/workflows/security.yml)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers%20Static%20Assets%20%7C%20D1-F38020?logo=cloudflare&logoColor=white)](wrangler.jsonc)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-7.0%20Strict-3178C6?logo=typescript&logoColor=white)](package.json)
[![React 18](https://img.shields.io/badge/Web-React%2018%20%2B%20Vite%208-149ECA?logo=react&logoColor=white)](frontend/website)
[![Flutter](https://img.shields.io/badge/Mobile-Flutter%203.41%20%2F%20Dart%203.11-02569B?logo=flutter&logoColor=white)](frontend/app)
[![Hono API](https://img.shields.io/badge/API-Hono%204.13%20%7C%20Node%20%3E%3D%2022.13-E36002?logo=hono&logoColor=white)](backend)

[Synthetic Staging](https://jeevika-synthetic-staging.jeevika-health.workers.dev/) · [Reference Showcase](https://jeevika-beta.vercel.app/) · [The Problem](#the-healthcare-problem) · [Product Overview](#product-overview) · [Visual Walkthrough](#visual-walkthrough) · [Algorithms](#mathematical-engineering) · [AI Governance](#ai-governance) · [Tech Stack](#technology-stack) · [Architecture](#system-architecture) · [Security](#security-and-privacy) · [Verification](#performance-and-verification) · [Run Locally](#local-setup)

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

All screenshots below were captured from the preserved public showcase ([`https://jeevika-beta.vercel.app/`](https://jeevika-beta.vercel.app/), commit `4ceddbba`) at `1440×900` (desktop) and `390×844` (mobile) using synthetic patient and facility fixtures. Visual parity between `4ceddbba` and the audited `codex/controlled-release` candidate (`a79b762`) on synthetic staging is verified at `0%`–`0.24%` pixel delta (`REL-03`, `28/28` visual comparisons passing).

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
<summary><strong>More onboarding &amp; authentication screens (Staff Login, Patient OTP, Org Onboarding, QR Token)</strong></summary>
<br />
<table width="100%">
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
    <td width="50%" valign="top">
      <a href="docs/screenshots/06_patient_kiosk_token.png"><img src="docs/screenshots/06_patient_kiosk_token.png" alt="Kiosk Triage Token and QR Receipt" width="100%" /></a><br />
      <strong>Kiosk Triage Token &amp; QR Receipt</strong> — Priority classification badge, consent receipt ID, and scannable reception QR.
    </td>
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

### 7. Mobile responsive web (`390×844`)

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
## AI governance, clinical agents & feature status

JEEVIKA enforces a strict boundary between deterministic safety logic and AI assistance:

- **PRUNE AI Gateway ([`backend/src/modules/prune/index.ts`](backend/src/modules/prune/index.ts)):**
  - **Local Redaction, WAF & Quotas:** Strips identifiers locally, enforces actor/org quotas, concurrency limits, negation/truncation checks, and prompt firewall inspection.
  - **Single-Flight Cache & Mocked Provider Verification:** `43/43` Vitest tests (`tests/prune.test.ts`, `tests/prune-clinical.test.ts`) pass locally using mocked provider transports and single-flight coalescing.
  - **Live Provider Status (`EXTERNALLY_BLOCKED`):** Fail-closed `503` on staging (`PRUNE_SANDBOX_ENABLED="false"`). Live upstream provider calls remain disabled pending a dedicated `PRUNE_API_KEY`, `PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256`, spend caps, and zero-retention vendor DPA.
- **MARITIME Supervised Handoffs ([`backend/src/modules/maritime/index.ts`](backend/src/modules/maritime/index.ts)):**
  - **Simulation Only (`3/3` Vitest):** Labelled synthetic handoff audits (`status="UNAVAILABLE"`, `remoteWorkflow="UNAPPROVED"`, `mode="simulation"` `201`) with zero live network calls.

### Implementation & readiness classification (`a79b762`)

| Component | Classification | Verified Evidence & Boundaries |
|---|---|---|
| **Website ERP** (`frontend/website` + Worker `/api/v1`) | **Implemented & Verified (Conditional)** | `CONDITIONAL GO` locally & on synthetic staging (`a79b762`, schema `0029`); needs Paid D1 (`$5/mo`) and operator MFA flags before active multi-clinic traffic |
| **Clinical & Mathematical Engines** (`packages/engine`) | **Implemented & Verified** | Sentinel, Rx-to-Shelf, Drift Radar, ThreadPulse, HER, Vitalis, and CBC (`1,049/1,049` Python/Worker parity, max delta `2.22e-16`) verified locally & on staging |
| **Synthetic Staging** (`jeevika-synthetic-staging`) | **Live & Verified (Synthetic Only)** | Consolidated Worker Static Assets + D1 (`0029`) live at `a79b762` with `ENFORCE_PRIVILEGED_MFA` & `ENFORCE_STEP_UP` enabled |
| **Flutter Web** (`frontend/app/build/web`) | **Local Verified / Hosting Hold** | `74/74` Flutter tests + `flutter analyze` + offline strict-CSP boot (`874.1 ms`, `0` outbound requests) pass; `HOLD` pending standalone Cloudflare Pages target (`staging` disables `/auth/patient/signup` `503`) |
| **Native Android / iOS** (`apps/mobile`, `frontend/app`) | **In Development (`NO-GO`)** | `apps/mobile` TS + Hermes Android `.hbc` (`2.4 MB`) and CI widget tests pass; local Flutter CLI/Android SDK/Xcode absent, `0` device tests, `_enableNativePersistence=false`, debug signing only |
| **PRUNE Local Gateway** | **Implemented & Mock-Verified** | `43/43` local mocked Vitest tests pass; live external provider (`PRUNE_SANDBOX_ENABLED="false"`) is **Externally Blocked** (`503`) |
| **MARITIME Swarm Mesh** | **Simulated Only** | Local & staging synthetic simulation (`201`); zero live clinical endpoints |
| **Private CBC R2 Storage** | **Local Verified / Hosted Blocked** | Local Miniflare R2 smoke + `19/19` CBC Vitest pass; hosted R2 blocked by Cloudflare `APIError 10042` (`503` safe fallback) |
| **Auth Recovery & Patient OTP** | **Partial / Externally Blocked** | Local password reset confirm, key reseal, & MFA recovery pass (`5/5`); live `PASSWORD_RECOVERY` mail (`available: false`, `503`) & live SMS/email DLT OTP missing (demo OTP simulated for synthetic `pat-048291` only) |
| **Billing & ABDM Sandbox** | **Simulated / Sandbox** | Razorpay webhook replay & atomic ledger tested locally (`503` on staging `/billing/checkouts`); ABDM/ABHA verification uses synthetic fixtures |
| **Real-Patient Production** (`jeevika-api` / `dhaaga-db`) | **Held (`NO-GO`)** | `dhaaga-db` untouched at `0018` (`0` 24h traffic); not certified for DPDP, CDSCO, ABDM, HIPAA, or live PHI |

---

<a id="technology-stack"></a>
## Latest technology stack

Verified against [`package.json`](package.json), [`frontend/website/package.json`](frontend/website/package.json), [`backend/package.json`](backend/package.json), [`frontend/app/pubspec.yaml`](frontend/app/pubspec.yaml), and [`wrangler.jsonc`](wrangler.jsonc):

| Layer | Technology & Verified Versions | Status | Role in JEEVIKA |
|---|---|---|---|
| **Web Frontend** | React `^18.3.1`, React Router `^7.18.5`, Vite `8.3.4` / `8.4.1`, TypeScript `7.0.2` (root) / `^5.5.3` (web), Tailwind CSS `^3.4.13`, `fflate ^0.8.3`, `jspdf 4.2.1` | **Implemented** | Clinical OS, Kiosk, OPD/IPD/Casualty, POS, HQ Command, Patient Portal |
| **Mobile & Web App** | Flutter `3.41.9` (CI pinned), Dart `^3.11.5`, `flutter_riverpod ^2.6.1`, `go_router ^17.5.0`, `flutter_secure_storage 11.2.0`, offline-bundled `google_fonts ^8.2.1` | **Flutter Web Local / Native Hold** | Cross-platform patient companion, kiosk, HER, Vitalis, and yoga app |
| **Backend & API** | Hono `4.13.16`, Node.js `>= 22.13`, Zod `4.6.7`, `@hono/node-server 2.1.6` | **Implemented** | Unified `/api/v1` router (`311` ops, `199` OpenAPI REST ops) on Node & Cloudflare Workers |
| **Edge, Assets & Storage** | Cloudflare Workers + **Workers Static Assets** (`run_worker_first: true`), **Cloudflare D1** (authoritative), SQLite WAL (local dev) | **Implemented (Authoritative)** | Consolidated same-origin SPA + `/api/v1` edge serving; `org_id`-scoped D1 (`0029`) |
| **Auth & Security Controls** | TOTP MFA, CTAP2 WebAuthn/Passkeys, Step-Up Auth, `__Host-` `HttpOnly` Cookies, Session Rotation & Revocation (`0024`/`0027`) | **Implemented** | Enforced on synthetic staging (`ENFORCE_PRIVILEGED_MFA`/`STEP_UP`); opt-in in `wrangler.jsonc` |
| **Testing & Quality** | Vitest `4.1.12`, Jest `^30.2.0`, Playwright `1.64.1`, Biome `2.5.15`, Wrangler `^4.151.1` | **Implemented** | Unit/integration suites, browser E2E, strict formatting, linting, and Worker dry runs |
| **CI/CD & Security Gates** | GitHub Actions (`ci.yml`, `security.yml`, `android.yml`), Gitleaks, OSV-Scanner, Python `model-api` | **Implemented** | Automated tests, SBOMs, checksums, secret & advisory scanning |
| **DO SQLite Sharding** | Per-org Durable Object SQLite sharding | **Planned Scale Trigger** | Triggered beyond `> 25` orgs, `> 10 GB`, or `> 150` sustained writes/s |
| **PostgreSQL RLS Pilot** | PostgreSQL `18.7` Row-Level Security (`infra/postgres-pilot/`) | **Evaluated Pilot (Not Primary)** | Local pilot verified (`FINAL-07`); D1 kept authoritative (no Neon/Drizzle/Better Auth migration committed) |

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
    WEB["Web Clinical OS &amp; Kiosk<br/>(Workers Static Assets Same-Origin / Vercel Showcase)"]:::client
    MOBILE["Flutter Web (Strict CSP) &amp; Mobile App<br/>(Android / iOS — Native Hold)"]:::client
  end

  subgraph Edge["Edge API &amp; Governance Tier (Hono /api/v1)"]
    ACCESS["apiAccess Middleware<br/>311 Ops · MFA/WebAuthn · HttpOnly Cookies"]:::compute
    API["Modular Hono Routers<br/>199 OpenAPI Ops · Clinical · Ops · Billing"]:::compute
    PRUNE["PRUNE AI Gateway<br/>Redaction · Firewall · Fail-Closed 503"]:::agent
    MARITIME["MARITIME Mesh<br/>Labelled Synthetic Handoffs"]:::agent
  end

  subgraph Core["Deterministic Core"]
    ENGINE["packages/engine<br/>Sentinel · Rx2Shelf · Drift · ThreadPulse · CBC"]:::compute
    SHARED["packages/shared<br/>Zod Contracts · OpenAPI · FHIR R4 · Roles"]:::compute
  end

  subgraph Storage["Storage Tier (Authoritative D1)"]
    D1[("Cloudflare D1 / SQLite WAL<br/>28 Canonical Migrations (0029) · org_id Scoped")]:::data
    PG[("PostgreSQL 18.7 RLS Pilot<br/>infra/postgres-pilot (Evaluated, Not Primary)")]:::data
  end

  WEB & MOBILE -->|Same-Origin HTTPS / WebSocket| ACCESS
  ACCESS --> API
  API --> ENGINE & SHARED
  API <--> PRUNE & MARITIME
  API --> D1
  PG -.->|Local Verification Pilot Only| D1
```

### 2. Clinical engine & AI governance architecture

```mermaid
flowchart LR
  INPUT["Patient / Clinician Input"] --> ZOD["Zod Schema Validation"]
  ZOD --> DET["Deterministic Engine<br/>(Sentinel / Rx-to-Shelf / Drift Radar)"]
  DET -->|Veto / Safety Gate| HUMAN["Clinician / Pharmacist Authorization"]
  INPUT -.->|Optional Text / Speech| REDACT["Local PHI Redaction"]
  REDACT --> FW["PRUNE Prompt Firewall &amp; Quotas"]
  FW -.->|Mocked / Fail-Closed 503| LLM["External Provider (Blocked on Staging/Prod)"]
  LLM -.->|Formatted Draft Only| HUMAN
  HUMAN --> LEDGER["Auditable Clinical &amp; Paise Record"]
```

### 3. Multi-tenant security & authorization

```mermaid
flowchart TD
  REQ["Incoming /api/v1/* Request"] --> HDR["Strict CSP · HSTS · Origin/CSRF Check"]
  HDR --> CLASS["apiAccess Route Classifier (311 Ops)"]
  CLASS -->|Public / Kiosk| PUB["Rate-Limited Public Handler"]
  CLASS -->|Staff Route| STAFF["__Host- HttpOnly Cookie / Session Rotation &amp; Revocation (0024)"]
  CLASS -->|Patient Route| PAT["Patient Cookie / Session Check"]
  STAFF --> MFA["TOTP MFA + CTAP2 WebAuthn + Step-Up Auth"]
  MFA --> RBAC["RBAC &amp; Consent/Purpose Boundaries (0023)"]
  RBAC --> TENANT["tenantDb(org_id) Scoped D1 Query"]
  PAT --> TENANT
  TENANT --> DB[("Cloudflare D1 / SQLite WAL")]
```

### 4. Deployment architecture

```mermaid
flowchart LR
  DEV["Local Dev (`codex/controlled-release`)<br/>Node + SQLite WAL (8790) · Vite (5174)"] --> CI["GitHub Actions (`a79b762`)<br/>ci.yml · security.yml · android.yml (manual)"]
  CI -->|Controlled Synthetic Staging| STG["Synthetic Staging Worker + D1 (0029)<br/>jeevika-synthetic-staging.jeevika-health.workers.dev<br/>(Workers Static Assets + Same-Origin /api/v1)"]
  REF["Protected Reference Showcase<br/>jeevika-beta.vercel.app (4ceddbba, Untouched)"] -.->|Cross-Site Reference| PROD["Protected Production (Untouched / NO-GO)<br/>jeevika-api + dhaaga-db (0018, 0 24h traffic)"]
```

---

<a id="security-and-privacy"></a>
## Security and privacy

- **Explicit Route Classification & OpenAPI Coverage ([`backend/src/api-access.ts`](backend/src/api-access.ts)):** All `311` `/api/v1/*` operations are explicitly classified (`staff: 166`, `public: 41`, `patient: 31`, `fixture: 51`, `demo: 10`, `record: 9`, `unavailable: 3`) with fail-closed defaults and `199` documented OpenAPI REST operations (`198` supported `/api/v1/*` + `/healthz`).
- **MFA, WebAuthn Passkeys & Step-Up Auth:** Implemented **TOTP MFA** (encrypted secrets via `AUTH_TOTP_ENCRYPTION_KEY`, recovery codes, sole-factor anti-lockout `403`), **CTAP2 WebAuthn passkeys** (`["passkey", "uv"]`), and **mandatory step-up authentication** (`403` post-rotation/password). Enforced on synthetic staging (`ENFORCE_PRIVILEGED_MFA="true"`, `ENFORCE_STEP_UP="true"`); kept opt-in in `wrangler.jsonc` / unset on `jeevika-api` (`A06-D001`).
- **Secure `__Host-` `HttpOnly` Cookies, Rotation & Revocation:** Opt-in `__Host-` `HttpOnly; Secure; SameSite` cookies for staff and patient sessions (separate cookies), atomic session rotation (`401` replay rejection), self-service revoke-others, and automatic credential/role/clinic revocation (`0024_credential_session_revocation.sql`, `0027_auth_security_controls.sql`). Password hashing uses `100,000`-iteration PBKDF2-HMAC-SHA256 (Cloudflare Workers WebCrypto ceiling, `A06-D005`).
- **Account-Scoped Cleanup, Consent & Tenant Isolation:** Application-level `org_id` isolation via `tenantDb(ctx)` across D1/SQLite (`0023`–`0029`), graduated consent withdrawal (`research` redaction, `care` blocking), account-scoped cleanup on revocation/logout, Zod validation, and integer-paise double-entry accounting (`Σ Debits = Σ Credits`). PostgreSQL `18.7` RLS (`infra/postgres-pilot/`) was verified in a local pilot only; D1 remains authoritative.
- **OWASP ASVS 5.0.0 & Automated Security Gates (`a79b762`):**
  - **ASVS 5.0.0 (`A06` / `FINAL-R02`):** `218 PASS / 5 PARTIAL / 0 FAIL / 122 N/A` across `345` controls.
  - **Dependency & Secret Scanning (`.github/workflows/security.yml`):** `OSV_EC=0` (`0` unreviewed advisories across 7 lockfiles after replacing `xlsx` with `fflate`), `secret-scan.py` PASS, and `0` new Gitleaks leaks (`34` reviewed historical dispositions valid until `2027-01-04T00:00:00Z`).
- **Compliance Boundary:** Synthetic engineering audits validate software behavior only and do **not** constitute formal DPDP, CDSCO, ABDM, HIPAA, or cybersecurity certification.

---

<a id="performance-and-verification"></a>
## Performance and engineering verification

All metrics below are from **audited synthetic verification** on `codex/controlled-release` (`a79b762`, `A03`–`A10`, `FINAL-R01`–`R03`, `REL-01`–`05`, `REL-MASTER`, internal score **`94.0 / 100`**). Local benchmarks do **not** represent sustainable production throughput, and synthetic audits are **not** formal clinical or cybersecurity certification.

### Latest candidate test & security gates (`a79b762` + GitHub CI `47905385337` / `47905385366`)

| Verification Suite | Scope & Provenance | Observed Result |
|---|---|---|
| **Backend Vitest** | `a79b762` local & CI | **643 / 643 passed** across `57` files (`0` failures) |
| **Website Jest** | `a79b762` (`frontend/website`) | **12 / 12 passed** across `4` suites |
| **Playwright E2E & Route Closure** | `a79b762` Chromium + Miniflare/D1 | **47 / 47** integration (`12/13` specs `42/42` in single `FINAL-R03` run + `r02-kiosk` `5/5` closed in `REL-01`), **5 / 5** `cbc:e2e`, **52 / 52** Web/Worker routes, **37 PASS / 6 N/A / 0 FAIL** Flutter Web CSP routes (`FINAL-R02`) |
| **Flutter (`3.41.9`)** | `a79b762` CI & local strict-CSP Web build | **74 / 74** tests + `flutter analyze` (`0` issues) + `--no-web-resources-cdn` offline CSP boot (`874.1 ms` staging, `1,467.9 ms` desktop / `910.7 ms` mobile locally, `0` outbound requests) |
| **Python `model-api`** | `a79b762` CI & local | **6 / 6** unittest tests (`0.714 s`) |
| **Golden Journey & CBC Parity** | `a79b762` Worker smokes | **22 / 22** Golden Journey steps; **1,049 / 1,049** Python/Worker CBC parity (`max delta 2.22e-16`) |
| **OWASP ASVS 5.0.0** | `a79b762` (`A06` / `FINAL-R02`) | **218 PASS / 5 PARTIAL / 0 FAIL / 122 N/A** (`345` controls) |
| **Dependency & Secret Scanning** | `a79b762` CI (`47905385337`) | `OSV_EC=0` (`0` unreviewed across 7 lockfiles), `secret-scan.py` PASS, Gitleaks `0` new leaks (`34` historical dispositions valid to `2027-01-04`) |
| **Database & Ledger Integrity** | `a79b762` local & `REL-03`/`REL-MASTER` staging D1 | `28` canonical migrations (`0001`–`0029`, `109` tables), `PRAGMA foreign_key_check=[]`; staging D1 `46,804 / 46,804` balanced journal paise (`inv_bad=0`) |

### Measured before/after optimizations (`FINAL-R01` / `FIX-03` on `a2d2076`–`a79b762`)

| Optimization | Before | After | Measured Gain |
|---|---|---|---|
| **Mobile Landing LCP** (`FIX-03` Chromium) | `2,628 ms` | **`1,512 ms`** (`CLS 0`) | `1,116 ms` faster (`42.5%` reduction) |
| **Desktop CLS** (`FINAL-R01`, `3/3` runs) | POS `0.2072` · HA `0.1152` | POS **`0.0471`** · HA **`0.0586`** | Within `< 0.1` CLS budget (`inventory`/`finance`/mobile `0`) |
| **`doctorQueue` (`100k` encounters)** (`0029`) | `56.89 ms` SQLite · `20,087` D1 rows | **`1.403 ms`** SQLite (`1.914 ms` p95) · **`804`** D1 rows | **`25.0×`** fewer D1 rows read (`0` temp B-tree) |
| **`inventory_overview` Pagination** (`0029`) | `1,405,013 B` · `71.192 ms` Workerd · `15,615` rows | **`56,404 B`** · **`17.047 ms`** Workerd · **`5,812`** rows | **`24.9×`** smaller payload; `4.2×` faster |
| **`5,205`-Lot FEFO Query** (`A03`) | Unindexed scan | Indexed FEFO | **`62.3×`** speedup |

### Local scalability, stress, endurance & disaster recovery (`A04`–`A09`, local M2 Workerd)

- **Data-Volume Footprint (`A04`):** `1k` enc `4.18 MB` → `10k` enc `29.63 MB` → `100k` enc + `1M` obs **`292.76 MB`** (`O(1)` keyset history `0.046 ms` p95; `1M`-row Vitalis biomarker query `0.084 ms` p95).
- **Mixed Clinical + Pharmacy + HQ Workload (`A04`/`A05`, `5 wf/s`, `300 s`):** `1,500 / 1,500` workflows (`2,700` ops), `0` errors, API `P95 = 45.34 ms`, workflow `P95 = 57.10 ms`.
- **Load, Stress & Bursts (`A04`/`A05`):** `GET /hq/fleet` scaled `20 RPS` (`95 ms` med) → `60 RPS` (`216 ms`) → `120 RPS` (`401 ms`) up to a **local single-isolate ceiling of `~310 RPS`** (`P95 = 1,194 ms`, `0` HTTP errors — local saturation benchmark only, not sustainable production throughput); `25/25` concurrent `POST /encounters` writes completed in `63.1 ms`.
- **30-Minute Endurance Soak (`2 req/s`, `1,800 s`):** `3,600 / 3,600` requests, `0` errors, `0` dropped, `responseP95 = 14.56 ms`, RSS `296.7 → 71.8 MiB` (`0` memory leaks).
- **Disaster Recovery (`A09` & `REL-02`):** `110`-table SHA-256 backup `9.5 ms` / restore RTO `14.4 ms` (`0` mismatches), cold restart `RPO = 0`, populated `0018→0029` & `0027→0029` migrations (`fk=0`), and hosted D1 Time-Travel bookmarks verified.
- **Hosted Synthetic Staging Observations (`REL-03`, APAC `SIN`, `N <= 3`):** Browser landing `1,071.9 ms`, `/` `14.0 ms`, `doctorQueue` `718.0 ms`, `hqFinance` `407.3 ms`, `inventory` `313.2 ms`, single POS checkout `818.9 ms`.

---

<a id="repository-structure"></a>
## Repository structure

```text
JEEVIKA/
├── apps/                        # Legacy/compatibility web & API entrypoints
├── backend/
│   ├── local/                   # Local SQLite WAL server & migration runner
│   ├── migrations/              # 28 canonical migrations (30 SQL files through 0029)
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

- **Synthetic Staging (Workers Static Assets + Same-Origin `/api/v1`):** [`https://jeevika-synthetic-staging.jeevika-health.workers.dev/`](https://jeevika-synthetic-staging.jeevika-health.workers.dev/) — Live at `a79b762` (`0029_query_performance_indexes.sql`), consolidated Worker Static Assets + D1, with `ENFORCE_PRIVILEGED_MFA="true"` and `ENFORCE_STEP_UP="true"` active (`CONDITIONAL GO`).
- **Protected Reference Frontend (Vercel):** [`https://jeevika-beta.vercel.app/`](https://jeevika-beta.vercel.app/) — Preserved untouched at `4ceddbba` (tag `submission-frontend-2026-11-30`). Git auto-deploy is disabled in both `vercel.json` configs.
- **Original Production API & D1 (`jeevika-api` / `dhaaga-db`):** Untouched at schema `0018_continuity_of_care.sql` (`11` migrations `0019`–`0029` pending, `0` 24h read/write queries). **Production status: `NO-GO / HELD`.**
- **Free-Tier & Hosting Boundaries:** Cloudflare Free Tier (`100k` req/day, `10 ms` CPU, `5M` D1 `rows_read/day`, `500 MB` D1) is insufficient for active multi-clinic traffic (`hq-finance?period=all` scans `29,074` rowsReadMed, exhausting `5M` daily reads in ~`170` refreshes); **Cloudflare Workers Paid (`$5/mo`)** is required before multi-clinic use.

---

<a id="roadmap"></a>
## Product impact and roadmap

JEEVIKA demonstrates how deterministic clinical guardrails, integer-paise financial accounting, and multilingual patient engagement can eliminate fragmented healthcare handoffs while keeping every medical and operational decision auditable.

### Remaining release & operational blockers
- [ ] Upgrade to **Cloudflare Workers Paid (`$5/mo`)** and resolve **R2 `10042` + `triggers.crons`** for private CBC retention.
- [ ] Configure live **`PASSWORD_RECOVERY` mail delivery** and **DLT-registered SMS/email OTP** providers.
- [ ] Complete **vendor credential revocation closure proof** prior to the `2027-01-04` Gitleaks disposition expiry.
- [ ] Obtain **dedicated `PRUNE_API_KEY`**, `PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256`, spend caps, and zero-retention DPA before enabling live AI calls.
- [ ] Deploy standalone **Flutter Web** hosting (if desired) and complete **native Android/iOS SDK, release signing, and physical-device testing**.
- [ ] Scale beyond pilot (`> 25` orgs / `> 10 GB` / `> 150` sustained writes/s) via **per-org Durable Object SQLite sharding**, and complete formal **DPDP / CDSCO / ABDM / clinical** validation prior to any real-patient deployment.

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
