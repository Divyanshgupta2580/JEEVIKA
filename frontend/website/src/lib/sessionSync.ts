const CHANNEL_NAME = "jeevika-auth-sync";
const FALLBACK_KEY = "jeevika.auth-sync.event";

export type SessionSyncScope = "staff" | "patient" | "clinical";
export type SessionSyncAction = "login" | "rotate" | "step-up" | "logout" | "revoked";

export type SessionSyncMessage = {
  scope: SessionSyncScope;
  action: SessionSyncAction;
  nonce: string;
  at: number;
};

let channelInstance: BroadcastChannel | null | undefined;
const tabId = typeof crypto !== "undefined" && "randomUUID" in crypto
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random()}`;

function getChannel(): BroadcastChannel | null {
  if (channelInstance !== undefined) return channelInstance;
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    channelInstance = null;
    return null;
  }
  try {
    channelInstance = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    channelInstance = null;
  }
  return channelInstance;
}

export function publishSessionSync(scope: SessionSyncScope, action: SessionSyncAction): void {
  if (typeof window === "undefined") return;
  const message: SessionSyncMessage = { scope, action, nonce: tabId, at: Date.now() };
  try {
    getChannel()?.postMessage(message);
  } catch {
    // Ignore closed channel errors.
  }
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(message));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function subscribeSessionSync(
  scope: SessionSyncScope,
  listener: (message: SessionSyncMessage) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const channel = getChannel();
  const onChannel = (event: MessageEvent<unknown>) => {
    const data = event.data as Partial<SessionSyncMessage> | null;
    if (!data || data.scope !== scope || !data.action || data.nonce === tabId) return;
    listener(data as SessionSyncMessage);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== localStorage || event.key !== FALLBACK_KEY || !event.newValue) return;
    try {
      const data = JSON.parse(event.newValue) as Partial<SessionSyncMessage>;
      if (!data || data.scope !== scope || !data.action || data.nonce === tabId) return;
      listener(data as SessionSyncMessage);
    } catch {
      // Ignore malformed cross-tab events.
    }
  };
  channel?.addEventListener("message", onChannel);
  window.addEventListener("storage", onStorage);
  return () => {
    channel?.removeEventListener("message", onChannel);
    window.removeEventListener("storage", onStorage);
  };
}
