
import { useContext, useEffect, useState, ReactNode } from 'react';
import { HospitalContext } from './HospitalContextValue';
import { authService as auth, type StaffUser } from '@/lib/authService';
import { dataService as db } from '@/lib/dataService';
import { useSubscription, SubscriptionContextValue } from '@/hooks/useSubscription';
import { useOperationalNotifications, type Notification } from '@/hooks/useOperationalNotifications';
import { getStartOfTodayIST } from '@/lib/utils';
import { landingRoute, routeAccess, staffNavItems } from '@/lib/rbac';

const staffNavigation = { landingRoute, routeAccess, staffNavItems };

// Define Types
type Profile = {
    id: string;
    role: string;
    email: string;
    hospital_id: string;
    clinic_id?: string;
    [key: string]: any;
};

type Hospital = {
    id: string;
    name: string;
    branding_color?: string;
    settings?: Record<string, any>;
    [key: string]: any;
};

type Clinic = {
    id: string;
    name: string;
    address?: string;
    settings?: Record<string, any>;
    status?: 'active' | 'paused';
    scheduled_deletion_date?: string | null;
    [key: string]: any;
};

type InventoryItem = {
    id: string;
    item_name: string;
    quantity: number; // This remains total units (tablets)
    mrp: number; // Price per pack
    units_per_pack: number; // Number of units in one pack
    threshold: number;
    clinic_id: string;
    hospital_id: string;
    clinics?: { name: string };
    is_active?: boolean;
    updated_at?: string;
    [key: string]: any;
};

export interface HospitalContextType {
    staffNavigation: typeof staffNavigation;
    session: StaffUser | null;
    profile: Profile | null;
    hospital: Hospital | null;
    managedClinic: Clinic | null;
    hasOrganization: boolean;
    clinics: Clinic[];
    inventory: InventoryItem[];
    loading: boolean;
    refreshData: () => Promise<void>;
    updateInventoryItem: (id: string, updates: Partial<InventoryItem>) => Promise<void>;
    isPasswordRecovery: boolean;
    setIsPasswordRecovery: (isRecovery: boolean) => void;
    updateHospitalSettings: (hospitalId: string, settings: Record<string, any>) => Promise<void>;
    updateClinicSettings: (clinicId: string, settings: Record<string, any>) => Promise<void>;
    updateHospitalProfile: (hospitalId: string, updates: Partial<Hospital>) => Promise<void>;
    updateClinicProfile: (clinicId: string, updates: Partial<Clinic>) => Promise<void>;
    updateUserPassword: (password: string) => Promise<void>;
    billing: SubscriptionContextValue;
    requiresDowngradeResolution: boolean;
    activeClinics: Clinic[];
    pendingRestockId: string | null;
    setPendingRestockId: (id: string | null) => void;
    pendingPOItem: any | null;
    setPendingPOItem: (item: any | null) => void;
    notifications: Notification[];
    unseenCount: number;
    notificationStatus: ReturnType<typeof useOperationalNotifications>['notificationStatus'];
    setNotificationsOpen: (open: boolean) => void;
    revenueSummary: any[];
    expiringItems: any[];
    activeIPDCount: number;
    fetchDashboardStats: (hospitalId?: string, clinicsOverride?: Clinic[]) => Promise<void>;
}



