// Offline-first sync, the part both sides share.
//
// Every change someone makes is a mutation: a small record of what they did
// ("add this expense", "rename Rohan"). The phone applies it to its own copy at
// once and keeps it in a queue. When it can reach the server it sends the queue;
// the server applies each mutation exactly once, in order, then sends back every
// trip that changed. The phone takes the server's copy as the truth and re-applies
// whatever is still queued on top, so nothing typed offline is lost.
//
// Mutations record intent rather than whole rows, so changes made on different
// phones to different things never collide. When two phones change the same
// thing, the server's order decides, with the rules spelled out in apply.ts and
// worker/sync.ts.

import { CURRENCY_CODES } from './money';
import { computeShares, SplitError, type ComputedShare } from './split';
import { CATEGORIES, TRIP_EMOJI, type CategoryId, type ExpenseInput, type SplitInput, type SplitType, type TripDetail, type User } from './types';

/** A change that cannot be made. The message is shown to the person who made it. */
export class MutationError extends Error {}

export const MAX_MEMBERS = 50;
export const MAX_AMOUNT_MINOR = 100_000_000_000; // 1 billion in a two-decimal currency
/** The most mutations sent in one request; a longer queue goes in several. */
export const MAX_MUTATIONS_PER_SYNC = 100;

// Ids ------------------------------------------------------------------------
// Trips, people and expenses get their id on the phone that makes them, so a
// trip started offline can have expenses before the server has ever seen it.

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,32}$/.test(value);
}

// Checks -----------------------------------------------------------------------

/** A person's or trip's name: trimmed, single-spaced, 1 to `max` characters. */
export function cleanName(value: unknown, what: string, max = 40): string {
  if (typeof value !== 'string') throw new MutationError(`Enter ${what}.`);
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length === 0) throw new MutationError(`Enter ${what}.`);
  if (name.length > max) throw new MutationError(`Keep ${what} under ${max} characters.`);
  return name;
}

/** A name nobody else on the trip has: "Rahul", or "Rahul 2" when two phones both added a Rahul offline. */
export function uniqueName(name: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name.slice(0, 36)} ${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

export const isTripEmoji = (value: unknown): value is string => typeof value === 'string' && (TRIP_EMOJI as readonly string[]).includes(value);

export function checkCurrency(value: unknown): string {
  if (typeof value !== 'string' || !CURRENCY_CODES.includes(value)) throw new MutationError('Pick a currency.');
  return value;
}

export function checkAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw new MutationError('Enter an amount above zero.');
  if (value > MAX_AMOUNT_MINOR) throw new MutationError('That amount is too large.');
  return value;
}

export function checkDate(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))) return value;
  throw new MutationError('Pick a valid date.');
}

/** A trip's start or end date: a date, or null to clear it. */
export function checkTripDate(value: unknown): string | null {
  return value === null || value === '' ? null : checkDate(value);
}

/** The trip's dates after a change: the end may not come before the start. */
export function checkTripDates(startDate: string | null, endDate: string | null): { startDate: string | null; endDate: string | null } {
  if (startDate && endDate && endDate < startDate) throw new MutationError('The trip cannot end before it starts.');
  return { startDate, endDate };
}

const SPLIT_TYPES: readonly string[] = ['equal', 'exact', 'shares', 'percent'];
const CATEGORY_IDS: readonly string[] = CATEGORIES.map((c) => c.id);

export interface CheckedExpense {
  description: string;
  amountMinor: number;
  paidBy: string;
  splitType: SplitType;
  category: CategoryId;
  spentOn: string;
  shares: ComputedShare[];
}

/** Check an expense against the trip's people and work out each person's share. */
export function checkExpense(input: unknown, memberIds: Set<string>): CheckedExpense {
  const body = (input ?? {}) as Record<string, unknown>;
  const description = cleanName(body.description, 'what it was for', 80);
  const amountMinor = checkAmount(body.amountMinor);
  const spentOn = checkDate(body.spentOn);
  const paidBy = body.paidBy;
  if (typeof paidBy !== 'string' || !memberIds.has(paidBy)) throw new MutationError('Pick who paid.');
  const splitType = body.splitType;
  if (typeof splitType !== 'string' || !SPLIT_TYPES.includes(splitType)) throw new MutationError('Pick how to split it.');
  const category = typeof body.category === 'string' && CATEGORY_IDS.includes(body.category) ? (body.category as CategoryId) : 'other';

  if (!Array.isArray(body.split)) throw new MutationError('Pick who shared it.');
  const split: SplitInput[] = body.split.map((row: unknown) => {
    const r = row as { memberId?: unknown; value?: unknown };
    if (typeof r?.memberId !== 'string' || !memberIds.has(r.memberId)) throw new MutationError('Someone in the split is not on this trip.');
    if (r.value !== undefined && typeof r.value !== 'number') throw new MutationError('One of the split values is not a number.');
    return { memberId: r.memberId, value: r.value as number | undefined };
  });

  try {
    return { description, amountMinor, paidBy, splitType: splitType as SplitType, category, spentOn, shares: computeShares(amountMinor, splitType as SplitType, split) };
  } catch (error) {
    if (error instanceof SplitError) throw new MutationError(error.message);
    throw error;
  }
}

