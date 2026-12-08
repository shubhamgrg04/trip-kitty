import type { CodePurpose, SentCode } from '../shared/types';
import { type Ctx, fail, randomId, sha256 } from './util';

// One-time codes sent by email: the backup sign-in, and how an address is proved
// to be yours before it is saved on an account.

const CODE_MS = 10 * 60_000;
/** After a sign-up code is right, how long there is to finish making the passkey. */
const SIGNUP_FINISH_MS = 15 * 60_000;
const CODE_TRIES = 5;
const RESEND_GAP_MS = 30_000;
const HOUR_MS = 60 * 60_000;
/** Limits on how many codes go out, so the app cannot be used to flood someone's inbox. */
const PER_EMAIL_PER_HOUR = 5;
const PER_IP_PER_HOUR = 20;
/** Rows are kept this long so the limits above can count them. */
const KEEP_MS = 24 * HOUR_MS;

export const CODE_EXPIRED = 'This code has expired or was already used. Ask for a new one.';

export interface CheckedCode {
  id: string;
  email: string;
  user_id: string | null;
}

/** Six digits, every value equally likely. */
function sixDigits(): string {
  // The largest multiple of a million below 2^32; values above it would favour low codes.
  const limit = 4_294_000_000;
  const box = new Uint32Array(1);
  do crypto.getRandomValues(box);
  while (box[0] >= limit);
  return String(box[0] % 1_000_000).padStart(6, '0');
}

const hashCode = (id: string, code: string) => sha256(`${id}:${code}`);

function emailConfigured(c: Ctx) {
  return Boolean(c.env.RESEND_API_KEY && c.env.EMAIL_FROM);
}

/** Running on this computer (npm run dev). Passkeys only work on localhost or https, so a phone on the LAN never gets here. */
function isLocal(c: Ctx) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(c.req.url).hostname);
}

/**
 * Make a code, store its hash and email it.
 * `send: false` stores it without sending (a sign-in for an address no account uses),
 * so the reply looks the same either way.
 */
