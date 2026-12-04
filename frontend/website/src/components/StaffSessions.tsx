import { useState, type FormEvent } from "react";
import { Button, Input } from "@/components/ui/basic";
import { staffApi, useStaffData } from "@/lib/staffApi";

type StaffSession = { id: string; current: boolean; expiresAt: string };

function SessionList() {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const result = useStaffData<{ sessions: StaffSession[]; limited: boolean }>("/auth/sessions", revision);

  async function revoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await staffApi(`/auth/sessions/${encodeURIComponent(selected)}/revoke`, {
        method: "POST", body: JSON.stringify({ password }),
      });
      select(undefined);
      setNotice("Session revoked.");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Session could not be revoked.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-3">
      {!result.data && <p role={result.error ? "alert" : "status"}>{result.error ?? "Loading active sessions…"}</p>}
      {result.data?.limited && <p>Showing your 25 most recent active sessions.</p>}
      <ul className="space-y-2">
        {result.data?.sessions.map((session, index) => (
          <li key={session.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
            <p>{session.current ? "Current session" : `Other session ${index}`} · Expires {new Date(session.expiresAt).toLocaleString()}</p>
            {!session.current && (
              <Button variant="outline" type="button" disabled={busy} onClick={() => {
                select(session.id);
                setError("");
                setNotice("");
              }}>Revoke session</Button>
            )}
          </li>
        ))}
      </ul>
      {selected && (
        <form className="flex flex-wrap items-end gap-2" key={selected} onSubmit={(event) => void revoke(event)}>
          <label>
            Confirm your staff password
            <Input name="password" type="password" autoComplete="current-password" required disabled={busy} />
          </label>
          <Button type="submit" disabled={busy}>{busy ? "Revoking…" : "Confirm revocation"}</Button>
          <Button variant="outline" type="button" disabled={busy} onClick={() => select(undefined)}>Cancel</Button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}

export function StaffSessions() {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Your active sessions</summary>
      {open && <SessionList />}
    </details>
  );
}
