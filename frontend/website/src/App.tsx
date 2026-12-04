import { toast } from "@/components/ui/use-toast";
import { staffCookieSession } from "@/lib/api";
import { confirmCbcNavigation } from "./features/cbc/navigation";
import { useState, useEffect, Suspense, type ReactNode } from 'react'

import { lazyWithRetry } from "@/lib/lazyWithRetry";

const Suppliers = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.Suppliers })));
const PurchaseOrders = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.PurchaseOrders })));
const GoodsReceipt = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.GoodsReceipt })));
const MedicineMigration = lazyWithRetry(() => import("@/components/MedicineMigration").then(module => ({ default: module.MedicineMigration })));
const SuperAdminDashboard = lazyWithRetry(() => import("@/components/SuperAdminDashboard").then(module => ({ default: module.SuperAdminDashboard })));
const HospitalDashboard = lazyWithRetry(() => import("@/components/HospitalDashboard").then(module => ({ default: module.HospitalDashboard })));
const ClinicAdminDashboard = lazyWithRetry(() => import("@/components/ClinicAdminDashboard").then(module => ({ default: module.ClinicAdminDashboard })));
const AppLayout = lazyWithRetry(() => import("@/components/layout/AppLayout").then(({ AppLayout }) => ({ default: AppLayout })));
import { WebsiteLanguageSelect } from "@/components/WebsiteLanguageSelect";
const AdminSetup = lazyWithRetry(() => import("@/components/AdminSetup").then(module => ({ default: module.AdminSetup })));
import { HospitalProvider, useHospital } from '@/context/HospitalContext';
import { TourProvider } from '@/context/TourContext';
const ProductTour = lazyWithRetry(() => import('@/components/ProductTour').then(({ ProductTour }) => ({ default: ProductTour })));
const ResetPasswordPage = lazyWithRetry(() => import("@/components/ResetPasswordPage").then(({ ResetPasswordPage }) => ({ default: ResetPasswordPage })));
const HospitalsRegistry = lazyWithRetry(() => import("@/components/HospitalsRegistry").then(module => ({ default: module.HospitalsRegistry })));
const ExpensesDashboard = lazyWithRetry(() => import("./components/ExpensesDashboard").then(module => ({ default: module.ExpensesDashboard })));
const EquipmentsDashboard = lazyWithRetry(() => import("./components/EquipmentsDashboard").then(module => ({ default: module.EquipmentsDashboard })));
const HospitalDetails = lazyWithRetry(() => import("@/components/HospitalDetails").then(module => ({ default: module.HospitalDetails })));
const AuditLogs = lazyWithRetry(() => import("@/components/AuditLogs").then(module => ({ default: module.AuditLogs })));
const ShiftManagement = lazyWithRetry(() => import("@/components/ShiftManagement").then(module => ({ default: module.ShiftManagement })));
const HospitalShiftManagement = lazyWithRetry(() => import("@/components/HospitalShiftManagement").then(module => ({ default: module.HospitalShiftManagement })));
const EarningsDashboard = lazyWithRetry(() => import("@/components/EarningsDashboard").then(module => ({ default: module.EarningsDashboard })));
const SettingsDashboard = lazyWithRetry(() => import("@/components/SettingsDashboard").then(module => ({ default: module.SettingsDashboard })));
const DoctorConsultation = lazyWithRetry(() => import("@/components/DoctorConsultation").then(module => ({ default: module.DoctorConsultation })));
const ClinicianAlertsPage = lazyWithRetry(() => import("@/features/opd/ClinicianAlertsPage").then(module => ({ default: module.ClinicianAlertsPage })));
const OpdWorkspaceProvider = lazyWithRetry(() => import("@/features/opd/opdContext").then(({ OpdWorkspaceProvider }) => ({ default: OpdWorkspaceProvider })));
const PharmacyInflow = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.PharmacyInflow })));
const ClinicStock = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.ClinicStock })));
const PostedFinance = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.PostedFinance })));
const CareBoard = lazyWithRetry(() => import("@/components/CareBoard").then(module => ({ default: module.CareBoard })));
const AyushDashboard = lazyWithRetry(() => import("@/components/AyushDashboard").then(module => ({ default: module.AyushDashboard })));
const MaritimeAgentMesh = lazyWithRetry(() => import("@/components/MaritimeAgentMesh").then(module => ({ default: module.MaritimeAgentMesh })));
const PruneGatewayDashboard = lazyWithRetry(() => import("@/components/PruneGatewayDashboard").then(module => ({ default: module.PruneGatewayDashboard })));
import { Routes, Route, Navigate } from 'react-router-dom';
const BillingOverview = lazyWithRetry(() => import('@/components/billing/BillingOverview').then(({ BillingOverview }) => ({ default: BillingOverview })));
const SubscriptionDashboard = lazyWithRetry(() => import('@/components/billing/SubscriptionDashboard').then(({ SubscriptionDashboard }) => ({ default: SubscriptionDashboard })));
const AboutPage = lazyWithRetry(() => import("@/pages/AboutPage"));
const NewsPage = lazyWithRetry(() => import("@/pages/NewsPage"));
const ContactPage = lazyWithRetry(() => import("@/pages/ContactPage"));
const ClinicOperationsPage = lazyWithRetry(() => import("@/pages/ClinicOperationsPage"));
const HospitalCommandCenterPage = lazyWithRetry(() => import("@/pages/HospitalCommandCenterPage"));
const PrivacyPage = lazyWithRetry(() => import("@/pages/PrivacyPage"));
const CareersPage = lazyWithRetry(() => import("@/pages/CareersPage"));
const SupportPage = lazyWithRetry(() => import("@/pages/SupportPage"));
const LoginPage = lazyWithRetry(() => import("@/components/LoginPage").then(module => ({ default: module.LoginPage })));
const RegisterPage = lazyWithRetry(() => import("@/components/RegisterPage").then(module => ({ default: module.RegisterPage })));
import { useLocation, useNavigate } from 'react-router-dom';
import { AnalyticsTracker, SeoManager } from '@/components/RouteMetadata';
import { useRouteEntrance } from '@/lib/transitions';
import { useScrollReveal } from '@/lib/useScrollReveal';
import { isLandingPath, JeevikaLoading, notifyPatientBoot, StartupBoot, useStartupActive } from '@/components/JeevikaLoading';
const WorkspaceStyles = lazyWithRetry(() => import('@/components/layout/WorkspaceStyles'));

