/** Longest address the email standards allow. */
export const EMAIL_MAX = 254;

/**
 * The form an email address is stored and compared in: trimmed and lower-case,
 * so "Asha@Example.com " and "asha@example.com" are the same account.
 * Returns null when it does not look like an address.
 */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > EMAIL_MAX) return null;
  // One @, something before it, a dotted domain after it, no spaces. Deliverability
  // is proved by the code we send, not by this check.
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(email)) return null;
  return email;
}
