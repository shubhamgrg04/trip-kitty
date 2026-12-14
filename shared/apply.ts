// Applying mutations to the phone's copy of the trips.
//
// The phone keeps two things: the last copy of each trip the server sent, and the
// queue of mutations the server has not confirmed yet. What the screens show is
// the server copy with the queue replayed on top (rebase). Each time a sync brings
// a fresh server copy, the queue is replayed again, so changes made on other
// phones and changes made here both show.
//
// The rules match the server's (worker/sync.ts), so what you see offline is what
// everyone sees once it syncs:
// - An edit to an expense someone else deleted is dropped: deleting wins.
// - An expense for a person someone else took off the trip puts them back on it.
// - A person added under a name someone else added at the same time gets "2" after it.

import { MutationError, checkCurrency, checkExpense, checkSettlement, checkTripDate, checkTripDates, cleanName, isId, isTripEmoji, uniqueName, type Mutation } from './sync';
import { TRIP_EMOJI, type Expense, type Member, type TripDetail } from './types';

export type Trips = Map<string, TripDetail>;

function tripIn(trips: Trips, tripId: string): TripDetail {
  const trip = trips.get(tripId);
  if (!trip) throw new MutationError('That trip is not on this phone any more.');
  return trip;
}

function memberIn(trip: TripDetail, memberId: string): Member {
  const member = trip.members.find((m) => m.id === memberId && !m.removed);
  if (!member) throw new MutationError('That person is not on this trip.');
  return member;
}

const activeNames = (trip: TripDetail, exceptId?: string) => trip.members.filter((m) => !m.removed && m.id !== exceptId).map((m) => m.name);

/** Everyone who has ever been on the trip: an expense may name someone taken off it elsewhere. */
const everyone = (trip: TripDetail) => new Set(trip.members.map((m) => m.id));

/** Put back anyone an expense involves who was taken off the trip. */
function restore(trip: TripDetail, memberIds: string[]) {
  for (const member of trip.members) if (member.removed && memberIds.includes(member.id)) member.removed = false;
}

