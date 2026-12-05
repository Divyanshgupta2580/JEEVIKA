import { useState, type FormEvent } from "react";
import { Button, Input } from "@/components/ui/basic";
import {
  authService,
  base64UrlToBuffer,
  bufferToBase64Url,
} from "@/lib/authService";
import { staffApi, useStaffData } from "@/lib/staffApi";

type StaffSession = {
  id: string;
  current: boolean;
  expiresAt: string;
  deviceId?: string | null;
  deviceLabel?: string;
  lastSeenAt?: string | null;
  amr?: string[];
  stepUpActive?: boolean;
  stepUpUntil?: string | null;
};

type MfaStatus = {
  enrolled: boolean;
  verified: boolean;
  method: string | null;
  privilegedRole: boolean;
  mfaRequiredForPrivilege: boolean;
  recoveryRemainingCount: number;
  passkeyCount: number;
  stepUpActive: boolean;
  stepUpUntil: string | null;
  amr: string[];
};

type WebAuthnCapabilities = {
  supported: boolean;
  rpId: string;
  originVerified: boolean;
  registrationAllowed: boolean;
  reason?: string;
};

type WebAuthnCredentialItem = {
  id: string;
  deviceLabel: string;
  rpId: string;
  origin: string;
  coseAlg: number;
  signCount: number;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

function SessionList() {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<string>();
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [enrollData, setEnrollData] = useState<{
    secret: string;
    otpauthUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [enrollPromptOpen, setEnrollPromptOpen] = useState(false);
  const [passkeyPromptOpen, setPasskeyPromptOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const result = useStaffData<{ sessions: StaffSession[]; limited: boolean }>(
    "/auth/sessions",
    revision,
  );
  const mfa = useStaffData<MfaStatus>("/auth/mfa/status", revision);
  const passkeyCaps = useStaffData<WebAuthnCapabilities>(
    "/auth/webauthn/capabilities",
    revision,
  );
  const passkeys = useStaffData<{ credentials: WebAuthnCredentialItem[] }>(
    "/auth/webauthn/credentials",
    revision,
  );

  const mfaEnabled = mfa.data?.verified === true;
  const stepUpActive = mfa.data?.stepUpActive === true;

  async function revoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    const totpCode = String(data.get("totpCode") ?? "");
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi(`/auth/sessions/${encodeURIComponent(selected)}/revoke`, {
        method: "POST",
        body: JSON.stringify(mfaEnabled ? { totpCode } : { password }),
      });
      select(undefined);
      setNotice("Session revoked.");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Session could not be revoked.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function rotateCurrentSession() {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await authService.rotateSession();
      setNotice("Current session rotated cleanly.");
      setRevision((v) => v + 1);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Session could not be rotated.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function revokeAllDevices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    const totpCode = String(data.get("totpCode") ?? "");
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await authService.revokeAllSessions(
        stepUpActive ? {} : mfaEnabled ? { totpCode } : { password },
      );
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "All sessions could not be revoked.",
      );
      setBusy(false);
    }
  }

  async function submitStepUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const secret = String(data.get("credential") ?? "").trim();
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi("/auth/step-up", {
        method: "POST",
        body: JSON.stringify(
          mfaEnabled
            ? { method: "totp", code: secret }
            : { method: "password", password: secret },
        ),
      });
      setStepUpOpen(false);
      setNotice("Step-up verification active for 5 minutes.");
      setRevision((v) => v + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Step-up verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function beginTotpEnrollment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const enrolled = await staffApi<{
        secret: string;
        otpauthUri: string;
        recoveryCodes: string[];
      }>("/auth/mfa/totp/enroll", {
        method: "POST",
        body: JSON.stringify(stepUpActive ? {} : { password }),
      });
      setEnrollPromptOpen(false);
      setEnrollData(enrolled);
      setNotice("Save your recovery codes and confirm a 6-digit code from your authenticator app.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not start MFA enrollment.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmTotpEnrollment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "").trim();
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi("/auth/mfa/totp/confirm", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      setEnrollData(null);
      setNotice("Two-factor authentication activated and older sessions revoked.");
      setRevision((v) => v + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not confirm TOTP code.");
    } finally {
      setBusy(false);
    }
  }

  async function disableTotp() {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi("/auth/mfa/disable", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice("MFA disabled; sign in again to refresh session security.");
      await authService.signOut().catch(() => {});
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Complete step-up verification before disabling MFA.",
      );
      setBusy(false);
    }
  }

  async function registerPasskey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const deviceLabel = String(formData.get("deviceLabel") ?? "Workstation Passkey").trim();
    const password = String(formData.get("password") ?? "");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) {
        throw new Error("Passkeys are unavailable in this browser.");
      }
      const start = await staffApi<{
        challengeId: string;
        options: {
          challenge: string;
          rp: { id: string; name: string };
          user: { id: string; name: string; displayName: string };
          pubKeyCredParams: PublicKeyCredentialParameters[];
          timeout: number;
          attestation: AttestationConveyancePreference;
          authenticatorSelection: AuthenticatorSelectionCriteria;
          excludeCredentials: { id: string; type: "public-key" }[];
        };
      }>("/auth/webauthn/register/options", {
        method: "POST",
        body: JSON.stringify({
          deviceLabel,
          ...(stepUpActive || mfaEnabled ? {} : { password }),
        }),
      });
      const created = (await navigator.credentials.create({
        publicKey: {
          challenge: base64UrlToBuffer(start.options.challenge),
          rp: start.options.rp,
          user: {
            id: base64UrlToBuffer(start.options.user.id),
            name: start.options.user.name,
            displayName: start.options.user.displayName,
          },
          pubKeyCredParams: start.options.pubKeyCredParams,
          timeout: start.options.timeout,
          attestation: start.options.attestation,
          authenticatorSelection: start.options.authenticatorSelection,
          excludeCredentials: start.options.excludeCredentials.map((cred) => ({
            id: base64UrlToBuffer(cred.id),
            type: "public-key",
          })),
        },
      })) as PublicKeyCredential | null;
      if (!created) throw new Error("Passkey enrollment was cancelled.");
      const response = created.response as AuthenticatorAttestationResponse;
      await staffApi("/auth/webauthn/register/verify", {
        method: "POST",
        body: JSON.stringify({
          challengeId: start.challengeId,
          credentialId: bufferToBase64Url(created.rawId),
          clientDataJSON: bufferToBase64Url(response.clientDataJSON),
          attestationObject: bufferToBase64Url(response.attestationObject),
          deviceLabel,
          transports:
            typeof response.getTransports === "function"
              ? response.getTransports()
              : ["internal"],
        }),
      });
      form.reset();
      setPasskeyPromptOpen(false);
      setNotice("Passkey enrolled and bound to this verified origin.");
      setRevision((v) => v + 1);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Passkey enrollment failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function revokePasskey(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi(`/auth/webauthn/credentials/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice("Passkey revoked and sibling sessions cleared.");
      setRevision((v) => v + 1);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Complete step-up verification before revoking a passkey.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-4">
      {!result.data && (
        <p role={result.error ? "alert" : "status"}>
          {result.error ?? "Loading active sessions…"}
        </p>
      )}
      {result.data?.limited && (
        <p>Showing your 25 most recent active sessions.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={() => void rotateCurrentSession()}
        >
          Rotate session
        </Button>
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={() => {
            setStepUpOpen((prev) => !prev);
            setError("");
          }}
        >
          {stepUpActive ? "Refresh step-up" : "Verify step-up"}
        </Button>
        <Button
          variant="outline"
          type="button"
          disabled={busy}
          onClick={() => {
            setConfirmingAll((prev) => !prev);
            setError("");
          }}
        >
          Sign out all devices
        </Button>
        {mfa.data && (
          <span className="text-xs text-slate-600">
            Auth methods: {(mfa.data.amr ?? ["pwd"]).join(" + ")} ·{" "}
            {stepUpActive && mfa.data.stepUpUntil
              ? `Step-up active until ${new Date(mfa.data.stepUpUntil).toLocaleTimeString()}`
              : "Standard elevation"}
          </span>
        )}
      </div>

      {stepUpOpen && (
        <form
          className="flex flex-wrap items-end gap-2 rounded-md border bg-slate-50 p-3"
          onSubmit={(e) => void submitStepUp(e)}
        >
          <label className="text-xs font-medium">
            {mfaEnabled ? "Enter 6-digit MFA code" : "Confirm staff password"}
            <Input
              name="credential"
              type={mfaEnabled ? "text" : "password"}
              autoComplete={mfaEnabled ? "one-time-code" : "current-password"}
              required
              disabled={busy}
            />
          </label>
          <Button type="submit" disabled={busy}>
            Confirm step-up
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={() => setStepUpOpen(false)}
          >
            Cancel
          </Button>
        </form>
      )}

      {confirmingAll && (
        <form
          className="flex flex-wrap items-end gap-2 rounded-md border border-rose-200 bg-rose-50/50 p-3"
          onSubmit={(e) => void revokeAllDevices(e)}
        >
          {!stepUpActive && (
            <label className="text-xs font-medium">
              {mfaEnabled ? "MFA code to sign out all devices" : "Confirm staff password"}
              <Input
                name={mfaEnabled ? "totpCode" : "password"}
                type={mfaEnabled ? "text" : "password"}
                required
                disabled={busy}
              />
            </label>
          )}
          <Button type="submit" disabled={busy}>
            Confirm revoke all sessions
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={() => setConfirmingAll(false)}
          >
            Cancel
          </Button>
        </form>
      )}

      <ul className="space-y-2">
        {result.data?.sessions.map((session, index) => (
          <li
            key={session.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5"
          >
            <div>
              <p className="font-medium">
                {session.current ? "Current session" : `Device session ${index}`} ·{" "}
                <span className="text-slate-600">{session.deviceLabel ?? "Web client"}</span>
              </p>
              <p className="text-xs text-slate-500">
                Auth: {(session.amr ?? ["pwd"]).join(", ")} · Expires{" "}
                {new Date(session.expiresAt).toLocaleString()}
                {session.lastSeenAt
                  ? ` · Active ${new Date(session.lastSeenAt).toLocaleTimeString()}`
                  : ""}
              </p>
            </div>
            {!session.current && (
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => {
                  select(session.id);
                  setError("");
                  setNotice("");
                }}
              >
                Revoke session
              </Button>
            )}
          </li>
        ))}
      </ul>

      {selected && (
        <form
          className="flex flex-wrap items-end gap-2 rounded-md border p-3"
          key={selected}
          onSubmit={(event) => void revoke(event)}
        >
          {!stepUpActive && (
            <label>
              {mfaEnabled ? "Enter 6-digit MFA code" : "Confirm your staff password"}
              <Input
                name={mfaEnabled ? "totpCode" : "password"}
                type={mfaEnabled ? "text" : "password"}
                autoComplete={mfaEnabled ? "one-time-code" : "current-password"}
                required
                disabled={busy}
              />
            </label>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? "Revoking…" : "Confirm revocation"}
          </Button>
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={() => select(undefined)}
          >
            Cancel
          </Button>
        </form>
      )}

      <div className="grid gap-3 pt-2 sm:grid-cols-2">
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-xs uppercase tracking-wide text-slate-700">
              Two-Factor Authentication (TOTP)
            </h4>
            <span className="text-xs font-medium text-emerald-700">
              {mfaEnabled
                ? `Active (${mfa.data?.recoveryRemainingCount ?? 0} recovery codes)`
                : "Not enrolled"}
            </span>
          </div>
          {!mfaEnabled && !enrollData && (
            <>
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => setEnrollPromptOpen((prev) => !prev)}
              >
                Enable TOTP MFA
              </Button>
              {enrollPromptOpen && (
                <form
                  className="space-y-2 pt-2"
                  onSubmit={(e) => void beginTotpEnrollment(e)}
                >
                  {!stepUpActive && (
                    <Input
                      name="password"
                      type="password"
                      placeholder="Current staff password"
                      required
                      disabled={busy}
                    />
                  )}
                  <Button type="submit" disabled={busy}>
                    Generate authenticator secret
                  </Button>
                </form>
              )}
            </>
          )}
          {enrollData && (
            <div className="space-y-2 text-xs">
              <p>
                Secret: <code className="font-mono break-all">{enrollData.secret}</code>
              </p>
              <p className="text-slate-600">
                Save one-time recovery codes:{" "}
                <span className="font-mono">{enrollData.recoveryCodes.join(", ")}</span>
              </p>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => void confirmTotpEnrollment(e)}
              >
                <Input
                  name="code"
                  placeholder="6-digit TOTP"
                  maxLength={6}
                  required
                  disabled={busy}
                />
                <Button type="submit" disabled={busy}>
                  Verify &amp; Activate
                </Button>
              </form>
            </div>
          )}
          {mfaEnabled && (
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void disableTotp()}
            >
              Disable MFA (requires step-up)
            </Button>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-xs uppercase tracking-wide text-slate-700">
              Passkeys (WebAuthn)
            </h4>
            <span className="text-xs text-slate-600">
              {passkeys.data?.credentials.filter((c) => !c.revokedAt).length ?? 0} active
            </span>
          </div>
          {passkeyCaps.data && !passkeyCaps.data.registrationAllowed && (
            <p className="text-xs text-amber-700">
              {passkeyCaps.data.reason ??
                "Passkey enrollment requires a verified HTTPS PUBLIC_ORIGIN."}
            </p>
          )}
          <Button
            variant="outline"
            type="button"
            disabled={busy || passkeyCaps.data?.registrationAllowed === false}
            onClick={() => setPasskeyPromptOpen((prev) => !prev)}
          >
            Enroll passkey
          </Button>
          {passkeyPromptOpen && (
            <form className="space-y-2 pt-1" onSubmit={(e) => void registerPasskey(e)}>
              <Input
                name="deviceLabel"
                placeholder="Device label (e.g. Clinic MacBook)"
                required
                disabled={busy}
              />
              {!stepUpActive && !mfaEnabled && (
                <Input
                  name="password"
                  type="password"
                  placeholder="Confirm staff password"
                  required
                  disabled={busy}
                />
              )}
              <Button type="submit" disabled={busy}>
                Create WebAuthn Passkey
              </Button>
            </form>
          )}
          {passkeys.data?.credentials.map((cred) => (
            <div
              key={cred.id}
              className="flex items-center justify-between gap-2 border-t pt-2 text-xs"
            >
              <span>
                {cred.deviceLabel} ({cred.rpId}) · uses {cred.signCount}
                {cred.revokedAt ? " · Revoked" : ""}
              </span>
              {!cred.revokedAt && (
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => void revokePasskey(cred.id)}
                >
                  Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="text-rose-700">{error}</p>}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
    </div>
  );
}

export function StaffSessions() {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={
        open
          ? "w-full rounded-xl border border-[#DCE6DF] bg-[#FFFDF8] p-4 text-sm"
          : "ml-auto w-fit rounded-lg border border-[#E2EAE4] bg-[#FFFDF8] px-3 py-1 text-xs text-[#3C544C]"
      }
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className={open ? "cursor-pointer font-semibold text-[#0E2420]" : "cursor-pointer font-medium"}>Your active sessions</summary>
      {open && <SessionList />}
    </details>
  );
}
