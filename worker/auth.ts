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
import { normalizeEmail } from '../shared/email';
import type { User } from '../shared/types';
import { UPI_ID_HINT, normalizeUpiId } from '../shared/upi';
import { CODE_EXPIRED, checkCode, checkRememberedCode, checkSignupCode, claimRememberedCode, claimSignupCode, issueCode, rememberedCode, useCode } from './email';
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
    `SELECT u.id, u.name, u.email, u.upi_id AS upiId FROM sessions s JOIN users u ON u.id = s.user_id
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

async function userById(c: Ctx, id: string): Promise<User> {
  const user = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).bind(id).first<User>();
  if (!user) fail(401, 'Sign in to continue.');
  return user;
}

/** A UPI ID to save, or null to remove it. */
function cleanUpiId(value: unknown): string | null {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  const upiId = normalizeUpiId(value);
  if (!upiId) fail(400, `That UPI ID does not look right. ${UPI_ID_HINT}`);
  return upiId;
}

function cleanEmail(value: unknown): string {
  const email = normalizeEmail(value);
  if (!email) fail(400, typeof value === 'string' && value.trim() ? 'That email address does not look right.' : 'Enter your email address.');
  return email;
}

/** The columns of `users` that make a User. */
const USER_COLUMNS = 'id, name, email, upi_id AS upiId';

const EMAIL_TAKEN = 'You already have an account with this email. Go back and choose “Sign in with an email code”.';
const isEmailTaken = (error: unknown) => /UNIQUE constraint failed: users\.email/.test(String(error));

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
    `SELECT l.token_hash, u.id, u.name, u.email, u.upi_id AS upiId FROM device_links l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = ? AND l.used_at IS NULL AND l.expires_at > ?`,
  )
    .bind(await sha256(token), Date.now())
    .first<{ token_hash: string } & User>();
  if (!row) fail(404, 'This link has expired or was already used. Create a new one from a device where you are signed in.');
  return row;
}

/** Passkeys the account already has, so the phone does not make a second one on the same device. */
async function passkeysOf(c: Ctx, userId: string): Promise<{ id: string; transports?: AuthenticatorTransport[] }[]> {
  const existing = await c.env.DB.prepare('SELECT id, transports FROM credentials WHERE user_id = ?')
    .bind(userId)
    .all<{ id: string; transports: string | null }>();
  return existing.results.map((row) => ({ id: row.id, transports: row.transports ? JSON.parse(row.transports) : undefined }));
}

/** Why a passkey is being made. */
type Via =
  /** A new account. The email was proved with this code. */
  | { kind: 'signup'; emailCodeId: string }
  /** An existing account, on another device, through a one-time link. */
  | { kind: 'link'; linkTokenHash: string }
  /** The signed-in account, on this device (say, after signing in with an email code). */
  | { kind: 'signed-in' };

interface PendingRegistration {
  userId: string;
  name: string;
  email: string | null;
  via: Via;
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
    pending = { userId: link.id, name: link.name, email: link.email, via: { kind: 'link', linkTokenHash: link.token_hash } };
    excludeCredentials = await passkeysOf(c, link.id);
  } else if (body.addToAccount === true) {
    const user = await currentUser(c);
    if (!user) fail(401, 'Sign in to continue.');
    pending = { userId: user.id, name: user.name, email: user.email, via: { kind: 'signed-in' } };
    excludeCredentials = await passkeysOf(c, user.id);
  } else {
    // A new account: a name, and an email proved with the code sent to it.
    const name = cleanName(body.name, 'your name');
    const email = await checkSignupCode(c, body.emailCodeId, body.emailCode);
    // Said only after the code was right, so this does not reveal who has an account.
    if (await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) fail(409, EMAIL_TAKEN);
    pending = { userId: randomId(), name, email, via: { kind: 'signup', emailCodeId: body.emailCodeId as string } };
  }

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    // Shown in the phone's list of saved passkeys, where an email tells accounts apart better than a first name.
    userName: pending.email ?? pending.name,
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

  const { via } = pending;
  if (via.kind === 'link') {
    // Claim the link first; if someone else used it in the meantime, stop.
    const claimed = await db
      .prepare('UPDATE device_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .bind(now, via.linkTokenHash, now)
      .run();
    if (claimed.meta.changes !== 1) fail(404, 'This link has expired or was already used.');
  } else if (via.kind === 'signed-in') {
    // Still the same person: they could have signed out in another tab meanwhile.
    if ((await currentUser(c))?.id !== pending.userId) fail(401, 'Sign in to continue.');
  } else {
    if (!(await claimSignupCode(c, via.emailCodeId))) fail(400, 'That took too long. Go back and start again.');
    statements.push(
      db.prepare('INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)').bind(pending.userId, pending.name, pending.email, now),
    );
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
  try {
    await db.batch(statements);
  } catch (error) {
    // Two sign-ups with the same email racing each other.
    if (isEmailTaken(error)) fail(409, EMAIL_TAKEN);
    throw error;
  }
  if (via.kind !== 'signed-in') await startSession(c, pending.userId);
  // Read back rather than built from `pending`: an existing account may have changed since the passkey was asked for.
  return c.json({ user: await userById(c, pending.userId) });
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
          `SELECT c.id, c.public_key, c.counter, c.transports, u.id AS user_id, u.name, u.email, u.upi_id
           FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
        )
          .bind(response.id)
          .first<{
            id: string;
            public_key: string;
            counter: number;
            transports: string | null;
            user_id: string;
            name: string;
            email: string | null;
            upi_id: string | null;
          }>()
      : null;
  if (!row) fail(404, 'No account matches that passkey. Sign in with an email code instead, or create an account.');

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
  return c.json({ user: { id: row.user_id, name: row.name, email: row.email, upiId: row.upi_id } satisfies User });
});

