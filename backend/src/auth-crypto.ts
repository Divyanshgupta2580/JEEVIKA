import type { Env } from "./context";
import { equalHash } from "./security";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const STEP_UP_TTL_MS = 5 * 60_000;
export const PRIVILEGED_STAFF_ROLES = new Set([
  "SUPER_ADMIN",
  "OWNER",
  "HOSPITAL_ADMIN",
  "CLINIC_ADMIN",
]);

export function parseAmr(raw: string | null | undefined): string[] {
  if (!raw) return ["pwd"];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : ["pwd"];
  } catch {
    return ["pwd"];
  }
}

export function deriveDeviceMetadata(request: Request): {
  deviceId: string;
  deviceLabel: string;
} {
  const rawId = request.headers.get("X-Jeevika-Device-Id")?.trim() ?? "";
  const deviceId = /^[a-zA-Z0-9-]{8,64}$/.test(rawId)
    ? rawId
    : crypto.randomUUID();
  const explicitLabel = request.headers.get("X-Jeevika-Device")?.trim();
  const ua = request.headers.get("User-Agent") ?? "";
  const rawLabel =
    explicitLabel ||
    summarizeUserAgent(ua) ||
    "Browser or API client";
  const deviceLabel = rawLabel.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
  return { deviceId, deviceLabel: deviceLabel || "Browser or API client" };
}

