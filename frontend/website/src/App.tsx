import { confirmCbcNavigation } from "./features/cbc/navigation";
import { useState, useEffect, lazy, Suspense, Component, type ErrorInfo, type ReactNode } from 'react'

function lazyWithRetry<T extends React.ComponentType<any>>(
    factory: () => Promise<{ default: T } | any>
) {
    return lazy(async () => {
        const pageHasBeenForceRefreshed = sessionStorage.getItem('dhaaga_chunk_retry_active');
        try {
            const module = await factory();
            sessionStorage.removeItem('dhaaga_chunk_retry_active');
            return 'default' in module ? module : { default: module };
        } catch (error: any) {
            console.warn('Vite dynamic chunk load error:', error);
            if (!pageHasBeenForceRefreshed) {
                sessionStorage.setItem('dhaaga_chunk_retry_active', 'true');
                window.location.reload();
                return new Promise<{ default: T }>(() => {});
            }
            sessionStorage.removeItem('dhaaga_chunk_retry_active');
            throw error;
        }
    });
}

const Suppliers = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.Suppliers })));
const PurchaseOrders = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.PurchaseOrders })));
const GoodsReceipt = lazyWithRetry(() => import("@/components/ProcurementHandoffs").then(module => ({ default: module.GoodsReceipt })));
const MedicineMigration = lazyWithRetry(() => import("@/components/MedicineMigration").then(module => ({ default: module.MedicineMigration })));
const SuperAdminDashboard = lazyWithRetry(() => import("@/components/SuperAdminDashboard").then(module => ({ default: module.SuperAdminDashboard })));
const HospitalDashboard = lazyWithRetry(() => import("@/components/HospitalDashboard").then(module => ({ default: module.HospitalDashboard })));
const ClinicAdminDashboard = lazyWithRetry(() => import("@/components/ClinicAdminDashboard").then(module => ({ default: module.ClinicAdminDashboard })));
import { AppLayout } from "@/components/layout/AppLayout";
import { WebsiteLanguageSelect, WebsiteLocalizationRuntime } from "@/components/WebsiteLanguageSelect";
const AdminSetup = lazyWithRetry(() => import("@/components/AdminSetup").then(module => ({ default: module.AdminSetup })));
import { HospitalProvider, useHospital } from '@/context/HospitalContext';
import { TourProvider } from '@/context/TourContext';
import { ProductTour } from '@/components/ProductTour';
import { ResetPasswordPage } from "@/components/ResetPasswordPage";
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
import { OpdWorkspaceProvider } from "@/features/opd/opdContext";
const PharmacyInflow = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.PharmacyInflow })));
const ClinicStock = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.ClinicStock })));
const PostedFinance = lazyWithRetry(() => import("@/components/ClinicalPharmacy").then(module => ({ default: module.PostedFinance })));
const CareBoard = lazyWithRetry(() => import("@/components/CareBoard").then(module => ({ default: module.CareBoard })));
const AyushDashboard = lazyWithRetry(() => import("@/components/AyushDashboard").then(module => ({ default: module.AyushDashboard })));
const MaritimeAgentMesh = lazyWithRetry(() => import("@/components/MaritimeAgentMesh").then(module => ({ default: module.MaritimeAgentMesh })));
const PruneGatewayDashboard = lazyWithRetry(() => import("@/components/PruneGatewayDashboard").then(module => ({ default: module.PruneGatewayDashboard })));
import { HashRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { BillingOverview, SubscriptionDashboard } from '@/components/billing';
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
import { logPageView } from '@/lib/analytics';
import { useRouteEntrance } from '@/lib/transitions';
import { useScrollReveal } from '@/lib/useScrollReveal';
import { JeevikaLoading, notifyPatientBoot, StartupBoot, useStartupActive } from '@/components/JeevikaLoading';

import { RefreshCw, AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/basic'
import { Toaster } from '@/components/ui/toaster'
import { authService } from '@/lib/authService'
import { landingRoute, patientReturnPath, routeAccess, staffReturnPath, staffRouteForView, staffViewForRoute } from '@/lib/rbac'
import { PublicLayout } from '@/components/layout/PublicLayout'
import { KioskLayout } from '@/components/layout/KioskLayout'
import { PatientSignIn } from '@/components/PatientSignIn'
import { PatientHome } from '@/components/layout/PatientHome'
import { PublicOverview } from '@/components/PublicOverview'
import { patientRequest, patientToken, setPatientToken, usePatientSessionToken, type PatientSession } from '@/lib/patientApi'
const KioskIntake = lazy(() => import('@/features/patient/KioskIntake').then(({ KioskIntake }) => ({ default: KioskIntake })));
import { NurseCallQueue } from '@/components/NurseCallQueue'

type SeoConfig = {
    title: string
    description: string
    path: string
    robots: 'index, follow' | 'noindex, nofollow'
}

const SEO_BASE_URL = 'https://www.jeevika.in'
const DEFAULT_SEO: SeoConfig = {
    title: 'JEEVIKA | Hospital Business Operations & Inventory',
    description: 'A complete hospital management system focused on core business operations. Seamlessly manage clinic inventory, OPD billing, consultation fees, staff, and CA balance sheets.',
    path: '/',
    robots: 'index, follow'
}

const SEO_ROUTES: Record<string, SeoConfig> = {
    '/': DEFAULT_SEO,
    '/about': {
        title: 'About JEEVIKA | Hospital Operations Platform',
        description: 'Learn how JEEVIKA helps hospitals and clinics run smoother operations across billing, inventory, staff workflows, and financial oversight.',
        path: '/about',
        robots: 'index, follow'
    },
    '/news': {
        title: 'JEEVIKA News | Hospital Business Insights',
        description: 'Explore updates, announcements, and practical insights on hospital business operations, inventory control, and clinic financial workflows.',
        path: '/news',
        robots: 'index, follow'
    },
    '/contact': {
        title: 'Contact JEEVIKA | Hospital Management Support',
        description: 'Connect with JEEVIKA to discuss hospital operations, clinic inventory, OPD billing, staff workflows, and CA-ready reporting needs.',
        path: '/contact',
        robots: 'index, follow'
    },
    '/clinic-operations': {
        title: 'Clinic Operations Management | JEEVIKA',
        description: 'Streamline day-to-day clinic operations with centralized workflows for OPD billing, inventory, consultation fees, and staff coordination.',
        path: '/clinic-operations',
        robots: 'index, follow'
    },
    '/hospital-command-center': {
        title: 'Hospital Command Center | JEEVIKA',
        description: 'Get a unified command center for hospital business performance, from operations tracking and billing to inventory and staff management.',
        path: '/hospital-command-center',
        robots: 'index, follow'
    },
    '/privacy': {
        title: 'Privacy Policy | JEEVIKA',
        description: 'Read JEEVIKA privacy practices for handling data across hospital and clinic operations, billing, and business management workflows.',
        path: '/privacy',
        robots: 'index, follow'
    },
    '/careers': {
        title: 'Careers at JEEVIKA | Build Healthcare Ops Tech',
        description: 'Join JEEVIKA and help build technology that improves hospital business operations, inventory systems, billing, and financial reporting.',
        path: '/careers',
        robots: 'index, follow'
    },
    '/support': {
        title: 'Support | JEEVIKA Hospital Management System',
        description: 'Access support for JEEVIKA features spanning inventory, OPD billing, consultation fees, staff workflows, and CA balance-sheet readiness.',
        path: '/support',
        robots: 'index, follow'
    },
    '/login': {
        title: 'Login | JEEVIKA',
        description: DEFAULT_SEO.description,
        path: '/login',
        robots: 'noindex, nofollow'
    },
    '/register': {
        title: 'Register | JEEVIKA',
        description: DEFAULT_SEO.description,
        path: '/register',
        robots: 'noindex, nofollow'
    }
}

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
        localStorage.removeItem('lastActiveView');
        navigate('/login', { replace: true });
        await signOut;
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

            <Toaster />
        </AppLayout>
    );

    if (verifiedRole === 'DOCTOR') {
        return <OpdWorkspaceProvider enabled>{workspaceShell}</OpdWorkspaceProvider>;
    }
    return workspaceShell;
}

