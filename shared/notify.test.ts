import { describe, expect, it } from 'vitest';
import { editWorthTelling, involved, messageFor, type ExpenseEvent, type ExpenseFacts, type TripFacts } from './notify';

const trip: TripFacts = {
  id: 'trip1',
  name: 'Goa',
  emoji: '🏖️',
  currency: 'INR',
  members: [
    { id: 'asha', name: 'Asha' },
    { id: 'ben', name: 'Ben' },
    { id: 'chen', name: 'Chen' },
  ],
};

const dinner: ExpenseFacts = {
  id: 'e1',
  kind: 'expense',
  description: 'Dinner',
  amountMinor: 240000,
  paidBy: 'asha',
  shares: [
    { memberId: 'asha', amountMinor: 80000 },
    { memberId: 'ben', amountMinor: 80000 },
    { memberId: 'chen', amountMinor: 80000 },
  ],
};

const payment = (from: string, to: string): ExpenseFacts => ({
  id: 'p1',
  kind: 'settlement',
  description: 'Payment',
  amountMinor: 50000,
  paidBy: from,
  shares: [{ memberId: to, amountMinor: 50000 }],
});

const event = (e: Partial<ExpenseEvent>): ExpenseEvent => ({ tripId: 'trip1', by: 'asha', change: 'added', expense: dinner, ...e });
const body = (events: ExpenseEvent[], you: string) => messageFor(events, you, trip).body;

describe('involved', () => {
  it('is everyone who paid or shares it, apart from who made the change', () => {
    expect(involved(event({}))).toEqual(new Set(['ben', 'chen']));
  });

  it('includes people an edit took out of the split', () => {
    const after = { ...dinner, shares: [{ memberId: 'asha', amountMinor: 240000 }] };
    expect(involved(event({ change: 'edited', expense: after, before: dinner }))).toEqual(new Set(['ben', 'chen']));
  });

  it('includes the payer when someone else logged it', () => {
    expect(involved(event({ by: 'ben' }))).toEqual(new Set(['asha', 'chen']));
  });
});

describe('editWorthTelling', () => {
  it('stays quiet when nothing about the money or name changed', () => {
    expect(editWorthTelling(dinner, { ...dinner, shares: [...dinner.shares].reverse() })).toBe(false);
  });

  it('speaks up for a new amount, payer, split or name', () => {
    expect(editWorthTelling(dinner, { ...dinner, amountMinor: 1 })).toBe(true);
    expect(editWorthTelling(dinner, { ...dinner, paidBy: 'ben' })).toBe(true);
    expect(editWorthTelling(dinner, { ...dinner, description: 'Lunch' })).toBe(true);
    expect(editWorthTelling(dinner, { ...dinner, shares: dinner.shares.slice(1) })).toBe(true);
  });
});

describe('messageFor', () => {
  it('titles it with the trip and opens the trip', () => {
    const message = messageFor([event({})], 'ben', trip);
    expect(message.title).toBe('🏖️ Goa');
    expect(message.url).toBe('/trips/trip1');
    expect(message.tag).toBe('expense-e1');
  });

  it('tells you your share of a new expense', () => {
    expect(body([event({})], 'ben')).toBe('Asha added “Dinner”, ₹2,400. Your share is ₹800.');
  });

  it('says when it was you who paid', () => {
    expect(body([event({ by: 'ben' })], 'asha')).toBe('Ben added “Dinner”, ₹2,400, paid by you. Your share is ₹800.');
  });

  it('describes an edit, and a rename', () => {
    const after = { ...dinner, amountMinor: 300000, shares: dinner.shares.map((s) => ({ ...s, amountMinor: 100000 })) };
    expect(body([event({ change: 'edited', expense: after, before: dinner })], 'ben')).toBe('Asha changed “Dinner”. It’s now ₹3,000. Your share is ₹1,000.');
    expect(body([event({ change: 'edited', expense: { ...after, description: 'Team dinner' }, before: dinner })], 'ben')).toBe(
      'Asha changed “Dinner” to “Team dinner”. It’s now ₹3,000. Your share is ₹1,000.',
    );
  });

  it('says when an edit took you out', () => {
    const after = { ...dinner, shares: [{ memberId: 'asha', amountMinor: 240000 }] };
    expect(body([event({ change: 'edited', expense: after, before: dinner })], 'ben')).toBe(
      'Asha changed “Dinner”. It’s now ₹2,400. You are no longer part of it.',
    );
  });

  it('describes a deletion', () => {
    expect(body([event({ change: 'deleted' })], 'ben')).toBe('Asha deleted “Dinner”, ₹2,400.');
  });

  it('describes payments from every side', () => {
    expect(body([event({ expense: payment('asha', 'ben') })], 'ben')).toBe('Asha paid you ₹500.');
    expect(body([event({ expense: payment('ben', 'asha') })], 'ben')).toBe('Asha got ₹500 from you.');
    expect(body([event({ expense: payment('ben', 'chen') })], 'ben')).toBe('Asha recorded that you paid Chen ₹500.');
    expect(body([event({ expense: payment('ben', 'chen') })], 'chen')).toBe('Asha recorded that Ben paid you ₹500.');
    expect(body([event({ change: 'deleted', expense: payment('ben', 'chen') })], 'chen')).toBe('Asha deleted the ₹500 payment from Ben to you.');
  });

  it('sums up several changes sent together in one notification', () => {
    const events = [
      event({}),
      event({ expense: { ...dinner, id: 'e2' } }),
      event({ expense: { ...dinner, id: 'e3' } }),
      event({ change: 'deleted', expense: { ...dinner, id: 'e4' } }),
      event({ expense: payment('asha', 'ben') }),
    ];
    const message = messageFor(events, 'ben', trip);
    expect(message.body).toBe('Asha added 3 expenses, deleted an expense and recorded a payment. Open the trip to see where you stand.');
    expect(message.tag).toMatch(/^trip-trip1-/);
  });
});
