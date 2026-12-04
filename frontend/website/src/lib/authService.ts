import type { Principal } from "../../../../packages/shared/integration";
import { closeDataSocket } from "./dataSocketSessions";
import { assertStaffCookieOrigin, CLOUDFLARE_API_BASE, staffAuthorization, staffCookieSession } from "./api";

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

type StaffSession = { user: StaffUser; key: string; expiresAt: string; access_token?: string };

class CloudflareAuthService {
    private verified?: { token: string; user: StaffUser };
    private verification?: { token: string; result: Promise<StaffSession | null> };
    private expires?: ReturnType<typeof setTimeout>;
    private contracts?: typeof import("../../../../packages/shared/integration");

    private async loadContracts() {
        return this.contracts ??= await import("../../../../packages/shared/integration");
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
        window.dispatchEvent(new CustomEvent(authChange, {
            detail: { session: user ? { user } : null },
        }));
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
    }

    private remember(token: string, expiresAt: string, user: StaffUser) {
        clearTimeout(this.expires);
        this.verified = { token, user };
        this.expires = setTimeout(() => this.invalidateSession(token),
            Math.min(2_147_483_647, Math.max(0, Date.parse(expiresAt) - Date.now())));
    }

    async signIn(email: string, password: string) {
        assertStaffCookieOrigin();
        const response = await fetch(`${CLOUDFLARE_API_BASE}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}) },
            body: JSON.stringify({ orgId: import.meta.env.VITE_STAFF_ORG_ID || "demo", email, password }),
        });
        if (!response.ok) {
            throw new Error(response.status === 401 ? "Invalid email or password." : "Staff login is unavailable.");
        }
        const { loginResponseSchema, staffCookieResponseSchema } = await this.loadContracts();
        const body: unknown = await response.json();
        const bearerSession = staffCookieSession ? undefined : loginResponseSchema.parse(body);
        const session = bearerSession ?? staffCookieResponseSchema.parse(body);
        const user = this.user(session.principal, email);
        if (!user || Date.parse(session.expiresAt) <= Date.now()) throw new Error("A valid staff session is required.");
        this.clearVerifiedSession();
        sessionStorage.removeItem(cbcSessionKey);
        const key = bearerSession?.token ?? crypto.randomUUID();
        const stored = bearerSession ?? { key, expiresAt: session.expiresAt };
        localStorage.setItem(sessionKey, JSON.stringify(stored));
        this.remember(key, session.expiresAt, user);
        this.publish(user);
        return user;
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
                signal: AbortSignal.timeout(10000),
            });
            if (!response.ok && response.status !== 401) throw new Error("Staff sign-out could not be confirmed.");
            this.invalidateSession(stored.key);
            return;
        }
        this.clearVerifiedSession();
        localStorage.removeItem(sessionKey);
        this.publish(null);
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
        const storageChanged = (event: StorageEvent) => {
            if (event.storageArea !== localStorage || (event.key !== sessionKey && event.key !== null)) return;
            const token = this.getLocalSession()?.key;
            if (token === this.verified?.token && token) return;
            this.clearVerifiedSession();
            this.publish(null);
            if (this.hasStoredSession()) {
                void this.getSession().then((session) => {
                    if (active && session && (!token || token === session.key) &&
                        this.getLocalSession()?.key === session.key) {
                        this.publish(session.user);
                    }
                }).catch(() => {});
            }
        };
        const revalidate = () => {
            if (this.verified) void this.getSession(true).catch(() => {});
        };
        window.addEventListener(authChange, handler);
        window.addEventListener("storage", storageChanged);
        window.addEventListener("focus", revalidate);
        return () => {
            active = false;
            window.removeEventListener(authChange, handler);
            window.removeEventListener("storage", storageChanged);
            window.removeEventListener("focus", revalidate);
        };
    }

    async resetPassword(_email: string) {
        // Password reset notification
    }

    async updatePassword(_password: string) {
        // Password update notification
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
        if (known && !revalidate) return { user: known, key: session.key, expiresAt: session.expiresAt, access_token: session.token };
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
            headers: staffAuthorization(session.token),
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
        if (known && (
            known.id !== user.id || known.role !== user.role ||
            known.clinicId !== user.clinicId || known.orgId !== user.orgId
        )) {
            sessionStorage.removeItem(cbcSessionKey);
            this.publish(user);
        }
        return { user, key: session.key, expiresAt: session.expiresAt, access_token: session.token };
    }
}

export const authService = new CloudflareAuthService();
