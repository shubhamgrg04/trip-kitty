import { describe, expect, it } from 'vitest';
import { applyMutation, rebase, type Trips } from './apply';
import { MutationError, uniqueName, type Mutation, type MutationBody } from './sync';
import type { ExpenseInput, TripDetail } from './types';

const me = { name: 'Asha' };
const T = 'trip_aaaaaaaaaaaaaaaa';
const ASHA = 'mem_asha_aaaaaaaaaaa';
const ROHAN = 'mem_rohan_aaaaaaaaaa';
const MEERA = 'mem_meera_aaaaaaaaaa';

let next = 1;
const m = (body: MutationBody, at = 1_000 + next): Mutation => ({ ...body, id: next++, at }) as Mutation;

const dinner: ExpenseInput = {
  description: 'Dinner',
  amountMinor: 3000,
  paidBy: ASHA,
  splitType: 'equal',
  category: 'food',
  spentOn: '2026-12-01',
  split: [{ memberId: ASHA }, { memberId: ROHAN }, { memberId: MEERA }],
};

/** The trip as the server last sent it: three people, nothing spent. */
function serverTrip(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    id: T,
    name: 'Goa',
    emoji: '🏖️',
    currency: 'INR',
    archived: false,
    startDate: null,
    endDate: null,
    createdAt: 1,
    inviteToken: 'invite',
    myMemberId: ASHA,
    members: [
      { id: ASHA, name: 'Asha', joined: true, removed: false, upiId: null },
      { id: ROHAN, name: 'Rohan', joined: false, removed: false, upiId: null },
      { id: MEERA, name: 'Meera', joined: false, removed: false, upiId: null },
    ],
    expenses: [],
    version: 3,
    ...overrides,
  };
}

const view = (server: TripDetail[], pending: Mutation[]) =>
  rebase(Object.fromEntries(server.map((t) => [t.id, t])), pending, me).get(T)!;

describe('a trip started offline', () => {
  it('exists on the phone with you first, before the server has seen it', () => {
    const trips: Trips = new Map();
    applyMutation(
      trips,
      m({
        name: 'createTrip',
        args: { tripId: T, myMemberId: ASHA, name: ' Goa  trip ', emoji: '🏖️', currency: 'INR', people: [{ id: ROHAN, name: 'Rohan' }] },
      }),
      me,
    );
    const trip = trips.get(T)!;
    expect(trip.name).toBe('Goa trip');
    expect(trip.members.map((x) => x.name)).toEqual(['Asha', 'Rohan']);
    expect(trip.inviteToken).toBeNull();
    expect(trip.version).toBe(0);
  });

  it('takes expenses straight away', () => {
    const create = m({ name: 'createTrip', args: { tripId: T, myMemberId: ASHA, name: 'Goa', emoji: '🏖️', currency: 'INR', people: [{ id: ROHAN, name: 'Rohan' }, { id: MEERA, name: 'Meera' }] } });
    const add = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    const trip = view([], [create, add]);
    expect(trip.expenses).toHaveLength(1);
    expect(trip.expenses[0].shares.map((s) => s.amountMinor)).toEqual([1000, 1000, 1000]);
  });

  it('is not made twice once the server has it', () => {
    const create = m({ name: 'createTrip', args: { tripId: T, myMemberId: ASHA, name: 'Other name', emoji: '🏖️', currency: 'INR', people: [] } });
    expect(view([serverTrip()], [create]).name).toBe('Goa');
  });
});

describe('replaying the queue on a fresh copy from the server', () => {
  it('shows changes from other phones and from this one together', () => {
    const fromRohan = serverTrip({
      expenses: [
        {
          id: 'exp_taxi_aaaaaaaaaaa',
          kind: 'expense',
          description: 'Taxi',
          amountMinor: 900,
          paidBy: ROHAN,
          splitType: 'equal',
          category: 'transport',
          spentOn: '2026-11-30',
          shares: [{ memberId: ROHAN, amountMinor: 900, input: null }],
          createdBy: ROHAN,
          createdAt: 5,
        },
      ],
    });
    const mine = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    expect(view([fromRohan], [mine]).expenses.map((e) => e.description)).toEqual(['Dinner', 'Taxi']);
  });

  it('does not change the server copy it started from', () => {
    const server = serverTrip();
    view([server], [m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } })]);
    expect(server.expenses).toHaveLength(0);
  });

  it('drops an edit to an expense someone else deleted: deleting wins', () => {
    const edit = m({ name: 'updateExpense', args: { tripId: T, expenseId: 'exp_gone_aaaaaaaaaaa', input: dinner } });
    expect(view([serverTrip()], [edit]).expenses).toHaveLength(0);
  });

  it('keeps going after a mutation that no longer applies', () => {
    const edit = m({ name: 'updateExpense', args: { tripId: T, expenseId: 'exp_gone_aaaaaaaaaaa', input: dinner } });
    const add = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    expect(view([serverTrip()], [edit, add]).expenses).toHaveLength(1);
  });

  it('applies later edits on top of earlier ones', () => {
    const add = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    const edit = m({ name: 'updateExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: { ...dinner, amountMinor: 3300 } } });
    expect(view([serverTrip()], [add, edit]).expenses[0].amountMinor).toBe(3300);
  });

  it('forgets a trip the server no longer lists', () => {
    const add = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    expect(rebase({}, [add], me).get(T)).toBeUndefined();
  });
});

