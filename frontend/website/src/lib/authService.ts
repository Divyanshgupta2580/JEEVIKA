import type { Principal } from "../../../../packages/shared/integration";
import { closeDataSocket } from "./dataSocketSessions";
import {
  assertStaffCookieOrigin,
  CLOUDFLARE_API_BASE,
  staffAuthorization,
  staffCookieSession,
} from "./api";
import { publishSessionSync, subscribeSessionSync } from "./sessionSync";

const sessionKey = "cf_auth_session";
const authChange = "cf_auth_change";
export const cbcSessionKey = "jeevika.cbc.doctor-session.v1";

export type StaffUser = {
  id: string;
  email?: string;
  role: Exclude<Principal["role"], "PATIENT">;
  clinicId: string;
  orgId: string;
};

export type MfaPendingSignIn = {
  mfaRequired: true;
  challengeId: string;
  methods: ("totp" | "recovery" | "webauthn")[];
  expiresAt: string;
  orgId: string;
  email: string;
};

type StaffSession = { user: StaffUser; key: string; expiresAt: string; access_token?: string };

export function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBuffer(input: string): ArrayBuffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

class CloudflareAuthService {
  private verified?: { token: string; user: StaffUser };
  private verification?: { token: string; result: Promise<StaffSession | null> };
  private expires?: ReturnType<typeof setTimeout>;
  private contracts?: typeof import("../../../../packages/shared/integration");

  private async loadContracts() {
    return (this.contracts ??= await import("../../../../packages/shared/integration"));
  }

  hasStoredSession() {
    try {
      return localStorage.getItem(sessionKey) !== null;
    } catch {
      return false;
    }
  }