function AnalyticsTracker() {
    const location = useLocation();

    useEffect(() => {
        // Correctly handle HashRouter paths
        const path = location.pathname + location.search + location.hash;
        console.log('[GA4] Logging pageview:', path); // DEBUG
        logPageView(path);
    }, [location]);

    return null;
}

function SeoManager() {
    const location = useLocation();

    useEffect(() => {
        const currentPath = location.pathname.startsWith('/app') ? '/app/*' : location.pathname;
        const seoConfig = currentPath === '/app/*'
            ? {
                ...DEFAULT_SEO,
                title: 'JEEVIKA App',
                path: '/app',
                robots: 'noindex, nofollow' as const
            }
            : (SEO_ROUTES[currentPath] || DEFAULT_SEO);

        const canonicalUrl = `${SEO_BASE_URL}${seoConfig.path === '/' ? '' : seoConfig.path}`;
        document.title = seoConfig.title;

        const updateMeta = (selector: string, attr: 'name' | 'property', value: string, content: string) => {
            const existing = document.head.querySelector<HTMLMetaElement>(selector);
            if (existing) {
                existing.setAttribute('content', content);
                return;
            }
            const meta = document.createElement('meta');
            meta.setAttribute(attr, value);
            meta.setAttribute('content', content);
            document.head.appendChild(meta);
        };

        const updateLink = (selector: string, rel: string, href: string) => {
            const existing = document.head.querySelector<HTMLLinkElement>(selector);
            if (existing) {
                existing.setAttribute('href', href);
                return;
            }
            const link = document.createElement('link');
            link.setAttribute('rel', rel);
            link.setAttribute('href', href);
            document.head.appendChild(link);
        };

        updateMeta('meta[name="description"]', 'name', 'description', seoConfig.description);
        updateMeta('meta[name="robots"]', 'name', 'robots', seoConfig.robots);
        updateMeta('meta[property="og:title"]', 'property', 'og:title', seoConfig.title);
        updateMeta('meta[property="og:description"]', 'property', 'og:description', seoConfig.description);
        updateMeta('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
        updateMeta('meta[name="twitter:title"]', 'name', 'twitter:title', seoConfig.title);
        updateMeta('meta[name="twitter:description"]', 'name', 'twitter:description', seoConfig.description);
        updateLink('link[rel="canonical"]', 'canonical', canonicalUrl);

        const jsonLdId = 'route-seo-jsonld';
        const existingScript = document.getElementById(jsonLdId);
        const jsonLdPayload = {
            '@context': 'https://schema.org',
            '@type': 'WebPage',
            name: seoConfig.title,
            description: seoConfig.description,
            url: canonicalUrl,
            isPartOf: {
                '@type': 'WebSite',
                name: 'JEEVIKA',
                url: SEO_BASE_URL
            }
        };

        if (existingScript) {
            existingScript.textContent = JSON.stringify(jsonLdPayload);
            return;
        }

        const script = document.createElement('script');
        script.type = 'application/ld+json';
        script.id = jsonLdId;
        script.textContent = JSON.stringify(jsonLdPayload);
        document.head.appendChild(script);
    }, [location.pathname]);

    return null;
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
            <>
                <ResetPasswordPage />
                <Toaster />
            </>
        )
    }

    return (
        <>
            <SeoManager />
            <AnalyticsTracker />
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
        </>
    )
}