import { WorkspaceErrorBoundary } from '@/components/WorkspaceErrorBoundary'
import { Button } from '@/components/ui/basic'
const Toaster = lazyWithRetry(() => import('@/components/ui/toaster').then(({ Toaster }) => ({ default: Toaster })));
import { authService } from '@/lib/authService'
import { landingRoute, patientReturnPath, routeAccess, staffReturnPath, staffRouteForView, staffViewForRoute } from '@/lib/rbac'
import { PublicLayout } from '@/components/layout/PublicLayout'
import { KioskLayout } from '@/components/layout/KioskLayout'
const PatientSignIn = lazyWithRetry(() => import('@/components/PatientSignIn').then(({ PatientSignIn }) => ({ default: PatientSignIn })));
const PatientHome = lazyWithRetry(() => import('@/components/layout/PatientHome').then(({ PatientHome }) => ({ default: PatientHome })));
import { PublicOverview } from '@/components/PublicOverview'
import { patientRequest, patientToken, setPatientToken, usePatientSessionToken, type PatientSession } from '@/lib/patientApi'
const KioskIntake = lazyWithRetry(() => import('@/features/patient/KioskIntake').then(({ KioskIntake }) => ({ default: KioskIntake })));
const NurseCallQueue = lazyWithRetry(() => import('@/components/NurseCallQueue').then(({ NurseCallQueue }) => ({ default: NurseCallQueue })));