  private getLocalSession(): { key: string; expiresAt: string; token?: string } | null {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(sessionKey) ?? "null");
      if (staffCookieSession) {
        const cookie = this.contracts?.staffCookieMarkerSchema.safeParse(stored);
        if (cookie?.success) return cookie.data;
        if (stored !== null && this.contracts) localStorage.removeItem(sessionKey);
        return null;
      }
      const value = this.contracts?.loginResponseSchema.safeParse(stored);
      return value?.success ? { ...value.data, key: value.data.token } : null;
    } catch {
      return null;
    }
  }

  private user(principal: Principal, email?: string): StaffUser | null {
    if (principal.role === "PATIENT") return null;
    return {
      id: principal.userId,
      email,
      role: principal.role,
      clinicId: principal.clinicId,
      orgId: principal.orgId,
    };
  }

  private publish(user: StaffUser | null) {
    if (!user) sessionStorage.removeItem(cbcSessionKey);
    window.dispatchEvent(
      new CustomEvent(authChange, {
        detail: { session: user ? { user } : null },
      }),
    );
  }

  private clearVerifiedSession() {
    clearTimeout(this.expires);
    if (this.verified) closeDataSocket(this.verified.token);
    this.verified = undefined;
  }

  invalidateSession(token: string) {
    // A response belonging to a previous login must never clear a newer one.
    const stored = this.getLocalSession();
    if (stored?.key !== token) return;
    this.clearVerifiedSession();
    localStorage.removeItem(sessionKey);
    this.publish(null);
    publishSessionSync("staff", "revoked");
  }

  private remember(token: string, expiresAt: string, user: StaffUser) {
    clearTimeout(this.expires);
    this.verified = { token, user };
    this.expires = setTimeout(
      () => this.invalidateSession(token),
      Math.min(2_147_483_647, Math.max(0, Date.parse(expiresAt) - Date.now())),
    );
  }

  private async establishSession(body: unknown, email?: string): Promise<StaffUser> {
    const { loginResponseSchema, staffCookieResponseSchema } = await this.loadContracts();
    const bearerSession = staffCookieSession ? undefined : loginResponseSchema.parse(body);
    const session = bearerSession ?? staffCookieResponseSchema.parse(body);
    const user = this.user(session.principal, email);
    if (!user || Date.parse(session.expiresAt) <= Date.now()) {
      throw new Error("A valid staff session is required.");
    }
    this.clearVerifiedSession();
    sessionStorage.removeItem(cbcSessionKey);
    const key = bearerSession?.token ?? crypto.randomUUID();
    const stored = bearerSession ?? { key, expiresAt: session.expiresAt };
    localStorage.setItem(sessionKey, JSON.stringify(stored));
    this.remember(key, session.expiresAt, user);
    this.publish(user);
    publishSessionSync("staff", "login");
    return user;
  }

  private async signInOrganization(search: string) {
    const configured = import.meta.env.VITE_STAFF_ORG_ID || undefined;
    const hints = new URLSearchParams(search).getAll("org");
    const org = hints[0] ?? configured ?? "demo";
    const { loginSchema } = await this.loadContracts();
    if (hints.length > 1 || (configured && org !== configured) ||
        !loginSchema.shape.orgId.safeParse(org).success) {
      throw new Error("Staff login is unavailable.");
    }
    return org;
  }

  async signIn(email: string, password: string, search = ""): Promise<StaffUser | MfaPendingSignIn> {
    assertStaffCookieOrigin();
    const orgId = await this.signInOrganization(search);
    const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/login`, {
      method: "POST",
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        "Content-Type": "application/json",
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      body: JSON.stringify({ orgId, email, password }),
    });
    if (!response.ok) {
      const errBody: unknown = await response.json().catch(() => null);
      const errMsg =
        errBody && typeof errBody === "object" && "error" in errBody &&
        typeof (errBody as { error?: { message?: string } }).error?.message === "string"
          ? (errBody as { error: { message: string } }).error.message
          : null;
      throw new Error(
        response.status === 401
          ? "Invalid email or password."
          : errMsg ?? "Staff login is unavailable.",
      );
    }
    const body: unknown = await response.json();
    const { mfaChallengeResponseSchema } = await this.loadContracts();
    const challenge = mfaChallengeResponseSchema.safeParse(body);
    if (challenge.success) {
      return { ...challenge.data, orgId, email };
    }
    return this.establishSession(body, email);
  }

  async verifyMfaSignIn(
    orgId: string,
    challengeId: string,
    code: string,
    email?: string,
  ): Promise<StaffUser> {
    assertStaffCookieOrigin();
    const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/mfa/verify`, {
      method: "POST",
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        "Content-Type": "application/json",
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      body: JSON.stringify({ orgId, challengeId, code }),
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 ? "Invalid or expired MFA code." : "MFA verification failed.",
      );
    }
    return this.establishSession(await response.json(), email);
  }

  async signInWithPasskey(email: string, search = ""): Promise<StaffUser> {
    assertStaffCookieOrigin();
    if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) {
      throw new Error("Passkeys are not supported by this browser.");
    }
    const orgId = await this.signInOrganization(search);
    const optionsResponse = await fetch(`${CLOUDFLARE_API_BASE}/auth/webauthn/authenticate/options`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId, email }),
    });
    if (!optionsResponse.ok) {
      throw new Error(
        optionsResponse.status === 404
          ? "No active passkey found for this staff account."
          : "Passkey sign-in is unavailable on this origin.",
      );
    }
    const payload = (await optionsResponse.json()) as {
      challengeId: string;
      options: {
        challenge: string;
        rpId: string;
        timeout: number;
        userVerification: UserVerificationRequirement;
        allowCredentials: { id: string; type: "public-key"; transports?: AuthenticatorTransport[] }[];
      };
    };
    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: base64UrlToBuffer(payload.options.challenge),
        rpId: payload.options.rpId,
        timeout: payload.options.timeout,
        userVerification: payload.options.userVerification,
        allowCredentials: payload.options.allowCredentials.map((cred) => ({
          id: base64UrlToBuffer(cred.id),
          type: "public-key",
          transports: cred.transports,
        })),
      },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error("Passkey sign-in was cancelled.");
    const assertion = credential.response as AuthenticatorAssertionResponse;
    const verifyResponse = await fetch(`${CLOUDFLARE_API_BASE}/auth/webauthn/authenticate/verify`, {
      method: "POST",
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        "Content-Type": "application/json",
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      body: JSON.stringify({
        orgId,
        challengeId: payload.challengeId,
        credentialId: bufferToBase64Url(credential.rawId),
        clientDataJSON: bufferToBase64Url(assertion.clientDataJSON),
        authenticatorData: bufferToBase64Url(assertion.authenticatorData),
        signature: bufferToBase64Url(assertion.signature),
      }),
    });
    if (!verifyResponse.ok) {
      throw new Error("Passkey verification failed.");
    }
    return this.establishSession(await verifyResponse.json(), email);
  }

  async rotateSession(): Promise<StaffSession> {
    const current = await this.getSession();
    if (!current) throw new Error("Sign in again to continue.");
    assertStaffCookieOrigin();
    const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/sessions/rotate`, {
      method: "POST",
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        ...staffAuthorization(current.access_token),
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 401) this.invalidateSession(current.key);
      throw new Error("Session could not be rotated.");
    }
    const { loginResponseSchema, staffCookieResponseSchema } = await this.loadContracts();
    const body: unknown = await response.json();
    const bearer = staffCookieSession ? undefined : loginResponseSchema.parse(body);
    const parsed = bearer ?? staffCookieResponseSchema.parse(body);
    const user = this.user(parsed.principal, current.user.email) ?? current.user;
    this.clearVerifiedSession();
    const key = bearer?.token ?? crypto.randomUUID();
    const stored = bearer ?? { key, expiresAt: parsed.expiresAt };
    localStorage.setItem(sessionKey, JSON.stringify(stored));
    this.remember(key, parsed.expiresAt, user);
    this.publish(user);
    publishSessionSync("staff", "rotate");
    return { user, key, expiresAt: parsed.expiresAt, access_token: bearer?.token };
  }

  async revokeAllSessions(confirmation: { password?: string; totpCode?: string }): Promise<void> {
    const current = await this.getSession();
    if (!current) throw new Error("Sign in again to continue.");
    assertStaffCookieOrigin();
    const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/sessions/revoke-all`, {
      method: "POST",
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        "Content-Type": "application/json",
        ...staffAuthorization(current.access_token),
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      body: JSON.stringify(confirmation),
      cache: "no-store",
    });
    if (!response.ok) {
      const errBody: unknown = await response.json().catch(() => null);
      const errMsg =
        errBody && typeof errBody === "object" && "error" in errBody &&
        typeof (errBody as { error?: { message?: string } }).error?.message === "string"
          ? (errBody as { error: { message: string } }).error.message
          : null;
      throw new Error(errMsg ?? "All sessions could not be revoked.");
    }
    this.invalidateSession(current.key);
    publishSessionSync("staff", "logout");
  }

  async signUp(_email: string, _pass: string, _data?: unknown): Promise<StaffUser> {
    throw new Error("Staff self-registration is unavailable.");
  }

  async signOut() {
    const stored = this.getLocalSession();
    if (staffCookieSession && stored) {
      assertStaffCookieOrigin();
      const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/logout`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Jeevika-Session": "cookie" },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok && response.status !== 401) {
        throw new Error("Staff sign-out could not be confirmed.");
      }
      this.invalidateSession(stored.key);
      publishSessionSync("staff", "logout");
      return;
    }
    this.clearVerifiedSession();
    localStorage.removeItem(sessionKey);
    this.publish(null);
    publishSessionSync("staff", "logout");
    if (stored) {
      await fetch(`${CLOUDFLARE_API_BASE}/auth/logout`, {
        method: "POST",
        headers: staffAuthorization(stored.token),
      }).catch(() => {});
    }
  }

  onAuthStateChange(callback: (user: StaffUser | null, event?: string) => void) {
    let active = true;
    const handler = (event: Event) => {
      if (event instanceof CustomEvent) callback(this.verified?.user ?? null, "AUTH_CHANGE");
    };
    const syncLocal = () => {
      const token = this.getLocalSession()?.key;
      if (token === this.verified?.token && token) return;
      this.clearVerifiedSession();
      this.publish(null);
      if (this.hasStoredSession()) {
        void this.getSession(true)
          .then((session) => {
            if (
              active &&
              session &&
              (!token || token === session.key) &&
              this.getLocalSession()?.key === session.key
            ) {
              this.publish(session.user);
            }
          })
          .catch(() => {});
      }
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== sessionKey && event.key !== null)) return;
      syncLocal();
    };
    const unsubscribeBroadcast = subscribeSessionSync("staff", (msg) => {
      if (msg.action === "logout" || msg.action === "revoked") {
        this.clearVerifiedSession();
        localStorage.removeItem(sessionKey);
        this.publish(null);
      } else {
        syncLocal();
      }
    });
    const revalidate = () => {
      if (this.verified) void this.getSession(true).catch(() => {});
    };
    window.addEventListener(authChange, handler);
    window.addEventListener("storage", storageChanged);
    window.addEventListener("focus", revalidate);
    return () => {
      active = false;
      unsubscribeBroadcast();
      window.removeEventListener(authChange, handler);
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener("focus", revalidate);
    };
  }

  async resetPassword(_email: string) {
    // Handled through ResetPasswordPage -> /auth/password-reset/request.
  }

  async updatePassword(_password: string) {
    // Handled through ResetPasswordPage -> /auth/password-reset/confirm.
  }

  async getSession(revalidate = false): Promise<StaffSession | null> {
    if (!this.hasStoredSession()) return null;
    assertStaffCookieOrigin();
    const { principalSchema } = await this.loadContracts();
    const session = this.getLocalSession();
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) {
      this.invalidateSession(session.key);
      return null;
    }
    const known = this.verified?.token === session.key ? this.verified.user : undefined;
    if (known && !revalidate) {
      return { user: known, key: session.key, expiresAt: session.expiresAt, access_token: session.token };
    }
    if (this.verification?.token === session.key) return this.verification.result;

    const result = this.verifySession(session, principalSchema, known);
    this.verification = { token: session.key, result };
    try {
      return await result;
    } finally {
      if (this.verification?.result === result) this.verification = undefined;
    }
  }

  private async verifySession(
    session: NonNullable<ReturnType<CloudflareAuthService["getLocalSession"]>>,
    principalSchema: NonNullable<CloudflareAuthService["contracts"]>["principalSchema"],
    known?: StaffUser,
  ): Promise<StaffSession | null> {
    const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/me`, {
      ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
      headers: {
        ...staffAuthorization(session.token),
        ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401) this.invalidateSession(session.key);
    if (!response.ok || this.getLocalSession()?.key !== session.key) return null;
    const user = this.user(principalSchema.parse(await response.json()), known?.email);
    if (this.getLocalSession()?.key !== session.key) return null;
    if (!user || Date.parse(session.expiresAt) <= Date.now()) {
      this.invalidateSession(session.key);
      return null;
    }
    this.remember(session.key, session.expiresAt, user);
    if (
      known &&
      (known.id !== user.id ||
        known.role !== user.role ||
        known.clinicId !== user.clinicId ||
        known.orgId !== user.orgId)
    ) {
      sessionStorage.removeItem(cbcSessionKey);
      this.publish(user);
    }
    return { user, key: session.key, expiresAt: session.expiresAt, access_token: session.token };
  }
}

export const authService = new CloudflareAuthService();
