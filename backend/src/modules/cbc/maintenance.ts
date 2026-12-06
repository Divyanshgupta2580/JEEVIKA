import { z } from "zod";
import type { Env } from "../../context";
import { tenantDb } from "../../database";

const sourcePart = z.uuid();
export const cbcSourceRetentionMs = 30 * 86400000;

export function cbcSyntheticEnvironment(env: Env) {
  return (
    ["test", "development"].includes(env.ENVIRONMENT) ||
    env.DEMO_MODE === "true"
  );
}

export function cbcSourceBucket(env: Env) {
  return cbcSyntheticEnvironment(env) ? env.CBC_DOCUMENTS : undefined;
}

export function cbcSourceBelongsTo(
  key: string,
  orgId: string,
  reportId?: string,
) {
  const parts = key.split("/");
  const [org, purpose, report, upload] = parts;
  return (
    parts.length === 4 &&
    org === orgId &&
    purpose === "cbc" &&
    (reportId === undefined || report === reportId) &&
    sourcePart.safeParse(report).success &&
    sourcePart.safeParse(upload).success
  );
}

export async function removeCbcSource(
  env: Env,
  orgId: string,
  reportId: string,
  key: string,
) {
  const bucket = cbcSourceBucket(env);
  if (!bucket) throw new Error("Source binding unavailable");
  if (cbcSourceBelongsTo(key, orgId, reportId)) await bucket.delete(key);
  // Keep historical source permission while clearing the removed file's metadata.
  await tenantDb({ db: env.DB, orgId })
    .statement(
      `UPDATE cbc_reports SET document_key=NULL,document_type=NULL,document_sha256=NULL,document_bytes=NULL
       WHERE org_id=:org AND id=? AND document_key=?`,
      reportId,
      key,
    )
    .run();
}

/** Raw sources expire after 30 days; care withdrawal immediately blocks reads. */
export async function pruneCbcSources(env: Env, orgId: string) {
  const bucket = cbcSourceBucket(env);
  if (!bucket) return;
  const db = tenantDb({ db: env.DB, orgId });
  const cutoff = new Date(Date.now() - cbcSourceRetentionMs).toISOString();
  const { results } = await db
    .statement(
      `SELECT id,document_key FROM cbc_reports WHERE org_id=:org AND document_key IS NOT NULL
    AND (deleted_at IS NOT NULL OR julianday(source_consent_at) IS NULL
      OR julianday(source_consent_at) <= julianday(?) OR EXISTS (SELECT 1 FROM consents c
      WHERE c.org_id=cbc_reports.org_id AND c.encounter_id=cbc_reports.encounter_id AND c.purpose='care' AND c.revoked_at IS NOT NULL)) LIMIT 3`,
      cutoff,
    )
    .all<{ id: string; document_key: string }>();
  for (const report of results) {
    await removeCbcSource(env, orgId, report.id, report.document_key);
  }
  // Reconcile uploads interrupted after R2.put but before metadata commit. A 24h
  // grace period prevents racing an in-flight upload; the namespace is tenant-scoped.
  const state = await db
    .statement("SELECT r2_cursor FROM cbc_maintenance WHERE org_id=:org")
    .first<{ r2_cursor: string | null }>();
  const objects = await bucket.list({
    prefix: `${orgId}/cbc/`,
    cursor: state?.r2_cursor ?? undefined,
    limit: 10,
  });
  for (const object of objects.objects) {
    if (!cbcSourceBelongsTo(object.key, orgId)) continue;
    if (object.uploaded.getTime() > Date.now() - 86400000) continue;
    const linked = await db
      .statement(
        "SELECT id FROM cbc_reports WHERE org_id=:org AND document_key=? AND deleted_at IS NULL",
        object.key,
      )
      .first<{ id: string }>();
    if (!linked) await bucket.delete(object.key);
  }
  await db
    .statement(
      "INSERT INTO cbc_maintenance(org_id,r2_cursor) VALUES(:org,?) ON CONFLICT(org_id) DO UPDATE SET r2_cursor=excluded.r2_cursor",
      objects.truncated ? objects.cursor : null,
    )
    .run();
}