export function checkSettlement(args: { from: unknown; to: unknown; amountMinor: unknown; spentOn: unknown }, memberIds: Set<string>) {
  const { from, to } = args;
  if (typeof from !== 'string' || typeof to !== 'string' || !memberIds.has(from) || !memberIds.has(to)) {
    throw new MutationError('Pick who paid and who received.');
  }
  if (from === to) throw new MutationError('Pick two different people.');
  return { from, to, amountMinor: checkAmount(args.amountMinor), spentOn: checkDate(args.spentOn) };
}

// Mutations --------------------------------------------------------------------

export interface CreateTripArgs {
  tripId: string;
  /** You, on this trip. */
  myMemberId: string;
  name: string;
  emoji: string;
  currency: string;
  people: { id: string; name: string }[];
}

export type MutationBody =
  | { name: 'createTrip'; args: CreateTripArgs }
  | { name: 'updateTrip'; args: { tripId: string; name?: string; emoji?: string; archived?: boolean; startDate?: string | null; endDate?: string | null } }
  | { name: 'addMember'; args: { tripId: string; memberId: string; name: string } }
  | { name: 'renameMember'; args: { tripId: string; memberId: string; name: string } }
  | { name: 'removeMember'; args: { tripId: string; memberId: string } }
  | { name: 'unlinkMember'; args: { tripId: string; memberId: string } }
  | { name: 'addExpense'; args: { tripId: string; expenseId: string; input: ExpenseInput } }
  | { name: 'updateExpense'; args: { tripId: string; expenseId: string; input: ExpenseInput } }
  | { name: 'deleteExpense'; args: { tripId: string; expenseId: string } }
  | { name: 'settle'; args: { tripId: string; expenseId: string; from: string; to: string; amountMinor: number; spentOn: string } };

export type Mutation = MutationBody & {
  /** 1, 2, 3… for each phone. The server keeps the last one it applied, so a mutation sent twice is applied once. */
  id: number;
  /** When it was made on the phone, in ms. Orders expenses logged on the same day. */
  at: number;
};

export type MutationName = MutationBody['name'];
export type ArgsOf<N extends MutationName> = Extract<MutationBody, { name: N }>['args'];

const NAMES: readonly MutationName[] = [
  'createTrip',
  'updateTrip',
  'addMember',
  'renameMember',
  'removeMember',
  'unlinkMember',
  'addExpense',
  'updateExpense',
  'deleteExpense',
  'settle',
];

/** The trip a mutation changes. */
export const tripOf = (m: MutationBody): string => m.args.tripId;

/** Check the envelope of a mutation that arrived over the network; each kind checks its own args. */
export function parseMutation(raw: unknown): Mutation {
  const m = raw as Partial<Mutation> | null;
  if (!m || typeof m !== 'object') throw new MutationError('A change could not be read.');
  if (typeof m.id !== 'number' || !Number.isSafeInteger(m.id) || m.id <= 0) throw new MutationError('A change could not be read.');
  if (typeof m.at !== 'number' || !Number.isFinite(m.at)) throw new MutationError('A change could not be read.');
  if (!NAMES.includes(m.name as MutationName)) throw new MutationError('This app version made a change the server does not know.');
  if (!m.args || typeof m.args !== 'object' || !isId((m.args as { tripId?: unknown }).tripId)) throw new MutationError('A change could not be read.');
  return m as Mutation;
}

// The sync request ----------------------------------------------------------------

export interface SyncRequest {
  /** This phone or browser. */
  clientId: string;
  /** Oldest first. */
  mutations: Mutation[];
  /** The version of each trip the phone already has, so only changed trips come back. */
  versions: Record<string, number>;
}

export interface SyncResponse {
  /** Every mutation up to this one has been dealt with: applied, or turned down. */
  lastMutationId: number;
  /** Mutations the server turned down, with the reason to show. */
  rejected: { id: number; message: string }[];
  /** Trips whose version differs from what the phone sent. */
  trips: TripDetail[];
  /** Every trip the account is on. Anything else on the phone is gone, or the account was taken off it. */
  tripIds: string[];
  user: User;
}