/**
 * Email a 6-digit code: to prove an address when signing up or changing it, or to
 * sign in without a passkey.
 */
auth.post('/email-codes', async (c) => {
  const body = await readJson(c);
  const email = cleanEmail(body.email);

  if (body.purpose === 'continue') {
    // Sent whether or not an account uses the address: new people need it to make one.
    // Who has an account is only told to someone who types the code back.
    const owner = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
    return c.json(await issueCode(c, { purpose: 'continue', email, userId: owner?.id ?? null, send: true }));
  }
  if (body.purpose === 'signup') {
    // Sent even when the address already has an account; that is only said once the code is typed back.
    return c.json(await issueCode(c, { purpose: 'signup', email, userId: null, send: true }));
  }
  if (body.purpose === 'login') {
    // With no account on the address, reply the same way but send nothing, so this
    // cannot be used to find out who has an account.
    const owner = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
    return c.json(await issueCode(c, { purpose: 'login', email, userId: owner?.id ?? null, send: owner !== null }));
  }
  if (body.purpose === 'change') {
    const user = await currentUser(c);
    if (!user) fail(401, 'Sign in to continue.');
    if (user.email === email) fail(400, 'That is already your email address.');
    return c.json(await issueCode(c, { purpose: 'change', email, userId: user.id, send: true }));
  }
  fail(400, 'The request was not valid.');
});

// One way in for everyone --------------------------------------------------------
// Type your email, then the code sent to it. An address with an account is signed
// straight in; a new one is asked for a name, and that makes the account. A passkey
// is offered afterwards, as a faster way back in, never required.

async function userByEmail(c: Ctx, email: string) {
  return c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ?`).bind(email).first<User>();
}

/** The code is right: sign in, or say a name is needed to make the account. */
auth.post('/continue/email', async (c) => {
  const body = await readJson(c);
  const email = await checkRememberedCode(c, body.codeId, body.code, 'continue');
  const user = await userByEmail(c, email);
  if (!user) return c.json({ needsName: true });
  if (!(await claimRememberedCode(c, body.codeId as string, 'continue'))) fail(400, CODE_EXPIRED);
  await startSession(c, user.id);
  return c.json({ user });
});

/** A new address, proved by the code just checked: make the account with this name. */
auth.post('/continue/name', async (c) => {
  const body = await readJson(c);
  const name = cleanName(body.name, 'your name');
  const email = await rememberedCode(c, body.codeId, 'continue');
  if (!email) fail(400, 'That took too long. Go back and ask for a new code.');
  if (!(await claimRememberedCode(c, body.codeId as string, 'continue'))) fail(400, CODE_EXPIRED);

  // Made in the meantime, say from another tab: the address is proved, so sign in to it.
  const existing = await userByEmail(c, email);
  if (existing) {
    await startSession(c, existing.id);
    return c.json({ user: existing });
  }
  const user: User = { id: randomId(), name, email, upiId: null };
  try {
    await c.env.DB.prepare('INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)').bind(user.id, name, email, Date.now()).run();
  } catch (error) {
    if (!isEmailTaken(error)) throw error;
    const winner = await userByEmail(c, email);
    if (!winner) throw error;
    await startSession(c, winner.id);
    return c.json({ user: winner });
  }
  await startSession(c, user.id);
  return c.json({ user });
});

/** Sign in with a code from the email: the backup for when no passkey is to hand. */
auth.post('/login/email', async (c) => {
  const body = await readJson(c);
  const code = await checkCode(c, body.codeId, body.code, 'login');
  // The account must still use this address: it could have changed since the code was sent.
  const user = code.user_id
    ? await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ? AND email = ?`).bind(code.user_id, code.email).first<User>()
    : null;
  if (!user || !(await useCode(c, code.id))) fail(400, CODE_EXPIRED);
  await startSession(c, user.id);
  return c.json({ user });
});

auth.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

/** Change your name, your UPI ID, or both. Send only what changes; a UPI ID of null or "" removes it. */
auth.patch('/me', requireUser, async (c) => {
  const body = await readJson(c);
  const me = c.var.user;
  const name = 'name' in body ? cleanName(body.name, 'your name') : me.name;
  const upiId = 'upiId' in body ? cleanUpiId(body.upiId) : me.upiId;
  const db = c.env.DB;
  const statements = [db.prepare('UPDATE users SET name = ?, upi_id = ? WHERE id = ?').bind(name, upiId, me.id)];
  if (upiId !== me.upiId) {
    // Trips carry each person's UPI ID, so everyone else's phone fetches them again on its next sync.
    statements.push(
      db
        .prepare('UPDATE trips SET version = version + 1 WHERE id IN (SELECT trip_id FROM trip_members WHERE user_id = ? AND removed_at IS NULL)')
        .bind(me.id),
    );
  }
  await db.batch(statements);
  return c.json({ user: { ...me, name, upiId } satisfies User });
});

/** Add or change the signed-in account's email, once the code sent to it is typed back. */
auth.put('/me/email', requireUser, async (c) => {
  const body = await readJson(c);
  const me = c.var.user;
  const code = await checkCode(c, body.codeId, body.code, 'change');
  if (code.user_id !== me.id) fail(400, CODE_EXPIRED);

  const taken = 'Another account already uses this email. To use that account instead, sign out and sign in with an email code.';
  const owner = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(code.email).first<{ id: string }>();
  if (owner && owner.id !== me.id) fail(409, taken);
  if (!(await useCode(c, code.id))) fail(400, CODE_EXPIRED);
  try {
    await c.env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(code.email, me.id).run();
  } catch (error) {
    if (isEmailTaken(error)) fail(409, taken);
    throw error;
  }
  return c.json({ user: { ...me, email: code.email } satisfies User });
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
