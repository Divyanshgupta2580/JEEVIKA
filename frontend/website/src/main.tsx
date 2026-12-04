import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  ApiError,
  integrationClient,
} from "../../../packages/api-client/integration";
import { sentinel } from "../../../packages/engine";
import { patientLanguages } from "../../../packages/shared/patient-experience";
import type { sentinelInputSchema } from "../../../packages/shared/contracts";
import {
  type Encounter,
  intakeSchema,
  type Principal,
  loginResponseSchema,
  staffCookieMarkerSchema,
  staffCookieResponseSchema,
} from "../../../packages/shared/integration";
import { assertStaffCookieOrigin, CLOUDFLARE_API_BASE, staffCookieSession } from "./lib/api";
import { closeDataSocket, socketRequest } from "./lib/dataSocket";
import { publishSessionSync, subscribeSessionSync } from "./lib/sessionSync";
import { formatWebsiteDateTime } from "./lib/localeFormat";
import "./style.css";
import "./design-system/workspace.css";
import {
  ClipboardPlus,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  ChevronDown,
} from "lucide-react";
import {
  ClinicalStatusBadge as Badge,
  MetricCard,
} from "./components/ui/clinical";
import { VoiceInput } from "./components/VoiceInput";
import { WebsiteLanguageSelect } from "./components/WebsiteLanguageSelect";
import { startWebsiteLocalization } from "../../../packages/i18n/website";

type Client = ReturnType<typeof integrationClient>;
type ClinicalSession = Omit<z.infer<typeof loginResponseSchema>, "token"> & {
  token?: string;
  key: string;
};
const clinicalSessionKey = "jeevika.clinician-session.v1";

function writeClinicalSession(session: ClinicalSession) {
  if (staffCookieSession) {
    sessionStorage.setItem(
      clinicalSessionKey,
      JSON.stringify({ key: session.key, expiresAt: session.expiresAt }),
    );
  } else {
    sessionStorage.setItem(
      clinicalSessionKey,
      JSON.stringify({
        token: session.token,
        expiresAt: session.expiresAt,
        principal: session.principal,
      }),
    );
  }
}

