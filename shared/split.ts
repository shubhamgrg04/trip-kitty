import type { SplitInput, SplitType } from './types';

export class SplitError extends Error {}

export interface ComputedShare {
  memberId: string;
  amountMinor: number;
  input: number | null;
}

/**
 * Divide `amountMinor` in proportion to `weights` so the parts always add up to
 * the whole. Each part is rounded down, then the leftover units go one each to
 * the parts that lost the most to rounding (earlier rows win ties).
 */
export function allocate(amountMinor: number, weights: number[]): number[] {
  // Weights carry up to 4 decimals (1.5 shares, 33.3333 percent); scale to integers.
  const scaled = weights.map((w) => BigInt(Math.round(w * 10000)));
  const total = scaled.reduce((a, b) => a + b, 0n);
  if (total <= 0n) throw new SplitError('Nothing to split between.');

  const amount = BigInt(amountMinor);
  const parts = scaled.map((w) => (amount * w) / total);
  const remainders = scaled.map((w, i) => ({ i, r: (amount * w) % total }));
  let left = amount - parts.reduce((a, b) => a + b, 0n);

  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (left <= 0n) break;
    parts[i] += 1n;
    left -= 1n;
  }
  return parts.map(Number);
}

/**
 * Turn what the user entered into each person's share in minor units.
 * Runs on the phone for the live preview and again on the server, which is the
 * copy that gets stored.
 */
export function computeShares(amountMinor: number, type: SplitType, split: SplitInput[]): ComputedShare[] {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new SplitError('Enter an amount above zero.');

  const seen = new Set<string>();
  for (const row of split) {
    if (seen.has(row.memberId)) throw new SplitError('A person appears twice in the split.');
    seen.add(row.memberId);
  }

  if (type === 'equal') {
    if (split.length === 0) throw new SplitError('Pick at least one person to split with.');
    const parts = allocate(amountMinor, split.map(() => 1));
    return split.map((row, i) => ({ memberId: row.memberId, amountMinor: parts[i], input: null }));
  }

  const rows = split.filter((row) => (row.value ?? 0) > 0);
  if (rows.some((row) => !Number.isFinite(row.value))) throw new SplitError('One of the split values is not a number.');
  if (rows.length === 0) throw new SplitError('Pick at least one person to split with.');

  if (type === 'exact') {
    if (rows.some((row) => !Number.isInteger(row.value))) throw new SplitError('Amounts must be whole minor units.');
    const sum = rows.reduce((a, row) => a + row.value!, 0);
    if (sum !== amountMinor) throw new SplitError('The amounts do not add up to the total.');
    return rows.map((row) => ({ memberId: row.memberId, amountMinor: row.value!, input: null }));
  }

  if (type === 'percent') {
    const sum = rows.reduce((a, row) => a + row.value!, 0);
    if (Math.abs(sum - 100) > 0.005) throw new SplitError('The percentages do not add up to 100.');
  }

  const parts = allocate(amountMinor, rows.map((row) => row.value!));
  return rows.map((row, i) => ({ memberId: row.memberId, amountMinor: parts[i], input: row.value! }));
}
