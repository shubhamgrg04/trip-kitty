export type SplitType = 'equal' | 'exact' | 'shares' | 'percent';
export type ExpenseKind = 'expense' | 'settlement';

export const CATEGORIES = [
  { id: 'food', label: 'Food', emoji: '🍽️' },
  { id: 'transport', label: 'Transport', emoji: '🚕' },
  { id: 'stay', label: 'Stay', emoji: '🏨' },
  { id: 'activities', label: 'Activities', emoji: '🎟️' },
  { id: 'shopping', label: 'Shopping', emoji: '🛍️' },
  { id: 'other', label: 'Other', emoji: '🧾' },
] as const;
export type CategoryId = (typeof CATEGORIES)[number]['id'];

export const TRIP_EMOJI = [
  '🏖️', '🏔️', '🏕️', '🌴', '🏝️', '🗺️', '✈️', '🚗',
  '🚆', '🏙️', '🛕', '🎿', '🚤', '🍜', '🎉', '🧳',
] as const;

export interface User {
  id: string;
  name: string;
}

export interface TripSummary {
  id: string;
  name: string;
  emoji: string;
  currency: string;
  archived: boolean;
  createdAt: number;
  memberCount: number;
  totalMinor: number;
  /** Positive: the others owe you. Negative: you owe. */
  myBalanceMinor: number;
}

export interface Member {
  id: string;
  name: string;
  /** True once a real account is attached to this person. */
  joined: boolean;
}

export interface Share {
  memberId: string;
  amountMinor: number;
  /** The typed shares or percent; null for equal and exact splits. */
  input: number | null;
}

export interface Expense {
  id: string;
  kind: ExpenseKind;
  description: string;
  amountMinor: number;
  paidBy: string;
  splitType: SplitType;
  category: CategoryId;
  /** YYYY-MM-DD */
  spentOn: string;
  shares: Share[];
  createdBy: string | null;
  createdAt: number;
}

export interface TripDetail {
  id: string;
  name: string;
  emoji: string;
  currency: string;
  archived: boolean;
  inviteToken: string;
  myMemberId: string;
  members: Member[];
  expenses: Expense[];
}

export interface InvitePreview {
  tripId: string;
  name: string;
  emoji: string;
  memberNames: string[];
  /** People added by name who have not joined yet, so the visitor can say "that's me". */
  unclaimed: { id: string; name: string }[];
  alreadyMember: boolean;
}

/** One row of the split as the user entered it. */
export interface SplitInput {
  memberId: string;
  /** exact: minor units. shares: weight. percent: 0-100. Ignored for equal. */
  value?: number;
}

export interface ExpenseInput {
  description: string;
  amountMinor: number;
  paidBy: string;
  splitType: SplitType;
  category: CategoryId;
  spentOn: string;
  split: SplitInput[];
}

export interface SettlementInput {
  from: string;
  to: string;
  amountMinor: number;
  spentOn: string;
}