function summarizeUserAgent(ua: string): string {
  if (!ua) return "API Client";
  const os = /iPhone|iPad|iOS/i.test(ua)
    ? "iOS"
    : /Android/i.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/i.test(ua)
        ? "macOS"
        : /Windows/i.test(ua)
          ? "Windows"
          : /Linux/i.test(ua)
            ? "Linux"
            : "Device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Chrome\//i.test(ua)
      ? "Chrome"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Safari\//i.test(ua)
          ? "Safari"
          : /Dart\//i.test(ua)
            ? "Flutter"
            : "Client";
  return `${browser} · ${os}`;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function generateTotpSecret(): string {
  const random = crypto.getRandomValues(new Uint8Array(20));
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of random) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(secret: string): Uint8Array {
  const cleaned = secret.toUpperCase().replace(/=+$/g, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid Base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

export async function generateTotpForStep(secretB32: string, step: number): Promise<string> {
  const counter = new Uint8Array(8);
  const view = new DataView(counter.buffer);
  view.setUint32(0, Math.floor(step / 0x1_0000_0000), false);
  view.setUint32(4, step >>> 0, false);
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(decodeBase32(secretB32)),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  const offset = (sig[sig.length - 1] ?? 0) & 0x0f;
  const binary =
    (((sig[offset] ?? 0) & 0x7f) << 24) |
    (((sig[offset + 1] ?? 0) & 0xff) << 16) |
    (((sig[offset + 2] ?? 0) & 0xff) << 8) |
    ((sig[offset + 3] ?? 0) & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCode(
  secretB32: string,
  code: string,
  nowMs = Date.now(),
  lastStep = -1,
): Promise<{ valid: boolean; matchedStep: number | null }> {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return { valid: false, matchedStep: null };
  const currentStep = Math.floor(nowMs / 30_000);
  for (const delta of [-1, 0, 1]) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = await generateTotpForStep(secretB32, step);
    if (equalHash(normalized, expected)) {
      if (step <= lastStep) return { valid: false, matchedStep: null };
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false, matchedStep: null };
}

export function buildOtpAuthUri(orgId: string, email: string, secretB32: string): string {
  const issuer = encodeURIComponent(`JEEVIKA (${orgId})`);
  const label = encodeURIComponent(`JEEVIKA:${email}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 8): string[] {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const random = crypto.getRandomValues(new Uint8Array(12));
    const raw = Array.from(random, (b) => chars[b % chars.length]).join("");
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export type WebAuthnPolicy = {
  rpId: string;
  rpName: string;
  expectedOrigin: string | null;
  originVerified: boolean;
  registrationAllowed: boolean;
  reason?: string;
};

export function resolveWebAuthnPolicy(request: Request, env?: Env): WebAuthnPolicy {
  const rpName = env?.WEBAUTHN_RP_NAME?.trim() || "JEEVIKA Clinical";
  const originHeader = request.headers.get("Origin")?.trim() || null;
  const configured = (env?.PUBLIC_ORIGIN ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const configuredRp = env?.WEBAUTHN_RP_ID?.trim();
  let candidate: URL | null = null;
  try {
    if (originHeader) candidate = new URL(originHeader);
  } catch {
    // Invalid origins fail closed.
  }
  const host = candidate?.hostname;
  const loopback = host === "localhost" || host === "127.0.0.1";
  const localEnvironment = env?.ENVIRONMENT === "test" || env?.ENVIRONMENT === "development";
  const secureOrigin = candidate?.protocol === "https:" || (candidate?.protocol === "http:" && loopback && localEnvironment);
  const trusted = host && secureOrigin && candidate?.origin === originHeader &&
    (configured.includes(originHeader ?? "") || (localEnvironment && loopback)) &&
    (!configuredRp || configuredRp === host);
  return {
    rpId: configuredRp || (trusted ? host : "unconfigured.invalid"),
    rpName,
    expectedOrigin: trusted ? originHeader : null,
    originVerified: Boolean(trusted),
    registrationAllowed: Boolean(trusted),
    ...(!trusted ? { reason: "Passkeys require an approved origin and an exact hostname RP ID." } : {}),
  };
}

// Minimal deterministic CBOR decoder for WebAuthn attestationObject and COSE keys.
export function decodeCbor(
  bytes: Uint8Array,
  state = { offset: 0 },
  depth = 0,
): unknown {
  if (depth > 8 || state.offset >= bytes.length) throw new Error("Malformed CBOR");
  const head = bytes[state.offset++];
  if (head === undefined) throw new Error("Unexpected CBOR end");
  const major = head >> 5;
  const info = head & 0x1f;
  const readLen = (): number => {
    if (info < 24) return info;
    if (info === 24) {
      const v = bytes[state.offset++];
      if (v === undefined) throw new Error("Truncated CBOR uint8");
      return v;
    }
    if (info === 25) {
      if (state.offset + 2 > bytes.length) throw new Error("Truncated CBOR uint16");
      const v = ((bytes[state.offset] ?? 0) << 8) | (bytes[state.offset + 1] ?? 0);
      state.offset += 2;
      return v;
    }
    if (info === 26) {
      if (state.offset + 4 > bytes.length) throw new Error("Truncated CBOR uint32");
      const view = new DataView(bytes.buffer, bytes.byteOffset + state.offset, 4);
      state.offset += 4;
      return view.getUint32(0, false);
    }
    throw new Error("Unsupported CBOR integer size");
  };

  if (major === 0) return readLen();
  if (major === 1) return -1 - readLen();
  if (major === 2) {
    const len = readLen();
    if (state.offset + len > bytes.length) throw new Error("Truncated CBOR bytes");
    const slice = bytes.slice(state.offset, state.offset + len);
    state.offset += len;
    return slice;
  }
  if (major === 3) {
    const len = readLen();
    if (state.offset + len > bytes.length) throw new Error("Truncated CBOR text");
    const text = decoder.decode(bytes.subarray(state.offset, state.offset + len));
    state.offset += len;
    return text;
  }
  if (major === 4) {
    const len = readLen();
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) arr.push(decodeCbor(bytes, state, depth + 1));
    return arr;
  }
  if (major === 5) {
    const len = readLen();
    const map = new Map<unknown, unknown>();
    for (let i = 0; i < len; i++) {
      const k = decodeCbor(bytes, state, depth + 1);
      const v = decodeCbor(bytes, state, depth + 1);
      if (map.has(k)) throw new Error("Duplicate CBOR map key");
      map.set(k, v);
    }
    return map;
  }
  if (major === 7) {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    if (info === 23) return undefined;
  }
  throw new Error("Unsupported CBOR major type");
}

function coseMapToJwk(cose: Map<unknown, unknown>): { jwk: JsonWebKey; alg: number } {
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      throw new Error("Invalid EC2 P-256 COSE key");
    }
    return {
      alg: -7,
      jwk: { kty: "EC", crv: "P-256", x: toBase64Url(x), y: toBase64Url(y), ext: true },
    };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new Error("Invalid RSA COSE key");
    }
    return {
      alg: -257,
      jwk: { kty: "RSA", alg: "RS256", n: toBase64Url(n), e: toBase64Url(e), ext: true },
    };
  }
  if (kty === 1 && alg === -8 && cose.get(-1) === 6) {
    const x = cose.get(-2);
    if (!(x instanceof Uint8Array) || x.length !== 32) {
      throw new Error("Invalid Ed25519 COSE key");
    }
    return {
      alg: -8,
      jwk: { kty: "OKP", crv: "Ed25519", x: toBase64Url(x), ext: true },
    };
  }
  throw new Error("Unsupported COSE algorithm or key type");
}

async function importCoseVerificationKey(jwk: JsonWebKey, alg: number): Promise<CryptoKey> {
  if (alg === -7) {
    return crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  }
  if (alg === -257) {
    return crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  }
  if (alg === -8) {
    return crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
  }
  throw new Error("Unsupported COSE algorithm");
}

function derToP1363(signature: Uint8Array, coordinateBytes = 32): Uint8Array {
  if (signature.length === coordinateBytes * 2 && signature[0] !== 0x30) return signature;
  if (signature[0] !== 0x30 || signature.length < 8) throw new Error("Invalid ECDSA DER signature");
  let offset = 2;
  if ((signature[1] ?? 0) & 0x80) offset += (signature[1] ?? 0) & 0x7f;
  if (signature[offset] !== 0x02) throw new Error("Invalid ECDSA r integer");
  const rLen = signature[offset + 1] ?? 0;
  const rBytes = signature.slice(offset + 2, offset + 2 + rLen);
  offset += 2 + rLen;
  if (signature[offset] !== 0x02) throw new Error("Invalid ECDSA s integer");
  const sLen = signature[offset + 1] ?? 0;
  const sBytes = signature.slice(offset + 2, offset + 2 + sLen);

  const normalize = (src: Uint8Array) => {
    let start = 0;
    while (start < src.length - 1 && src[start] === 0x00) start++;
    const trimmed = src.subarray(start);
    if (trimmed.length > coordinateBytes) throw new Error("ECDSA integer exceeds curve size");
    const out = new Uint8Array(coordinateBytes);
    out.set(trimmed, coordinateBytes - trimmed.length);
    return out;
  };
  const result = new Uint8Array(coordinateBytes * 2);
  result.set(normalize(rBytes), 0);
  result.set(normalize(sBytes), coordinateBytes);
  return result;
}

function parseClientData(
  clientDataB64: string,
  expectedType: "webauthn.create" | "webauthn.get",
  expectedChallenge: string,
  expectedOrigin: string,
): { bytes: Uint8Array } {
  const bytes = fromBase64Url(clientDataB64);
  const parsed = JSON.parse(decoder.decode(bytes)) as Record<string, unknown>;
  if (
    parsed.type !== expectedType ||
    parsed.challenge !== expectedChallenge ||
    parsed.origin !== expectedOrigin ||
    parsed.crossOrigin === true
  ) {
    throw new Error("Client data validation failed");
  }
  return { bytes };
}

export async function verifyWebAuthnRegistration(input: {
  rawId: string;
  clientDataJSON: string;
  attestationObject: string;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  requireUserVerification?: boolean;
}): Promise<{
  credentialId: string;
  publicKeyJwk: string;
  coseAlg: number;
  signCount: number;
}> {
  parseClientData(input.clientDataJSON, "webauthn.create", input.expectedChallenge, input.expectedOrigin);
  const attestationBytes = fromBase64Url(input.attestationObject);
  const attestationState = { offset: 0 };
  const attestation = decodeCbor(attestationBytes, attestationState);
  const statement = attestation instanceof Map ? attestation.get("attStmt") : null;
  if (!(attestation instanceof Map) || attestationState.offset !== attestationBytes.length ||
      attestation.get("fmt") !== "none" || !(statement instanceof Map) || statement.size !== 0)
    throw new Error("Invalid none attestation");

  const authData = attestation.get("authData");
  if (!(authData instanceof Uint8Array) || authData.length < 55) {
    throw new Error("Invalid authData");
  }
  const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(input.expectedRpId)));
  if (!equalHash(toBase64Url(authData.subarray(0, 32)), toBase64Url(rpHash))) {
    throw new Error("RP ID hash mismatch");
  }
  const flags = authData[32] ?? 0;
  if ((flags & 0x10) && !(flags & 0x08)) throw new Error("Invalid backup state flags");
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const attestedCredential = (flags & 0x40) !== 0;
  if (!userPresent || !attestedCredential) throw new Error("Attestation flags missing UP or AT");
  if (input.requireUserVerification !== false && !userVerified) {
    throw new Error("User verification required");
  }
  const signCount = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false);
  const credLen = ((authData[53] ?? 0) << 8) | (authData[54] ?? 0);
  const credStart = 55;
  const credEnd = credStart + credLen;
  if (credLen === 0 || credLen > 1023 || credEnd > authData.length) throw new Error("Truncated credentialId");
  const credentialId = toBase64Url(authData.subarray(credStart, credEnd));
  if (!equalHash(credentialId, input.rawId)) throw new Error("Credential ID mismatch");

  const keyState = { offset: credEnd };
  const coseMap = decodeCbor(authData, keyState);
  if (!(coseMap instanceof Map)) throw new Error("Invalid COSE key");
  if ((flags & 0x80) && !(decodeCbor(authData, keyState) instanceof Map))
    throw new Error("Invalid attestation extensions");
  if (keyState.offset !== authData.length) throw new Error("Unexpected attestation data");
  const { jwk, alg } = coseMapToJwk(coseMap);
  await importCoseVerificationKey(jwk, alg);
  return {
    credentialId,
    publicKeyJwk: JSON.stringify(jwk),
    coseAlg: alg,
    signCount,
  };
}

export async function verifyWebAuthnAuthentication(input: {
  credentialId: string;
  publicKeyJwk: string;
  coseAlg: number;
  storedSignCount: number;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  requireUserVerification?: boolean;
}): Promise<{ newSignCount: number }> {
  const { bytes: clientDataBytes } = parseClientData(
    input.clientDataJSON,
    "webauthn.get",
    input.expectedChallenge,
    input.expectedOrigin,
  );
  const authData = fromBase64Url(input.authenticatorData);
  if (authData.length < 37) throw new Error("Invalid authenticatorData");
  const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(input.expectedRpId)));
  if (!equalHash(toBase64Url(authData.subarray(0, 32)), toBase64Url(rpHash))) {
    throw new Error("RP ID hash mismatch");
  }
  const flags = authData[32] ?? 0;
  if ((flags & 0x10) && !(flags & 0x08)) throw new Error("Invalid backup state flags");
  if ((flags & 0x01) === 0 || (flags & 0x40)) throw new Error("Invalid assertion flags");
  const assertionState = { offset: 37 };
  if ((flags & 0x80) && !(decodeCbor(authData, assertionState) instanceof Map))
    throw new Error("Invalid assertion extensions");
  if (assertionState.offset !== authData.length) throw new Error("Unexpected assertion data");
  if (input.requireUserVerification !== false && (flags & 0x04) === 0) {
    throw new Error("User verification required");
  }
  const newSignCount = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false);
  if ((input.storedSignCount > 0 || newSignCount > 0) && newSignCount <= input.storedSignCount) {
    throw new Error("Authenticator signCount replay detected");
  }
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(clientDataBytes)));
  const signedPayload = new Uint8Array(authData.length + clientHash.length);
  signedPayload.set(authData, 0);
  signedPayload.set(clientHash, authData.length);

  const jwk = JSON.parse(input.publicKeyJwk) as JsonWebKey;
  const key = await importCoseVerificationKey(jwk, input.coseAlg);
  const rawSig = fromBase64Url(input.signature);
  const verified =
    input.coseAlg === -7
      ? await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          Uint8Array.from(derToP1363(rawSig)),
          signedPayload,
        )
      : input.coseAlg === -257
        ? await crypto.subtle.verify(
            { name: "RSASSA-PKCS1-v1_5" },
            key,
            Uint8Array.from(rawSig),
            signedPayload,
          )
        : await crypto.subtle.verify(
            { name: "Ed25519" },
            key,
            Uint8Array.from(rawSig),
            signedPayload,
          );
  if (!verified) throw new Error("WebAuthn signature invalid");
  return { newSignCount };
}
