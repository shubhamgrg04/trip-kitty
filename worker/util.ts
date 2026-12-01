import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { User } from '../shared/types';

/**
 * Secrets for sending sign-in emails through Resend. Set with `wrangler secret put`
 * (npm run deploy asks for them), or in .dev.vars to send real email locally.
 */
interface EmailSecrets {
  RESEND_API_KEY?: string;
  /** Sender, on a domain verified in Resend, e.g. "Trip Kitty <codes@example.com>". */
  EMAIL_FROM?: string;
}

export type AppEnv = { Bindings: Env & EmailSecrets; Variables: { user: User } };
export type Ctx = Context<AppEnv>;

/** Stop the request with a message that is safe to show to the person using the app. */
export function fail(status: 400 | 401 | 403 | 404 | 409 | 429 | 503, message: string): never {
  throw new HTTPException(status, { message });
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Unguessable URL-safe id. 12 bytes for row ids, 32 for anything that grants access. */
export function randomId(bytes = 12): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toBase64Url(new Uint8Array(digest));
}

export async function readJson(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  fail(400, 'The request was not valid.');
}

/** A person's or trip's name: trimmed, single-spaced, 1 to `max` characters. */
export function cleanName(value: unknown, what: string, max = 40): string {
  if (typeof value !== 'string') fail(400, `Enter ${what}.`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length === 0) fail(400, `Enter ${what}.`);
  if (name.length > max) fail(400, `Keep ${what} under ${max} characters.`);
  return name;
}
