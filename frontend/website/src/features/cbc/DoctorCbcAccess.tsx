import { closeDataSocket } from "../../lib/dataSocket";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  type Encounter,
  encounterSchema,
  loginResponseSchema,
} from "../../../../../packages/shared/integration";
import { staffCookieSession } from "../../lib/api";
import { authService } from "../../lib/authService";
import { call, cbcApi, currentCookieDoctor, legacyDoctorSession, type DoctorSession, sessionKey } from "./api";

export function DoctorCbcAccess({
  onConnect,
}: {
  onConnect: (session: DoctorSession | null, encounters: Encounter[]) => void;
}) {
  const [session, setSession] = useState<DoctorSession | null>(null);
  const [available, setAvailable] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const generation = useRef(0);
  const socketToken = useRef<string>();
  const viewLifetime = useRef<AbortController>();
  const mounted = useRef(true);
  useEffect(() => {
    let live = true;
    const lifetime = new AbortController();
    viewLifetime.current = lifetime;
    mounted.current = true;
    const restoreGeneration = generation.current;
    const expire = () => {
      generation.current++;
      if (socketToken.current) closeDataSocket(socketToken.current);
      socketToken.current = undefined;
      sessionStorage.removeItem(sessionKey);
      setSession(null);
      onConnect(null, []);
      setMessage("Clinical session ended. Connect again.");
    };
    window.addEventListener("cbc-session-expired", expire);
    // The legacy shell uses these events on sign-out; never retain CBC access across it.
    const authChange = (event: Event) => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      if (z.object({ session: z.null() }).safeParse(detail).success) expire();
    };
    window.addEventListener("cf_auth_change", authChange);
    window.addEventListener("jeevika_demo_logout", expire);
    void (async () => {
      try {
        const caps = await cbcApi.available(lifetime.signal);
        if (!live) return;
        setAvailable(caps.enabled);
        if (!caps.enabled) return;
        const raw = sessionStorage.getItem(sessionKey);
        if (staffCookieSession) sessionStorage.removeItem(sessionKey);
        const saved = staffCookieSession ? await currentCookieDoctor() :
          raw ? legacyDoctorSession(loginResponseSchema.parse(JSON.parse(raw))) : null;
        if (saved) {
          const principal = await cbcApi.me(saved.transportKey);
          if (principal.role !== "DOCTOR") {
            sessionStorage.removeItem(sessionKey);
            return;
          }
          if (!live || generation.current !== restoreGeneration) return;
          socketToken.current = saved.transportKey;
          const data = await cbcApi.encounters(saved.transportKey, lifetime.signal);
          if (live && generation.current === restoreGeneration) {
            const verified = { ...saved, principal };
            setSession(verified);
            onConnect(verified, data.encounters);
          }
        }
      } catch {
        if (live)
          setMessage(
            "Connect an authenticated clinical session to use CBC reports.",
          );
      }
    })();
    return () => {
      live = false;
      lifetime.abort();
      if (socketToken.current) closeDataSocket(socketToken.current);
      socketToken.current = undefined;
      mounted.current = false;
      generation.current++;
      window.removeEventListener("cbc-session-expired", expire);
      window.removeEventListener("cf_auth_change", authChange);
      window.removeEventListener("jeevika_demo_logout", expire);
    };
  }, [onConnect]);
  useEffect(() => {
    if (!session) return;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    const expiry = window.setTimeout(
      () => window.dispatchEvent(new Event("cbc-session-expired")),
      Math.max(0, remaining),
    );
    const lifetime = new AbortController();
    let refreshing = false,
      live = true;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const principal = await cbcApi.me(session.transportKey);
        if (principal.role !== "DOCTOR")
          throw new Error("Doctor authorization ended");
        if (!live) return;
        const data = await cbcApi.encounters(session.transportKey, lifetime.signal);
        if (live) onConnect(session, data.encounters);
      } catch (error) {
        if (live && error instanceof Error && error.message === "Doctor authorization ended")
          window.dispatchEvent(new Event("cbc-session-expired"));
      } finally {
        refreshing = false;
      }
    };
    const focus = () => {
      void refresh();
    };
    const interval = window.setInterval(focus, 30000);
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      lifetime.abort();
      clearTimeout(expiry);
      clearInterval(interval);
      window.removeEventListener("focus", focus);
    };
  }, [session, onConnect]);
  async function connect(form: HTMLFormElement) {
    const fields = new FormData(form),
      requestGeneration = ++generation.current;
    const signal = viewLifetime.current?.signal;
    setBusy(true);
    setMessage("");
    try {
      const org = String(fields.get("org"));
      const email = String(fields.get("email"));
      const password = String(fields.get("password"));
      const legacy = await cbcApi.login(org, email, password);
      const result = legacyDoctorSession(legacy);
      if (result.principal.role !== "DOCTOR")
        throw new Error("Connect using an authorized doctor account.");
      if (!mounted.current || generation.current !== requestGeneration) return;
      socketToken.current = result.transportKey;
      const data = await cbcApi.encounters(result.transportKey, signal);
      if (!mounted.current || generation.current !== requestGeneration) return;
      sessionStorage.setItem(sessionKey, JSON.stringify(legacy));
      setSession(result);
      onConnect(result, data.encounters);
      form.reset();
    } catch (error) {
      if (socketToken.current) closeDataSocket(socketToken.current);
      socketToken.current = undefined;
      setMessage(error instanceof Error ? error.message : "Could not connect.");
    } finally {
      setBusy(false);
    }
  }
  async function addSynthetic() {
    if (!session || !name.trim()) return;
    const requestGeneration = generation.current;
    const signal = viewLifetime.current?.signal;
    setBusy(true);
    setMessage("");
    try {
      await call("/encounters", encounterSchema, session.transportKey, "POST", {
        patient: {
          name: `Synthetic ${name.trim()}`,
          birthDate: "1980-01-01",
          gender: "female",
          language: "en-IN",
        },
        chiefComplaint: "Synthetic CBC workflow demonstration",
        answers: { chestPain: "no", breathless: "no", fainting: "no" },
        careConsent: true,
        synthetic: true,
      }, signal);
      if (!mounted.current || generation.current !== requestGeneration) return;
      const data = await cbcApi.encounters(session.transportKey, signal);
      if (mounted.current && generation.current === requestGeneration) {
        onConnect(session, data.encounters);
        setName("");
      }
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not create synthetic encounter.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="jvk-opd-card p-4 sm:p-5 space-y-3"
      aria-label="CBC clinical access"
    >
      <h2 className="jvk-opd-panel-title">
        CBC clinical workspace{" "}
        <span className="text-xs font-normal text-amber-800">
          Synthetic records only
        </span>
      </h2>
      {!available ? (
        <p className="text-sm text-slate-600">
          CBC requires the authenticated local clinical workspace. Production
          patient-record access is not configured.
        </p>
      ) : !session && staffCookieSession ? (
        <p className="text-sm text-slate-600">Sign in to the staff workspace with a doctor account to use CBC reports.</p>
      ) : !session ? (
        <form
          className="jvk-opd-cbc-sign-in"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(event.currentTarget);
          }}
        >
          <label className="text-xs">
            Organization
            <input
              name="org"
              required
              className="mt-1 block w-full rounded-lg border border-[#CEDAD3] bg-white p-2 text-sm"
              autoComplete="organization"
            />
          </label>
          <label className="text-xs">
            Clinical email
            <input
              name="email"
              type="email"
              required
              className="mt-1 block w-full rounded-lg border border-[#CEDAD3] bg-white p-2 text-sm"
              autoComplete="username"
            />
          </label>
          <label className="text-xs">
            Clinical password
            <input
              name="password"
              type="password"
              required
              className="mt-1 block w-full rounded-lg border border-[#CEDAD3] bg-white p-2 text-sm"
              autoComplete="current-password"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="jvk-opd-primary-btn min-h-10 px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            Connect clinical session
          </button>
          <p className="col-span-full text-xs text-[#4F635B]">
            Use the configured clinical account. The ERP demo login does not
            authorize report access.
          </p>
        </form>
      ) : (
        <>
          <div className="flex gap-3 items-center text-sm">
            <span>
              Doctor connected · {session.principal.orgId} /{" "}
              {session.principal.clinicId}
            </span>
            <button
              type="button"
              className="underline"
              onClick={() => {
                generation.current++;
                if (staffCookieSession) {
                  void authService.signOut().catch(() => setMessage("Staff sign-out could not be confirmed. Try again."));
                  return;
                }
                void call(
                  "/auth/logout",
                  z.object({ loggedOut: z.boolean() }),
                  session.transportKey,
                  "POST",
                ).catch(() => {});
                socketToken.current = undefined;
                sessionStorage.removeItem(sessionKey);
                setSession(null);
                onConnect(null, []);
              }}
            >
              {staffCookieSession ? "Sign out of staff workspace" : "Disconnect CBC session"}
            </button>
          </div>
          <p className="text-xs text-slate-600">
            Select an authorized synthetic consultation from the existing
            patient queue. Legacy/demo rows without a verified clinical
            encounter remain unavailable for CBC.
          </p>
          <form
            className="flex flex-wrap gap-2 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              void addSynthetic();
            }}
          >
            <label className="text-xs">
              Synthetic demo name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                placeholder="Fictional name only"
                className="ml-2 border rounded p-2"
                required
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="border rounded p-2 text-xs"
            >
              Add synthetic consultation
            </button>
            <span className="text-xs text-slate-500">
              Creates an explicitly synthetic adult record and demo care
              consent.
            </span>
          </form>
        </>
      )}
      {message && (
        <p role="status" className="text-sm text-amber-900">
          {message}
        </p>
      )}
    </section>
  );
}
