import { HTTPException } from "hono/http-exception";
export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HTTPException(400, { message: "Invalid JSON" });
  }
}

export async function readProviderJson(upstream: Response, limit: number, signal?: AbortSignal): Promise<unknown> {
  const reader = upstream.body?.getReader();
  if (!reader) throw new Error("Missing provider body");
  const bytes = new Uint8Array(limit);
  let length = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (length + value.length > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error("Provider body is too large");
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
}
