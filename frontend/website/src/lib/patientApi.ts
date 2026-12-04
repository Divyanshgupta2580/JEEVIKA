import { useEffect, useState, useSyncExternalStore } from "react";
import { CLOUDFLARE_API_BASE } from "./api";
import { closeDataSocket } from "./dataSocketSessions";
import { publishSessionSync, subscribeSessionSync } from "./sessionSync";

const key = "jeevika_patient_session_v1";
const cookieMode = import.meta.env.VITE_PATIENT_COOKIE_AUTH === "true";
const markerKey = "jeevika_patient_browser_session";
const cookieHeader = "patient-cookie";
const sessionChanged = "jeevika-patient-session-changed";
export type PatientSession = { patientId: string; expiresAt: string };

export function patientToken() {
  if (!cookieMode) return sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  const marker = localStorage.getItem(markerKey);
  return marker && /^[0-9a-f-]{36}$/.test(marker) ? marker : null;
}

export function acceptPatientLogin(result: { token?: string; sessionMode?: string }) {
  if (cookieMode && result.sessionMode === "cookie" && result.token === undefined) {
    setPatientToken(crypto.randomUUID());
    return true;
  }
  if (!cookieMode && result.token) {
    setPatientToken(result.token);
    return true;
  }
  return false;
}
export function setPatientToken(token: string | null) {
  const previous = patientToken();
  if (previous === token) return;
  if (previous) closeDataSocket(previous);
  const storage = cookieMode ? localStorage : sessionStorage;
  const storageKey = cookieMode ? markerKey : key;
  if (token) storage.setItem(storageKey, token);
  else storage.removeItem(storageKey);
  window.dispatchEvent(new Event(sessionChanged));
  publishSessionSync("patient", token ? "login" : "logout");
}

function subscribeToPatientSession(listener: () => void) {
  window.addEventListener(sessionChanged, listener);
  const changed = (event: StorageEvent) => {
    if (cookieMode && event.storageArea === localStorage && (event.key === markerKey || event.key === null)) listener();
  };
  const unsubscribeBroadcast = subscribeSessionSync("patient", (msg) => {
    if (msg.action === "logout" || msg.action === "revoked") {
      if (cookieMode) localStorage.removeItem(markerKey);
      else sessionStorage.removeItem(key);
    }
    listener();
  });
  window.addEventListener("storage", changed);
  return () => {
    unsubscribeBroadcast();
    window.removeEventListener(sessionChanged, listener);
    window.removeEventListener("storage", changed);
  };
}

export function usePatientSessionToken() {
  return useSyncExternalStore(subscribeToPatientSession, patientToken);
}

export class PatientApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function patientRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: unknown;
    token?: string | null;
    signal?: AbortSignal;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const mint = path === "/auth/patient/login" || path === "/auth/patient/signup" ||
    path === "/auth/patient/sessions/rotate" ||
    path === "/auth/patient/sessions/revoke-all" ||
    (path === "/auth/patient/otp/verify" && typeof options.body === "object" && options.body !== null &&
     "purpose" in options.body && options.body.purpose === "home");
  const withCookie = cookieMode && (mint || Boolean(options.token));
  if (withCookie && (window.location.protocol !== "https:" ||
      new URL(CLOUDFLARE_API_BASE, window.location.href).origin !== window.location.origin)) {
    throw new Error("Patient sign-in requires the same HTTPS origin as the portal.");
  }
  const response = await fetch(`${CLOUDFLARE_API_BASE}${path}`, {
    method: options.method,
    ...(cookieMode ? { credentials: withCookie ? "same-origin" : "omit" } : {}),
    signal: options.signal,
    cache: "no-store",
    headers: {
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...(withCookie ? { "X-Jeevika-Session": cookieHeader } :
        options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.idempotencyKey
        ? { "Idempotency-Key": options.idempotencyKey }
        : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    if (response.status === 401 && options.token && patientToken() === options.token) {
      setPatientToken(null);
    }
    const body: unknown = await response.json().catch(() => null);
    const apiError =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : null;
    const statusMessage =
      response.status === 401
        ? "The session or verification code is invalid or expired."
        : response.status === 429
          ? "Too many requests. Wait a few minutes and try again."
          : response.status === 409
            ? "This record was already submitted."
            : response.status === 400
              ? "Check the entered information and try again."
              : response.status === 403
                ? "Access is unavailable for this request."
                : "The service is unavailable. Try again.";
    throw new PatientApiError(response.status, apiError ?? statusMessage);
  }
  return response.json() as Promise<T>;
}

export function usePatientData<T>(
  path: string,
  revision = 0,
  authenticated = true,
) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    setResult({});
    const token = authenticated ? patientToken() : null;
    patientRequest<T>(path, { token, signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ data });
      },
      (error: Error) => {
        if (controller.signal.aborted) return;
        setResult({ error: error.message });
      },
    );
    return () => controller.abort();
  }, [path, revision, authenticated]);
  return result;
}
