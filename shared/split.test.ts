import { describe, expect, it } from 'vitest';
import { allocate, computeShares, SplitError } from './split';
import { computeBalances, simplifyDebts, spendByCategory, totalSpent } from './balance';
import { formatMoney, parseAmount, toInputString } from './money';
import type { Expense } from './types';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('allocate', () => {
  it('always adds up to the whole', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(sum(allocate(99999, [1.5, 2.25, 3, 7]))).toBe(99999);
  });

  it('gives leftover units to the largest remainders', () => {
    // 100 over weights 1:2 is 33.33 and 66.67, so the second part rounds up.
    expect(allocate(100, [1, 2])).toEqual([33, 67]);
  });

  it('handles very large amounts without losing precision', () => {
    const parts = allocate(100_000_000_000, [33.3333, 33.3333, 33.3334]);
    expect(sum(parts)).toBe(100_000_000_000);
  });
});

describe('computeShares', () => {
  const abc = [{ memberId: 'a' }, { memberId: 'b' }, { memberId: 'c' }];

  it('splits equally', () => {
    expect(computeShares(120000, 'equal', abc).map((s) => s.amountMinor)).toEqual([40000, 40000, 40000]);
  });

  it('splits by exact amounts and drops people with nothing', () => {
    const shares = computeShares(1000, 'exact', [
      { memberId: 'a', value: 700 },
      { memberId: 'b', value: 300 },
      { memberId: 'c', value: 0 },
    ]);
    expect(shares).toEqual([
      { memberId: 'a', amountMinor: 700, input: null },
      { memberId: 'b', amountMinor: 300, input: null },
    ]);
  });

  it('rejects exact amounts that do not add up', () => {
    expect(() => computeShares(1000, 'exact', [{ memberId: 'a', value: 999 }])).toThrow(SplitError);
  });

  it('splits by shares and remembers what was typed', () => {
    const shares = computeShares(900, 'shares', [
      { memberId: 'a', value: 2 },
      { memberId: 'b', value: 1 },
    ]);
    expect(shares).toEqual([
      { memberId: 'a', amountMinor: 600, input: 2 },
      { memberId: 'b', amountMinor: 300, input: 1 },
    ]);
  });

  it('splits by percent', () => {
    const shares = computeShares(1001, 'percent', [
      { memberId: 'a', value: 50 },
      { memberId: 'b', value: 25 },
      { memberId: 'c', value: 25 },
    ]);
    expect(sum(shares.map((s) => s.amountMinor))).toBe(1001);
    expect(shares[0].amountMinor).toBe(501);
  });

  it('rejects percentages that do not total 100', () => {
    expect(() =>
      computeShares(1000, 'percent', [
        { memberId: 'a', value: 50 },
        { memberId: 'b', value: 40 },
      ]),
    ).toThrow(/100/);
  });

  it('rejects empty splits, duplicates and bad amounts', () => {
    expect(() => computeShares(1000, 'equal', [])).toThrow(SplitError);
    expect(() => computeShares(1000, 'equal', [{ memberId: 'a' }, { memberId: 'a' }])).toThrow(SplitError);
    expect(() => computeShares(0, 'equal', abc)).toThrow(SplitError);
    expect(() => computeShares(10.5, 'equal', abc)).toThrow(SplitError);
  });
});

function expense(partial: Partial<Expense> & Pick<Expense, 'amountMinor' | 'paidBy' | 'shares'>): Expense {
  return {
    id: 'x',
    kind: 'expense',
    description: 'x',
    splitType: 'equal',
    category: 'food',
    spentOn: '2026-12-01',
    createdBy: null,
    createdAt: 0,
    ...partial,
  };
}
const share = (memberId: string, amountMinor: number) => ({ memberId, amountMinor, input: null });

describe('balances', () => {
  const members = ['a', 'b', 'c'];
  const dinner = expense({ amountMinor: 3000, paidBy: 'a', shares: [share('a', 1000), share('b', 1000), share('c', 1000)] });
  const cab = expense({ amountMinor: 600, paidBy: 'b', category: 'transport', shares: [share('a', 300), share('b', 300)] });

  it('nets what each person paid against what they consumed', () => {
    const net = computeBalances(members, [dinner, cab]);
    expect(Object.fromEntries(net)).toEqual({ a: 1700, b: -700, c: -1000 });
    expect(sum([...net.values()])).toBe(0);
  });

  it('suggests the payments that clear everything', () => {
    const transfers = simplifyDebts(computeBalances(members, [dinner, cab]));
    expect(transfers).toEqual([
      { from: 'c', to: 'a', amountMinor: 1000 },
      { from: 'b', to: 'a', amountMinor: 700 },
    ]);
  });

  it('treats a settle-up payment as clearing a debt', () => {
    const payback = expense({ kind: 'settlement', amountMinor: 1000, paidBy: 'c', shares: [share('a', 1000)] });
    const net = computeBalances(members, [dinner, cab, payback]);
    expect(Object.fromEntries(net)).toEqual({ a: 700, b: -700, c: 0 });
    expect(simplifyDebts(net)).toEqual([{ from: 'b', to: 'a', amountMinor: 700 }]);
    // Paying a friend back is not new spending.
    expect(totalSpent([dinner, cab, payback])).toBe(3600);
  });

  it('needs at most n-1 payments', () => {
    const net = new Map([
      ['a', 500],
      ['b', 300],
      ['c', -200],
      ['d', -250],
      ['e', -350],
    ]);
    const transfers = simplifyDebts(net);
    expect(transfers.length).toBeLessThanOrEqual(4);
    const after = new Map(net);
    for (const t of transfers) {
      after.set(t.from, after.get(t.from)! + t.amountMinor);
      after.set(t.to, after.get(t.to)! - t.amountMinor);
    }
    expect([...after.values()].every((v) => v === 0)).toBe(true);
  });

  it('totals spend per category, largest first', () => {
    expect(spendByCategory([cab, dinner])).toEqual([
      { category: 'food', amountMinor: 3000 },
      { category: 'transport', amountMinor: 600 },
    ]);
  });
});

describe('money', () => {
  it('parses typed amounts into minor units', () => {
    expect(parseAmount('1,200.50', 'INR')).toBe(120050);
    expect(parseAmount('1200', 'INR')).toBe(120000);
    expect(parseAmount('0.1', 'USD')).toBe(10);
    expect(parseAmount('1200', 'JPY')).toBe(1200);
    expect(parseAmount('', 'INR')).toBeNull();
    expect(parseAmount('12a', 'INR')).toBeNull();
    expect(parseAmount('-5', 'INR')).toBeNull();
  });

  it('round-trips through the edit field', () => {
    expect(toInputString(120050, 'INR')).toBe('1200.5');
    expect(parseAmount(toInputString(120050, 'INR'), 'INR')).toBe(120050);
  });

  it('shows decimals only when there are any', () => {
    expect(formatMoney(120000, 'INR')).toMatch(/1,200$/);
    expect(formatMoney(120050, 'INR')).toMatch(/1,200\.50$/);
    expect(formatMoney(1200, 'JPY')).toMatch(/1,200$/);
  });
});
