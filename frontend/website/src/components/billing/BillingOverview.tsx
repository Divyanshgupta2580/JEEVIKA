import { AlertTriangle, CheckCircle2, Crown, CreditCard, TrendingUp, Users } from "lucide-react";
import { useHospital } from "@/context/HospitalContext";

export function BillingOverview() {
  const { billing } = useHospital();
  const subscription = billing.snapshot?.subscription;
  const status = billing.loading ? "Loading" : billing.error ? "Unavailable" :
    subscription?.cancelScheduled ? "Cancellation scheduled" : subscription?.state ?? "No active plan";
  const billingDetail = billing.error ?? (
    billing.snapshot?.availability === "pricing-unapproved" ? "Plans and prices are awaiting approval." :
    billing.snapshot?.availability === "provider-unavailable" ? "Razorpay sandbox checkout is unavailable." :
    billing.snapshot?.availability === "sandbox" ? "Razorpay sandbox · Synthetic pricing" : null
  );
  const metrics = [
    { label: "Paid", detail: "of — hospitals", Icon: CreditCard, color: "text-emerald-500" },
    { label: "Trialing", detail: "active trials", Icon: Users, color: "text-blue-500" },
    { label: "Past Due", detail: "failed payments", Icon: AlertTriangle, color: "text-slate-300" },
  ];

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
      <div className="p-6 border-b border-gray-50 flex items-center justify-between">
        <div>
          <h2 className="font-bold text-gray-900 text-lg flex items-center gap-2">
            <Crown aria-hidden="true" className="w-5 h-5 text-violet-500" />
            Revenue &amp; Subscriptions
          </h2>
          <p className="text-xs text-gray-500 mt-1">Platform-wide billing metrics unavailable</p>
        </div>
      </div>

      <div className="p-6 space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-gradient-to-br from-violet-500 to-purple-600 rounded-xl p-4 text-white">
            <div className="flex items-center gap-1.5 mb-2">
              <TrendingUp aria-hidden="true" className="w-4 h-4 text-white/70" />
              <span className="text-xs font-medium text-white/70">MRR</span>
            </div>
            <p className="text-2xl font-extrabold" aria-label="Unavailable">—</p>
            <p className="text-[10px] text-white/60 mt-1">ARR: —</p>
          </div>
          {metrics.map(({ label, detail, Icon, color }) => (
            <div key={label} className="bg-slate-50 rounded-xl p-4 border border-slate-100">
              <div className="flex items-center gap-1.5 mb-2">
                <Icon aria-hidden="true" className={`w-4 h-4 ${color}`} />
                <span className="text-xs font-medium text-slate-500">{label}</span>
              </div>
              <p className="text-2xl font-extrabold text-slate-900" aria-label="Unavailable">—</p>
              <p className="text-[10px] text-slate-400 mt-1">{detail}</p>
            </div>
          ))}
        </div>

        <div>
          <h3 className="text-sm font-bold text-slate-700 mb-3">Plan Distribution</h3>
          <div aria-label="Unavailable" className="flex gap-0.5 h-3 rounded-full overflow-hidden bg-slate-100 mb-4" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" />
        </div>

        <div className="flex items-center gap-3 p-4 bg-slate-50 rounded-xl border border-slate-100">
          <CheckCircle2 aria-hidden="true" className="w-5 h-5 text-emerald-500 shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-slate-800">Subscription Health</p>
            <p className="text-xs text-slate-500">{billingDetail ?? "Signed-in organization billing status"}</p>
          </div>
          <span className="px-3 py-1 text-xs font-bold bg-slate-100 text-slate-700 rounded-full capitalize">{status}</span>
        </div>
      </div>
    </div>
  );
}
