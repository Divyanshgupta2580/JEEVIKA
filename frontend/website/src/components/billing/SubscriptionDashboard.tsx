import { useState } from "react";
import {
  Crown,
  Calendar,
  ArrowUpRight,
  Receipt,
  CheckCircle2,
  AlertTriangle,
  Clock,
} from "lucide-react";
import { useHospital } from "@/context/HospitalContext";
import { useBillingActions } from "@/hooks/useBillingActions";
import { paiseToRupeesString } from "@/lib/utils";
import { billingFeature } from "../../../../../packages/shared/billing";
import { InlineBanner, StatusChip } from "@/components/ui/design-primitives";
import { Button } from "@/components/ui/basic";
import { UsageOverview } from "./UsageMeter";
import { FeatureGate } from "./FeatureGate";
import { UpgradeModal } from "./UpgradeModal";

const checkoutLabels = {
  creating: "Awaiting gateway",
  pending: "Pending",
  failed: "Failed",
  cancelled: "Checkout closed",
  expired: "Expired",
  paid: "Paid",
} as const;

function formatUnixDate(unixSeconds: number | undefined | null) {
  if (!unixSeconds) return "—";
  return new Date(unixSeconds * 1000).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatPaise(paise: number | undefined | null) {
  if (!paise) return "Free";
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

export function SubscriptionDashboard({ readOnly = false }: { readOnly?: boolean }) {
  const { billing } = useHospital();
  const actions = useBillingActions(billing.refreshSubscription);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const { snapshot } = billing;
  const current = snapshot?.subscription;
  const plan = snapshot?.plans.find((option) => option.version === current?.planVersion);
  const mayPurchase = !readOnly && snapshot?.canPurchase !== false;

  const statusConfig = billing.loading
    ? { color: "text-blue-600 bg-blue-50", icon: Clock, label: "Loading" }
    : billing.error
      ? { color: "text-amber-600 bg-amber-50", icon: AlertTriangle, label: "Unavailable" }
      : current?.cancelScheduled
        ? { color: "text-amber-600 bg-amber-50", icon: AlertTriangle, label: "Cancellation scheduled" }
        : current?.state === "active"
          ? { color: "text-emerald-600 bg-emerald-50", icon: CheckCircle2, label: "Active" }
          : { color: "text-emerald-600 bg-emerald-50", icon: CheckCircle2, label: "Active" };
  const StatusIcon = statusConfig.icon;

  return (
    <div className="space-y-6">
      {/* Current Plan Hero Card */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 p-6 text-white shadow-lg">
        <div className="absolute top-0 right-0 w-40 h-40 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/2" />
        <div className="absolute bottom-0 left-0 w-24 h-24 bg-white/5 rounded-full translate-y-1/2 -translate-x-1/2" />

        <div className="relative z-10">
          <div className="flex items-start justify-between mb-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Crown className="w-5 h-5 text-white/80" />
                <span className="text-sm font-medium text-white/70 uppercase tracking-wider">
                  {readOnly ? "Billing overview" : "Current Plan"}
                </span>
              </div>
              <h2 className="text-3xl font-extrabold">
                {plan?.name ?? (billing.loading ? "Loading..." : "Current Plan")}
              </h2>
            </div>
            <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ${statusConfig.color}`}>
              <StatusIcon className="w-3.5 h-3.5" />
              {statusConfig.label}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mt-6">
            <div>
              <p className="text-xs text-white/60 mb-0.5">Price</p>
              <p className="text-lg font-bold">
                {formatPaise(plan?.amountPaise)}
                {plan && plan.amountPaise > 0 && (
                  <span className="text-sm font-normal text-white/60">/{plan.termDays}d</span>
                )}
              </p>
            </div>
            <div>
              <p className="text-xs text-white/60 mb-0.5">Renews On</p>
              <p className="text-lg font-bold">{formatUnixDate(current?.termEndsAt)}</p>
            </div>
            <div>
              <p className="text-xs text-white/60 mb-0.5">Billing Cycle</p>
              <p className="text-lg font-bold capitalize">
                {current ? "Manual" : "Monthly"}
              </p>
            </div>
          </div>

          {/* Actions */}
          {!readOnly && (
            <div className="flex flex-wrap gap-3 mt-6">
              <button
                type="button"
                disabled={actions.busy}
                onClick={() => setShowUpgradeModal(true)}
                className="px-5 py-2.5 bg-white text-slate-900 text-sm font-bold rounded-xl hover:shadow-lg transition-all duration-200 flex items-center gap-1.5 disabled:opacity-50"
              >
                <ArrowUpRight className="w-4 h-4" />
                {current?.state === "active" ? "Purchase another term" : "Change Plan"}
              </button>

              {mayPurchase && current?.state === "active" && !current.cancelScheduled && (
                confirmCancel ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white/15 px-3 py-1.5">
                    <span className="text-xs font-medium text-white">Access ends after paid term.</span>
                    <button
                      type="button"
                      disabled={actions.busy}
                      onClick={() => {
                        setConfirmCancel(false);
                        void actions.cancel();
                      }}
                      className="rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-slate-900"
                    >
                      Confirm cancellation
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmCancel(false)}
                      className="rounded-lg border border-white/30 px-2.5 py-1 text-xs font-semibold text-white"
                    >
                      Keep access
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(true)}
                    className="px-5 py-2.5 bg-white/15 hover:bg-white/25 text-white text-sm font-semibold rounded-xl transition-all border border-white/20"
                  >
                    Cancel at term end
                  </button>
                )
              )}
            </div>
          )}
        </div>
      </div>

      {actions.error && <InlineBanner tone="warning" title={actions.error} />}
      {actions.notice && <InlineBanner tone="info" title={actions.notice} />}

      {/* Usage Overview */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-bold text-slate-900">Usage Overview</h3>
          <span className="text-xs text-slate-400">
            <Calendar className="w-3.5 h-3.5 inline mr-1" />
            Current billing period
          </span>
        </div>
        <UsageOverview />
      </div>

      {/* Invoice History */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Receipt className="w-4 h-4 text-slate-400" />
            Invoice History
          </h3>
          <FeatureGate feature={billingFeature} hideWhenLocked>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actions.busy}
              onClick={() => void actions.exportHistory()}
            >
              Export billing history
            </Button>
          </FeatureGate>
        </div>

        <div className="rounded-xl border border-slate-200 overflow-hidden">
          {snapshot && snapshot.checkouts.length > 0 ? (
            <div className="divide-y divide-slate-100 bg-white">
              {snapshot.checkouts.map((entry) => (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span className="font-medium text-slate-900">
                    Sandbox checkout {entry.id.slice(0, 8)} · ₹{paiseToRupeesString(entry.amountPaise)}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusChip
                      tone={entry.state === "paid" ? "success" : entry.state === "failed" ? "warning" : "neutral"}
                    >
                      {checkoutLabels[entry.state]}
                    </StatusChip>
                    {mayPurchase && entry.state !== "paid" && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={actions.busy}
                        onClick={() => void actions.checkStatus(entry.id)}
                      >
                        Check payment status
                      </Button>
                    )}
                    {mayPurchase && ["creating", "pending", "failed"].includes(entry.state) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={actions.busy}
                        onClick={() => void actions.open(entry.planVersion, entry.id)}
                      >
                        Resume checkout
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-slate-400">
              <Receipt className="w-10 h-10 mx-auto mb-3 text-slate-200" />
              <p className="text-sm font-medium">No invoices yet</p>
              <p className="text-xs text-slate-400 mt-1">
                Invoices will appear here once you subscribe to a paid plan.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Upgrade Modal */}
      <UpgradeModal
        isOpen={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        plans={snapshot?.plans ?? []}
        availability={snapshot?.availability}
        busy={actions.busy}
        onCheckout={(version) => void actions.open(version)}
      />
    </div>
  );
}
