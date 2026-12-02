import type { BillingSnapshot } from "../../../../../packages/shared/billing";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/basic";
import { paiseToRupeesString } from "@/lib/utils";

export function UpgradeModal({ isOpen, onClose, plans, busy, onCheckout }: {
  isOpen: boolean;
  onClose: () => void;
  plans: BillingSnapshot["plans"];
  busy: boolean;
  onCheckout: (version: string) => void;
}) {
  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto bg-white sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <img src="/assets/logo-jeevika.png" alt="Jeevika" className="h-9 w-auto" />
            <DialogTitle className="jvk-admin-serif text-xl font-bold text-[#0E2420]">Choose Your Plan</DialogTitle>
          </div>
        </DialogHeader>
        {plans.map((plan) => (
          <article key={plan.version} className="jvk-admin-card space-y-3 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold text-[#103B32]">{plan.name}</h3>
              <p className="font-semibold text-[#103B32]">₹{paiseToRupeesString(plan.amountPaise)} / {plan.termDays} days</p>
            </div>
            <p className="text-sm text-[#556C63]">Synthetic sandbox price. Includes billing history export. Each term is purchased manually.</p>
            <Button type="button" disabled={busy} className="jvk-admin-primary-btn"
              onClick={() => { onClose(); onCheckout(plan.version); }}>
              Continue to sandbox checkout
            </Button>
          </article>
        ))}
        {plans.length === 0 && <p className="text-sm text-[#556C63]">No approved plans are available.</p>}
      </DialogContent>
    </Dialog>
  );
}