export function HospitalProvider({ children }: { children: ReactNode }) {
    const [session, setSession] = useState<StaffUser | null>(null);
    const [profile, setProfile] = useState<Profile | null>(null);
    const [hospital, setHospital] = useState<Hospital | null>(null);
    const [managedClinic, setManagedClinic] = useState<Clinic | null>(null);
    const [clinics, setClinics] = useState<Clinic[]>([]);
    const [inventory, setInventory] = useState<InventoryItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
    const [pendingRestockId, setPendingRestockId] = useState<string | null>(null);
    const [pendingPOItem, setPendingPOItem] = useState<any | null>(null);
    const operationalNotifications = useOperationalNotifications(session);
    const [revenueSummary, setRevenueSummary] = useState<any[]>([]);
    const [expiringItems, setExpiringItems] = useState<any[]>([]);
    const [activeIPDCount, setActiveIPDCount] = useState(0);

    const billingReader = session && ["SUPER_ADMIN", "OWNER", "HOSPITAL_ADMIN", "CLINIC_ADMIN"].includes(session.role);
    const rawBilling = useSubscription(billingReader && session
        ? `${session.orgId}/${session.id}/${session.role}` : null);

    const activeClinics = clinics.filter(c => c.status !== 'paused');

    // Override raw billing metrics with strictly active clinics count for limit checks
    const billing: SubscriptionContextValue = {
        ...rawBilling,
        usage: {
            ...rawBilling.usage,
            clinics_count: activeClinics.length
        },
        isAtLimit: (metric) => {
            if (metric === 'clinics_count') {
                const max = rawBilling.getLimit(metric);
                if (max === -1) return false;
                return activeClinics.length >= max;
            }
            return rawBilling.isAtLimit(metric);
        },
        getUsagePercent: (metric) => {
            if (metric === 'clinics_count') {
                const max = rawBilling.getLimit(metric);
                if (max === -1) return 0;
                if (max === 0) return 100;
                return Math.min(100, Math.round((activeClinics.length / max) * 100));
            }
            return rawBilling.getUsagePercent(metric);
        },
        getRemainingQuota: (metric) => {
            if (metric === 'clinics_count') {
                const max = rawBilling.getLimit(metric);
                if (max === -1) return Infinity;
                return Math.max(0, max - activeClinics.length);
            }
            return rawBilling.getRemainingQuota(metric);
        }
    };

    // Completely disable downgrade resolution blocking modal
    const requiresDowngradeResolution = false;

    useEffect(() => {
        let active = true;
        let revision = 0;

        const applySession = (user: StaffUser | null) => {
            const current = ++revision;
            setSession(user);
            setProfile(null);
            setHospital(null);
            setManagedClinic(null);
            setClinics([]);
            setInventory([]);
            setRevenueSummary([]);
            setExpiringItems([]);
            setActiveIPDCount(0);
            setPendingRestockId(null);
            setPendingPOItem(null);
            setLoading(Boolean(user));
            if (user) void fetchProfile(user, () => active && current === revision);
        };
        const unsubscribe = auth.onAuthStateChange(applySession);
        void auth.getSession().then((session) => {
            if (active && revision === 0) applySession(session?.user ?? null);
        }).catch(() => {
            if (active && revision === 0) applySession(null);
        });

        const clearSession = () => applySession(null);
        window.addEventListener('jeevika_demo_logout', clearSession);
        return () => {
            active = false;
            unsubscribe();
            window.removeEventListener('jeevika_demo_logout', clearSession);
        };
    }, []);

    const fetchDashboardStats = async (
        hospitalId?: string,
        clinicsOverride?: Clinic[],
        isCurrent = () => true,
    ) => {
        const hId = hospitalId || profile?.hospital_id;
        if (!hId) return;

        // Use consistent date handling
        const now = new Date();
        const startOfToday = getStartOfTodayIST();
        const thirtyDaysFromNow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30).toISOString().split('T')[0];

        try {
            // 1. Expiring Items - Using date string instead of ISO string for 'date' column
            // Added is_active: true filter to exclude archived items
            const expiryData = await db.list('inventory', {
                filters: [
                    { column: 'hospital_id', operator: '==', value: hId },
                    { column: 'is_active', operator: '==', value: true },
                    { column: 'expiry_date', operator: '<', value: thirtyDaysFromNow },
                    { column: 'quantity', operator: '>', value: 0 }
                ],
                select: '*, clinics(name)'
            });

            if (!isCurrent()) return;
            if (expiryData) {
                const results = expiryData.map((item: any) => ({
                    ...item,
                    clinic_name: Array.isArray(item.clinics) ? item.clinics[0]?.name : item.clinics?.name
                }));
                setExpiringItems(results);
            } else {
                setExpiringItems([]);
            }

            // 2. Revenue Summary - Querying sales directly for reliability
            // The view admin_revenue_summary has internal filters that might fail for some users
            const [todaySales, activeAdmissions] = await Promise.all([
                db.list('sales', {
                    filters: [
                        { column: 'hospital_id', operator: '==', value: hId },
                        { column: 'timestamp', operator: '>=', value: startOfToday }
                    ]
                }),
                db.list('ipd_admissions', {
                    filters: [
                        { column: 'hospital_id', operator: '==', value: hId },
                        { column: 'status', operator: '==', value: 'admitted' }
                    ]
                })
            ]);

            if (!isCurrent()) return;
            setActiveIPDCount(activeAdmissions.length);

            // Aggregate sales by clinic to mimic the view structure
            // View structure: { clinic_id, clinic_name, total_revenue, transaction_count, revenue_date }
            // Using clinicsOverride || clinics to solve race condition for 'Unknown Clinic'
            const effectiveClinics = clinicsOverride || clinics;
            const itemsToInclude = todaySales;
            const aggregated = itemsToInclude.reduce((acc: any, sale: any) => {
                const clinicId = sale.clinic_id;
                if (!acc[clinicId]) {
                    const clinic = effectiveClinics.find(c => c.id === clinicId);
                    acc[clinicId] = {
                        clinic_id: clinicId,
                        clinic_name: clinic?.name || 'Unknown Clinic',
                        total_revenue: 0,
                        transaction_count: 0,
                        revenue_date: startOfToday.split('T')[0],
                        // Added category breakdown for better dashboard UI
                        opd_revenue: 0,
                        pharma_revenue: 0,
                        ipd_revenue: 0
                    };
                }
                const amount = Number(sale.amount);
                acc[clinicId].total_revenue += amount;
                acc[clinicId].transaction_count += 1;

                // Simple categorization for dashboard tooltips/small charts
                const type = sale.sale_type || '';
                if (type === 'CONSULTATION' || type === 'SERVICE') {
                    acc[clinicId].opd_revenue += amount;
                } else if (type.startsWith('IPD')) {
                    acc[clinicId].ipd_revenue += amount;
                } else {
                    acc[clinicId].pharma_revenue += amount;
                }

                return acc;
            }, {});

            setRevenueSummary(Object.values(aggregated));
        } catch (err) {
            console.error('Error fetching dashboard stats:', err);
        }
    };

    // Unified Real-time Subscription
    useEffect(() => {
        if (!profile?.hospital_id) return;

        const subs = [
            // Keep legacy dashboard totals responsive to their own data source.
            db.subscribe('sales', (newSale) => {
                if (newSale.hospital_id !== profile.hospital_id) return;
                fetchDashboardStats(profile.hospital_id);
            }, '*'),

            // Handle IPD admissions for stats update
            db.subscribe('ipd_admissions', (adm) => {
                if (adm.hospital_id !== profile.hospital_id) return;
                fetchDashboardStats(profile.hospital_id);
            }, '*'),

            // Handle inventory changes
            db.subscribe('inventory', (item) => {
                if (item.hospital_id !== profile.hospital_id) return;
                fetchData(profile.hospital_id);
                fetchDashboardStats(profile.hospital_id);
            }, '*'),

            // Handle clinic changes
            db.subscribe('clinics', (clinic) => {
                if (clinic.hospital_id !== profile.hospital_id) return;
                fetchData(profile.hospital_id);
            }, '*')
        ];

        return () => subs.forEach(unsub => unsub());
    }, [profile]);

    const fetchProfile = async (user: StaffUser, isCurrent: () => boolean) => {
        try {
            const cached = await db.get('profiles', user.id);
            if (!isCurrent()) return;

            // Legacy fixtures contain presentation metadata. Permissions and
            // clinic assignment always come from the verified staff session.
            const localProfile = cached?.org_id === user.orgId ||
                (user.orgId === 'demo' && cached?.org_id == null) ? cached : null;
            const activeProfile: Profile = {
                ...localProfile,
                id: user.id,
                role: user.role,
                clinic_id: user.clinicId,
                email: user.email || localProfile?.email || 'staff@jeevika.in',
                full_name: localProfile?.full_name || (user.role === 'DOCTOR' ? 'Dr. Senior Consultant, MD' : user.role === 'HOSPITAL_ADMIN' ? 'Chief Medical Officer, MD, DM' : 'Clinical Operations Lead'),
                hospital_id: localProfile?.hospital_id || (user.orgId === 'demo'
                    ? 'cdd763dd-5cda-4444-adad-699058e335d8'
                    : user.orgId),
            };
            setProfile(activeProfile);

            const [hospitalData, clinicData] = await Promise.all([
                db.get('hospitals', activeProfile.hospital_id),
                user.role === 'CLINIC_ADMIN' && user.clinicId ? db.get('clinics', user.clinicId) : null,
            ]);
            if (!isCurrent()) return;
            if (hospitalData) {
                setHospital(hospitalData);
                applyBranding(hospitalData.branding_color);
            }
            if (clinicData) setManagedClinic(clinicData);
            await fetchData(activeProfile.hospital_id, isCurrent);
        } catch (error) {
            console.error("Error fetching profile:", error);
        } finally {
            if (isCurrent()) setLoading(false);
        }
    };

    const fetchData = async (hospitalId: string, isCurrent = () => true) => {
        try {
            const [clinicsData, inventoryData] = await Promise.all([
                db.list('clinics', {
                    filters: [{ column: 'hospital_id', operator: 'eq', value: hospitalId }],
                    sort: { column: 'name', ascending: true }
                }),
                db.list('inventory', {
                    filters: [
                        { column: 'hospital_id', operator: 'eq', value: hospitalId },
                        { column: 'is_active', operator: 'eq', value: true }
                    ]
                }),
            ]);
            if (!isCurrent()) return;
            setClinics(clinicsData);
            setInventory(inventoryData);
            await fetchDashboardStats(hospitalId, clinicsData, isCurrent);
        } catch (err) {
            console.error("Error fetching data:", err);
        }
    };

    const applyBranding = (hexColor?: string) => {
        if (!hexColor) return;
        const r = parseInt(hexColor.slice(1, 3), 16);
        const g = parseInt(hexColor.slice(3, 5), 16);
        const b = parseInt(hexColor.slice(5, 7), 16);
        const rNorm = r / 255, gNorm = g / 255, bNorm = b / 255;
        const max = Math.max(rNorm, gNorm, bNorm), min = Math.min(rNorm, gNorm, bNorm);
        let h = 0, s = 0, l = (max + min) / 2;

        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case rNorm: h = (gNorm - bNorm) / d + (gNorm < bNorm ? 6 : 0); break;
                case gNorm: h = (bNorm - rNorm) / d + 2; break;
                case bNorm: h = (rNorm - gNorm) / d + 4; break;
            }
            h /= 6;
        }

        const hDeg = h * 360, sPct = s * 100, lPct = l * 100;
        document.documentElement.style.setProperty('--primary', `${hDeg.toFixed(1)} ${sPct.toFixed(1)}% ${lPct.toFixed(1)}%`);
        document.documentElement.style.setProperty('--ring', `${hDeg.toFixed(1)} ${sPct.toFixed(1)}% ${lPct.toFixed(1)}%`);
    };

    const refreshData = async () => {
        if (profile?.hospital_id) {
            await fetchData(profile.hospital_id);
        }
    };

    const updateInventoryItem = async (id: string, updates: Partial<InventoryItem>) => {
        await db.update('inventory', id, updates);
        await refreshData();
    };

    const updateHospitalSettings = async (hospitalId: string, newSettings: Record<string, any>) => {
        await db.update('hospitals', hospitalId, { settings: newSettings });
        await refreshData();
    };

    const updateClinicSettings = async (clinicId: string, newSettings: Record<string, any>) => {
        await db.update('clinics', clinicId, { settings: newSettings });
        await refreshData();
    };

    const updateHospitalProfile = async (hospitalId: string, updates: Partial<Hospital>) => {
        await db.update('hospitals', hospitalId, updates);
        await refreshData();
    };

    const updateClinicProfile = async (clinicId: string, updates: Partial<Clinic>) => {
        await db.update('clinics', clinicId, updates);
        await refreshData();
    };

    const updateUserPassword = async (password: string) => {
        await auth.updatePassword(password);
    };

    const hasOrganization = !!hospital || !!managedClinic;

    return (
        <HospitalContext.Provider value={{
            staffNavigation,
            session,
            profile,
            hospital: hospital || null,
            managedClinic,
            hasOrganization,
            clinics,
            inventory,
            loading,
            refreshData,
            updateInventoryItem,
            isPasswordRecovery,
            setIsPasswordRecovery,
            updateHospitalSettings,
            updateClinicSettings,
            updateHospitalProfile,
            updateClinicProfile,
            updateUserPassword,
            billing,
            requiresDowngradeResolution,
            activeClinics,
            pendingRestockId,
            setPendingRestockId,
            pendingPOItem,
            setPendingPOItem,
            ...operationalNotifications,
            revenueSummary,
            expiringItems,
            activeIPDCount,
            fetchDashboardStats
        }}
        >
            {children}
        </HospitalContext.Provider>
    );
}

export const useHospital = () => {
    const context = useContext(HospitalContext);
    if (!context) {
        throw new Error("useHospital must be used within a HospitalProvider");
    }
    return context;
};
