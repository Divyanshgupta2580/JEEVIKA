import { HTTPException } from "hono/http-exception";
import { fromBase64Url, toBase64Url } from "./auth-crypto";
import type { Env } from "./context";

const encoder = new TextEncoder();
const clearFixture = /^[A-Z2-7]{32}$/;

async function storageKey(env: Env) {
  const value = env.AUTH_TOTP_ENCRYPTION_KEY ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new HTTPException(503, { message: "Authenticator key storage is unavailable" });
  const bytes = fromBase64Url(value);
  if (bytes.length !== 32 || toBase64Url(bytes) !== value)
    throw new HTTPException(503, { message: "Authenticator key storage is unavailable" });
  return crypto.subtle.importKey("raw", Uint8Array.from(bytes), "AES-GCM", false, ["encrypt", "decrypt"]);
}

function aad(orgId: string, accountId: string) {
  return encoder.encode(JSON.stringify(["staff-totp-v1", orgId, accountId]));
}

export async function sealTotpSecret(env: Env, orgId: string, accountId: string, secret: string) {
  if (env.ENVIRONMENT === "test" && !env.AUTH_TOTP_ENCRYPTION_KEY) return secret;
  const key = await storageKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(orgId, accountId) }, key, encoder.encode(secret),
  );
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function openTotpSecret(env: Env, orgId: string, accountId: string, stored: string) {
  if (env.ENVIRONMENT === "test" && !env.AUTH_TOTP_ENCRYPTION_KEY && clearFixture.test(stored)) return stored;
  const key = await storageKey(env);
  const parts = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{64})$/.exec(stored);
  if (!parts?.[1] || !parts[2])
    throw new HTTPException(503, { message: "Authenticator requires supervised re-enrollment" });
  try {
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Uint8Array.from(fromBase64Url(parts[1])), additionalData: aad(orgId, accountId) },
      key, Uint8Array.from(fromBase64Url(parts[2])),
    );
    const secret = new TextDecoder().decode(clear);
    if (!clearFixture.test(secret)) throw new Error("invalid authenticator");
    return secret;
  } catch {
    throw new HTTPException(503, { message: "Authenticator key storage is unavailable" });
  }
}
