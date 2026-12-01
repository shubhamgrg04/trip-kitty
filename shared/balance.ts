import type { Expense } from './types';

export interface Transfer {
  from: string;
  to: string;
  amountMinor: number;
}

/**
 * Net position per person: what they paid minus what they consumed.
 * Positive means the group owes them; negative means they owe the group.
 * Settle-up payments are just expenses paid by one person "for" another, so
 * they fall out of the same sum.
 */
export function computeBalances(memberIds: string[], expenses: Expense[]): Map<string, number> {
  const net = new Map<string, number>(memberIds.map((id) => [id, 0]));
  for (const e of expenses) {
    net.set(e.paidBy, (net.get(e.paidBy) ?? 0) + e.amountMinor);
    for (const s of e.shares) net.set(s.memberId, (net.get(s.memberId) ?? 0) - s.amountMinor);
  }
  return net;
}

/**
 * The fewest sensible payments that clear every balance: repeatedly have the
 * person who owes the most pay the person who is owed the most.
 */
export function simplifyDebts(balances: Map<string, number>): Transfer[] {
  const byAmountThenId = (a: [string, number], b: [string, number]) => b[1] - a[1] || a[0].localeCompare(b[0]);
  const creditors = [...balances].filter(([, v]) => v > 0).sort(byAmountThenId);
  const debtors = [...balances]
    .filter(([, v]) => v < 0)
    .map(([id, v]) => [id, -v] as [string, number])
    .sort(byAmountThenId);

  const transfers: Transfer[] = [];
  let c = 0;
  let d = 0;
  while (c < creditors.length && d < debtors.length) {
    const amount = Math.min(creditors[c][1], debtors[d][1]);
    transfers.push({ from: debtors[d][0], to: creditors[c][0], amountMinor: amount });
    creditors[c][1] -= amount;
    debtors[d][1] -= amount;
    if (creditors[c][1] === 0) c++;
    if (debtors[d][1] === 0) d++;
  }
  return transfers;
}

/** Total spent on the trip, ignoring settle-up payments. */
export function totalSpent(expenses: Expense[]): number {
  return expenses.reduce((sum, e) => (e.kind === 'expense' ? sum + e.amountMinor : sum), 0);
}

/** Spend per category, largest first. */
export function spendByCategory(expenses: Expense[]): { category: string; amountMinor: number }[] {
  const totals = new Map<string, number>();
  for (const e of expenses) {
    if (e.kind !== 'expense') continue;
    totals.set(e.category, (totals.get(e.category) ?? 0) + e.amountMinor);
  }
  return [...totals].map(([category, amountMinor]) => ({ category, amountMinor })).sort((a, b) => b.amountMinor - a.amountMinor);
}