interface ErrorBoundaryProps {
    children: ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
}

class WorkspaceErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error('Workspace crash caught by ErrorBoundary:', error, errorInfo);
    }

    handleReload = () => {
        sessionStorage.removeItem('dhaaga_chunk_retry_active');
        window.location.reload();
    };

    render() {
        if (this.state.hasError) {
            return (
                <div className="min-h-screen bg-slate-900 flex items-center justify-center p-6 text-white">
                    <div className="max-w-md w-full bg-slate-800 border border-slate-700 rounded-2xl p-6 text-center shadow-2xl">
                        <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/20 text-red-400 flex items-center justify-center mx-auto mb-4">
                            <AlertTriangle className="w-6 h-6" />
                        </div>
                        <h2 className="text-xl font-bold mb-2">Workspace Recovery</h2>
                        <p className="text-sm text-slate-400 mb-6">
                            A new deployment or module update occurred. Click below to refresh your workspace bundle.
                        </p>
                        <button
                            onClick={this.handleReload}
                            className="w-full inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-medium py-2.5 px-4 rounded-xl transition shadow-lg shadow-emerald-900/30"
                        >
                            <RefreshCw className="w-4 h-4" />
                            Reload Workspace
                        </button>
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

function WorkspaceChrome() {
    const { pathname } = useLocation();
    const patientOrPublic = pathname === '/' || pathname === '/login' || pathname === '/register' ||
        pathname === '/reset-password' || pathname === '/kiosk' ||
        /^\/(?:home|app\/home)(?:\/|$)/.test(pathname);
    if (patientOrPublic) return null;
    return <>
        <WebsiteLanguageSelect />
        <ProductTour />
    </>;
}

function StartupShell() {
    const { loading } = useHospital();
    const location = useLocation();
    const patientEntry = /^\/app\/home(?:\/|$)/.test(location.pathname) ||
        (location.pathname === '/app' && !new URLSearchParams(location.search).has('view'));

    return (
        <StartupBoot
            entryPathname={location.pathname}
            hospitalLoading={loading}
            hasPatientToken={patientEntry && Boolean(patientToken())}
        >
            {({ startupActive, mountRoutes }) =>
                mountRoutes ? (
                    <>
                        <WebsiteLocalizationRuntime />
                        <TourProvider>
                            <WorkspaceChrome />
                            <WorkspaceErrorBoundary>
                                <Suspense fallback={startupActive ? null : <JeevikaLoading embedded />}>
                                    <AppRouter />
                                </Suspense>
                            </WorkspaceErrorBoundary>
                        </TourProvider>
                    </>
                ) : null
            }
        </StartupBoot>
    );
}

function Main() {
    return (
        <Router>
            <StartupShell />
        </Router>
    );
}

function App() {
    return (
        <HospitalProvider>
            <Main />
        </HospitalProvider>
    )
}

export default App
