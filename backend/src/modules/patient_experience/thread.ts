import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type Database, tenantDb } from "../../database";

const pageSize = 80;
const cursorSchema = z.tuple([
  z.string().min(1).max(64),
  z.number().int().min(0).max(4),
  z.string().min(1).max(256),
]);

const encounters = `FROM scope s
  JOIN encounters e ON e.org_id=s.org_id AND e.patient_id=s.patient_id`;
// A consent point lookup runs only for the requested patient's encounters.
const careConsent = `EXISTS (SELECT 1 FROM consents c
  WHERE c.org_id=e.org_id AND c.encounter_id=e.id AND c.patient_id=e.patient_id
    AND c.purpose='care' AND c.revoked_at IS NULL)`;

const sources = [
  {
    id: "e.id", time: "e.created_at",
    title: "CASE WHEN EXISTS (SELECT 1 FROM kiosk_intakes k INDEXED BY kiosk_patient_encounter WHERE k.org_id=e.org_id AND k.encounter_id=e.id AND k.clinic_id=e.clinic_id AND k.token_number<>'') THEN 'Kiosk intake' ELSE 'Clinic intake' END",
    source: "CASE WHEN q.title='Kiosk intake' THEN 'Kiosk' ELSE 'Clinic' END",
    from: encounters, filter: careConsent,
  },
  {
    id: "e.id", time: "e.reviewed_at", title: "'Consultation reviewed'",
    source: "'Clinic'", from: encounters, filter: `e.reviewed_at IS NOT NULL AND ${careConsent}`,
  },
  {
    id: "d.day", time: "d.created_at", title: "'Daily check-in'",
    source: "'Patient'",
    from: "FROM scope s JOIN patient_check_ins d ON d.org_id=s.org_id AND d.patient_id=s.patient_id",
  },
  {
    id: "r.id", time: "r.signed_at", title: "'Prescription signed'",
    source: "'Pharmacy record'", filter: careConsent,
    from: `${encounters}
      JOIN signed_prescriptions r ON r.org_id=e.org_id AND r.encounter_id=e.id AND r.clinic_id=e.clinic_id`,
  },
  {
    id: "f.sale_id", time: "f.created_at", title: "'Medicine dispensed'",
    source: "'Pharmacy record'", prescription: "f.prescription_id", filter: careConsent,
    from: `${encounters}
      JOIN continuity_fulfillments f ON f.org_id=e.org_id AND f.encounter_id=e.id AND f.clinic_id=e.clinic_id`,
  },
];

function parseCursor(raw: string | undefined) {
  if (raw === undefined) return null;
  try {
    if (raw.length <= 1024) return cursorSchema.parse(JSON.parse(raw));
  } catch {
    throw new HTTPException(400, { message: "Invalid history cursor" });
  }
  throw new HTTPException(400, { message: "Invalid history cursor" });
}

type ThreadRow = {
  id: string;
  title: string;
  source: string;
  occurredAt: string;
  prescriptionId: string | null;
  kind: number;
};

export async function patientThread(
  database: Database, orgId: string, patientId: string, currentDay: string,
  rawCursor: string | undefined,
) {
  const cursor = parseCursor(rawCursor);
  const db = tenantDb({ db: database, orgId });
  const select = sources.map(({ id, time, title, source, from, filter, prescription }, kind) => {
    // The same tuple orders each source and the merged result. Query only the
    // older side of that tuple so deep pages do not revisit newer events.
    const cursorFilter = cursor && (cursor[1] === kind
      ? `AND (${time},${id}) < (s.cursor_time,s.cursor_id)`
      : `AND ${time} ${kind < cursor[1] ? "<=" : "<"} s.cursor_time`);
    return `SELECT q.id,q.occurredAt,q.title,${source} AS source,q.prescriptionId,${kind} AS kind FROM (
      SELECT ${id} AS id,${time} AS occurredAt,${title} AS title,${prescription ?? "NULL"} AS prescriptionId
      ${from}
      WHERE ${filter ?? "1"} ${cursorFilter ?? ""}
      ORDER BY ${time} DESC,${id} DESC LIMIT ${pageSize + 1}
    ) q`;
  }).join(" UNION ALL ");
  const [rows, checkIn] = await Promise.all([
    db.statement(
      `WITH scope AS (SELECT :org AS org_id,? AS patient_id,? AS cursor_time,? AS cursor_id)
      ${select} ORDER BY occurredAt DESC,kind DESC,id DESC LIMIT ${pageSize + 1}`,
      patientId, cursor?.[0] ?? null, cursor?.[2] ?? null,
    ).all<ThreadRow>(),
    db.statement(
      "SELECT 1 FROM patient_check_ins WHERE org_id=:org AND patient_id=? AND day=?",
      patientId, currentDay,
    ).first(),
  ]);
  const page = rows.results.slice(0, pageSize);
  const last = page.at(-1);
  return {
    events: page.map(({ kind, id, prescriptionId, ...event }) => ({
      ...event, id: kind === 1 ? `${id}-review` : id,
      ...(prescriptionId !== null ? { prescriptionId } : {}),
    })),
    nextCursor: last && rows.results.length > pageSize
      ? JSON.stringify([last.occurredAt, last.kind, last.id])
      : null,
    nextAction: checkIn ? null : "check-in",
  };
}