export async function issueCode(
  c: Ctx,
  { purpose, email, userId, send }: { purpose: CodePurpose; email: string; userId: string | null; send: boolean },
): Promise<SentCode> {
  // Checked before anything else so a missing setup cannot reveal which addresses have accounts.
  if (!emailConfigured(c) && !isLocal(c)) {
    console.error('Sign-in emails are not set up: set the RESEND_API_KEY and EMAIL_FROM secrets.');
    fail(503, 'Sign-in emails are not set up on this server yet.');
  }

  const db = c.env.DB;
  const now = Date.now();
  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const recent = await db
    .prepare(
      `SELECT
         (SELECT MAX(created_at) FROM email_codes WHERE email = ?) AS last_at,
         (SELECT COUNT(*) FROM email_codes WHERE email = ? AND created_at > ?) AS for_email,
         (SELECT COUNT(*) FROM email_codes WHERE ip = ? AND created_at > ?) AS for_ip`,
    )
    .bind(email, email, now - HOUR_MS, ip, now - HOUR_MS)
    .first<{ last_at: number | null; for_email: number; for_ip: number }>();
  if (recent?.last_at && now - recent.last_at < RESEND_GAP_MS) {
    const wait = Math.ceil((RESEND_GAP_MS - (now - recent.last_at)) / 1000);
    fail(429, `Wait ${wait} seconds, then ask for a new code.`);
  }
  if (recent && (recent.for_email >= PER_EMAIL_PER_HOUR || recent.for_ip >= PER_IP_PER_HOUR)) {
    fail(429, 'That is a lot of codes in a short time. Try again in an hour.');
  }

  const id = randomId(16);
  const code = sixDigits();
  await db.batch([
    db.prepare('DELETE FROM email_codes WHERE created_at < ?').bind(now - KEEP_MS),
    db
      .prepare(
        `INSERT INTO email_codes (id, purpose, email, user_id, code_hash, ip, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, purpose, email, userId, await hashCode(id, code), ip, now, now + CODE_MS),
  ]);

  let devCode: string | undefined;
  if (send) {
    try {
      devCode = await sendCodeEmail(c, email, code, purpose);
    } catch (error) {
      // Not sent, so it should not count against the limits.
      await db.prepare('DELETE FROM email_codes WHERE id = ?').bind(id).run();
      throw error;
    }
  } else if (isLocal(c) && !emailConfigured(c)) {
    console.log(`\n  No account uses ${email}, so no sign-in code was made for it.\n`);
  }

  return { codeId: id, email, minutes: CODE_MS / 60_000, resendAfter: RESEND_GAP_MS / 1000, ...(devCode ? { devCode } : {}) };
}

/**
 * Check a typed code. The try is counted in the same statement that reads the
 * code, so even guesses sent in parallel get CODE_TRIES between them.
 */
export async function checkCode(c: Ctx, codeId: unknown, typed: unknown, purpose: CodePurpose): Promise<CheckedCode> {
  if (typeof codeId !== 'string') fail(400, 'The request was not valid.');
  const code = typeof typed === 'string' ? typed.replace(/\s/g, '') : '';
  if (!/^\d{6}$/.test(code)) fail(400, 'Enter the 6-digit code from the email.');

  const row = await c.env.DB.prepare(
    `UPDATE email_codes SET attempts = attempts + 1
     WHERE id = ? AND purpose = ? AND used_at IS NULL AND expires_at > ? AND attempts < ?
     RETURNING id, email, user_id, code_hash, attempts`,
  )
    .bind(codeId, purpose, Date.now(), CODE_TRIES)
    .first<CheckedCode & { code_hash: string; attempts: number }>();
  if (!row) fail(400, CODE_EXPIRED);

  if ((await hashCode(codeId, code)) !== row.code_hash) {
    const left = CODE_TRIES - row.attempts;
    fail(
      400,
      left > 0
        ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`
        : 'That code is not right, and that was the last try. Ask for a new code.',
    );
  }
  return { id: row.id, email: row.email, user_id: row.user_id };
}

/** Mark a checked code as used. False when another request used it first. */
export async function useCode(c: Ctx, id: string): Promise<boolean> {
  const done = await c.env.DB.prepare('UPDATE email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(Date.now(), id).run();
  return done.meta.changes === 1;
}

/**
 * Making an account takes a step after the code (a name, or a passkey in older app
 * versions), which can be abandoned and tried again. So a right code is remembered
 * (verified_at) until the account is made, and later tries with the same codeId skip
 * the check. Returns the proved address.
 */
export async function checkRememberedCode(c: Ctx, codeId: unknown, typed: unknown, purpose: 'signup' | 'continue'): Promise<string> {
  if (typeof codeId !== 'string') fail(400, 'The request was not valid.');
  const remembered = await rememberedCode(c, codeId, purpose);
  if (remembered) return remembered;

  const db = c.env.DB;
  const now = Date.now();
  const code = await checkCode(c, codeId, typed, purpose);
  await db.prepare('UPDATE email_codes SET verified_at = ?, expires_at = ? WHERE id = ?').bind(now, now + SIGNUP_FINISH_MS, code.id).run();
  return code.email;
}

/** The address of a code that was typed in right and is not used up yet, or null. */
export async function rememberedCode(c: Ctx, codeId: unknown, purpose: 'signup' | 'continue'): Promise<string | null> {
  if (typeof codeId !== 'string') return null;
  const row = await c.env.DB.prepare(
    `SELECT email FROM email_codes
     WHERE id = ? AND purpose = ? AND verified_at IS NOT NULL AND used_at IS NULL AND expires_at > ?`,
  )
    .bind(codeId, purpose, Date.now())
    .first<{ email: string }>();
  return row?.email ?? null;
}

/** Use up a remembered code. False when it ran out or another request used it first. */
export async function claimRememberedCode(c: Ctx, codeId: string, purpose: 'signup' | 'continue'): Promise<boolean> {
  const now = Date.now();
  const done = await c.env.DB.prepare(
    `UPDATE email_codes SET used_at = ?
     WHERE id = ? AND purpose = ? AND verified_at IS NOT NULL AND used_at IS NULL AND expires_at > ?`,
  )
    .bind(now, codeId, purpose, now)
    .run();
  return done.meta.changes === 1;
}

export const checkSignupCode = (c: Ctx, codeId: unknown, typed: unknown) => checkRememberedCode(c, codeId, typed, 'signup');
export const claimSignupCode = (c: Ctx, codeId: string) => claimRememberedCode(c, codeId, 'signup');

// Sending ------------------------------------------------------------------------

const WHY: Record<CodePurpose, { use: string; ignore: string }> = {
  continue: {
    use: 'Enter it in Trip Kitty to continue.',
    ignore: 'If you did not ask for this, you can ignore this email. Nobody can use your address in Trip Kitty without this code.',
  },
  signup: {
    use: 'Enter it in Trip Kitty to finish making your account.',
    ignore: 'If you did not try to make a Trip Kitty account, someone may have typed your address by mistake. You can ignore this email.',
  },
  login: {
    use: 'Enter it in Trip Kitty to sign in.',
    ignore: 'If you did not try to sign in, you can ignore this email. Nobody can sign in with your address without this code.',
  },
  change: {
    use: 'Enter it in Trip Kitty to confirm this is your email address.',
    ignore: 'If you did not ask for this, someone may have typed your address by mistake. You can ignore this email.',
  },
};

/**
 * Email the code through Resend. On localhost with no key set, print it instead and
 * return it so the app can show it. Nothing the visitor typed (such as their name)
 * goes into the email, so this cannot be used to send someone else a message.
 */
async function sendCodeEmail(c: Ctx, to: string, code: string, purpose: CodePurpose): Promise<string | undefined> {
  const { RESEND_API_KEY: key, EMAIL_FROM: from } = c.env;
  if (!key || !from) {
    console.log(`\n  Trip Kitty code for ${to}: ${code}  (email is not set up, so nothing was sent)\n`);
    return code;
  }

  const minutes = CODE_MS / 60_000;
  const { use, ignore } = WHY[purpose];
  const text = `Your Trip Kitty code is ${code}\n\n${use} It works for ${minutes} minutes.\n\n${ignore}\n`;
  const html = `<!doctype html>
<html><body style="margin:0;padding:32px 20px;background:#fff8ea;color:#2b1a3a;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
<div style="max-width:420px;margin:0 auto;">
<p style="margin:0 0 8px;font-weight:700;">Trip Kitty</p>
<p style="margin:0 0 20px;">Your code is</p>
<p style="margin:0 0 20px;font-size:34px;font-weight:700;letter-spacing:6px;">${code}</p>
<p style="margin:0 0 20px;">${use} It works for ${minutes} minutes.</p>
<p style="margin:0;color:#6f5e7c;font-size:14px;">${ignore}</p>
</div></body></html>`;

  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      // The code goes first in the subject so it shows in the phone's notification.
      body: JSON.stringify({ from, to: [to], subject: `${code} is your Trip Kitty code`, text, html }),
    });
  } catch (error) {
    console.error('Could not reach Resend', error);
    fail(503, 'The email could not be sent just now. Try again in a minute.');
  }
  if (!response.ok) {
    console.error('Resend did not accept the email', response.status, await response.text().catch(() => ''));
    fail(503, 'The email could not be sent just now. Try again in a minute.');
  }
  return undefined;
}