describe('people', () => {
  it('puts back someone taken off the trip when an expense made offline involves them', () => {
    const server = serverTrip();
    server.members[2].removed = true;
    const trip = view([server], [m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } })]);
    expect(trip.members.find((x) => x.id === MEERA)!.removed).toBe(false);
  });

  it('numbers a name two phones both added', () => {
    const trip = view([serverTrip()], [m({ name: 'addMember', args: { tripId: T, memberId: 'mem_rohan2_aaaaaaaaa', name: 'rohan' } })]);
    expect(trip.members.at(-1)!.name).toBe('rohan 2');
  });

  it('will not remove someone who is part of an expense', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    applyMutation(trips, m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } }), me);
    expect(() => applyMutation(trips, m({ name: 'removeMember', args: { tripId: T, memberId: ROHAN } }), me)).toThrow(MutationError);
  });

  it('will not remove you', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    expect(() => applyMutation(trips, m({ name: 'removeMember', args: { tripId: T, memberId: ASHA } }), me)).toThrow(MutationError);
  });

  it('turns down a new name that someone already has', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    expect(() => applyMutation(trips, m({ name: 'renameMember', args: { tripId: T, memberId: ROHAN, name: 'MEERA' } }), me)).toThrow(MutationError);
  });
});

describe('expenses and payments', () => {
  it('lists the newest day first, and within a day the one logged last', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    applyMutation(trips, m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_a_aaaaaaaaaaaaaa', input: { ...dinner, description: 'Old', spentOn: '2026-11-01' } } }, 10), me);
    applyMutation(trips, m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_b_aaaaaaaaaaaaaa', input: { ...dinner, description: 'Early' } } }, 20), me);
    applyMutation(trips, m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_c_aaaaaaaaaaaaaa', input: { ...dinner, description: 'Late' } } }, 30), me);
    expect(trips.get(T)!.expenses.map((e) => e.description)).toEqual(['Late', 'Early', 'Old']);
  });

  it('records a payment as one person covering another', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    applyMutation(trips, m({ name: 'settle', args: { tripId: T, expenseId: 'exp_pay_aaaaaaaaaaaa', from: ROHAN, to: ASHA, amountMinor: 500, spentOn: '2026-12-01' } }), me);
    const pay = trips.get(T)!.expenses[0];
    expect(pay).toMatchObject({ kind: 'settlement', paidBy: ROHAN, amountMinor: 500 });
    expect(pay.shares).toEqual([{ memberId: ASHA, amountMinor: 500, input: null }]);
  });

  it('checks the split the same way the server does', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    const bad = { ...dinner, splitType: 'exact' as const, split: [{ memberId: ASHA, value: 100 }] };
    expect(() => applyMutation(trips, m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_bad_aaaaaaaaaaaa', input: bad } }), me)).toThrow(
      'The amounts do not add up to the total.',
    );
  });

  it('adds the same expense once even if its mutation is replayed', () => {
    const add = m({ name: 'addExpense', args: { tripId: T, expenseId: 'exp_dinner_aaaaaaaaa', input: dinner } });
    expect(view([serverTrip()], [add, add]).expenses).toHaveLength(1);
  });
});

describe('trip dates', () => {
  it('sets, changes and clears the start and end', () => {
    const trips: Trips = new Map([[T, serverTrip()]]);
    applyMutation(trips, m({ name: 'updateTrip', args: { tripId: T, startDate: '2026-12-01', endDate: '2026-12-05' } }), me);
    expect(trips.get(T)).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-05' });
    applyMutation(trips, m({ name: 'updateTrip', args: { tripId: T, endDate: null } }), me);
    expect(trips.get(T)).toMatchObject({ startDate: '2026-12-01', endDate: null });
  });

  it('turns down an end before the start, without saving the rest of the change', () => {
    const trips: Trips = new Map([[T, serverTrip({ startDate: '2026-12-05' })]]);
    expect(() => applyMutation(trips, m({ name: 'updateTrip', args: { tripId: T, name: 'Kerala', endDate: '2026-12-01' } }), me)).toThrow(
      'The trip cannot end before it starts.',
    );
    expect(trips.get(T)).toMatchObject({ name: 'Goa', endDate: null });
  });

  it('works on trips saved before dates existed', () => {
    const old = serverTrip();
    delete (old as Partial<TripDetail>).startDate;
    delete (old as Partial<TripDetail>).endDate;
    expect(view([old], [m({ name: 'updateTrip', args: { tripId: T, endDate: '2026-12-09' } })])).toMatchObject({ startDate: null, endDate: '2026-12-09' });
  });
});

describe('uniqueName', () => {
  it('keeps a free name and numbers a taken one', () => {
    expect(uniqueName('Kabir', ['Asha'])).toBe('Kabir');
    expect(uniqueName('Kabir', ['kabir', 'Kabir 2'])).toBe('Kabir 3');
  });
});
