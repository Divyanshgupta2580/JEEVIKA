export const principalRoles = [
  "SUPER_ADMIN",
  "OWNER",
  "HOSPITAL_ADMIN",
  "CLINIC_ADMIN",
  "DOCTOR",
  "NURSE",
  "STAT_NURSE",
  "CASHIER",
  "PATIENT",
] as const;

export function isPrincipalRole(
  value: string,
): value is (typeof principalRoles)[number] {
  return principalRoles.some((role) => role === value);
}
