import { SubscriptionDashboard } from "./SubscriptionDashboard";

// Platform operators see the signed-in organization's billing state.
export function BillingOverview() {
  return <SubscriptionDashboard readOnly />;
}
