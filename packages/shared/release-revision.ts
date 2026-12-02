declare const JEEVIKA_BUILD_REVISION: string | undefined;
export const apiCompatibility = "v1";

export function validateReleaseRevision(value: unknown): string | null {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
    ? value
    : null;
}

export const sourceRevision =
  typeof JEEVIKA_BUILD_REVISION === "undefined"
    ? null
    : validateReleaseRevision(JEEVIKA_BUILD_REVISION);
