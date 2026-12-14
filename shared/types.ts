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
  /** Lower-case. Null only for accounts made before email was required; the app asks them for one. */
  email: string | null;
  /** Optional, so people on the same trips can pay this person back from a UPI app. Lower-case. */
  upiId: string | null;
}

/** Why a sign-in code is being emailed. */
export type CodePurpose =
  /** One way in for everyone: signs in to the account on the address, or makes one. */
  | 'continue'
  /** Older app versions, which asked separately for signing up and signing in. */
  | 'signup'
  | 'login'
  | 'change';

/** What the server says after emailing a code. */
export interface SentCode {
  /**
   * Identifies this code when it is typed back in. Kept only by the browser that asked and
   * never put in the email: once a sign-up code is right, this id alone finishes the sign-up.
   */
  codeId: string;
  email: string;
  /** How long the code works. */
  minutes: number;
  /** How long before another code can be asked for. */
  resendAfter: number;
  /** Only when running on localhost without email set up: the code, since nothing was sent. */
  devCode?: string;
}

export interface Member {
  id: string;
  name: string;
  /** True once a real account is attached to this person. */
  joined: boolean;
  /**
   * Taken off the trip. Kept in the list so old payments still have a name and
   * everyone keeps their colour; screens show only the others.
   */
  removed: boolean;
  /**
   * The UPI ID on the account of whoever joined as this person, if they added one.
   * Null for people who have not joined. Missing on trips saved by app versions from
   * before UPI, until the trip next changes, so read it as "if set".
   */
  upiId: string | null;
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
  /**
   * When the trip starts and ends, as YYYY-MM-DD, if someone set them. Both optional.
   * Missing on trips saved by app versions from before trip dates, so read them as "if set".
   */
  startDate: string | null;
  endDate: string | null;
  createdAt: number;
  /** Made by the server, so null for a trip started offline until it first syncs. */
  inviteToken: string | null;
  myMemberId: string;
  members: Member[];
  expenses: Expense[];
  /** Goes up by one with every change the server applies to the trip. 0 for a trip not yet on the server. */
  version: number;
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
