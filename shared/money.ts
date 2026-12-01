export const CURRENCIES = [
  { code: 'INR', label: 'Indian rupee' },
  { code: 'USD', label: 'US dollar' },
  { code: 'EUR', label: 'Euro' },
  { code: 'GBP', label: 'British pound' },
  { code: 'AED', label: 'UAE dirham' },
  { code: 'SGD', label: 'Singapore dollar' },
  { code: 'THB', label: 'Thai baht' },
  { code: 'IDR', label: 'Indonesian rupiah' },
  { code: 'VND', label: 'Vietnamese dong' },
  { code: 'JPY', label: 'Japanese yen' },
  { code: 'LKR', label: 'Sri Lankan rupee' },
  { code: 'NPR', label: 'Nepalese rupee' },
  { code: 'MYR', label: 'Malaysian ringgit' },
  { code: 'AUD', label: 'Australian dollar' },
  { code: 'CAD', label: 'Canadian dollar' },
  { code: 'CHF', label: 'Swiss franc' },
] as const;

export const CURRENCY_CODES: readonly string[] = CURRENCIES.map((c) => c.code);

const NO_DECIMALS = new Set(['JPY', 'VND', 'IDR']);

/** How many minor units make one unit: 100 for rupees, 1 for yen. */
export function minorPerUnit(currency: string): number {
  return NO_DECIMALS.has(currency) ? 1 : 100;
}

/** "₹1,200" or "₹1,200.50": decimals only when there are any. */
export function formatMoney(amountMinor: number, currency: string): string {
  const per = minorPerUnit(currency);
  const whole = amountMinor % per === 0;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(amountMinor / per);
}

export function currencySymbol(currency: string): string {
  const parts = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
  return parts.find((p) => p.type === 'currency')?.value ?? currency;
}

/** Parse what someone typed ("1,200.5") into minor units, or null if it is not an amount. */
export function parseAmount(text: string, currency: string): number | null {
  const cleaned = text.replace(/[,\s]/g, '');
  if (!/^\d*\.?\d*$/.test(cleaned) || cleaned === '' || cleaned === '.') return null;
  const minor = Math.round(Number(cleaned) * minorPerUnit(currency));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Minor units back to a plain editable string: 120050 -> "1200.5". */
export function toInputString(amountMinor: number, currency: string): string {
  return String(amountMinor / minorPerUnit(currency));
}