/** Newest day first; within a day, the one logged last first. Same order as the server. */
export function sortExpenses(expenses: Expense[]) {
  expenses.sort((a, b) =>
    a.spentOn !== b.spentOn ? (a.spentOn < b.spentOn ? 1 : -1) : b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

export function isUsed(trip: TripDetail, memberId: string): boolean {
  return trip.expenses.some((e) => e.paidBy === memberId || e.shares.some((s) => s.memberId === memberId));
}

/** Apply one mutation to the trips, changing them in place. Throws MutationError if it cannot apply. */
export function applyMutation(trips: Trips, m: Mutation, me: Pick<{ name: string }, 'name'>): void {
  switch (m.name) {
    case 'createTrip': {
      const a = m.args;
      if (trips.has(a.tripId)) return;
      if (!isId(a.myMemberId) || a.people.some((p) => !isId(p.id))) throw new MutationError('A change could not be read.');
      const people = a.people.map((p) => ({ id: p.id, name: cleanName(p.name, 'each person’s name') }));
      const names = [me.name, ...people.map((p) => p.name)].map((n) => n.toLowerCase());
      if (new Set(names).size !== names.length) throw new MutationError('Two people have the same name. Change one so you can tell them apart.');
      trips.set(a.tripId, {
        id: a.tripId,
        name: cleanName(a.name, 'a trip name', 60),
        emoji: isTripEmoji(a.emoji) ? a.emoji : TRIP_EMOJI[0],
        currency: checkCurrency(a.currency),
        archived: false,
        startDate: null,
        endDate: null,
        createdAt: m.at,
        inviteToken: null,
        myMemberId: a.myMemberId,
        members: [
          { id: a.myMemberId, name: me.name, joined: true, removed: false, upiId: null },
          ...people.map((p) => ({ id: p.id, name: p.name, joined: false, removed: false, upiId: null })),
        ],
        expenses: [],
        version: 0,
      });
      return;
    }

    case 'updateTrip': {
      const trip = tripIn(trips, m.args.tripId);
      const name = m.args.name !== undefined ? cleanName(m.args.name, 'a trip name', 60) : trip.name;
      const dates = checkTripDates(
        m.args.startDate !== undefined ? checkTripDate(m.args.startDate) : (trip.startDate ?? null),
        m.args.endDate !== undefined ? checkTripDate(m.args.endDate) : (trip.endDate ?? null),
      );
      trip.name = name;
      Object.assign(trip, dates);
      if (isTripEmoji(m.args.emoji)) trip.emoji = m.args.emoji;
      if (typeof m.args.archived === 'boolean') trip.archived = m.args.archived;
      return;
    }

    case 'addMember': {
      const trip = tripIn(trips, m.args.tripId);
      if (trip.members.some((x) => x.id === m.args.memberId)) return;
      if (trip.members.filter((x) => !x.removed).length >= 50) throw new MutationError('A trip can have up to 50 people.');
      const name = uniqueName(cleanName(m.args.name, 'a name'), activeNames(trip));
      trip.members.push({ id: m.args.memberId, name, joined: false, removed: false, upiId: null });
      return;
    }

    case 'renameMember': {
      const trip = tripIn(trips, m.args.tripId);
      const member = memberIn(trip, m.args.memberId);
      const name = cleanName(m.args.name, 'a name');
      if (activeNames(trip, member.id).some((n) => n.toLowerCase() === name.toLowerCase())) {
        throw new MutationError(`Someone on this trip is already called ${name}.`);
      }
      member.name = name;
      return;
    }

    case 'removeMember': {
      const trip = tripIn(trips, m.args.tripId);
      if (m.args.memberId === trip.myMemberId) throw new MutationError('You cannot remove yourself from a trip.');
      const member = memberIn(trip, m.args.memberId);
      if (isUsed(trip, member.id)) throw new MutationError(`${member.name} is part of some expenses. Delete or edit those first.`);
      member.removed = true;
      return;
    }

    case 'unlinkMember': {
      const trip = tripIn(trips, m.args.tripId);
      if (m.args.memberId === trip.myMemberId) throw new MutationError('You cannot unlink yourself.');
      Object.assign(memberIn(trip, m.args.memberId), { joined: false, upiId: null });
      return;
    }

    case 'addExpense': {
      const trip = tripIn(trips, m.args.tripId);
      if (trip.expenses.some((e) => e.id === m.args.expenseId)) return;
      const f = checkExpense(m.args.input, everyone(trip));
      restore(trip, [f.paidBy, ...f.shares.map((s) => s.memberId)]);
      trip.expenses.push({
        id: m.args.expenseId,
        kind: 'expense',
        description: f.description,
        amountMinor: f.amountMinor,
        paidBy: f.paidBy,
        splitType: f.splitType,
        category: f.category,
        spentOn: f.spentOn,
        shares: f.shares,
        createdBy: trip.myMemberId,
        createdAt: m.at,
      });
      sortExpenses(trip.expenses);
      return;
    }

    case 'updateExpense': {
      const trip = tripIn(trips, m.args.tripId);
      const expense = trip.expenses.find((e) => e.id === m.args.expenseId && e.kind === 'expense');
      if (!expense) throw new MutationError('Someone deleted that expense, so the changes to it were not kept.');
      const f = checkExpense(m.args.input, everyone(trip));
      restore(trip, [f.paidBy, ...f.shares.map((s) => s.memberId)]);
      Object.assign(expense, {
        description: f.description,
        amountMinor: f.amountMinor,
        paidBy: f.paidBy,
        splitType: f.splitType,
        category: f.category,
        spentOn: f.spentOn,
        shares: f.shares,
      });
      sortExpenses(trip.expenses);
      return;
    }

    case 'deleteExpense': {
      const trip = tripIn(trips, m.args.tripId);
      trip.expenses = trip.expenses.filter((e) => e.id !== m.args.expenseId);
      return;
    }

    case 'settle': {
      const trip = tripIn(trips, m.args.tripId);
      if (trip.expenses.some((e) => e.id === m.args.expenseId)) return;
      const s = checkSettlement(m.args, everyone(trip));
      restore(trip, [s.from, s.to]);
      trip.expenses.push({
        id: m.args.expenseId,
        kind: 'settlement',
        description: 'Payment',
        amountMinor: s.amountMinor,
        paidBy: s.from,
        splitType: 'exact',
        category: 'other',
        spentOn: s.spentOn,
        shares: [{ memberId: s.to, amountMinor: s.amountMinor, input: null }],
        createdBy: trip.myMemberId,
        createdAt: m.at,
      });
      sortExpenses(trip.expenses);
      return;
    }
  }
}

/**
 * What the screens show: the server's copy with the queue replayed on top. A queued
 * mutation that no longer applies (say, an edit to an expense deleted elsewhere) is
 * skipped here, and the server turns it down when it arrives.
 */
export function rebase(server: Record<string, TripDetail>, pending: Mutation[], me: { name: string }): Trips {
  const trips: Trips = new Map(Object.values(structuredClone(server)).map((t) => [t.id, t]));
  for (const m of pending) {
    try {
      applyMutation(trips, m, me);
    } catch (error) {
      if (!(error instanceof MutationError)) throw error;
    }
  }
  return trips;
}
