export const providerBase = "https://api.withprune.com/v1";
export const providerUrl = `${providerBase}/chat/completions`;
export const providerTimeoutMs = 3800;
export const providerBodyLimit = 32_768;
export function requestProvider(apiKey: string, body: string, signal: AbortSignal, uncached = false) {
  return fetch(providerUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(uncached ? { "X-Prune-Cache": "off", "X-Prune-Feature-Id": "fixed-ui-copy" } : {}),
    },
    signal,
    redirect: "manual",
    body,
  });
}

export async function untilProviderDeadline<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
