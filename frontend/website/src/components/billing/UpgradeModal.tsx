import type { BillingSnapshot } from "../../../../../packages/shared/billing";
import { X, ArrowRight, Sparkles } from "lucide-react";
import { paiseToRupeesString } from "@/lib/utils";

export function UpgradeModal({
  isOpen,
  onClose,
  plans,
  availability,
  busy,
  onCheckout,
}: {
  isOpen: boolean;
  onClose: () => void;
  plans: BillingSnapshot["plans"];
  availability?: BillingSnapshot["availability"];
  busy: boolean;
  onCheckout: (version: string) => void;
}) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="upgrade-modal-title">
      <div className="fixed inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      <div className="relative min-h-full flex items-center justify-center p-4">
        <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[90vh] overflow-y-auto">
          {/* Header */}
          <div className="sticky top-0 bg-white/95 backdrop-blur-sm border-b border-slate-100 px-6 py-4 flex items-center justify-between z-10 rounded-t-2xl">
            <div className="flex items-center gap-3.5">
              <img
                src="/assets/logo-jeevika.png"
                alt="Jeevika"
                className="h-9 w-auto object-contain shrink-0"
              />
              <div>
                <h2 id="upgrade-modal-title" className="text-xl font-bold text-slate-900">
                  Choose Your Plan
                </h2>
                <p className="text-sm text-slate-500">Scale your hospital management as you grow</p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close modal"
              onClick={onClose}
              className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center transition-colors"
            >
              <X className="w-5 h-5 text-slate-400" />
            </button>
          </div>

          {/* Plans */}
          <div className="p-6">
            {plans.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {plans.map((plan) => (
                  <div
                    key={plan.version}
                    className="relative rounded-2xl border-2 border-slate-200 hover:border-slate-300 p-5 transition-all duration-300 flex flex-col"
                  >
                    <div className="mb-4">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center mb-3 shadow-sm">
                        <Sparkles className="w-5 h-5 text-white" />
                      </div>
                      <h3 className="text-lg font-bold text-slate-900">{plan.name}</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Synthetic sandbox price. Includes billing history export.
                      </p>
                    </div>

                    <div className="mb-5">
                      <div className="flex items-baseline gap-1">
                        <span className="text-3xl font-extrabold text-slate-900">
                          ₹{paiseToRupeesString(plan.amountPaise)}
                        </span>
                        <span className="text-sm text-slate-400">/{plan.termDays}d</span>
                      </div>
                    </div>

                    <div className="mt-auto pt-4 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          onClose();
                          onCheckout(plan.version);
                        }}
                        className="w-full py-2.5 text-sm font-semibold rounded-xl text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:shadow-lg transition-all duration-200 hover:-translate-y-0.5 flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <span>Continue to sandbox checkout</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-900">No approved plans are available.</p>
                <p className="text-xs text-slate-500">
                  {availability === "pricing-unapproved"
                    ? "Plans and prices are awaiting approval."
                    : availability === "provider-unavailable"
                      ? "Razorpay sandbox checkout is unavailable."
                      : "All clinical and operations workflows remain available under your active workspace."}
                </p>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 px-6 py-4 text-center">
            <p className="text-xs text-slate-400">
              All plans include POS &amp; clinical billing. Prices exclude applicable taxes.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
