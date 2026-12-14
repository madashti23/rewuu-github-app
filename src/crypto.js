/**
 * Web Crypto helpers for the Rewuu Feedback Forms GitHub App.
 *
 * No Node built-ins and no third-party packages, so this runs as-is on Cloudflare Workers:
 * - HMAC-SHA256 verification of GitHub webhook signatures (`X-Hub-Signature-256`).
 * - RS256 JWTs for GitHub App authentication, signed with the App's private key.
 */

const encoder = new TextEncoder();

export function bytesToHex(bytes) {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** Compare two same-length strings without leaking where they first differ. */
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/** The hex HMAC-SHA256 GitHub would send for this body: the part after `sha256=`. */
export async function signWebhookPayload(secret, body) {
  const bytes = body instanceof Uint8Array
    ? body
    : encoder.encode(typeof body === 'string' ? body : new TextDecoder().decode(body));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), bytes);
  return bytesToHex(new Uint8Array(signature));
}

/**
 * Check `X-Hub-Signature-256` against the raw request body.
 * Returns false for anything other than a matching `sha256=<64 hex>` value.
 */
export async function verifyGitHubSignature(secret, body, signatureHeader) {
  if (typeof secret !== 'string' || secret === '') return false;
  if (typeof signatureHeader !== 'string') return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;
  const expected = await signWebhookPayload(secret, body);
  return timingSafeEqual(match[1].toLowerCase(), expected);
}

/** Strip `/`, `=` and URL-unsafe characters from a base64 string. */
export function base64UrlEncode(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64(text) {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function derLength(length) {
  if (length < 0x80) return new Uint8Array([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

const PKCS8_VERSION = new Uint8Array([0x02, 0x01, 0x00]);
// AlgorithmIdentifier for rsaEncryption (1.2.840.113549.1.1.1) with NULL parameters.
const RSA_ALGORITHM_ID = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

/** Wrap a PKCS#1 RSAPrivateKey in a PKCS#8 PrivateKeyInfo, which Web Crypto imports. */
function wrapPkcs1InPkcs8(pkcs1) {
  const octetString = concatBytes(new Uint8Array([0x04]), derLength(pkcs1.length), pkcs1);
  const content = concatBytes(PKCS8_VERSION, RSA_ALGORITHM_ID, octetString);
  return concatBytes(new Uint8Array([0x30]), derLength(content.length), content);
}

/**
 * Read a GitHub App private key PEM (PKCS#8 `BEGIN PRIVATE KEY` or PKCS#1
 * `BEGIN RSA PRIVATE KEY`, which is what GitHub downloads) into PKCS#8 DER bytes.
 */
export function pemToPkcs8Der(pem) {
  const text = String(pem ?? '').replace(/\\n/g, '\n').trim();
  let match = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(text);
  if (match) return decodeBase64(match[1]);
  match = /-----BEGIN RSA PRIVATE KEY-----([\s\S]+?)-----END RSA PRIVATE KEY-----/.exec(text);
  if (match) return wrapPkcs1InPkcs8(decodeBase64(match[1]));
  throw new Error('The GitHub App private key must be a PEM private key.');
}

/**
 * Create a GitHub App JWT (RS256). GitHub accepts it as `Authorization: Bearer <jwt>`
 * and caps its lifetime at 10 minutes; this uses 9 minutes with a 60 second backdate.
 */
export async function createAppJwt({ appId, privateKeyPem, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (appId === undefined || appId === null || String(appId).trim() === '') {
    throw new Error('GITHUB_APP_ID is not configured.');
  }
  const der = pemToPkcs8Der(privateKeyPem);
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iat: nowSeconds - 60,
    exp: nowSeconds + 540,
    iss: String(appId).trim(),
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** A stable UUID-shaped identifier derived from a seed, for idempotency keys. */
export async function uuidFromSeed(seed) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(String(seed))),
  );
  const bytes = digest.subarray(0, 16);
  // Set the version (4) and variant (RFC 4122) bits so the value is a well-formed UUID.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
