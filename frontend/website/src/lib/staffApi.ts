import { useEffect, useState } from "react";
import { CLOUDFLARE_API_BASE, staffCookieSession } from "./api";
import { authService } from "./authService";

export class StaffApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function staffApi<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const session = await authService.getSession();
  options.signal?.throwIfAborted();
  if (!session) throw new Error("Sign in again to continue.");
  const headers = new Headers(options.headers);
  headers.delete("Authorization");
  if (session.access_token) headers.set("Authorization", `Bearer ${session.access_token}`);
  if (staffCookieSession) headers.set("X-Jeevika-Session", "cookie");
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${CLOUDFLARE_API_BASE}${path}`, {
    ...options,
    ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
    headers,
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 401) authService.invalidateSession(session.key);
    const message =
      response.status === 403
        ? "You do not have access to this operation."
        : response.status === 404
          ? "This record is unavailable."
          : response.status === 409
            ? "The case changed. Reopen it before saving."
            : response.status === 400
              ? "Check the submitted fields and try again."
              : response.status === 401
                ? "Sign in again to continue."
                : "The service is unavailable. Try again.";
    throw new StaffApiError(message, response.status);
  }
  return response.json() as Promise<T>;
}

export function useStaffData<T>(
  path: string | null,
  revision = 0,
): { data?: T; error?: string } {
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    staffApi<T>(path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ path, revision, data });
      },
      (error: Error) => {
        if (!controller.signal.aborted) setResult({ path, revision, error: error.message });
      },
    );
    return () => controller.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision ? result : {};
}
