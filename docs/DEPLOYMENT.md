# Deployment and cost guard

The current platform uses the [Vercel frontend](https://jeevika-beta.vercel.app/)
and [Cloudflare Worker API](https://jeevika-api.jeevika-health.workers.dev/healthz).
Hosted data, provider limits, and deployment parity require separate verification.

## Build and verify locally

```sh
npm ci
npm ci --prefix frontend/website --ignore-scripts
npm run lint
npm test
npm run integration:build
npm run build:worker
```

The Worker build is a Wrangler dry run. For a separate local Workerd and D1
fixture, use `npm run integration:worker:migrate` and then
`npm run integration:worker:dev`. The Node integration server uses its own
SQLite adapter. Use synthetic records for either test environment. The build-only
CI runs the Golden Journey and a consolidated Worker asset check with ephemeral D1,
including same-origin staff cookie issuance, cross-origin rejection and logout.
`STAFF_COOKIE_AUTH=true` requires the exact HTTPS `PUBLIC_ORIGIN`. For the
consolidated Worker, build the ERP with `VITE_API_URL=/api/v1` and
`VITE_STAFF_COOKIE_AUTH=true`. The ERP and its CBC workspace then share the
same HttpOnly staff session. A stored browser marker is used for reload and
cross-tab coordination. The server verifies the cookie on protected calls
and checks the exact HTTPS origin on WebSocket upgrades. Enable both flags
only after confirming the deployed origin in isolated staging. Legacy
bearer and native clients retain their existing protocols. For the patient
portal, enable `PATIENT_COOKIE_AUTH=true` on the same Worker and build with
`VITE_PATIENT_COOKIE_AUTH=true`. Patient and staff cookies are separate.
Keep both patient flags disabled until the stable HTTPS origin is verified.

## Environment boundaries and promotion

Both Vercel rewrite files target the production Worker. Git auto-deploy is
disabled in both files, and the website build rejects Vercel's preview
environment. Provision or identify a separate staging Worker, D1 database and
provider sandbox before enabling hosted previews or running mutating tests.
Verify the actual bindings and routes in the hosting accounts before relying on
the repository configuration.

For a controlled promotion, verify CI and build a clean, reviewed commit.
Record the current frontend deployment, Worker version, and D1 migration state.
Compare the frontend HTML release tags and Worker `/healthz` with the candidate.
The source revision identifies the build input, the Worker revision identifies
its Cloudflare version, and `schemaTarget` describes the expected migration.
Read the real migration ledger with `wrangler d1 migrations list DB --remote`
against the verified account and configuration.

Rehearse the migration against a populated synthetic staging database and
validate a restore before applying any production schema changes. Confirm the
backup or recovery point, current application compatibility, and an agreed
write-pause plan for any restore that could discard committed records. Apply
compatible additive migrations first, then verify the Worker before promoting
the frontend. Preserve the previous build references. Roll back the application
only while it is compatible with the installed schema. Verify the public health
check and approved workflows after promotion.

The PRUNE provider probe is disabled by default. Enable `PRUNE_SANDBOX_ENABLED`
only in isolated synthetic staging after verifying revocation of historical keys
and configuring a replacement through secret bindings. MARITIME runs as a simulation.

API responses include `Server-Timing` for handler duration. Prune reports
cache hits, joins, attempts, timeouts and failures in tenant-scoped telemetry.
Production metrics, billing, recovery drills and provider capacity need account
access and approved staging evidence.

## Historical standalone demo

The following Docker, AWS, and Expo instructions apply to the legacy standalone
demo. The AWS template was never provisioned or billed as part of this work.

Node >=20.19 and npm: `make demo`. Open http://127.0.0.1:8787. This installs locked
platform packages, builds and starts the synthetic demo. `make up` uses Docker.
The server is single-process/session-memory and must not be scaled horizontally
without a durable authenticated store. No real health data is supported.

`docker compose -f infra/compose.yaml --profile upstreams up --build` additionally
runs wrappers for both original projects. Original MediKiosk requires an explicitly
authorized isolated Supabase configuration. The wrapper does not manufacture a
working database or inherit the original READMEs' security claims.

## AWS IaC

CloudFormation was chosen because AWS CLI is installed and it avoids requiring
another state-management tool. `infra/aws/template.yaml` defines a VPC, one public
subnet/route, an instance restricted to CloudFront origin-facing addresses, an
HTTPS CloudFront distribution, encrypted 12 GB EBS, a $20 monthly budget, and a
scheduled function that stops the instance at 21:00 UTC (02:30 IST). No NAT,
RDS, ALB, persistent PHI store, cloud AI service or paid custom domain is created.
The cloud hosts synthetic demo data only. The Python Privacy Node stays local.

Prerequisites: intended AWS account/region authenticated, spending permission,
CloudFront prefix-list quota allowance, exact tested commit pushed to GitHub,
and optional BILLING_EMAIL for actual budget notifications. Run:

```bash
aws sts get-caller-identity
AWS_REGION=ap-south-1 BILLING_EMAIL=your-address make deploy
```

The script pins the current Git commit. A stack output gives the real HTTPS URL
only after provisioning succeeds. User-data builds can take several minutes.
Validate `/healthz`, create a session, grant consent and run the browser journey
against that URL. Do not call a CREATE_COMPLETE stack an application health check.
The current synthetic-only origin uses HTTP from CDN to EC2; real PHI needs
origin TLS and a fully reviewed security architecture before any deployment.

The managed prefix list can consume substantial security-group rule quota; confirm
account quota first. Stopping/restarting changes an instance's public DNS; update
the distribution origin or replace the stack before the next demo. Automated
startup/recovery, durable state, OIDC staging/production promotion, ECR publishing,
monitoring dashboards and automatic application rollback are pending.

## Estimated cost, not a current-price guarantee

| Resource | Conservative planning allowance / month |
|---|---:|
| One t3.micro Linux demo instance, standard CPU credits | $12 |
| 12 GB gp3 EBS | $2 |
| One public IPv4 | $4 |
| CloudFront/light demo transfer and requests | $2 |
| Tiny scheduled Lambda/EventBridge/budget usage | $1 |
| Total planning allowance | $21 |

This is an estimate, not a verified quote or proof of free-tier eligibility.
AWS free-tier/credit programmes depend on account date, plan and remaining credit.
Check [AWS Free Tier](https://aws.amazon.com/free/),
[EC2 pricing](https://aws.amazon.com/ec2/pricing/on-demand/),
[IPv4 pricing](https://aws.amazon.com/vpc/pricing/),
[EBS pricing](https://aws.amazon.com/ebs/pricing/),
[CloudFront pricing](https://aws.amazon.com/cloudfront/pricing/) and the account's
billing calculator before apply. No external service is assumed permanently free.
The $100 credit fit is conditional on confirmed account credits and bounded demo
traffic; the stack cannot prove that without billing access. A $20 budget alert
is not an automatic hard cap; daily stop reduces compute but storage remains billed.

Sarvam is disabled by default. Optional welcome TTS uses static nonclinical text,
cache, a local 20-request cap and fallback. Official pricing was checked in
DISCOVERY; account credits/retention/commercial licensing need confirmation.
Local Cognee/model execution has no API fee but uses the user's CPU/RAM/storage.

## Rollback / teardown

For a broken app, stop the instance and inspect its user-data logs; the demo
contains no durable health records to recover. Redeploy the last verified commit
through a replacement instance/stack after reviewing CloudFormation changes.
Do not re-run user-data assumptions as if they were an automatic rollback.

`make destroy` requests deletion of the demo stack. Wait for DELETE_COMPLETE and
check EC2, volumes, CloudFront, budgets and billing afterwards. The nightly stop
is not teardown. Delete only this stack; do not remove unrelated account resources.

## Mobile

`make mobile` starts the Expo development client. `cd apps/mobile && npm run
prebuild` generates Android sources; a local Gradle build is attempted and its
final status is in PROGRESS. Release builds currently use Android's development
signing configuration, suitable only for internal demos. Production signing,
iOS distribution and real-device health/notification validation are pending.

For local native builds only, `-Pdhaaga.ndkVersion=28.2.13676358` can select the already-installed NDK while preserving Expo's default. This override remains experimental until the APK build completes. The Android workflow generates an internal-demo signing key when absent; production signing must be configured separately.

## SheetJS advisory disposition

Reviewed 2026-12-04. Review again by 2027-01-04 or when the lockfile,
artifact, scanner ranges, or vendor advisories change, whichever comes first.
Scope is the single `xlsx` 0.20.3 entry in `frontend/website/package-lock.json`
resolved from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` with
integrity
`sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==`.
The downloaded tarball, its package manifest and installed module were
verified against this entry.

- `GHSA-4r6h-8v6p-xvw6` / `CVE-2023-30533`: the CDN release is outside
  the affected range ending at 0.19.2. [Vendor advisory](https://cdn.sheetjs.com/advisories/CVE-2023-30533)
- `GHSA-5pgg-2g8v-p4x9` / `CVE-2024-22363`: the CDN release is outside
  the affected range ending at 0.20.1. [Vendor advisory](https://cdn.sheetjs.com/advisories/CVE-2024-22363)

OSV-Scanner applies npm-registry ranges to this CDN package. This disposition
covers only the two matches above for the exact artifact. Keep raw scanner
output and the CI scanner enabled. [OSV-Scanner issue](https://github.com/google/osv-scanner/issues/3073)

Security CI verifies the lockfile entry, downloaded tarball checksum, package
manifest, and exact advisory records. The disposition expires at 00:00 UTC on
2027-01-04. Actions retains the original OSV JSON and scanner exit code.

## Historical secret scan dispositions

Gitleaks scans all fetched Git history. CI accepts only the reviewed finding
fingerprints in `.github/historical-gitleaks-dispositions.json`, keyed by a
digest of the commit, file, rule, line and column bounds, and scanner
fingerprint. The review covered expired synthetic JWTs, non-secret display
placeholders, and credentials the repository owner confirmed as revoked or
retired. Review the dispositions again by 2027-01-04. Actions retains the
original redacted Gitleaks JSON and scanner exit code. Changes to the reviewed
findings, scanner errors, and expired dispositions fail CI.

## PRUNE Gemini gateway and fixed interface translation review

`POST /api/v1/prune/gateway/translate-copy` accepts a fixed copy key and one
of the configured Hindi, Punjabi, Tamil, or Telugu targets. Platform admins
receive draft text for review. The website continues to serve checked-in
dictionaries. This route has no clinical inputs or patient data.

All PRUNE upstream calls target `https://api.withprune.com/v1/chat/completions`
with `redirect: "manual"`, `stream: false`, `reasoning_effort: "minimal"` for
Gemini 3.5 Flash-Lite (`"none"` for Gemini 2.5 Flash-Lite fallback), and
bounded output token caps (`128` for fixed-copy/gateway checks, `256` for
verified medicine explanations, `512` for patient symptom translations and
recovery explanations, and `1024` for clinical-note translations and SOAP
drafts). Truncated completions (`finish_reason: "length"` or
`"content_filter"`) and unapproved model identifiers are rejected fail-closed.

Approved model allowlist:
- Primary default: `gemini/gemini-3.5-flash-lite` (or `gemini-3.5-flash-lite`).
- Free-tier fallback candidate (if 3.5 is unavailable or billed): `gemini/gemini-2.5-flash-lite` (or `gemini-2.5-flash-lite`).

All upstream routes default to unavailable (`503`) with `PRUNE_SANDBOX_ENABLED`
set to `"false"` in `wrangler.jsonc`. In an isolated synthetic staging Worker
(`ENVIRONMENT=staging`, `DEMO_MODE=true`), activation additionally requires an
encrypted `PRUNE_API_KEY` Secret (never a plaintext variable),
`PRUNE_BASE_URL=https://api.withprune.com/v1`, an allowlisted `PRUNE_MODEL`,
`PRUNE_COPY_DAILY_LIMIT` between 1 and 20, and owner verification of PRUNE
Vault model availability, free-tier quota, and Shield spend caps. Note that
the current Cloudflare `PRUNE_*` bindings sit on `jeevika-api` while no
separate synthetic staging Worker or D1 database exists yet; keep
`PRUNE_SANDBOX_ENABLED` disabled until an isolated staging Worker is provisioned.

## Isolated synthetic Worker rehearsal

Migration `0025_verified_medicine_substitutions.sql` adds catalogue evidence
records tied to the exact original and substitute SKUs in one organization.
Existing signed prescriptions and their stock allocations remain intact.
Apply the migration before starting this Worker. The catalogue exposes an
alternative for review only when its verified record is current. A clinician
still reviews and signs the exact SKU. Revocation prevents new approvals,
while existing signed records preserve their original provenance. There are
no approved real-world substitution records bundled in this release.

Before running any hosted command, record the account owner’s verification of
free-plan eligibility, billing limits, branch routing and the staging
configuration. Use a dedicated Worker named `jeevika-synthetic-*` with a
matching HTTPS `workers.dev` hostname, its own D1 and optional CBC bucket,
and no production data, routes, service bindings, queue consumers, or provider
secrets. Keep the PRUNE sandbox flag absent for the core release. Run the
guard on the staging JSON inside `.local/` and verify the actual account and
secret bindings in the Cloudflare dashboard.

Run the following only from the exact reviewed SHA after the hosted gates
are open. Use a populated disposable copy of the synthetic 0018 fixture.
The approved staging config supplies the destination, so keep it separate
from the production configuration.

```sh
set -eu
STAGING_CONFIG=.local/wrangler.synthetic.json
export STAGING_CONFIG
node --import tsx scripts/prepare-integration-migrations.ts
node --import tsx -e 'require("./scripts/local-worker-config.ts").assertSyntheticWorkerConfig(process.env.STAGING_CONFIG)'
npx --no-install wrangler d1 time-travel info DB --config "$STAGING_CONFIG"
npx --no-install wrangler d1 migrations list DB --remote --config "$STAGING_CONFIG"
npx --no-install wrangler d1 migrations apply DB --remote --config "$STAGING_CONFIG"
npx --no-install wrangler d1 migrations list DB --remote --config "$STAGING_CONFIG"
VITE_API_URL=/api/v1 VITE_STAFF_COOKIE_AUTH=true VITE_PATIENT_COOKIE_AUTH=true npm run integration:build
STAGING_REVISION=$(git rev-parse HEAD)
npx --no-install wrangler deploy --config "$STAGING_CONFIG" --dry-run --outdir dist/synthetic-worker
npx --no-install wrangler deploy --config "$STAGING_CONFIG" --define "JEEVIKA_BUILD_REVISION:\"$STAGING_REVISION\""
```

On a shared synthetic deployment, open `/erp.html#/login?org=<tenant-slug>` with
the organization slug supplied by your administrator. The slug selects the
authentication scope and the server verifies the account and role in that
organization. A tenant-pinned build can use `VITE_STAFF_ORG_ID` instead. It
rejects links for another tenant. Shared builds use the demo tenant when
the link omits the slug.

Confirm the prior deployment ID, current D1 ledger, public source revision,
and frontend/Worker/schema identity. For the recovery drill, restore the
pre-migration bookmark only against disposable synthetic D1, confirm schema,
journal and stock counts, then reapply and verify migrations. Keep the live
deployment enabled until the replacement passes. If a promoted build fails,
use a previous compatible Worker version or deploy a verified forward fix.
Do not restore shared data while writes are active. [Cloudflare D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/) · [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

Clinical PRUNE routes use an in-process mock on loopback in test mode. Live
clinical requests require the controls above and
`PRUNE_APPROVED_CLINICAL_PAYLOAD_SHA256` on an isolated synthetic staging Worker.
Set it to the lowercase SHA-256 of one reviewed synthetic request's exact
serialized provider payload. A different payload requires separate review and
approval. Keep the provider disabled until the release prerequisites pass.

The doctor workspace supports side-by-side symptom and note review, evidence-only
SOAP drafts, and explanations of eligible signed recovery directions and
catalogue substitutions. The Worker rechecks care consent and clinic scope
before delivery.
Migration 0026 stores approved recovery explanations separately from original
directions. Only the reviewing clinician can publish an unmodified issued
draft, and the synthetic patient portal checks current care, pharmacy and
remote consent before reading it. Source notes and signed prescriptions stay intact.

For staging staff MFA, provision a staging-only `AUTH_TOTP_ENCRYPTION_KEY`
Worker Secret containing 32 random bytes encoded as unpadded base64url.
When rotating the primary secret without interrupting enrolled staff, set
`AUTH_TOTP_ENCRYPTION_KEY_PREVIOUS` to the retired key(s) (comma-separated
32-byte base64url secrets); verified TOTP checks automatically re-seal older
factors under the current primary key. Retain `AUTH_TOTP_ENCRYPTION_KEY_PREVIOUS`
until all active factors have rotated or undergone supervised re-enrollment.
Password hashing retains `100,000`-iteration PBKDF2-HMAC-SHA256 with per-account
random 128-bit salts because Cloudflare Workers WebCrypto caps native PBKDF2
iterations at `100,000` (while Argon2id/JS 600k exceeds the free Worker `10 ms` CPU
limit), layered with DB rate-limiting, 12–128 character patient passwords, TOTP
MFA, and WebAuthn passkeys. Synchronized passkeys (`BE`/`BS` flags and `signCount = 0`)
are validated in W3C WebAuthn crypto paths locally; physical Apple iCloud Keychain /
Google Password Manager verification stays deferred until hosted HTTPS staging and
real device checks.
Use a verified HTTPS `PUBLIC_ORIGIN` and set `WEBAUTHN_RP_ID` to its hostname.
Verify staff enrollment, a second access method and account recovery before
turning on `ENFORCE_PRIVILEGED_MFA` and `ENFORCE_STEP_UP`. Legacy plaintext
TOTP enrollments require supervised re-enrollment. Preserve the encryption key
with restricted recovery access because restoring the database alone cannot
recover encrypted TOTP factors.

### Translation coverage

| Surface | Current fixed-copy coverage | Open work |
| --- | --- | --- |
| Website catalogue | 2,029 registered keys each in English, Hindi, Punjabi and Tamil | Unregistered strings still need a route-by-route review |
| Website Telugu | 29 registered keys across sign-in, navigation, patient care and clinician workflows | 2,000 catalogue keys fall back to English |
| Flutter | Shared validated language choices in intake and onboarding, with five localized intake titles | Other screens and formatting require a separate localization pass |

Run `node --import tsx -e 'console.log(require("./packages/i18n/website.ts").websiteCopyCoverage())'`
for the exact missing registered keys. The catalogue excludes clinical records
and signed medicine instructions.