function PageWrapper({ children, route }: { children: React.ReactNode; route?: string }) {
    const location = useLocation();
    const activeRoute = route ?? location.pathname;
    const entranceRef = useRouteEntrance<HTMLDivElement>(activeRoute);
    useScrollReveal(entranceRef, activeRoute);
    return <div ref={entranceRef} className="w-full h-full">{children}</div>;
}

function AppContent() {
    const { session, profile, clinics } = useHospital();
    const verifiedRole = session?.role ?? null;
    const location = useLocation();
    const navigate = useNavigate();
    const activeRoute = location.pathname.replace(/\/$/, '');
    const view = staffViewForRoute(activeRoute, verifiedRole);
    const access = routeAccess(activeRoute, verifiedRole);
    const pruneRoute = (['/app/prune/cache', '/app/prune/waf', '/app/prune/redaction'] as const)
        .find((path) => path === activeRoute) ?? '/app/prune';

    const [selectedClinicId, setSelectedClinicId] = useState<string | null>(null);
    const [selectedHospitalId, setSelectedHospitalId] = useState<string | null>(null);
    const [careEncounterId, setCareEncounterId] = useState<string>();

    const setView = (nextView: string) => {
        const destination = staffRouteForView(nextView, verifiedRole);
        if (destination && confirmCbcNavigation()) navigate(destination);
    };
    const navigateToHospital = (id: string) => {
        setSelectedHospitalId(id);
        setView('hospitals');
    };
    const handleBackFromDetails = () => setSelectedHospitalId(null);

    const handleLogout = async () => {
        if (!confirmCbcNavigation()) return;
        const signOut = authService.signOut();
        try {
            if (staffCookieSession) await signOut;
            localStorage.removeItem('lastActiveView');
            navigate('/login', { replace: true });
            await signOut;
        } catch {
            toast({ title: 'Staff sign-out could not be confirmed. Try again.', variant: 'destructive' });
        }
    };

    if (!view) return <Navigate to={landingRoute(verifiedRole)} replace />;
    if (new URLSearchParams(location.search).has('view')) {
        return <Navigate to={staffReturnPath(location, verifiedRole ?? '')} replace />;
    }

    const clinicId = verifiedRole === 'CLINIC_ADMIN'
        ? session?.clinicId
        : selectedClinicId || profile?.clinic_id || clinics[0]?.id;

    const workspaceShell = (
        <AppLayout
            onLogout={handleLogout}
            view={view}
            setView={setView}
            lockNavigation={view === 'setup'}
            selectedClinicId={selectedClinicId}
            onSelectClinicId={setSelectedClinicId}
        >
            <Suspense fallback={<JeevikaLoading embedded />}>
                <PageWrapper route={activeRoute}>
                    {view === 'nurse-calls' && routeAccess('/app/nurse-calls', verifiedRole) === 'Full' && (
                        <NurseCallQueue />
                    )}

                    {/* EARNINGS DASHBOARD (HR/ADMINS) */}
                    {view === 'earnings' && (
                        <EarningsDashboard />
                    )}

                    {/* POS/BILLING DASHBOARD */}
                    {view === 'pos' && routeAccess('/app/pos', verifiedRole) === 'Full' && <PharmacyInflow />}

                    {/* PROCUREMENT DASHBOARD */}
                    {view === 'procurement' && routeAccess('/app/procurement', verifiedRole) !== 'None' && (
                        activeRoute === '/app/procurement/suppliers'
                            ? <Suppliers canWrite={access === 'Full'} goToOrders={() => setView('procurement')} />
                            : <PurchaseOrders canWrite={routeAccess('/app/procurement', verifiedRole) === 'Full'} goToReceipts={() => setView('procurement-grn')} goToSuppliers={routeAccess('/app/procurement/suppliers', verifiedRole) === 'None' ? undefined : () => navigate('/app/procurement/suppliers')} />
                    )}
                    {view === 'procurement-grn' && routeAccess('/app/procurement/grn', verifiedRole) !== 'None' && <GoodsReceipt canWrite={routeAccess('/app/procurement/grn', verifiedRole) === 'Full'} />}


                    {/* SHIFT MANAGEMENT */}
                    {view === 'shift-management' && (
                        (['HOSPITAL_ADMIN', 'ADMIN'].includes(verifiedRole ?? '')) ? (
                            <HospitalShiftManagement />
                        ) : (
                            profile?.clinic_id ? (
                                <ShiftManagement clinicId={profile.clinic_id} />
                            ) : (
                                <div className="p-12 text-center text-slate-500">No Clinic Selected</div>
                            )
                        )
                    )}

                    {/* DASHBOARD ROUTER (3-TIER LOGIC) */}
                    {view === 'admin' && (
                        <>
                            {/* TIER 1: SUPER ADMIN */}
                            {(['SUPER_ADMIN', 'OWNER'].includes(verifiedRole ?? '')) && (
                                <SuperAdminDashboard onView={navigateToHospital} />
                            )}

                            {/* TIER 2: HOSPITAL ADMIN */}
                            {(['HOSPITAL_ADMIN', 'ADMIN'].includes(verifiedRole ?? '')) && (
                                selectedClinicId ? (
                                    // Showing Clinic View (Drill Down)
                                    <ClinicAdminDashboard hqBranch clinicId={selectedClinicId} onBack={() => setSelectedClinicId(null)} onNavigate={setView} />
                                ) : (
                                    // Showing Hospital HQ
                                    <HospitalDashboard onSelectClinic={setSelectedClinicId} />
                                )
                            )}

                            {/* TIER 3: CLINIC ADMIN */}
                            {(verifiedRole === 'CLINIC_ADMIN') && (
                                session?.clinicId ? (
                                    <ClinicAdminDashboard clinicId={session.clinicId} onNavigate={setView} />
                                ) : (
                                    <div className="p-12 text-center text-slate-500">
                                        <h2 className="text-xl font-bold text-slate-800">No Clinic Assigned</h2>
                                        <p className="mb-4">Please contact your Hospital Administrator.</p>
                                    </div>
                                )
                            )}
                            {/* TIER 4: CLINICAL & STAFF ROLES FALLBACK */}
                            {(!['SUPER_ADMIN', 'OWNER', 'HOSPITAL_ADMIN', 'ADMIN', 'CLINIC_ADMIN'].includes(verifiedRole ?? '')) && (
                                <HospitalDashboard onSelectClinic={setSelectedClinicId} />
                            )}
                        </>
                    )}

                    {/* SETUP VIEW (Onboarding) */}
                    {view === 'setup' && (
                        <AdminSetup onComplete={() => navigate("/app/command", { replace: true })} />
                    )}

                    {/* Inventory Dashboard */}
                    {(view === 'inventory-dashboard' || (view === 'medicine-migration' && verifiedRole === 'CLINIC_ADMIN')) && routeAccess('/app/inventory', verifiedRole) !== 'None' && (
                        <ClinicStock
                            canManageCatalog={verifiedRole === "HOSPITAL_ADMIN"}
                            canAdjustStock={verifiedRole === "HOSPITAL_ADMIN" || verifiedRole === "CLINIC_ADMIN"}
                        />
                    )}

                    {/* HOSPITALS REGISTRY & DETAILS */}
                    {view === 'hospitals' && (
                        selectedHospitalId ? (
                            // X-RAY VIEW
                            <HospitalDetails
                                hospitalId={selectedHospitalId}
                                onBack={handleBackFromDetails}
                            />
                        ) : (
                            // REGISTRY VIEW
                            <HospitalsRegistry onView={navigateToHospital} />
                        )
                    )}

                    {view === 'audit_logs' && (
                        <AuditLogs readOnly={access === "Read-only"} />
                    )}

                {view === 'medicine-migration' && verifiedRole === 'HOSPITAL_ADMIN' && (
                    <MedicineMigration onBack={() => setView('inventory-dashboard')} />
                )}

                    {view === 'billing' && (
                        <div className="max-w-4xl mx-auto">
                            {['SUPER_ADMIN', 'OWNER'].includes(verifiedRole ?? '') ? (
                                <BillingOverview />
                            ) : (
                                <SubscriptionDashboard />
                            )}
                        </div>
                    )}

                    {view === 'expenses' && (
                        <ExpensesDashboard />
                    )}

                    {view === 'equipments' && (
                        <EquipmentsDashboard />
                    )}

                    {view === 'ca-suite' && ['HOSPITAL_ADMIN','SUPER_ADMIN','OWNER'].includes(verifiedRole ?? '') && <PostedFinance canManage={verifiedRole === 'SUPER_ADMIN'} />}

                    {view === 'clinic-admin' && (
                        clinicId ? (
                            <ClinicAdminDashboard
                                hqBranch={verifiedRole === "HOSPITAL_ADMIN"}
                                clinicId={clinicId}
                                onBack={() => {
                                    setSelectedClinicId(null);
                                    setView('admin');
                                }}
                                onNavigate={setView}
                            />
                        ) : (
                            <p className="p-6 text-center">No Clinic Assigned</p>
                        )
                    )}

                    {view === 'ipd' && routeAccess('/app/ipd', verifiedRole) !== 'None' && <CareBoard kind="ipd" role={verifiedRole ?? ''} encounterId={careEncounterId} />}

                    {view === 'doctor-consultation' && verifiedRole === 'DOCTOR' && (
                        <DoctorConsultation 
                            onAdmitToIpd={(id: string) => { setCareEncounterId(id); setView('ipd'); }}
                            onAssignBay={(id: string) => { setCareEncounterId(id); setView('emergency-triage'); }}
                        />
                    )}
                    {view === 'doctor-alerts' && verifiedRole === 'DOCTOR' && <ClinicianAlertsPage />}

                    {view === 'emergency-triage' && routeAccess('/app/casualty', verifiedRole) !== 'None' && (
                        <CareBoard kind="casualty" role={verifiedRole ?? ''} encounterId={careEncounterId} />
                    )}

                    {view === 'ayush-center' && access === 'Full' && <AyushDashboard />}
                    {view === 'maritime-agents' && access !== 'None' && <MaritimeAgentMesh canManage={access === 'Full'} />}
                    {view === 'prune-gateway' && access !== 'None' && (
                        <PruneGatewayDashboard route={pruneRoute ?? '/app/prune'} canManage={access === 'Full'} />
                    )}

                    {view === 'settings' && (
                        <SettingsDashboard />
                    )}
                </PageWrapper>
            </Suspense>

            <Suspense fallback={null}><Toaster /></Suspense>
        </AppLayout>
    );

    if (verifiedRole === 'DOCTOR') {
        return <OpdWorkspaceProvider enabled>{workspaceShell}</OpdWorkspaceProvider>;
    }
    return workspaceShell;
}

