// What a notification says when someone changes an expense you are part of.
//
// The server collects one event per change it applies (worker/sync.ts), then
// tells everyone each change involves, except the person who made it. A phone
// that was offline can send a dozen changes at once; each person then gets one
// notification per trip that sums them up, not a dozen.

import { formatMoney } from './money';
import type { ExpenseKind } from './types';

/** The parts of an expense or payment a notification talks about. */
export interface ExpenseFacts {
  id: string;
  kind: ExpenseKind;
  description: string;
  amountMinor: number;
  /** For a payment: who paid it. */
  paidBy: string;
  /** For a payment: one share, for who received it. */
  shares: { memberId: string; amountMinor: number }[];
}

export interface ExpenseEvent {
  tripId: string;
  /** The person on the trip who made the change. */
  by: string;
  change: 'added' | 'edited' | 'deleted';
  /** As it is now; for `deleted`, as it was. */
  expense: ExpenseFacts;
  /** For `edited`: as it was, so someone taken out of the split still hears about it. */
  before?: ExpenseFacts;
}

export interface TripFacts {
  id: string;
  name: string;
  emoji: string;
  currency: string;
  /** Everyone who has been on the trip, removed people included, so every id has a name. */
  members: { id: string; name: string }[];
}

export interface PushMessage {
  title: string;
  body: string;
  /** The screen a tap opens. */
  url: string;
  /** A newer notification with the same tag replaces the older one on the phone. */
  tag: string;
}

const people = (e: ExpenseFacts) => [e.paidBy, ...e.shares.map((s) => s.memberId)];

/** Everyone a change affects, apart from whoever made it. */
export function involved(event: ExpenseEvent): Set<string> {
  const ids = new Set([...people(event.expense), ...(event.before ? people(event.before) : [])]);
  ids.delete(event.by);
  return ids;
}

/**
 * Whether an edit changes anything people would want to hear about: the name, the
 * amount, who paid or who owes what. A new date or category alone stays quiet.
 */
export function editWorthTelling(before: ExpenseFacts, after: ExpenseFacts): boolean {
  const owed = (e: ExpenseFacts) =>
    e.shares
      .map((s) => `${s.memberId}:${s.amountMinor}`)
      .sort()
      .join(',');
  return before.description !== after.description || before.amountMinor !== after.amountMinor || before.paidBy !== after.paidBy || owed(before) !== owed(after);
}

const shareOf = (e: ExpenseFacts, you: string) => e.shares.find((s) => s.memberId === you)?.amountMinor;

function describeOne(event: ExpenseEvent, you: string, trip: TripFacts, by: string): string {
  const money = (minor: number) => formatMoney(minor, trip.currency);
  const name = (id: string) => (id === you ? 'you' : (trip.members.find((m) => m.id === id)?.name ?? 'someone'));
  const e = event.expense;

  if (e.kind === 'settlement') {
    const from = e.paidBy;
    const to = e.shares[0]?.memberId ?? '';
    const amount = money(e.amountMinor);
    if (event.change === 'deleted') return `${by} deleted the ${amount} payment from ${name(from)} to ${name(to)}.`;
    if (from === event.by) return `${by} paid ${name(to)} ${amount}.`;
    if (to === event.by) return `${by} got ${amount} from ${name(from)}.`;
    return `${by} recorded that ${name(from)} paid ${name(to)} ${amount}.`;
  }

  const what = `“${e.description}”`;
  const share = shareOf(e, you);
  const yourShare = share === undefined ? '' : ` Your share is ${money(share)}.`;
  const youPaid = e.paidBy === you ? ', paid by you' : '';

  if (event.change === 'deleted') return `${by} deleted ${what}, ${money(e.amountMinor)}${youPaid}.`;
  if (event.change === 'added') return `${by} added ${what}, ${money(e.amountMinor)}${youPaid}.${yourShare}`;

  const old = event.before ? `“${event.before.description}”` : what;
  const renamed = old !== what ? ` to ${what}` : '';
  const stillIn = share !== undefined || e.paidBy === you;
  return `${by} changed ${old}${renamed}. It’s now ${money(e.amountMinor)}${youPaid}.${stillIn ? yourShare : ' You are no longer part of it.'}`;
}

/** "Asha added 3 expenses, changed one and recorded a payment." */
function summarise(events: ExpenseEvent[], by: string): string {
  const count = (change: ExpenseEvent['change'], kind: ExpenseKind) => events.filter((e) => e.change === change && e.expense.kind === kind).length;
  const parts = [
    [count('added', 'expense'), 'added an expense', 'added', 'expenses'],
    [count('edited', 'expense'), 'changed an expense', 'changed', 'expenses'],
    [count('deleted', 'expense'), 'deleted an expense', 'deleted', 'expenses'],
    [count('added', 'settlement'), 'recorded a payment', 'recorded', 'payments'],
    [count('deleted', 'settlement'), 'deleted a payment', 'deleted', 'payments'],
  ] as const;
  const said = parts.filter(([n]) => n > 0).map(([n, one, verb, noun]) => (n === 1 ? one : `${verb} ${n} ${noun}`));
  const list = said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : said[0];
  return `${by} ${list}. Open the trip to see where you stand.`;
}

/**
 * The notification for one person about changes one other person made to one trip.
 * `events` must all be for `trip`, made by the same person, and involve `you`.
 */
export function messageFor(events: ExpenseEvent[], you: string, trip: TripFacts): PushMessage {
  const by = trip.members.find((m) => m.id === events[0].by)?.name ?? 'Someone';
  const single = events.length === 1;
  return {
    title: `${trip.emoji} ${trip.name}`,
    body: single ? describeOne(events[0], you, trip, by) : summarise(events, by),
    url: `/trips/${trip.id}`,
    // An edit replaces the notification about the same expense; a summary stands on its own.
    tag: single ? `expense-${events[0].expense.id}` : `trip-${trip.id}-${Date.now()}`,
  };
}
