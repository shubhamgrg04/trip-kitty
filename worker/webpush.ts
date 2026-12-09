// Sending Web Push messages, with nothing but WebCrypto.
//
// A browser that turns notifications on gives us a subscription: an endpoint URL
// at its push service (Google, Mozilla, Apple, Microsoft) and two keys. To reach it:
//
// - Encrypt the message for that browser alone (RFC 8291, "aes128gcm" from RFC 8188),
//   so the push service carries it without being able to read it.
// - Sign a short-lived token with our VAPID key (RFC 8292), so the push service
//   knows it comes from the server the browser subscribed with.

import { fromBase64Url, toBase64Url } from './util';

export interface PushSubscriptionKeys {
  endpoint: string;
  /** The browser's public key, base64url, 65 bytes uncompressed P-256. */
  p256dh: string;
  /** The browser's auth secret, base64url, 16 bytes. */
  auth: string;
}

export interface VapidKeys {
  /** base64url, 65 bytes uncompressed P-256. Browsers subscribe with this. */
  publicKey: string;
  privateKey: CryptoKey;
}

const enc = new TextEncoder();
/** UTF-8 bytes, in a buffer WebCrypto takes. */
const utf8 = (text: string) => concat(enc.encode(text));

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bytes: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** For tests: fixed values in place of the random ones, to check against RFC 8291's worked example. */
export interface EncryptFixture {
  salt: Uint8Array<ArrayBuffer>;
  senderKeys: CryptoKeyPair;
}

/** Encrypt `payload` so only the subscribed browser can read it. Returns the request body. */
export async function encryptPayload(sub: PushSubscriptionKeys, payload: Uint8Array<ArrayBuffer>, fixture?: EncryptFixture) {
  const uaPublic = fromBase64Url(sub.p256dh);
  const authSecret = fromBase64Url(sub.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error('Push subscription keys are not valid.');

  // A fresh key pair for each message.
  const sender = fixture?.senderKeys ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', sender.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  // The standard name is `public`; the Workers types spell it `$public` because `public` is a reserved word.
  const ecdhParams = { name: 'ECDH', public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams, sender.privateKey, 256));

  const ikm = await hkdf(authSecret, ecdhSecret, concat(utf8('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = fixture?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);

  // One record: the message, then 0x02 to mark it as the last.
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));

  // Header: salt, record size, and our public key so the browser can work out the same secret.
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** A new VAPID key pair, as stored: the public key raw and the private key as a JWK. */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = toBase64Url(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer));
  const privateJwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  return { publicKey, privateJwk };
}

export async function importVapidKeys(stored: { publicKey: string; privateJwk: JsonWebKey }): Promise<VapidKeys> {
  const privateKey = await crypto.subtle.importKey('jwk', stored.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { publicKey: stored.publicKey, privateKey };
}

const b64json = (value: unknown) => toBase64Url(utf8(JSON.stringify(value)));

/** The Authorization header for one push service. `subject` is how its operators can reach us: a mailto: or https: URL. */
export async function vapidAuthorization(keys: VapidKeys, endpoint: string, subject: string, now = Date.now()) {
  const audience = new URL(endpoint).origin;
  const unsigned = `${b64json({ typ: 'JWT', alg: 'ES256' })}.${b64json({ aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  // WebCrypto signs ECDSA as raw r||s, which is the form JWTs use.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, utf8(unsigned)));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

export interface SendOptions {
  /** How long the push service keeps trying a phone that is off, in seconds. */
  ttl: number;
  /** Lets the push service replace an undelivered message with the same topic. */
  topic?: string;
}

/**
 * Send one message. Resolves to `gone` when the push service says the subscription
 * no longer exists (the app was uninstalled, or notifications turned off), so it can
 * be forgotten.
 */
export async function sendPush(sub: PushSubscriptionKeys, payload: string, keys: VapidKeys, subject: string, options: SendOptions) {
  const body = await encryptPayload(sub, utf8(payload));
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(keys, sub.endpoint, subject),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(options.ttl),
    Urgency: 'normal',
  };
  // Topics are at most 32 base64url characters.
  if (options.topic) headers.Topic = options.topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  const response = await fetch(sub.endpoint, { method: 'POST', headers, body });
  if (response.ok) return 'sent' as const;
  if (response.status === 404 || response.status === 410) return 'gone' as const;
  throw new Error(`Push service answered ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`);
}

/**
 * Push services the app will send to. The server fetches whatever endpoint a browser
 * hands it, so this stops a made-up subscription from turning it into a way to make
 * requests to anywhere else.
 */
const PUSH_HOSTS = [/\.googleapis\.com$/, /\.mozilla\.(com|org)$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}
