import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransport,
} from '@simplewebauthn/server';
import type { User } from '../shared/types';
import { type AppEnv, type Ctx, cleanName, fail, fromBase64Url, randomId, readJson, sha256, toBase64Url } from './util';

const RP_NAME = 'Trip Kitty';
const SESSION_COOKIE = 'kitty_session';
const SESSION_DAYS = 365;
const CHALLENGE_MS = 5 * 60 * 1000;
const DEVICE_LINK_MS = 15 * 60 * 1000;

/**
 * Passkeys are bound to the site's hostname, so we read it from the request.
 * That keeps the deploy free of configuration: it works on the workers.dev
 * address out of the box. Moving to a different domain later means everyone
 * creates a new passkey there.
 */
function relyingParty(c: Ctx) {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin, secure: url.protocol === 'https:' };
}

async function startSession(c: Ctx, userId: string) {
  const token = randomId(32);
  const now = Date.now();
  const expires = now + SESSION_DAYS * 86_400_000;
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(
      await sha256(token),
      userId,
      now,
      expires,
    ),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: relyingParty(c).secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });
}

export async function currentUser(c: Ctx): Promise<User | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  return c.env.DB.prepare(
    `SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<User>();
}

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const user = await currentUser(c);
  if (!user) fail(401, 'Sign in to continue.');
  c.set('user', user);
  await next();
});

async function saveChallenge(c: Ctx, kind: 'register' | 'login', challenge: string, payload: unknown = null) {
  const now = Date.now();
  const id = randomId(16);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('INSERT INTO challenges (id, challenge, kind, payload, expires_at) VALUES (?, ?, ?, ?, ?)').bind(
      id,
      challenge,
      kind,
      payload === null ? null : JSON.stringify(payload),
      now + CHALLENGE_MS,
    ),
  ]);
  return id;
}

/** Fetch and delete in one step so a challenge can never be answered twice. */
async function takeChallenge(c: Ctx, id: unknown, kind: 'register' | 'login') {
  if (typeof id !== 'string') fail(400, 'The request was not valid.');
  const row = await c.env.DB.prepare('DELETE FROM challenges WHERE id = ? AND kind = ? RETURNING challenge, payload, expires_at')
    .bind(id, kind)
    .first<{ challenge: string; payload: string | null; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) fail(400, 'That took too long. Try again.');
  return { challenge: row.challenge, payload: row.payload ? JSON.parse(row.payload) : null };
}

async function findDeviceLink(c: Ctx, token: unknown) {
  if (typeof token !== 'string') fail(400, 'The request was not valid.');
  const row = await c.env.DB.prepare(
    `SELECT l.token_hash, u.id, u.name FROM device_links l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = ? AND l.used_at IS NULL AND l.expires_at > ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<{ token_hash: string; id: string; name: string }>();
  if (!row) fail(404, 'This link has expired or was already used. Create a new one from a device where you are signed in.');
  return row;
}

interface PendingRegistration {
  userId: string;
  name: string;
  /** Set when adding a passkey to an existing account through a device link. */
  linkTokenHash: string | null;
}

export const auth = new Hono<AppEnv>();

auth.get('/me', async (c) => c.json({ user: await currentUser(c) }));

auth.post('/register/options', async (c) => {
  const body = await readJson(c);
  const { rpID } = relyingParty(c);
  let pending: PendingRegistration;
  let excludeCredentials: { id: string; transports?: AuthenticatorTransport[] }[] = [];

  if (body.linkToken !== undefined) {
    const link = await findDeviceLink(c, body.linkToken);
    pending = { userId: link.id, name: link.name, linkTokenHash: link.token_hash };
    const existing = await c.env.DB.prepare('SELECT id, transports FROM credentials WHERE user_id = ?')
      .bind(link.id)
      .all<{ id: string; transports: string | null }>();
    excludeCredentials = existing.results.map((row) => ({
      id: row.id,
      transports: row.transports ? JSON.parse(row.transports) : undefined,
    }));
  } else {
    pending = { userId: randomId(), name: cleanName(body.name, 'your name'), linkTokenHash: null };
  }

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: pending.name,
    userDisplayName: pending.name,
    userID: new Uint8Array(new TextEncoder().encode(pending.userId)),
    attestationType: 'none',
    excludeCredentials,
    // "Discoverable" passkeys let people sign in without typing anything first.
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });
  const challengeId = await saveChallenge(c, 'register', options.challenge, pending);
  return c.json({ challengeId, options });
});

