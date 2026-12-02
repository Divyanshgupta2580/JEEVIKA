import { useCallback, useEffect, useState } from "react";
import type { BillingSnapshot } from "../../../../packages/shared/billing";
import { staffApi } from "@/lib/staffApi";

export type PlanFeatures = Record<
  "billing_history_export" | "earnings_dashboard" | "pdf_export" | "staff_payroll" |
  "audit_log_days" | "ai_insights" | "data_exports" | "branding" | "priority_support",
  boolean
>;
export type UsageMetrics = {
  clinics_count: number;
  staff_count: number;
  monthly_sales: number;
  inventory_items: number;
};

export interface SubscriptionContextValue {
  snapshot: BillingSnapshot | null;
  error: string | null;
  loading: boolean;
  canUseFeature: (feature: keyof PlanFeatures) => boolean;
  usage: UsageMetrics;
  isAtLimit: (metric: keyof UsageMetrics) => boolean;
  getLimit: (metric: keyof UsageMetrics) => number;
  getUsagePercent: (metric: keyof UsageMetrics) => number;
  getRemainingQuota: (metric: keyof UsageMetrics) => number;
  isTrialing: boolean;
  isTrialExtended: boolean;
  daysLeftInTrial: number;
  canExtendTrial: boolean;
  dataDeletesAt: string | null;
  isPastDue: boolean;
  isReadOnly: boolean;
  refreshSubscription: () => Promise<void>;
}

export function useSubscription(scope: string | null): SubscriptionContextValue {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ scope: string; snapshot?: BillingSnapshot; error?: string }>();
  const refreshSubscription = useCallback(async () => { setRevision((value) => value + 1); }, []);
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    staffApi<unknown>("/billing", { signal: controller.signal }).then(
      async (value) => {
        const { billingSnapshotSchema } = await import("../../../../packages/shared/billing");
        return billingSnapshotSchema.parse(value);
      },
    ).then(
      (snapshot) => { if (!controller.signal.aborted) setResult({ scope, snapshot }); },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ scope, error: error instanceof Error ? error.message : "Billing status unavailable." });
      },
    );
    return () => controller.abort();
  }, [scope, revision]);

  const current = result?.scope === scope ? result : undefined;
  const snapshot = current?.snapshot ?? null;
  return {
    snapshot, error: current?.error ?? null, loading: Boolean(scope && !current), refreshSubscription,
    canUseFeature: (feature) => snapshot?.entitlements.some((entitlement) => entitlement === feature) ?? false,
    usage: { clinics_count: 0, staff_count: 0, monthly_sales: 0, inventory_items: 0 },
    // No approved usage caps apply to the existing clinical and operations tools.
    isAtLimit: () => false,
    getLimit: () => -1,
    getUsagePercent: () => 0,
    getRemainingQuota: () => Infinity,
    isTrialing: false,
    isTrialExtended: false,
    daysLeftInTrial: 0,
    canExtendTrial: false,
    dataDeletesAt: null,
    isPastDue: false,
    isReadOnly: false,
  };
}
