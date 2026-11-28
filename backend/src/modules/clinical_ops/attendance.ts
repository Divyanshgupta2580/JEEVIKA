import { HTTPException } from "hono/http-exception";
import type { Principal } from "../../../../packages/shared/integration";
import type { tenantDb } from "../../database";

type Repo = ReturnType<typeof tenantDb>;
type Shift = {
  id: string; start_time: string; end_time: string; grace_minutes: number; late_cutoff_minutes: number;
};
const minute = 60_000;
const day = 24 * 60 * minute;

export async function clinicDuty(db: Repo, clinic: string, stamp = new Date().toISOString()) {
  return db.statement(
    `SELECT COUNT(*) AS recorded,
       COUNT(DISTINCT CASE WHEN starts_at<=? AND ends_at>? AND checked_out_at IS NULL THEN user_id END) AS onDuty
     FROM command_attendance WHERE org_id=:org AND clinic_id=?`,
    stamp, stamp, clinic,
  ).first<{ recorded: number; onDuty: number }>();
}

export async function checkInForShift(db: Repo, person: Principal, clinic: string, userId: string) {
  const shift = await db.statement(
    `SELECT s.id,s.start_time,s.end_time,s.grace_minutes,s.late_cutoff_minutes
     FROM command_shift_assignments a JOIN command_shifts s
       ON s.org_id=a.org_id AND s.clinic_id=a.clinic_id AND s.id=a.shift_id
     JOIN users u ON u.org_id=a.org_id AND u.clinic_id=a.clinic_id AND u.id=a.user_id
     WHERE a.org_id=:org AND a.clinic_id=? AND a.user_id=?`,
    clinic, userId,
  ).first<Shift>();
  if (!shift) throw new HTTPException(404, { message: "Staff member has no assigned shift at this clinic" });
  const now = Date.now();
  const localToday = new Date(now + 330 * minute).toISOString().slice(0, 10);
  const dateAt = (time: string) => Date.parse(`${localToday}T${time}:00+05:30`);
  const startToday = dateAt(shift.start_time);
  const endToday = dateAt(shift.end_time) + (shift.end_time < shift.start_time ? day : 0);
  const early = shift.grace_minutes * minute;
  const useYesterday = now < startToday && now < endToday - day;
  const start = startToday - (useYesterday ? day : 0);
  const end = endToday - (useYesterday ? day : 0);
  if (now < start - early || now >= end)
    throw new HTTPException(409, { message: "Check-in is outside the assigned shift window" });
  const iso = (time: number) => new Date(time).toISOString();
  const shiftDay = iso(start + 330 * minute).slice(0, 10);
  const checkedIn = await db.statement(
    `INSERT INTO command_attendance(org_id,clinic_id,user_id,shift_id,shift_day,starts_at,ends_at,checked_in_at,checked_in_by,punctuality)
     SELECT a.org_id,a.clinic_id,a.user_id,s.id,?,?,?,?,?,?
     FROM command_shift_assignments a JOIN command_shifts s
       ON s.org_id=a.org_id AND s.clinic_id=a.clinic_id AND s.id=a.shift_id
     JOIN users u ON u.org_id=a.org_id AND u.clinic_id=a.clinic_id AND u.id=a.user_id
     WHERE a.org_id=:org AND a.clinic_id=? AND a.user_id=? AND s.id=? AND s.start_time=? AND s.end_time=?
       AND s.grace_minutes=? AND s.late_cutoff_minutes=?
       AND NOT EXISTS (SELECT 1 FROM command_attendance prior WHERE prior.org_id=a.org_id
         AND prior.clinic_id=a.clinic_id AND prior.user_id=a.user_id AND prior.checked_out_at IS NULL AND prior.ends_at>?)
     ON CONFLICT(org_id,clinic_id,user_id,shift_day) DO NOTHING RETURNING shift_day AS shiftDay`,
    shiftDay, iso(start), iso(end), iso(now), person.userId,
    now <= start ? "on-time" : now <= start + shift.late_cutoff_minutes * minute ? "late" : "after-cutoff",
    clinic, userId, shift.id, shift.start_time, shift.end_time, shift.grace_minutes, shift.late_cutoff_minutes, iso(now),
  ).first();
  if (!checkedIn) throw new HTTPException(409, { message: "Attendance already recorded or the shift assignment changed" });
  return checkedIn;
}