auth.post('/register/verify', async (c) => {
  const body = await readJson(c);
  const { challenge, payload } = await takeChallenge(c, body.challengeId, 'register');
  const pending = payload as PendingRegistration;
  const { rpID, origin } = relyingParty(c);

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch {
    fail(400, 'The passkey could not be verified. Try again.');
  }
  if (!verification.verified || !verification.registrationInfo) fail(400, 'The passkey could not be verified. Try again.');

  const { credential } = verification.registrationInfo;
  const now = Date.now();
  const db = c.env.DB;
  const statements: D1PreparedStatement[] = [];

  if (pending.linkTokenHash) {
    // Claim the link first; if someone else used it in the meantime, stop.
    const claimed = await db
      .prepare('UPDATE device_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .bind(now, pending.linkTokenHash, now)
      .run();
    if (claimed.meta.changes !== 1) fail(404, 'This link has expired or was already used.');
  } else {
    statements.push(db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(pending.userId, pending.name, now));
  }
  statements.push(
    db
      .prepare('INSERT INTO credentials (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(
        credential.id,
        pending.userId,
        toBase64Url(credential.publicKey),
        credential.counter,
        credential.transports ? JSON.stringify(credential.transports) : null,
        now,
      ),
  );
  await db.batch(statements);
  await startSession(c, pending.userId);
  return c.json({ user: { id: pending.userId, name: pending.name } satisfies User });
});

auth.post('/login/options', async (c) => {
  const options = await generateAuthenticationOptions({
    rpID: relyingParty(c).rpID,
    userVerification: 'preferred',
    // Empty: the phone shows whichever passkeys it holds for this site.
    allowCredentials: [],
  });
  const challengeId = await saveChallenge(c, 'login', options.challenge);
  return c.json({ challengeId, options });
});

auth.post('/login/verify', async (c) => {
  const body = await readJson(c);
  const { challenge } = await takeChallenge(c, body.challengeId, 'login');
  const { rpID, origin } = relyingParty(c);
  const response = body.response as Parameters<typeof verifyAuthenticationResponse>[0]['response'];

  const row =
    typeof response?.id === 'string'
      ? await c.env.DB.prepare(
          `SELECT c.id, c.public_key, c.counter, c.transports, u.id AS user_id, u.name
           FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
        )
          .bind(response.id)
          .first<{ id: string; public_key: string; counter: number; transports: string | null; user_id: string; name: string }>()
      : null;
  if (!row) fail(404, 'No account matches that passkey. Create an account instead.');

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: row.id,
        publicKey: fromBase64Url(row.public_key),
        counter: row.counter,
        transports: row.transports ? JSON.parse(row.transports) : undefined,
      },
      requireUserVerification: false,
    });
  } catch {
    fail(400, 'The passkey could not be verified. Try again.');
  }
  if (!verification.verified) fail(400, 'The passkey could not be verified. Try again.');

  await c.env.DB.prepare('UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, Date.now(), row.id)
    .run();
  await startSession(c, row.user_id);
  return c.json({ user: { id: row.user_id, name: row.name } satisfies User });
});

auth.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

auth.patch('/me', requireUser, async (c) => {
  const body = await readJson(c);
  const name = cleanName(body.name, 'your name');
  await c.env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, c.var.user.id).run();
  return c.json({ user: { id: c.var.user.id, name } satisfies User });
});

/** A signed-in person asks for a link to open on their other phone or laptop. */
auth.post('/device-links', requireUser, async (c) => {
  const token = randomId(32);
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM device_links WHERE expires_at < ?').bind(now),
    c.env.DB.prepare('INSERT INTO device_links (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256(token),
      c.var.user.id,
      now + DEVICE_LINK_MS,
    ),
  ]);
  return c.json({ url: `${relyingParty(c).origin}/link/${token}`, minutes: DEVICE_LINK_MS / 60_000 });
});

auth.get('/device-links/:token', async (c) => {
  const link = await findDeviceLink(c, c.req.param('token'));
  return c.json({ name: link.name });
});
