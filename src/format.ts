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

/** Whole days from one YYYY-MM-DD to another, counted in UTC so clock changes do not matter. */
function daysBetween(from: string, to: string): number {
  const utc = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/**
 * How long the trip is, from its dates: "5 days" when both are set, counting the first
 * and last day. With only a start, a trip still on the go reads "Day 3" from today.
 * Null when the dates do not say (none set, or it has not started yet).
 */
export function tripLength(trip: { startDate?: string | null; endDate?: string | null; archived: boolean }): string | null {
  const { startDate, endDate } = trip;
  if (startDate && endDate) {
    const days = daysBetween(startDate, endDate) + 1;
    return days >= 1 ? `${days} ${days === 1 ? 'day' : 'days'}` : null;
  }
  if (startDate && !trip.archived) {
    const day = daysBetween(startDate, today()) + 1;
    return day >= 1 ? `Day ${day}` : null;
  }
  return null;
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
