import { useState } from "react";
import { Crown, Receipt } from "lucide-react";
import { useHospital } from "@/context/HospitalContext";
import { useBillingActions } from "@/hooks/useBillingActions";
import { paiseToRupeesString } from "@/lib/utils";
import { billingFeature } from "../../../../../packages/shared/billing";
import { InlineBanner, StatusChip } from "@/components/ui/design-primitives";
import { Button } from "@/components/ui/basic";
import { FeatureGate } from "./FeatureGate";
import { UpgradeModal } from "./UpgradeModal";

const checkoutLabels = {
  creating: "Awaiting gateway", pending: "Pending", failed: "Failed", cancelled: "Checkout closed", expired: "Expired", paid: "Paid",
} as const;

export function SubscriptionDashboard({ readOnly = false }: { readOnly?: boolean }) {
  const { billing } = useHospital();
  const actions = useBillingActions(billing.refreshSubscription);
  const [choosing, setChoosing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { snapshot } = billing;
  const current = snapshot?.subscription;
  const plan = snapshot?.plans.find((option) => option.version === current?.planVersion);
  const mayPurchase = !readOnly && snapshot?.canPurchase;
  const status = billing.loading ? "Loading" : billing.error ? "Unavailable" :
    current?.cancelScheduled ? "Cancellation scheduled" : current?.state ?? "No active plan";

  return (
    <div className="space-y-6">
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 p-6 text-white shadow-lg">
        <div aria-hidden="true" className="absolute top-0 right-0 h-40 w-40 rounded-full bg-white/5 -translate-y-1/2 translate-x-1/2" />
        <div aria-hidden="true" className="absolute bottom-0 left-0 h-24 w-24 rounded-full bg-white/5 translate-y-1/2 -translate-x-1/2" />
        <div className="relative z-10 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="mb-1 flex items-center gap-2 text-sm font-medium uppercase tracking-wider text-white/80">
                <Crown aria-hidden="true" className="h-5 w-5" /> {readOnly ? "Billing overview" : "Current Plan"}
              </div>
              <h2 className="text-3xl font-extrabold">{plan?.name ?? "Subscription Billing"}</h2>
            </div>
            <span className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold capitalize">{status}</span>
          </div>
          {current && (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div><p className="text-xs text-white/80">Paid through</p>
                <p className="text-lg font-bold">{new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(current.termEndsAt * 1000)}</p>
              </div>
              <div><p className="text-xs text-white/80">Renewal</p><p className="text-lg font-bold">Manual</p></div>
            </div>
          )}
          {snapshot?.availability === "pricing-unapproved" && <p>Plans and prices are awaiting approval.</p>}
          {snapshot?.availability === "provider-unavailable" && <p>Razorpay sandbox checkout is unavailable.</p>}
          {snapshot?.availability === "sandbox" && <p>Razorpay sandbox · Synthetic pricing</p>}
        </div>
      </div>
      {(billing.error || actions.error) && <InlineBanner tone="warning" title={actions.error || billing.error || "Billing unavailable"} />}
      {actions.notice && <InlineBanner tone="info" title={actions.notice} />}
      <section className="jvk-admin-card space-y-4 p-5" aria-labelledby="billing-history-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="billing-history-heading" className="jvk-admin-serif flex items-center gap-2 text-lg font-bold text-[#0E2420]">
            <Receipt aria-hidden="true" className="h-5 w-5 text-[#087466]" /> Billing History
          </h2>
          <div className="flex flex-wrap gap-2">
            <FeatureGate feature={billingFeature} hideWhenLocked>
              <Button type="button" variant="outline" disabled={actions.busy} onClick={() => void actions.exportHistory()}>Export billing history</Button>
            </FeatureGate>
            {mayPurchase && (
              <button type="button" className="jvk-admin-primary-btn" disabled={actions.busy} onClick={() => setChoosing(true)}>
                {current?.state === "active" ? "Purchase another term" : "View Plans"}
              </button>
            )}
          </div>
        </div>
        {snapshot && !snapshot.checkouts.length && <p className="text-sm text-[#556C63]">No recorded billing payments.</p>}
        {snapshot?.checkouts.map((entry) => (
          <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DCE7DF] pt-3 text-sm">
            <span className="font-medium text-[#0E2420]">Sandbox checkout {entry.id.slice(0, 8)} · ₹{paiseToRupeesString(entry.amountPaise)}</span>
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone={entry.state === "paid" ? "success" : entry.state === "failed" ? "warning" : "neutral"}>{checkoutLabels[entry.state]}</StatusChip>
              {mayPurchase && entry.state !== "paid" && (
                <Button type="button" variant="outline" size="sm" disabled={actions.busy} onClick={() => void actions.checkStatus(entry.id)}>Check payment status</Button>
              )}
              {mayPurchase && ["creating", "pending", "failed"].includes(entry.state) && (
                <Button type="button" variant="outline" size="sm" disabled={actions.busy} onClick={() => void actions.open(entry.planVersion, entry.id)}>Resume checkout</Button>
              )}
            </div>
          </div>
        ))}
        {mayPurchase && current?.state === "active" && !current.cancelScheduled &&
          (confirmCancel ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Access ends after the paid term.</span>
              <Button type="button" variant="outline" disabled={actions.busy} onClick={() => { setConfirmCancel(false); void actions.cancel(); }}>Confirm cancellation</Button>
              <Button type="button" variant="ghost" onClick={() => setConfirmCancel(false)}>Keep access</Button>
            </div>
          ) : <Button type="button" variant="outline" onClick={() => setConfirmCancel(true)}>Cancel at term end</Button>)
        }
      </section>
      <UpgradeModal isOpen={choosing} onClose={() => setChoosing(false)} plans={snapshot?.plans ?? []}
        busy={actions.busy} onCheckout={(version) => void actions.open(version)} />
    </div>
  );
}
