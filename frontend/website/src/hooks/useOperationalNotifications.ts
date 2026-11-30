import { useCallback, useEffect, useRef, useState } from "react";
import type { StaffUser } from "@/lib/authService";
import { showNotification } from "@/lib/notifications";
import { staffApi } from "@/lib/staffApi";

const path = "/clinical/command/notifications";
const pollMs = 60_000;
const roles = ["HOSPITAL_ADMIN", "SUPER_ADMIN", "OWNER", "CLINIC_ADMIN", "CASHIER"];
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

type Event = {
  sequence: number;
  kind: "low_stock" | "pharmacy";
  referenceId: string;
  timestamp: string;
  clinicId: string;
  clinicName: string;
  amountPaise: number | null;
  stockUnits: number | null;
  itemName: string | null;
  batchNumber: string | null;
  read: boolean;
};

function display(event: Event) {
  const stock = event.kind === "low_stock";
  const itemName = event.itemName ?? "Inventory batch";
  const amount = event.amountPaise === null ? null : currency.format(event.amountPaise / 100);
  return {
    id: String(event.sequence),
    type: event.kind,
    title: stock ? "Low Stock Alert" : "Pharmacy Sale",
    message: stock ? `${itemName} — ${event.stockUnits} units at alert` : amount ?? "",
    timestamp: event.timestamp,
    clinicName: event.clinicName,
    icon: stock ? "warning" : "medication",
    color: stock ? "orange" : "emerald",
    data: {
      id: event.referenceId,
      clinic_id: event.clinicId,
      item_name: itemName,
      batch_number: event.batchNumber,
      quantity: event.stockUnits,
      amount,
    },
  };
}

export type Notification = ReturnType<typeof display>;

type Feed = { scope: string; events: Event[]; status: "ready" | "unavailable" | "read-error" };

export function useOperationalNotifications(user: StaffUser | null) {
  const scope = user && roles.includes(user.role)
    ? JSON.stringify([user.orgId, user.id, user.clinicId, user.role])
    : null;
  const [feed, setFeed] = useState<Feed>();
  const open = useRef(false);
  const refresh = useRef<(() => void) | null>(null);
  const setNotificationsOpen = useCallback((value: boolean) => {
    open.current = value;
    if (value) refresh.current?.();
  }, []);

  useEffect(() => {
    if (!scope) return;
    const feedScope = scope;
    const controller = new AbortController();
    let running = false;
    let highWater: number | undefined;
    let lastAttempt = -Infinity;

    async function load() {
      if (running || controller.signal.aborted) return;
      running = true;
      lastAttempt = performance.now();
      try {
        const { events } = await staffApi<{ events: Event[] }>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;

        const previous = highWater;
        highWater = Math.max(previous ?? 0, events[0]?.sequence ?? 0);
        if (!open.current && previous !== undefined) {
          for (const event of events) {
            if (event.read || event.sequence <= previous) continue;
            const notification = display(event);
            try {
              showNotification(notification.title, { body: notification.message, tag: `operations-${event.sequence}` });
            } catch {
              // Browser notification permission is independent of the in-app feed.
            }
          }
        }
        setFeed({ scope: feedScope, events, status: "ready" });
        const sequences = events.filter((event) => !event.read).map((event) => event.sequence);
        if (open.current && sequences.length > 0) {
          try {
            await staffApi(`${path}/read`, {
              method: "POST",
              body: JSON.stringify({ sequences }),
              signal: controller.signal,
            });
            if (!controller.signal.aborted)
              setFeed({ scope: feedScope, events: events.map((event) => ({ ...event, read: true })), status: "ready" });
          } catch {
            if (!controller.signal.aborted) setFeed({ scope: feedScope, events, status: "read-error" });
          }
        }
      } catch {
        if (!controller.signal.aborted) setFeed({ scope: feedScope, events: [], status: "unavailable" });
      } finally {
        running = false;
      }
    }

    const refreshVisible = () => {
      if (document.visibilityState === "visible" && performance.now() - lastAttempt >= pollMs)
        void load();
    };
    refresh.current = () => void load();
    const initial = window.setTimeout(refreshVisible, 4_000);
    const poll = window.setInterval(refreshVisible, pollMs);
    document.addEventListener("visibilitychange", refreshVisible);
    if (open.current) void load();
    return () => {
      controller.abort();
      refresh.current = null;
      window.clearTimeout(initial);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [scope]);

  const current = feed?.scope === scope ? feed : undefined;
  const events = current?.events ?? [];
  return {
    notifications: events.map(display),
    unseenCount: events.filter((event) => !event.read).length,
    notificationStatus: current?.status ?? (scope ? "loading" : "ready"),
    setNotificationsOpen,
  } as const;
}