function privateRoute(route: string) {
  return route === "/clinician" || route === "/kiosk" || /^\/thread\/[\w-]+$/.test(route);
}
const questions = [
  ["chestPain", "Chest pain"],
  ["breathless", "Difficulty breathing"],
  ["fainting", "Fainting"],
  ["fever", "Fever"],
  ["cough", "Cough"],
  ["fatigue", "Fatigue"],
  ["thirst", "Increased thirst"],
] as const;
type Answers = z.infer<typeof sentinelInputSchema>["answers"];
function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Request failed. Please try again.";
}
function useRoute() {
  const [route, setRoute] = useState(
    window.location.hash.slice(1) || "/clinician",
  );
  useEffect(() => {
    const update = () =>
      setRoute(window.location.hash.slice(1) || "/clinician");
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return route;
}
function Login({
  onLogin,
}: {
  onLogin: (session: ClinicalSession) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    const data = new FormData(event.currentTarget);
    try {
      if (staffCookieSession) {
        assertStaffCookieOrigin();
        const res = await fetch(`${CLOUDFLARE_API_BASE}/auth/login`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Jeevika-Session": "cookie",
          },
          body: JSON.stringify({
            orgId: String(data.get("organization")),
            email: String(data.get("email")),
            password: String(data.get("password")),
          }),
        });
        if (!res.ok) throw new Error("Staff sign-in failed.");
        const parsed = staffCookieResponseSchema.parse(await res.json());
        onLogin({
          key: crypto.randomUUID(),
          expiresAt: parsed.expiresAt,
          principal: parsed.principal,
        });
      } else {
        const session = await integrationClient().login({
          orgId: String(data.get("organization")),
          email: String(data.get("email")),
          password: String(data.get("password")),
        });
        onLogin({ ...session, key: session.token });
      }
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <WebsiteLanguageSelect />
      <section className="login-story">
        <div className="wordmark">
          <img
            src="/assets/logo-jeevika.png"
            alt="Jeevika Healthcare"
            style={{ height: "48px", width: "auto", objectFit: "contain" }}
          />
        </div>
        <div>
          <p className="eyebrow">CARE THAT STAYS CONNECTED</p>
          <h1>
            From the first
            <br />
            hello to a<br />
            <em>healthier tomorrow.</em>
          </h1>
          <p className="story-description">
            From the first conversation to the clinician's desk. A shared
            workspace for care teams and the people they care for.
          </p>
        </div>
        <a className="story-foot" href="/erp.html">
          Explore Jeevika and all workspaces →
        </a>
      </section>
      <main className="login-panel">
        <div className="login-card">
          <Badge>JEEVIKA WORKSPACE</Badge>
          <h2>Welcome to your care workspace</h2>
          <p className="muted">Sign in with your clinic account to continue.</p>
          <form onSubmit={submit}>
            <label>
              Organization
              <input
                name="organization"
                defaultValue="demo"
                required
                autoComplete="organization"
              />
            </label>
            <label>
              Email
              <input
                type="email"
                name="email"
                defaultValue="doctor@demo.test"
                required
                autoComplete="username"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                required
                autoComplete="current-password"
              />
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy} className="primary">
              {busy ? "Signing in…" : "Sign in to workspace →"}
            </button>
          </form>
          <details>
            <summary>Local demo sign-in</summary>
            <p>
              Organization: <code>demo</code>
              <br />
              Doctor: <code>doctor@demo.test</code>
              <br />
              Nurse: <code>nurse@demo.test</code>
              <br />
              Password: <code>Dhaaga-demo-2026!</code>
            </p>
            <p>
              Jeevika encrypted healthcare workspace.
            </p>
          </details>
        </div>
      </main>
    </div>
  );
}
function Intake({
  api,
  onCreated,
}: {
  api: Client;
  onCreated: (encounter: Encounter) => void;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const [complaint, setComplaint] = useState("");
  const [language, setLanguage] = useState("en-IN");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef({ body: "", key: "" });
  const result = sentinel({ answers });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      const input = intakeSchema.parse({
        patient: {
          name: data.get("name"),
          gender: data.get("gender"),
          birthDate: data.get("birthDate"),
          language: data.get("language"),
        },
        chiefComplaint: data.get("complaint"),
        answers,
        careConsent: data.get("consent") === "on",
        synthetic: true,
      });
      const body = JSON.stringify(input);
      if (request.current.body !== body)
        request.current = { body, key: crypto.randomUUID() };
      setBusy(true);
      onCreated(await api.intake(input, request.current.key));
    } catch (error) {
      setError(
        error instanceof z.ZodError
          ? "Check the patient details and confirm care consent before submitting."
          : message(error),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">JEEVIKA KIOSK → CARE TEAM</p>
          <h1>Start with a conversation.</h1>
          <p className="muted">
            Capture a consented intake. The clinician receives the same
            encounter.
          </p>
        </div>
        <Badge>STAFF-ASSISTED INTAKE</Badge>
      </div>
      <form className="intake-layout" onSubmit={submit}>
        <section className="panel">
          <div className="section-title">
            <span className="step">01</span>
            <div>
              <h2>Patient & visit</h2>
              <p className="muted">
                Enter patient registration details for intake.
              </p>
            </div>
          </div>
          <div className="form-grid">
            <label>
              Patient name
              <input
                name="name"
                placeholder="e.g. Patient Full Name"
                required
                maxLength={120}
              />
            </label>
            <label>
              Confirmed date of birth
              <input
                type="date"
                name="birthDate"
                max={new Date().toISOString().slice(0, 10)}
                required
              />
            </label>
            <label>
              Gender
              <select name="gender">
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
                <option value="unknown">Unknown</option>
              </select>
            </label>
            <label>
              Preferred language
              <select
                name="language"
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
              >
                {Object.values(patientLanguages).map(([label, locale]) => (
                  <option key={locale} value={locale} lang={locale}>{label}</option>
                ))}
              </select>
            </label>
          </div>
          <VoiceInput language={language} onTranscript={setComplaint} />
          <label>
            What brings the patient in today?
            <textarea
              name="complaint"
              value={complaint}
              onChange={(event) => setComplaint(event.target.value)}
              required
              minLength={3}
              maxLength={2000}
              rows={4}
              placeholder="Record the patient's own words. This is a source statement, not a diagnosis."
            />
          </label>
          <div className="source-note">
            Language preference is saved. Browser dictation transcribes your
            words; clinical translation is not connected.
          </div>
        </section>
        <section className="panel">
          <div className="section-title">
            <span className="step">02</span>
            <div>
              <h2>Safety screen</h2>
              <p className="muted">
                Deterministic checks · clinician review required
              </p>
            </div>
          </div>
          <div className="questions">
            {questions.map(([key, label], index) => (
              <label key={key} className="question">
                <span>
                  {label}
                  {index < 3 && <small> Red-flag screen</small>}
                </span>
                <select
                  aria-label={label}
                  required={index < 3}
                  value={answers[key] ?? ""}
                  onChange={(event) =>
                    setAnswers({
                      ...answers,
                      [key]: z
                        .enum(["yes", "no", "unsure"])
                        .parse(event.target.value),
                    })
                  }
                >
                  <option value="" disabled>
                    Select
                  </option>
                  <option value="no">No</option>
                  <option value="yes">Yes</option>
                  <option value="unsure">Unsure</option>
                </select>
              </label>
            ))}
          </div>
          {result.tier === "emergency" ? (
            <div role="alert" className="emergency">
              <strong>Emergency escalation</strong>
              <p>
                Seek emergency help now. Do not wait for this app. The care team
                will see this as an emergency encounter.
              </p>
            </div>
          ) : (
            <div className="source-note">
              No diagnosis is generated. A negative screen does not establish
              safety.
            </div>
          )}
        </section>
        <section className="panel consent-panel">
          <label className="checkbox">
            <input type="checkbox" name="consent" required />
            <span>
              I confirm the patient's consent to care processing and that all
              entered details are verified.
            </span>
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Sending to care team…" : "Send intake to clinician →"}
          </button>
        </section>
      </form>
    </>
  );
}
function Clinician({
  api,
  principal,
  detailId,
}: {
  api: Client;
  principal: Principal;
  detailId?: string;
}) {
  const [rows, setRows] = useState<Encounter[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const visibleRows = rows.filter(
    (row) =>
      (statusFilter === "all" || row.status === statusFilter) &&
      `${row.patientName} ${row.chiefComplaint} ${row.id}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [active, setActive] = useState<Encounter | null>(null);
  const refresh = useCallback(
    async (current: () => boolean = () => true) => {
      try {
        const [data, detail] = await Promise.all([
          api.encounters(),
          detailId
            ? api.encounter(detailId).catch((error: unknown) => {
                if (error instanceof ApiError && error.status === 404)
                  return null;
                throw error;
              })
            : Promise.resolve(null),
        ]);
        if (current()) {
          setRows(data.encounters);
          setActive(detail);
          setError("");
        }
      } catch (error) {
        if (current()) {
          setRows([]);
          setActive(null);
          setError(message(error));
        }
      } finally {
        if (current()) setLoading(false);
      }
    },
    [api, detailId],
  );
  useEffect(() => {
    let current = true;
    void refresh(() => current);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(() => current);
    }, 5000);
    return () => {
      current = false;
      clearInterval(interval);
    };
  }, [refresh]);
  async function action(kind: "review" | "revoke") {
    if (!active) return;
    setBusy(true);
    setActionError("");
    try {
      if (kind === "review") await api.review(active.id, note);
      else {
        await api.revoke(active.id);
        window.location.hash = "/clinician";
      }
      await refresh();
    } catch (error) {
      setActionError(message(error));
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  const waiting = rows.filter((row) => row.status === "waiting").length,
    emergency = rows.filter((row) => row.status === "emergency").length;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">CLINICAL WORKSPACE</p>
          <h1>
            {detailId ? "The patient thread." : "Every handoff, in view."}
          </h1>
          <p className="muted">
            {principal.clinicId === "north" ? "North Clinic" : "East Clinic"} ·
            Intake and clinician review on one record
          </p>
        </div>
        <a className="primary link-button" href="#/kiosk">
          + New intake
        </a>
      </div>
      <div className="stats">
        <MetricCard
          label="Awaiting review"
          value={waiting.toString().padStart(2, "0")}
          detail="Consented encounters"
        />
        <MetricCard
          label="Emergency escalation"
          value={emergency.toString().padStart(2, "0")}
          detail="Requires immediate staff attention"
          critical={emergency > 0}
        />
        <MetricCard
          label="Patient threads"
          value={rows.length.toString().padStart(2, "0")}
          detail="Latest 100 consented records · persisted locally"
        />
      </div>
      {error && (
        <div role="alert" className="error">
          {error}{" "}
          <button onClick={() => void refresh()} type="button">
            Retry
          </button>
        </div>
      )}
      {loading ? (
        <section className="panel" aria-busy="true">
          Loading clinic queue…
        </section>
      ) : detailId ? (
        active ? (
          <section className="panel encounter-detail">
            <div className="detail-heading">
              <div>
                <a href="#/clinician" className="back-link">
                  ← Back to clinic queue
                </a>
                <h2 data-no-translate>{active.patientName}</h2>
                <p className="muted">
                  Encounter {active.id} · {active.language}
                </p>
              </div>
              <Badge danger={active.status === "emergency"}>
                {active.status}
              </Badge>
            </div>
            <div className="source-block">
              <span className="eyebrow">
                PATIENT'S REPORTED CONCERN · INTAKE SOURCE
              </span>
              <p data-no-translate>{active.chiefComplaint}</p>
            </div>
            <h3>Recorded safety answers</h3>
            <dl className="answer-grid">
              {questions.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{active.answers[key] ?? "Not recorded"}</dd>
                </div>
              ))}
            </dl>
            {active.status === "emergency" && (
              <div role="alert" className="emergency">
                <strong>Emergency pathway remains active</strong>
                <p>
                  Seek emergency help now. Routine review cannot downgrade this
                  encounter.
                </p>
              </div>
            )}
            {active.status === "reviewed" ? (
              <div className="source-block">
                <span data-no-translate className="eyebrow">
                  CLINICIAN REVIEW · {active.reviewedBy}
                </span>
                <p data-no-translate>{active.reviewNote}</p>
                <small>
                  {active.reviewedAt &&
                    formatWebsiteDateTime(active.reviewedAt)}
                </small>
              </div>
            ) : active.status === "waiting" && principal.role === "DOCTOR" ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void action("review");
                }}
              >
                <label>
                  Clinician review note
                  <textarea
                    required
                    minLength={3}
                    maxLength={4000}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    rows={4}
                    placeholder="Record your review. Prescription signing is a later milestone."
                  />
                </label>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? "Saving…" : "Save clinician review"}
                </button>
              </form>
            ) : active.status === "waiting" ? (
              <p className="muted">
                Only a doctor can submit a routine clinician review.
              </p>
            ) : null}
            {actionError && (
              <p role="alert" className="error">
                {actionError}
              </p>
            )}
            <details className="consent-controls">
              <summary>Consent & record access</summary>
              <p>
                Revocation removes this encounter from care views for all clinic
                staff.
              </p>
              <button
                type="button"
                className="outline-danger"
                onClick={() => void action("revoke")}
                disabled={busy}
              >
                Record withdrawal of care consent
              </button>
            </details>
          </section>
        ) : (
          <section className="panel">
            <h2>Encounter unavailable</h2>
            <p>
              It may be outside your clinic or its care consent was revoked.
            </p>
            <a href="#/clinician">Back to queue</a>
          </section>
        )
      ) : (
        <section className="panel queue-panel">
          <div className="panel-heading">
            <div>
              <h2>Clinic queue</h2>
              <p className="muted">
                Updates every 5 seconds · emergency encounters first
              </p>
            </div>
            <button
              className="secondary"
              onClick={() => void refresh()}
              type="button"
            >
              ↻ Refresh
            </button>
          </div>
          <div className="ayu-queue-toolbar">
            <label className="ayu-search">
              <Search size={17} aria-hidden="true" />
              <span className="sr-only">Search clinic queue</span>
              <input
                placeholder="Search patients, concerns or encounter…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <label className="sr-only" htmlFor="queue-status">
              Filter queue status
            </label>
            <select
              id="queue-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="all">All encounters</option>
              <option value="waiting">Awaiting review</option>
              <option value="emergency">Emergency</option>
              <option value="reviewed">Reviewed</option>
            </select>
          </div>
          {visibleRows.length === 0 ? (
            <div className="empty">
              <div className="empty-mark">↗</div>
              <h3>
                {rows.length
                  ? "No matching encounters"
                  : "Your next handoff starts here."}
              </h3>
              <p>
                {rows.length
                  ? "Try a different patient name or status filter."
                  : "No active consented encounters in this clinic yet."}
              </p>
              <a href="#/kiosk" className="back-link">
                Create the first intake →
              </a>
            </div>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Patient</th>
                    <th>Reported concern</th>
                    <th>Status</th>
                    <th>Received</th>
                    <th>
                      <span className="sr-only">Action</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.patientName}</strong>
                        <small>
                          {row.language} · {row.id.slice(0, 8)}
                        </small>
                      </td>
                      <td>{row.chiefComplaint}</td>
                      <td>
                        <Badge danger={row.status === "emergency"}>
                          {row.status}
                        </Badge>
                      </td>
                      <td>
                        {new Date(row.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td>
                        <a className="back-link" href={`#/thread/${row.id}`}>
                          Open thread →
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      <div className="integration-note">
        <span className="small-symbol">↔</span>
        <p>
          <strong>A connected foundation.</strong> Intake and clinician review
          share a persistent record. Browser dictation is available. Pharmacy,
          ledger and Flutter connectivity remain in the integration backlog.
        </p>
        <Badge>JEEVIKA CLINICAL WORKSPACE</Badge>
      </div>
    </>
  );
}
function App() {
  const [session, setSession] = useState<ClinicalSession | null>();
  const [online, setOnline] = useState(navigator.onLine);
  const [navOpen, setNavOpen] = useState(false);
  const route = useRoute();
  const destination = useRef("/clinician");
  const token = session?.key;
  const lifetime = useMemo(() => new AbortController(), [token]);
  const expire = useCallback((currentToken: string) => {
    closeDataSocket(currentToken);
    sessionStorage.removeItem(clinicalSessionKey);
    setSession(null);
    publishSessionSync("clinical", "logout");
  }, []);
  const api = useMemo(
    () =>
      integrationClient(
        session?.token ?? "",
        (input, init) =>
          fetch(input, {
            ...init,
            ...(staffCookieSession ? { credentials: "same-origin" as const } : {}),
            headers: {
              ...(init?.headers ?? {}),
              ...(staffCookieSession ? { "X-Jeevika-Session": "cookie" } : {}),
            },
          }),
        token
          ? async (path, method, body, key) => {
              const response = await socketRequest(
                token,
                path,
                method,
                body,
                lifetime.signal,
                key,
                undefined,
                CLOUDFLARE_API_BASE,
                staffCookieSession,
              );
              if (response.status === 401) expire(token);
              return response;
            }
          : undefined,
      ),
    [session?.token, token, lifetime, expire],
  );

  useEffect(() => startWebsiteLocalization(), []);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const raw = sessionStorage.getItem(clinicalSessionKey);
        if (staffCookieSession) {
          assertStaffCookieOrigin();
          const marker = staffCookieMarkerSchema.parse(JSON.parse(raw ?? "null"));
          if (Date.parse(marker.expiresAt) <= Date.now()) throw new Error("Clinical session expired");
          const meResponse = await fetch(`${CLOUDFLARE_API_BASE}/auth/me`, {
            credentials: "same-origin",
            headers: { "X-Jeevika-Session": "cookie" },
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          });
          if (!meResponse.ok) throw new Error("Clinical session invalid");
          const principal = await meResponse.json() as Principal;
          if (!controller.signal.aborted) {
            setSession({ key: marker.key, expiresAt: marker.expiresAt, principal });
          }
          return;
        }
        const saved = loginResponseSchema.parse(JSON.parse(raw ?? "null"));
        if (Date.parse(saved.expiresAt) <= Date.now()) throw new Error("Clinical session expired");
        const principal = await integrationClient(saved.token, (input, init) =>
          fetch(input, { ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
        ).me();
        if (!controller.signal.aborted) setSession({ ...saved, key: saved.token, principal });
      } catch {
        if (!controller.signal.aborted) {
          sessionStorage.removeItem(clinicalSessionKey);
          setSession(null);
        }
      }
    })();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    return subscribeSessionSync("clinical", (msg) => {
      if (msg.action === "logout" || msg.action === "revoked") {
        sessionStorage.removeItem(clinicalSessionKey);
        setSession(null);
      }
    });
  }, []);
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => expire(session.key), Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    return () => {
      window.clearTimeout(timer);
      lifetime.abort();
      closeDataSocket(session.key);
    };
  }, [session, lifetime, expire]);

  useEffect(() => {
    if (session === null && route !== "/login") {
      if (privateRoute(route)) destination.current = route;
      window.location.replace("#/login");
    }
    if (session && !privateRoute(route)) window.location.replace(`#${destination.current}`);
  }, [route, session]);

  if (session === undefined) return <div className="workspace" aria-busy="true" />;
  if (!session)
    return (
      <Login
        onLogin={(authenticated) => {
          writeClinicalSession(authenticated);
          setSession(authenticated);
          publishSessionSync("clinical", "login");
        }}
      />
    );
  if (!privateRoute(route)) return null;
  async function logout() {
    if (!token) return;
    lifetime.abort();
    expire(token);
    await api.logout().catch(() => {});
  }
  const isKiosk = route === "/kiosk";
  const detailId = route.startsWith("/thread/") ? route.slice(8) : undefined;
  return (
    <div className={`workspace ${navOpen ? "nav-open" : ""}`}>
      <WebsiteLanguageSelect />
      <aside className="sidebar">
        <a href="#/clinician" className="wordmark">
          <img
            src="/assets/logo-jeevika.png"
            alt="Jeevika Healthcare"
            style={{ height: "32px", width: "auto", objectFit: "contain" }}
          />
        </a>
        <div className="clinic-label">
          <span className="clinic-avatar">
            {session.principal.clinicId.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <strong>
              {session.principal.clinicId === "north"
                ? "North Clinic"
                : "East Clinic"}
            </strong>
            <small>{session.principal.orgId} · care network</small>
          </div>
          <ChevronDown size={14} className="text-slate-400" aria-hidden="true" />
        </div>
        <span className="nav-caption">CARE WORKSPACE</span>
        <nav aria-label="Care workspace">
          <a href="#/clinician" className={!isKiosk ? "active" : ""}>
            <LayoutDashboard size={18} aria-hidden="true" /> Clinician queue
          </a>
          <a href="#/kiosk" className={isKiosk ? "active" : ""}>
            <ClipboardPlus size={18} aria-hidden="true" /> Patient intake
          </a>
        </nav>
        <div className="next-modules">
          <span className="nav-caption">NEXT IN THE INTEGRATION</span>
          <p>
            Inventory & pharmacy <small>Planned</small>
          </p>
          <p>
            Accounts & procurement <small>Planned</small>
          </p>
          <p>
            Home monitoring <small>Planned</small>
          </p>
        </div>
        <div className="sidebar-bottom">
          <span className="avatar">
            {session.principal.role === "DOCTOR" ? "Dr" : "CT"}
          </span>
          <div>
            <strong>{session.principal.userId}</strong>
            <small>{session.principal.role.replace(/_/g, " ")}</small>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Sign out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <button
            type="button"
            className="nav-toggle"
            aria-label="Toggle navigation"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(!navOpen)}
          >
            <Menu size={20} />
          </button>
          <span>
            Workspace{" "}
            <span className="breadcrumb">
              / {isKiosk ? "Patient intake" : "Clinical care"}
            </span>
          </span>
          <div>
            <span className={`status-dot ${online ? "" : "offline"}`} />
            {online ? "Local workspace" : "Offline · changes cannot sync"}
            <span className="topbar-divider" />
            Active workspace
          </div>
        </header>
        <main className="main-content">
          {!online && (
            <p role="status" className="error">
              You are offline. Server actions will show errors; no fabricated
              records are substituted.
            </p>
          )}
          {session.principal.role === "CASHIER" ? (
            <section className="panel">
              <h1>Clinical access restricted</h1>
              <p>
                Your cashier role cannot read clinical encounters. Pharmacy
                integration is planned.
              </p>
            </section>
          ) : isKiosk ? (
            <Intake
              api={api}
              onCreated={(encounter) => {
                window.location.hash = `/thread/${encounter.id}`;
              }}
            />
          ) : (
            <Clinician
              key={detailId ?? "queue"}
              api={api}
              principal={session.principal}
              detailId={detailId}
            />
          )}
        </main>
        <footer>
          Jeevika · One thread from intake to ongoing care.
          <span className="footer-model-note">
            Clinical model: illustrative · clinician review required
          </span>
        </footer>
      </div>
    </div>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
