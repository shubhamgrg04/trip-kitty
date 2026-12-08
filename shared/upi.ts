// Paying someone back through UPI, India's bank-to-bank payments.
//
// Anyone can add their UPI ID (it looks like asha@okicici) to their account. It is
// optional. When you owe someone who added one, Settle up gives you a link that
// opens your UPI app with their ID, the amount and the trip filled in. The app
// cannot see whether the payment went through, so you still record it afterwards.

/** UPI moves rupees only. */
export const UPI_CURRENCY = 'INR';

const MAX_LENGTH = 100;
// A name or number, then the bank's or app's handle: rahul.k@okicici, 9876543210@ybl.
const UPI_ID = /^[a-z0-9][a-z0-9._-]*@[a-z][a-z0-9]+$/;

/** The UPI ID cleaned up (trimmed, lower-case), or null if it does not look like one. */
export function normalizeUpiId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim().toLowerCase();
  return id.length <= MAX_LENGTH && UPI_ID.test(id) ? id : null;
}

export const UPI_ID_HINT = 'A UPI ID looks like name@bank, for example asha@okicici.';

export interface UpiPayment {
  upiId: string;
  /** Who is being paid, as the trip names them. */
  name: string;
  /** In paise. */
  amountMinor: number;
  /** Shown in both people's UPI apps next to the payment. */
  note: string;
}

/**
 * Where each UPI app can be opened. Android shows a list of the UPI apps on the
 * phone for upi://pay. An iPhone does not, so it needs each app's own address.
 */
export const UPI_APPS = {
  any: { label: 'a UPI app', prefix: 'upi://pay' },
  googlePay: { label: 'Google Pay', prefix: 'gpay://upi/pay' },
  phonePe: { label: 'PhonePe', prefix: 'phonepe://pay' },
} as const;

/** The longest note the UPI apps reliably accept. */
const MAX_NOTE = 50;

/** A link that opens a UPI app ready to pay, in the format the UPI apps share (NPCI's UPI linking spec). */
export function upiPayUrl(prefix: string, payment: UpiPayment): string {
  // Characters, not UTF-16 units, so an emoji is never cut in half.
  const note = Array.from(payment.note.trim()).slice(0, MAX_NOTE).join('');
  const params = [
    // An ID only has letters, digits, . _ - and @, but encode it in case; the @ stays readable.
    `pa=${encodeURIComponent(payment.upiId).replace('%40', '@')}`,
    `pn=${encodeURIComponent(payment.name)}`,
    // Always two decimals: some banks' apps cannot read "500".
    `am=${(payment.amountMinor / 100).toFixed(2)}`,
    `cu=${UPI_CURRENCY}`,
    `tn=${encodeURIComponent(note)}`,
  ];
  return `${prefix}?${params.join('&')}`;
}