function ProtectedRoute({ children }: { children: ReactNode }) {
    const { session, profile, loading } = useHospital();
    const startupActive = useStartupActive();
    const location = useLocation();

    if (loading) {
        return startupActive ? null : <JeevikaLoading embedded />;
    }

    if (!session || !profile) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    return <>{children}</>;
}

function PublicAuthRoute({ children }: { children: ReactNode }) {
    const { session, profile, loading } = useHospital();
    const startupActive = useStartupActive();
    const location = useLocation();

    if (loading) {
        return startupActive ? null : <JeevikaLoading embedded />;
    }

    if (session && profile) {
        return <Navigate to={staffReturnPath(location.state?.from, session.role)} replace />;
    }

    return <>{children}</>;
}

function AppLandingRedirect() {
    const { session } = useHospital();
    const location = useLocation();
    return <Navigate to={staffReturnPath(location, session?.role ?? '')} replace />;
}

function PatientAppRoute({ children }: { children: ReactNode }) {
    const startupActive = useStartupActive();
    const location = useLocation();
    const token = usePatientSessionToken();
    const [verification, setVerification] = useState<{ token: string; error?: string } | null>(null);

    useEffect(() => {
        if (!token) {
            notifyPatientBoot({ ready: true });
            return;
        }
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const end = () => {
            if (patientToken() === token) setPatientToken(null);
        };
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        patientRequest<PatientSession>("/auth/patient/me", { token, signal })
            .then((record) => {
                if (controller.signal.aborted || patientToken() !== token) return;
                const expiry = Date.parse(record.expiresAt);
                if (typeof record.patientId !== "string" || !record.patientId || !Number.isFinite(expiry) || expiry <= Date.now()) {
                    end();
                    return;
                }
                const scheduleExpiry = () => {
                    const remaining = expiry - Date.now();
                    if (remaining <= 0) end();
                    else timer = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
                };
                scheduleExpiry();
                setVerification({ token });
                notifyPatientBoot({ ready: true });
            })
            .catch(() => {
                if (controller.signal.aborted || patientToken() !== token) return;
                const error = "Could not verify your patient session. Reload to try again.";
                setVerification({ token, error });
                notifyPatientBoot({ ready: true, error });
            });
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [token]);

    const path = patientReturnPath(location.pathname);
    if (!token) return <Navigate to="/home/sign-in" state={{ from: path }} replace />;
    if (verification?.token !== token) {
        return startupActive ? null : <JeevikaLoading embedded label="Verifying patient session…" />;
    }
    const { error } = verification;
    if (error) return (
        <main className="jeevika-landing min-h-dvh bg-[#FEFBF6] flex items-center justify-center p-6">
            <div className="max-w-md w-full rounded-[24px] border border-[#E5E0D4] bg-[#FFFEFB] p-6 text-center shadow-[0_18px_48px_rgba(14,36,32,0.08)] space-y-4">
                <p role="alert" className="text-sm font-semibold text-[#991B1B]">{error}</p>
                <div className="flex flex-wrap justify-center gap-3">
                    <Button type="button" onClick={() => window.location.reload()} className="bg-[#047C61] hover:bg-[#036450] text-white rounded-xl">
                        Reload
                    </Button>
                    <Button type="button" variant="outline" onClick={() => { window.location.hash = "#/home/sign-in"; }} className="rounded-xl border-[#D8D3C6]">
                        Patient Sign-In
                    </Button>
                </div>
            </div>
        </main>
    );
    if (location.pathname.replace(/\/$/, "") !== path) return <Navigate to={path} replace />;
    return <>{children}</>;
}

function AppRouter() {
    const { isPasswordRecovery } = useHospital();
    const location = useLocation();

    const isResetPath = location.pathname === '/reset-password';
    const isPatientLanding = patientToken() && !new URLSearchParams(location.search).has('view');

    if (isPasswordRecovery || isResetPath) {
        return (
            <WorkspaceStyles>
                <ResetPasswordPage />
                <Suspense fallback={null}><Toaster /></Suspense>
            </WorkspaceStyles>
        )
    }

    const routes = (
                <Routes location={location}>
                    {/* Public routes */}
                    <Route path="/" element={<PublicLayout><PublicOverview /></PublicLayout>} />
                    <Route path="/login" element={<PublicAuthRoute><div className="w-full h-full"><LoginPage /></div></PublicAuthRoute>} />
                    <Route path="/overview" element={<PublicLayout><PublicOverview /></PublicLayout>} />
                    <Route path="/register" element={<PublicAuthRoute><div className="w-full h-full"><RegisterPage /></div></PublicAuthRoute>} />
                    <Route path="/reset-password" element={<PublicLayout><ResetPasswordPage /></PublicLayout>} />
                    <Route path="/home/sign-in" element={<PublicLayout><PatientSignIn /></PublicLayout>} />
                    <Route path="/home/register" element={<PublicLayout><PatientSignIn mode="register" /></PublicLayout>} />
                    <Route path="/home/reset-password" element={<PublicLayout><PatientSignIn mode="reset" /></PublicLayout>} />

                    {/* Protected Clinical Workspaces */}
                    <Route path="/app" element={isPatientLanding ? <Navigate to="/app/home/thread" replace /> : <ProtectedRoute><AppLandingRedirect /></ProtectedRoute>} />
                    <Route path="/app/home/*" element={<PatientAppRoute><PatientHome /></PatientAppRoute>} />
                    <Route path="/app/*" element={<ProtectedRoute><AppContent /></ProtectedRoute>} />
                    <Route path="/kiosk" element={<KioskLayout><Suspense fallback={<JeevikaLoading embedded label="Loading kiosk…" />}><KioskIntake /></Suspense></KioskLayout>} />

                    {/* Informational Pages */}
                    <Route path="/landing" element={<PublicLayout><PublicOverview /></PublicLayout>} />
                    <Route path="/about" element={<PageWrapper><AboutPage /></PageWrapper>} />
                    <Route path="/news" element={<PageWrapper><NewsPage /></PageWrapper>} />
                    <Route path="/contact" element={<PageWrapper><ContactPage /></PageWrapper>} />
                    <Route path="/clinic-operations" element={<PageWrapper><ClinicOperationsPage /></PageWrapper>} />
                    <Route path="/hospital-command-center" element={<PageWrapper><HospitalCommandCenterPage /></PageWrapper>} />
                    <Route path="/privacy" element={<PageWrapper><PrivacyPage /></PageWrapper>} />
                    <Route path="/careers" element={<PageWrapper><CareersPage /></PageWrapper>} />
                    <Route path="/support" element={<PageWrapper><SupportPage /></PageWrapper>} />

                    {/* Catch-all redirects to /login */}
                    <Route path="*" element={<Navigate to="/login" replace />} />
                </Routes>
    );
    return (
        <>
            <SeoManager />
            <AnalyticsTracker />
            {isLandingPath(location.pathname) ? routes : <WorkspaceStyles>{routes}</WorkspaceStyles>}
        </>
    )
}

function WorkspaceChrome() {
    const { pathname } = useLocation();
    if (pathname === '/kiosk' || /^\/app\/home(?:\/|$)/.test(pathname)) return null;
    const isPortalOrAuthOrPublic =
        pathname === '/' ||
        pathname === '/login' ||
        pathname === '/register' ||
        pathname === '/reset-password' ||
        /^\/home(?:\/|$)/.test(pathname);
    return <>
        {!pathname.startsWith('/home') && <WebsiteLanguageSelect />}
        {!isPortalOrAuthOrPublic && <Suspense fallback={null}><ProductTour /></Suspense>}
    </>;
}

function StartupShell({ boot }: { boot: boolean }) {
    const { loading } = useHospital();
    const location = useLocation();
    const patientEntry = /^\/app\/home(?:\/|$)/.test(location.pathname) ||
        (location.pathname === '/app' && !new URLSearchParams(location.search).has('view'));

    const routes = (startupActive: boolean) => (
        <TourProvider>
            <WorkspaceChrome />
            <WorkspaceErrorBoundary>
                <Suspense fallback={startupActive ? null : <JeevikaLoading embedded />}>
                    <AppRouter />
                </Suspense>
            </WorkspaceErrorBoundary>
        </TourProvider>
    );

    if (!boot) return routes(false);

    return (
        <StartupBoot
            entryPathname={location.pathname}
            hospitalLoading={loading}
            hasPatientToken={patientEntry && Boolean(patientToken())}
        >
            {({ startupActive, mountRoutes }) => mountRoutes ? routes(startupActive) : null}
        </StartupBoot>
    );
}

export default function App({ boot }: { boot: boolean }) {
    return (
        <HospitalProvider>
            <StartupShell boot={boot} />
        </HospitalProvider>
    );
}
