import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, useLocation } from "react-router-dom";
import { JeevikaLoading, StartupBoot } from "@/components/JeevikaLoading";
import { PublicOverview } from "@/components/PublicOverview";
import { AnalyticsTracker, SeoManager } from "@/components/RouteMetadata";
import { WebsiteLocalizationRuntime } from "@/components/WebsiteLanguageSelect";
import { WorkspaceErrorBoundary } from "@/components/WorkspaceErrorBoundary";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { authService } from "@/lib/authService";
import { lazyWithRetry } from "@/lib/lazyWithRetry";
import "./design-system/opd-cockpit.css";
import "./design-system/sidebar-unified.css";
import "./design-system/kiosk.css";
import "./design-system/patient-portal.css";
import "./design-system/her-wellness.css";
import "./design-system/nurse-call-queue.css";
import "./index.css";
import "./design-system/tokens.css";
import "./design-system/erp.css";
import "./design-system/landing-public.css";
import "./design-system/selects.css";
import "./design-system/motion.css";
import "./design-system/admin-workspace.css";

const { hash, pathname, search } = window.location;
if (
  !hash &&
  /^\/(?:overview\/?|landing\/?|about\/?|news\/?|contact\/?|clinic-operations\/?|hospital-command-center\/?|privacy\/?|careers\/?|support\/?|kiosk\/?|home\/(?:sign-in|register|reset-password)\/?|app(?:\/.*)?|login\/?|register\/?|reset-password\/?)$/.test(
    pathname,
  )
) {
  window.history.replaceState(window.history.state, "", `/#${pathname.replace(/\/$/, "")}${search}`);
}

const App = lazyWithRetry(() => import("./App"));
const hasStoredSession = () => authService.hasStoredSession();
const initialRoute = window.location.hash.slice(1).split("?")[0] ?? "";
if (/^\/app\/(?!home(?:\/|$))/.test(initialRoute) && hasStoredSession()) {
  // Verify a protected reload while the workspace code is still loading.
  void authService.getSession().catch(() => {});
}

function watchStoredSession(listener: () => void) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function Entry() {
  const { pathname } = useLocation();
  const storedStaffSession = useSyncExternalStore(watchStoredSession, hasStoredSession);
  const needsWorkspace = pathname !== "/" || storedStaffSession;
  const [initialWorkspace] = useState(needsWorkspace);
  const [workspaceOpened, setWorkspaceOpened] = useState(initialWorkspace);
  useEffect(() => {
    if (needsWorkspace) setWorkspaceOpened(true);
  }, [needsWorkspace]);

  return (
    <>
      <WebsiteLocalizationRuntime />
      <WorkspaceErrorBoundary>
        {needsWorkspace || workspaceOpened ? (
          <Suspense fallback={<JeevikaLoading embedded preboot={initialWorkspace} />}>
            <App boot={initialWorkspace} />
          </Suspense>
        ) : (
          <StartupBoot entryPathname={pathname} hospitalLoading={false}>
            {({ mountRoutes }) => mountRoutes && (
              <>
                <SeoManager />
                <AnalyticsTracker />
                <PublicLayout><PublicOverview /></PublicLayout>
              </>
            )}
          </StartupBoot>
        )}
      </WorkspaceErrorBoundary>
    </>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <div className="ayu-erp">
      <HashRouter><Entry /></HashRouter>
    </div>,
  );
