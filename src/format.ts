import { formatMoney } from '../shared/money';

/** Today in the phone's own timezone, as YYYY-MM-DD. */
export function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "Today", "Yesterday", or "Sat 12 Dec" (with the year when it is not this year). */
export function dateLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((startOfToday - date.getTime()) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: y === now.getFullYear() ? undefined : 'numeric',
  });
}

export type Tone = 'plus' | 'minus' | 'even';

/** How a balance reads to the person it belongs to. */
export function myBalanceLine(balanceMinor: number, currency: string): { text: string; tone: Tone } {
  if (balanceMinor > 0) return { text: `You get back ${formatMoney(balanceMinor, currency)}`, tone: 'plus' };
  if (balanceMinor < 0) return { text: `You owe ${formatMoney(-balanceMinor, currency)}`, tone: 'minus' };
  return { text: 'You are settled up', tone: 'even' };
}

/** "Asha", "Asha and Rohan", "Asha, Rohan and 2 others". */
export function nameList(names: string[]): string {
  if (names.length <= 2) return names.join(' and ');
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}
