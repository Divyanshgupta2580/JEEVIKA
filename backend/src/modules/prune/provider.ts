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
