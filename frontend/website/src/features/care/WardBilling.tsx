import { useState, type FormEvent } from "react";
import { Button, Input } from "@/components/ui/basic";
import { InlineBanner } from "@/components/ui/design-primitives";
import { staffApi, useStaffData } from "@/lib/staffApi";
import { rupeesToPaise } from "@/lib/utils";
import { formatWebsiteCurrencyPaise, formatWebsiteDateTime } from "@/lib/localeFormat";
import { useWebsiteLocale } from "@/components/WebsiteLanguageSelect";

type Handoff = {
  admissionId: string;
  room: string;
  label: string;
  dischargedAt: string;
  amountPaise: number | null;
  journalId: string | null;
};

export function WardBilling() {
  const locale = useWebsiteLocale();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const { data, error } = useStaffData<{ items: Handoff[] }>("/clinical/ipd/billing", revision);

  async function post(event: FormEvent<HTMLFormElement>, admissionId: string) {
    event.preventDefault();
    if (pending) return;
    const amountPaise = rupeesToPaise(String(new FormData(event.currentTarget).get("amount")));
    setPending(true);
    setMessage("");
    setFailure("");
    try {
      await staffApi(`/clinical/ipd/admissions/${admissionId}/billing`, {
        method: "POST", body: JSON.stringify({ amountPaise }),
      });
      setMessage("Room charges posted to the ledger.");
      setRevision((value) => value + 1);
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "Room charges could not be posted.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="jvk-ca-card-white p-4 sm:p-5 space-y-3" aria-labelledby="ward-billing-heading">
      <h2 id="ward-billing-heading" className="jvk-ca-serif text-xl font-semibold text-[#0E2420]">Ward billing</h2>
      {(error || failure) && <InlineBanner tone="warning" title={error || failure} />}
      {message && <p role="status" className="text-sm text-[#047C61]">{message}</p>}
      {!data && !error && <p role="status" className="text-sm">Loading ward billing…</p>}
      {data?.items.length === 0 && <p className="text-sm text-[#556761]">No discharged ward admissions.</p>}
      {data?.items.map((item) => (
        <div key={item.admissionId} className="flex flex-wrap items-end justify-between gap-3 border-t border-[#D4DFD7] pt-3">
          <div>
            <p className="text-sm font-semibold text-[#0E2420]">{item.room} · {item.label}</p>
            <p className="text-xs text-[#556761]">Admission {item.admissionId.slice(0, 8)} · {formatWebsiteDateTime(item.dischargedAt, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }, locale)}</p>
          </div>
          {item.journalId && item.amountPaise !== null ? (
            <p className="text-sm text-[#047C61]">{formatWebsiteCurrencyPaise(item.amountPaise, locale)} posted · Journal {item.journalId.slice(0, 8)}</p>
          ) : (
            <form onSubmit={(event) => void post(event, item.admissionId)} className="flex flex-wrap items-end gap-2">
              <label className="text-xs font-semibold text-[#2C4039]">
                Room charges (₹)
                <Input name="amount" type="number" min="0.01" max="1000000" step="0.01" required className="mt-1 w-32" />
              </label>
              <Button type="submit" variant="outline" disabled={pending} className="rounded-xl text-xs">Post charges</Button>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
